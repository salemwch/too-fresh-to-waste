/**
 * Release step `establishment-documents-private`: legal documents uploaded
 * while they still went to the PUBLIC bucket are moved to the private one,
 * and the establishment keeps the object path instead of the public URL, on
 * a real replica set. The storage is an in-memory pair of buckets.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/establishment-documents-private
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { TEST_SUPABASE_URL, ownStorageUrl } from '../../../test/helpers/own-storage';
import { publicStorageFromEnv } from '../../common/utils/own-public-storage-url';
import { RELEASE_STEPS } from '../release-steps';
import {
  documentStorageFromEnv,
  establishmentDocumentsPrivate,
  establishmentDocumentsPrivateStep,
  type DocumentStorage,
} from '../release-steps/establishment-documents-private';

type Json = Record<string, unknown>;

const PUBLIC_STORAGE = publicStorageFromEnv({ SUPABASE_URL: TEST_SUPABASE_URL });
if (PUBLIC_STORAGE === null) {
  throw new Error('test storage not configured');
}

/** Two buckets in memory, with switches for each way the storage can fail. */
class Buckets implements DocumentStorage {
  publicObjects = new Set<string>();
  privateObjects = new Set<string>();
  why: string | null = null;
  failCopy = new Set<string>();
  failPublicDelete = false;
  publicDeletes: string[][] = [];
  /** Runs between the copy and the write: the serving version writing meanwhile. */
  onCopy: ((path: string) => Promise<void>) | null = null;

  async unavailable(): Promise<string | null> {
    await Promise.resolve();
    return this.why;
  }
  async copyToPrivate(path: string): Promise<void> {
    if (this.failCopy.has(path) || !this.publicObjects.has(path)) {
      throw new Error(`copy of ${path} failed`);
    }
    this.privateObjects.add(path);
    await this.onCopy?.(path);
  }
  async deletePrivate(path: string): Promise<void> {
    await Promise.resolve();
    this.privateObjects.delete(path);
  }
  async deletePublic(paths: readonly string[]): Promise<void> {
    await Promise.resolve();
    this.publicDeletes.push([...paths]);
    if (this.failPublicDelete) {
      throw new Error('storage down');
    }
    for (const path of paths) {
      this.publicObjects.delete(path);
    }
  }
}

