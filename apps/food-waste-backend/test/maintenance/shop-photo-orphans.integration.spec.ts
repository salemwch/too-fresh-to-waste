/**
 * Shop photos nothing points at (`storage:orphans`), against a real MongoDB
 * and storage faked at its boundary (list, delete). What matters is what it
 * does NOT delete: a photo any stored link points at (a soft-deleted shop's
 * too), one uploaded less than 24 hours ago, one with no date, and anything
 * at all when the environment does not match the data.
 *
 *   pnpm --filter @foodwaste/backend test:db:local test/maintenance/shop-photo-orphans
 */
import mongoose, { type Connection, Types } from 'mongoose';

import type { StoredObject } from '../../src/common/services/supabase-storage.service';
import {
  publicStorageFromEnv,
  type PublicStorage,
} from '../../src/common/utils/own-public-storage-url';
import {
  describeReport,
  HOLDERS,
  ORPHAN_MIN_AGE_MS,
  orphanExitCode,
  runShopPhotoOrphans,
  SHOP_PHOTO_FOLDER,
  type PhotoStorage,
} from '../../scripts/maintenance/shop-photo-orphans';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const MONGO_URI = requireMongoTestUri();
const STORAGE = publicStorageFromEnv({ SUPABASE_URL: 'https://proj.supabase.co' }) as PublicStorage;
const NOW = new Date('2026-12-05T12:00:00.000Z');
const OLD = new Date(NOW.getTime() - ORPHAN_MIN_AGE_MS - 60_000);
const YOUNG = new Date(NOW.getTime() - ORPHAN_MIN_AGE_MS + 60_000);

const url = (name: string): string =>
  `https://proj.supabase.co/storage/v1/object/public/uploads/${SHOP_PHOTO_FOLDER}/${name}`;
const object = (name: string, createdAt: Date | null = OLD): StoredObject => ({
  path: `${SHOP_PHOTO_FOLDER}/${name}`,
  createdAt,
  updatedAt: null,
  lastAccessedAt: null,
});

describe('storage:orphans (real MongoDB, fake storage)', () => {
  let connection: Connection;
  let listed: StoredObject[];
  const list = jest.fn<Promise<StoredObject[]>, [string]>();
  const remove = jest.fn<Promise<void>, [readonly string[]]>();
  const photos: PhotoStorage = { list, delete: remove };
  /** Each delete call's paths, in order. */
  const deleted = (): string[][] => remove.mock.calls.map(([paths]) => [...paths]);
  const collection = (model: string) => {
    const holder = HOLDERS.find(h => h.model === model);
    if (!holder) {
      throw new Error(model);
    }
    return (connection.models[model] ?? connection.model(model, holder.schema)).collection;
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI, {
        dbName: `shop_photo_orphans_${process.pid}_${Date.now()}`,
        serverSelectionTimeoutMS: 8000,
      })
      .asPromise();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    remove.mockReset();
    remove.mockResolvedValue(undefined);
    for (const holder of HOLDERS) {
      await collection(holder.model).deleteMany({});
    }
    await collection('Establishment').insertMany([
      { _id: new Types.ObjectId(), name: 'Pain', images: [url('kept.jpg')] },
      // Soft-deleted: it can be restored with its photos.
      {
        _id: new Types.ObjectId(),
        name: 'Old',
        images: [url('deleted-shop.jpg')],
        isDeleted: true,
      },
      // A relative path counts as that path.
      { _id: new Types.ObjectId(), name: 'Rel', images: [`${SHOP_PHOTO_FOLDER}/relative.jpg`] },
    ]);
    await collection('Offer').insertOne({ title: 'Panier', images: [url('on-offer.jpg')] });
    listed = [
      object('kept.jpg'),
      object('deleted-shop.jpg'),
      object('relative.jpg'),
      object('on-offer.jpg'),
      object('orphan-1.jpg'),
      object('orphan-2.jpg'),
      object('young.jpg', YOUNG),
      object('undated.jpg', null),
    ];
    list.mockReset();
    list.mockResolvedValue(listed);
  });

  it('a dry run lists the old orphans only, and deletes nothing', async () => {
    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: false,
      now: NOW,
    });

    expect(list).toHaveBeenCalledWith(SHOP_PHOTO_FOLDER);
    expect(report).toMatchObject({
      listed: 8,
      orphans: [`${SHOP_PHOTO_FOLDER}/orphan-1.jpg`, `${SHOP_PHOTO_FOLDER}/orphan-2.jpg`],
      young: 1,
      undated: 1,
      foreign: [],
      deleted: 0,
    });
    expect(remove).not.toHaveBeenCalled();
    expect(describeReport(report, false)).toEqual(
      expect.arrayContaining([
        'Orphaned and older than 24 h: 2.',
        `  ${SHOP_PHOTO_FOLDER}/orphan-1.jpg`,
        'Dry run: nothing deleted. Run with --apply to delete the orphans listed.',
      ]),
    );
    expect(orphanExitCode(report, false)).toBe(0);
  });

  it('--apply deletes exactly the old orphans, and leaves the database as it was', async () => {
    const before = await collection('Establishment').find({}).toArray();

    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: true,
      now: NOW,
    });

    expect(deleted()).toEqual([
      [`${SHOP_PHOTO_FOLDER}/orphan-1.jpg`, `${SHOP_PHOTO_FOLDER}/orphan-2.jpg`],
    ]);
    expect(report.deleted).toBe(2);
    expect(await collection('Establishment').find({}).toArray()).toEqual(before);
    expect(orphanExitCode(report, true)).toBe(0);
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['an offer photo', 'Offer', { images: [url('orphan-1.jpg')] }],
    ['a bag photo', 'BagListing', { image: url('orphan-1.jpg') }],
    ['a favourite list cover', 'FavoriteList', { coverImage: url('orphan-1.jpg') }],
    ['an organisation logo', 'Organization', { logo: url('orphan-1.jpg') }],
    ['a notification image', 'Notification', { image: url('orphan-1.jpg') }],
  ])('a photo held as %s is not an orphan', async (_what, model, doc) => {
    await collection(model).insertOne(doc);

    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: true,
      now: NOW,
    });

    expect(report.orphans).toEqual([`${SHOP_PHOTO_FOLDER}/orphan-2.jpg`]);
    expect(deleted()).toEqual([[`${SHOP_PHOTO_FOLDER}/orphan-2.jpg`]]);
  });

  it('a Supabase link of another project refuses --apply: nothing is deleted', async () => {
    await collection('Establishment').insertOne({
      images: ['https://other.supabase.co/storage/v1/object/public/uploads/establishments/x.jpg'],
    });

    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: true,
      now: NOW,
    });

    expect(remove).not.toHaveBeenCalled();
    expect(report.deleted).toBe(0);
    expect(report.foreign).toHaveLength(1);
    expect(orphanExitCode(report, true)).toBe(1);
    expect(describeReport(report, true).join('\n')).toContain('REFUSED');
  });

  it('a failed delete is counted and makes the run fail', async () => {
    remove.mockRejectedValueOnce(new Error('storage down'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: true,
      now: NOW,
    });
    error.mockRestore();

    expect(report).toMatchObject({ deleted: 0, failures: 2 });
    expect(orphanExitCode(report, true)).toBe(1);
  });

  it('a photo a shop takes between the listing and the delete is kept', async () => {
    const establishments = collection('Establishment');
    const original = establishments.distinct.bind(establishments);
    // The first read (the listing's) answers as the database stood; the shop
    // then takes orphan-2.jpg, before the read made right before the delete.
    jest.spyOn(establishments, 'distinct').mockImplementationOnce((async (
      ...args: Parameters<typeof original>
    ) => {
      const values = await original(...args);
      await establishments.insertOne({ name: 'Late', images: [url('orphan-2.jpg')] });
      return values;
    }) as never);

    const report = await runShopPhotoOrphans(connection, photos, STORAGE, {
      apply: true,
      now: NOW,
    });

    expect(report.orphans).toHaveLength(2);
    expect(deleted()).toEqual([[`${SHOP_PHOTO_FOLDER}/orphan-1.jpg`]]);
    expect(report.deleted).toBe(1);
  });
});