describe('Release step establishment-documents-private (real MongoDB replica set)', () => {
  let connection: Connection;
  let buckets: Buckets;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    buckets = new Buckets();
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_private_documents_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const establishments = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('establishments');
  };
  const step = establishmentDocumentsPrivateStep(() => ({
    storage: buckets,
    publicStorage: PUBLIC_STORAGE,
  }));
  const run = async (dryRun = false, which = step): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await which.run({ db: connection.db, connection, log: m => logs.push(m), dryRun });
  };
  const docsOf = async (id: Types.ObjectId): Promise<Json> => {
    const doc = await establishments().findOne({ _id: id });
    return (doc?.['legalDocuments'] ?? {}) as Json;
  };
  const path = (id: Types.ObjectId, name: string): string =>
    `establishments/${id.toHexString()}/documents/${name}`;
  /** A document uploaded the old way: in the public bucket, its public URL stored. */
  const publicDoc = (id: Types.ObjectId, name: string): string => {
    buckets.publicObjects.add(path(id, name));
    return ownStorageUrl(path(id, name));
  };

  it('is registered', () => {
    expect(RELEASE_STEPS).toContain(establishmentDocumentsPrivate);
  });

  it('moves each public document of the establishment to the private bucket and stores its path', async () => {
    const id = new Types.ObjectId();
    await establishments().insertOne({
      _id: id,
      legalDocuments: {
        siret: '1234567A',
        businessLicenseUrl: publicDoc(id, 'licence_1_ab.pdf'),
        businessLicenseMetadata: { verified: true },
        ownerIdDocumentUrl: publicDoc(id, 'id_2_cd.pdf'),
        additionalDocuments: [
          { type: 'Lease', url: publicDoc(id, 'lease_3_ef.pdf'), metadata: { verified: false } },
        ],
      },
    });

    await run();

    const docs = await docsOf(id);
    expect(docs['businessLicenseUrl']).toBe(path(id, 'licence_1_ab.pdf'));
    expect(docs['ownerIdDocumentUrl']).toBe(path(id, 'id_2_cd.pdf'));
    expect((docs['additionalDocuments'] as Json[])[0]).toMatchObject({
      type: 'Lease',
      url: path(id, 'lease_3_ef.pdf'),
    });
    // Everything else stays as it was.
    expect(docs['siret']).toBe('1234567A');
    expect(docs['businessLicenseMetadata']).toEqual({ verified: true });
    expect([...buckets.privateObjects].sort()).toEqual(
      [path(id, 'id_2_cd.pdf'), path(id, 'lease_3_ef.pdf'), path(id, 'licence_1_ab.pdf')].sort(),
    );
    expect(buckets.publicObjects.size).toBe(0);
    expect(logs.join('\n')).toContain('3 legal document(s) moved to the private bucket');
  });

  it('runs again without changing anything', async () => {
    const id = new Types.ObjectId();
    await establishments().insertOne({
      _id: id,
      legalDocuments: { businessLicenseUrl: publicDoc(id, 'licence_1_ab.pdf') },
    });
    await run();
    const after = await docsOf(id);

    await run();

    expect(await docsOf(id)).toEqual(after);
    expect(buckets.privateObjects).toEqual(new Set([path(id, 'licence_1_ab.pdf')]));
    expect(logs.at(-2)).toContain('0 legal document(s) moved');
  });

  it.each<[string, (id: Types.ObjectId, other: Types.ObjectId) => string]>([
    ['a link on another host', () => 'https://storage.test/licence.pdf'],
    [
      "another establishment's folder",
      (_id, other) => {
        buckets.publicObjects.add(path(other, 'licence_9.pdf'));
        return ownStorageUrl(path(other, 'licence_9.pdf'));
      },
    ],
    ['our storage outside the documents folder', () => ownStorageUrl('establishments/shop.webp')],
  ])('leaves %s as it is', async (_label, link) => {
    const id = new Types.ObjectId();
    const value = link(id, new Types.ObjectId());
    await establishments().insertOne({ _id: id, legalDocuments: { taxCertificateUrl: value } });
    const publicBefore = new Set(buckets.publicObjects);

    await run();

    expect((await docsOf(id))['taxCertificateUrl']).toBe(value);
    expect(buckets.privateObjects.size).toBe(0);
    expect(buckets.publicObjects).toEqual(publicBefore);
  });

  it('keeps a document whose copy failed where it was, and moves it on the next deploy', async () => {
    const id = new Types.ObjectId();
    const url = publicDoc(id, 'licence_1_ab.pdf');
    await establishments().insertOne({ _id: id, legalDocuments: { businessLicenseUrl: url } });
    buckets.failCopy.add(path(id, 'licence_1_ab.pdf'));

    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(url);
    expect(buckets.publicObjects.has(path(id, 'licence_1_ab.pdf'))).toBe(true);
    expect(logs.join('\n')).toContain('1 failed (next deploy)');

    buckets.failCopy.clear();
    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(path(id, 'licence_1_ab.pdf'));
    expect(buckets.publicObjects.size).toBe(0);
  });

  it('keeps a document replaced while it was being copied, and removes the copy and the orphan', async () => {
    const id = new Types.ObjectId();
    await establishments().insertOne({
      _id: id,
      legalDocuments: { businessLicenseUrl: publicDoc(id, 'licence_1_ab.pdf') },
    });
    const replacement = path(id, 'licence_2_new.pdf');
    buckets.privateObjects.add(replacement);
    buckets.onCopy = async () => {
      await establishments().updateOne(
        { _id: id },
        { $set: { 'legalDocuments.businessLicenseUrl': replacement } },
      );
    };

    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(replacement);
    expect(buckets.privateObjects).toEqual(new Set([replacement]));
    expect(buckets.publicObjects.size).toBe(0);
    expect(logs.join('\n')).toContain('1 replaced meanwhile');
  });

  it('a public copy whose delete failed is deleted by the next deploy', async () => {
    const id = new Types.ObjectId();
    await establishments().insertOne({
      _id: id,
      legalDocuments: { businessLicenseUrl: publicDoc(id, 'licence_1_ab.pdf') },
    });
    buckets.failPublicDelete = true;

    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(path(id, 'licence_1_ab.pdf'));
    expect(buckets.publicObjects.has(path(id, 'licence_1_ab.pdf'))).toBe(true);
    expect(logs.join('\n')).toContain('not deleted, next deploy');

    buckets.failPublicDelete = false;
    await run();

    expect(buckets.publicObjects.size).toBe(0);
  });

  it('deletes public copies in batches of 100', async () => {
    const rows = Array.from({ length: 120 }, () => new Types.ObjectId());
    await establishments().insertMany(
      rows.map(id => ({ _id: id, legalDocuments: { businessLicenseUrl: path(id, 'l.pdf') } })),
    );

    await run();

    expect(buckets.publicDeletes.map(batch => batch.length)).toEqual([100, 20]);
  });

  it('a dry run counts and writes nothing', async () => {
    const id = new Types.ObjectId();
    const url = publicDoc(id, 'licence_1_ab.pdf');
    await establishments().insertMany([
      { _id: id, legalDocuments: { businessLicenseUrl: url } },
      { _id: new Types.ObjectId(), legalDocuments: { siret: '1' } },
    ]);

    await run(true);

    expect((await docsOf(id))['businessLicenseUrl']).toBe(url);
    expect(buckets.privateObjects.size).toBe(0);
    expect(buckets.publicDeletes).toEqual([]);
    expect(logs).toEqual([
      'establishments: 1 establishment(s) hold legal documents in the public bucket',
    ]);
  });

  it('moves nothing, and says why, while the private bucket is missing or public', async () => {
    const id = new Types.ObjectId();
    const url = publicDoc(id, 'licence_1_ab.pdf');
    await establishments().insertOne({ _id: id, legalDocuments: { businessLicenseUrl: url } });
    buckets.why = 'the bucket "tftw-private" is public';

    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(url);
    expect(buckets.privateObjects.size).toBe(0);
    expect(logs).toEqual([
      'establishments: legal documents not moved to a private bucket: the bucket "tftw-private" is public',
    ]);
  });

  describe('from the environment', () => {
    it.each<[string, Record<string, string>, string]>([
      [
        'SUPABASE_PRIVATE_BUCKET unset',
        { SUPABASE_URL: TEST_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'k' },
        'SUPABASE_PRIVATE_BUCKET is not set',
      ],
      [
        'SUPABASE_PRIVATE_BUCKET blank',
        {
          SUPABASE_URL: TEST_SUPABASE_URL,
          SUPABASE_SERVICE_ROLE_KEY: 'k',
          SUPABASE_PRIVATE_BUCKET: ' ',
        },
        'SUPABASE_PRIVATE_BUCKET is not set',
      ],
      [
        'no service key',
        { SUPABASE_URL: TEST_SUPABASE_URL, SUPABASE_PRIVATE_BUCKET: 'tftw-private' },
        'SUPABASE_URL (https) and SUPABASE_SERVICE_ROLE_KEY are not both set',
      ],
      [
        'a plain http project',
        {
          SUPABASE_URL: 'http://127.0.0.1:54321',
          SUPABASE_SERVICE_ROLE_KEY: 'k',
          SUPABASE_PRIVATE_BUCKET: 'tftw-private',
        },
        'SUPABASE_URL (https) and SUPABASE_SERVICE_ROLE_KEY are not both set',
      ],
    ])('converts nothing with %s, and logs why', async (_label, env, reason) => {
      const id = new Types.ObjectId();
      const url = ownStorageUrl(path(id, 'licence_1_ab.pdf'));
      await establishments().insertOne({ _id: id, legalDocuments: { businessLicenseUrl: url } });

      expect(documentStorageFromEnv(env)).toEqual({ reason });
      await run(
        false,
        establishmentDocumentsPrivateStep(() => documentStorageFromEnv(env)),
      );

      expect((await docsOf(id))['businessLicenseUrl']).toBe(url);
      expect(logs).toEqual([
        `establishments: legal documents not moved to a private bucket: ${reason}`,
      ]);
    });

    it('builds the storage when every variable is set', () => {
      const found = documentStorageFromEnv({
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        SUPABASE_PRIVATE_BUCKET: 'tftw-private',
      });

      expect(found).toEqual({ storage: expect.any(Object), publicStorage: PUBLIC_STORAGE });
    });
  });

  // ── failures and objects still referenced ────────────────────────────────

  it('a database write that throws after the copy is counted, and the step does not throw', async () => {
    const id = new Types.ObjectId();
    const url = publicDoc(id, 'licence_1_ab.pdf');
    await establishments().insertOne({ _id: id, legalDocuments: { businessLicenseUrl: url } });
    if (!connection.db) {
      throw new Error('no db');
    }
    // The database refuses any write that stores a private path in that field.
    await connection.db.command({
      collMod: 'establishments',
      validator: { 'legalDocuments.businessLicenseUrl': { $not: /^establishments\// } },
    });

    await expect(run()).resolves.toBeUndefined();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(url);
    expect(buckets.publicObjects.has(path(id, 'licence_1_ab.pdf'))).toBe(true);
    expect(logs.join('\n')).toContain('0 legal document(s) moved to the private bucket, 1 failed');
  });

  it.each<[string, boolean]>([
    ['another establishment still links the public object', true],
    ['nothing links the public object any more', false],
  ])(
    'an establishment deleted while its document was copied: %s',
    async (_label, linkedElsewhere) => {
      const id = new Types.ObjectId();
      const url = publicDoc(id, 'licence_1_ab.pdf');
      await establishments().insertOne({ _id: id, legalDocuments: { businessLicenseUrl: url } });
      const other = new Types.ObjectId();
      if (linkedElsewhere) {
        await establishments().insertOne({
          _id: other,
          legalDocuments: { taxCertificateUrl: url },
        });
      }
      buckets.onCopy = async () => {
        await establishments().deleteOne({ _id: id });
      };

      await run();

      expect(buckets.privateObjects.size).toBe(0);
      expect(buckets.publicObjects.has(path(id, 'licence_1_ab.pdf'))).toBe(linkedElsewhere);
      expect(logs.join('\n')).toContain('1 replaced meanwhile');
    },
  );

  it('a private copy another run already stored on the establishment is kept', async () => {
    const id = new Types.ObjectId();
    await establishments().insertOne({
      _id: id,
      legalDocuments: { businessLicenseUrl: publicDoc(id, 'licence_1_ab.pdf') },
    });
    // A second deploy running the step at the same time wins the write.
    buckets.onCopy = async copied => {
      await establishments().updateOne(
        { _id: id },
        { $set: { 'legalDocuments.businessLicenseUrl': copied } },
      );
    };

    await run();

    expect((await docsOf(id))['businessLicenseUrl']).toBe(path(id, 'licence_1_ab.pdf'));
    expect(buckets.privateObjects).toEqual(new Set([path(id, 'licence_1_ab.pdf')]));
  });

  it("never deletes a public object another establishment still links, even once the owner's copy is private", async () => {
    const id = new Types.ObjectId();
    const other = new Types.ObjectId();
    const url = publicDoc(id, 'licence_1_ab.pdf');
    await establishments().insertMany([
      { _id: id, legalDocuments: { businessLicenseUrl: path(id, 'licence_1_ab.pdf') } },
      // Written by hand: not of its own folder, so never moved.
      { _id: other, legalDocuments: { taxCertificateUrl: url } },
    ]);

    await run();

    expect(buckets.publicObjects.has(path(id, 'licence_1_ab.pdf'))).toBe(true);
    expect(buckets.publicDeletes.flat()).not.toContain(path(id, 'licence_1_ab.pdf'));
  });

  describe('the real storage, over Supabase HTTP', () => {
    const PRIVATE = 'tftw-private';
    const requests: Array<{ method: string; url: string; body: string }> = [];
    let bucketPublic = false;
    const realFetch = global.fetch;

    beforeEach(() => {
      requests.length = 0;
      bucketPublic = false;
      jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith(TEST_SUPABASE_URL)) {
          const res = await realFetch(input, init);
          return res;
        }
        const method = init?.method ?? 'GET';
        requests.push({
          method,
          url,
          body: typeof init?.body === 'string' ? init.body : '',
        });
        const body = url.includes('/storage/v1/bucket/')
          ? { id: PRIVATE, name: PRIVATE, public: bucketPublic }
          : method === 'DELETE'
            ? []
            : { Key: 'copied' };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
    });

    const storage = (): DocumentStorage => {
      const found = documentStorageFromEnv({
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        SUPABASE_PRIVATE_BUCKET: PRIVATE,
      });
      if ('reason' in found) {
        throw new Error(found.reason);
      }
      return found.storage;
    };

    it('copyToPrivate copies from the public bucket into the private one', async () => {
      await storage().copyToPrivate('establishments/a/documents/l.pdf');

      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('POST');
      expect(requests[0]?.url).toBe(`${TEST_SUPABASE_URL}/storage/v1/object/copy`);
      expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({
        bucketId: 'uploads',
        sourceKey: 'establishments/a/documents/l.pdf',
        destinationKey: 'establishments/a/documents/l.pdf',
        destinationBucket: PRIVATE,
      });
    });

    it('deletePublic deletes from the public bucket only', async () => {
      await storage().deletePublic(['establishments/a/documents/l.pdf']);

      expect(requests.map(r => [r.method, r.url])).toEqual([
        ['DELETE', `${TEST_SUPABASE_URL}/storage/v1/object/uploads`],
      ]);
      expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
        prefixes: ['establishments/a/documents/l.pdf'],
      });
    });

    it.each<[boolean, string | null]>([
      [false, null],
      [true, `the bucket "${PRIVATE}" is public`],
    ])('unavailable reads the private bucket (public: %s)', async (isPublic, why) => {
      bucketPublic = isPublic;

      expect(await storage().unavailable()).toBe(why);
      expect(requests.map(r => [r.method, r.url])).toEqual([
        ['GET', `${TEST_SUPABASE_URL}/storage/v1/bucket/${PRIVATE}`],
      ]);
    });
  });
});
