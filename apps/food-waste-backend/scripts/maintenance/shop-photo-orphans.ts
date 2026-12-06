/**
 * =========================================
 * SHOP PHOTOS NOTHING POINTS AT
 * =========================================
 *
 * Until a3cd2c6a a shop edit with photos replaced the shop's `images` with the
 * new uploads only, so the photos it held before stayed in storage with no
 * shop pointing at them. This lists the objects directly under the public
 * bucket's `establishments/` folder (where shop photos are uploaded; the
 * per-shop `establishments/<id>/documents/` sub-folders are not listed) that
 * no stored link points at, and deletes them with `--apply`.
 *
 * "Points at" is decided by object path (`ownPublicObjectPath`), over every
 * field that may hold one of those links (`HOLDERS`), soft-deleted documents
 * included: a deleted shop can be restored with its photos.
 *
 * Safe by construction:
 * - MongoDB is only read.
 * - Dry run unless `--apply`; the dry run prints the count and the paths.
 * - Only objects older than `ORPHAN_MIN_AGE_MS` (24 h) are deleted: an upload
 *   whose shop write has not landed yet is never one of them. An object with
 *   no readable date is kept and counted.
 * - The holders are read again right before each delete batch.
 * - Refuses to run when SUPABASE_URL is not ours to recognise, and refuses
 *   `--apply` when a stored link is a Supabase public link of another project
 *   or bucket: the environment does not match the data, and every photo would
 *   look orphaned.
 *
 * Never run against production by an agent: the owner runs it.
 *
 * Usage (reads apps/food-waste-backend/.env unless already set):
 *   pnpm --filter @foodwaste/backend storage:orphans             # dry run
 *   pnpm --filter @foodwaste/backend storage:orphans -- --apply  # delete
 */
import * as path from 'path';

import { ConfigService } from '@nestjs/config';
import * as dotenv from 'dotenv';
import mongoose, { type Connection, type Schema } from 'mongoose';

import { BagListing, BagListingSchema } from '../../src/availability/schemas/bag-listing.schema';
import {
  SupabaseStorageService,
  type StoredObject,
} from '../../src/common/services/supabase-storage.service';
import {
  ownPublicObjectPath,
  publicStorageFromEnv,
  type PublicStorage,
} from '../../src/common/utils/own-public-storage-url';
import { LOCAL_DATABASE_URL } from '../../src/database/local-database-url';
import {
  Establishment,
  EstablishmentSchema,
} from '../../src/establishments/schemas/establishment.schema';
import { FavoriteList, FavoriteListSchema } from '../../src/favorites/schemas/favorite-list.schema';
import {
  Notification,
  NotificationSchema,
} from '../../src/notifications/schemas/notification.schema';
import { Offer, OfferSchema } from '../../src/offers/schemas/offer.schema';
import {
  Organization,
  OrganizationSchema,
} from '../../src/organizations/schemas/organization.schema';

/** The folder of the public bucket shop photos are uploaded to (`EstablishmentsController`). */
export const SHOP_PHOTO_FOLDER = 'establishments';

/** Younger objects are never deleted: their shop write may still be on its way. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

const DELETE_BATCH = 100;

/** Every stored field that may hold a link to a shop photo. */
export const HOLDERS: ReadonlyArray<{ model: string; schema: Schema; fields: readonly string[] }> =
  [
    { model: Establishment.name, schema: EstablishmentSchema, fields: ['images'] },
    { model: Offer.name, schema: OfferSchema, fields: ['images'] },
    { model: BagListing.name, schema: BagListingSchema, fields: ['image'] },
    { model: FavoriteList.name, schema: FavoriteListSchema, fields: ['coverImage'] },
    { model: Organization.name, schema: OrganizationSchema, fields: ['logo'] },
    { model: Notification.name, schema: NotificationSchema, fields: ['image'] },
  ];

/** The storage calls the script needs; its spec answers them in memory. */
export interface PhotoStorage {
  list(folder: string): Promise<StoredObject[]>;
  delete(paths: readonly string[]): Promise<void>;
}

export interface OrphanReport {
  /** Objects listed under the folder. */
  listed: number;
  /** Old enough and pointed at by nothing: deleted with `--apply`. */
  orphans: string[];
  /** Pointed at by nothing but younger than `ORPHAN_MIN_AGE_MS`. */
  young: number;
  /** No readable date: kept. */
  undated: number;
  /** Supabase public links of another project or bucket: `--apply` is refused while any exists. */
  foreign: string[];
  deleted: number;
  failures: number;
}

const SUPABASE_PUBLIC_PATH = '/storage/v1/object/public/';

/**
 * The object paths of our public storage every holder points at, read straight
 * from the collections (soft-deleted documents too), and the Supabase links
 * that are not ours. A stored relative path (`establishments/x.jpg`) counts as
 * that path.
 */
export async function heldPhotoPaths(
  connection: Connection,
  storage: PublicStorage,
): Promise<{ held: Set<string>; foreign: string[] }> {
  const held = new Set<string>();
  const foreign = new Set<string>();
  for (const holder of HOLDERS) {
    const collection = (
      connection.models[holder.model] ?? connection.model(holder.model, holder.schema)
    ).collection;
    for (const field of holder.fields) {
      for (const value of await collection.distinct(field)) {
        if (typeof value !== 'string') {
          continue;
        }
        const own = ownPublicObjectPath(value, storage);
        if (own !== null) {
          held.add(own);
        } else if (value.startsWith(`${SHOP_PHOTO_FOLDER}/`)) {
          held.add(value);
        } else if (value.includes(SUPABASE_PUBLIC_PATH)) {
          foreign.add(value);
        }
      }
    }
  }
  return { held, foreign: [...foreign].sort() };
}

/**
 * Lists the orphaned shop photos and, with `apply`, deletes them in batches,
 * each batch checked against the holders read right before it. A failed
 * batch is counted and the next one still runs.
 */
export async function runShopPhotoOrphans(
  connection: Connection,
  photos: PhotoStorage,
  storage: PublicStorage,
  { apply, now }: { apply: boolean; now: Date },
): Promise<OrphanReport> {
  const objects = await photos.list(SHOP_PHOTO_FOLDER);
  const { held, foreign } = await heldPhotoPaths(connection, storage);
  const cutoff = now.getTime() - ORPHAN_MIN_AGE_MS;
  const report: OrphanReport = {
    listed: objects.length,
    orphans: [],
    young: 0,
    undated: 0,
    foreign,
    deleted: 0,
    failures: 0,
  };
  for (const object of objects) {
    if (held.has(object.path)) {
      continue;
    }
    const dated = object.createdAt ?? object.updatedAt ?? object.lastAccessedAt;
    if (dated === null) {
      report.undated += 1;
    } else if (dated.getTime() < cutoff) {
      report.orphans.push(object.path);
    } else {
      report.young += 1;
    }
  }
  if (!apply || foreign.length > 0) {
    return report;
  }

  for (let i = 0; i < report.orphans.length; i += DELETE_BATCH) {
    const stillHeld = (await heldPhotoPaths(connection, storage)).held;
    const batch = report.orphans.slice(i, i + DELETE_BATCH).filter(p => !stillHeld.has(p));
    if (batch.length === 0) {
      continue;
    }
    try {
      await photos.delete(batch);
      report.deleted += batch.length;
    } catch (error) {
      report.failures += batch.length;
      console.error(`A delete batch failed: ${(error as Error).message}`);
    }
  }
  return report;
}

/** What the operator reads: the outcome, the paths, and why nothing was deleted when nothing was. */
export function describeReport(report: OrphanReport, apply: boolean): string[] {
  const lines = [
    `Listed ${report.listed} object(s) under ${SHOP_PHOTO_FOLDER}/.`,
    `Orphaned and older than 24 h: ${report.orphans.length}.`,
    ...report.orphans.map(p => `  ${p}`),
    `Kept: ${report.young} younger than 24 h, ${report.undated} with no date.`,
  ];
  if (report.foreign.length > 0) {
    lines.push(
      `REFUSED: ${report.foreign.length} stored link(s) are Supabase links of another project or bucket; SUPABASE_URL / SUPABASE_STORAGE_BUCKET do not match this database. Nothing deleted.`,
      ...report.foreign.slice(0, 20).map(link => `  ${link}`),
    );
  } else if (apply) {
    lines.push(`Deleted ${report.deleted}, failed ${report.failures}.`);
  } else {
    lines.push('Dry run: nothing deleted. Run with --apply to delete the orphans listed.');
  }
  return lines;
}

/** Exit status: 1 when something was refused or failed. */
export function orphanExitCode(report: OrphanReport, apply: boolean): number {
  return report.foreign.length > 0 || (apply && report.failures > 0) ? 1 : 0;
}

async function run(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const storage = publicStorageFromEnv();
  if (storage === null) {
    throw new Error('SUPABASE_URL is not set to an https URL: no stored link can be recognised.');
  }
  const service = new SupabaseStorageService(
    new ConfigService(process.env as Record<string, string>),
  );
  service.onModuleInit();
  const photos: PhotoStorage = {
    list: async folder => {
      const objects = await service.listPublicObjects(folder);
      return objects;
    },
    delete: async paths => {
      await service.deleteFiles([...paths]);
    },
  };

  const uri = process.env['DATABASE_URL'] || LOCAL_DATABASE_URL;
  // Printed before anything is read, without credentials, so the operator
  // can stop if this is not the database and storage they meant.
  console.log(`Database: ${uri.replace(/\/\/[^@]+@/, '//***@')}`);
  console.log(`Storage: ${storage.origin}${storage.prefix}${SHOP_PHOTO_FOLDER}/`);
  console.log(apply ? 'Mode: APPLY (deletes)' : 'Mode: dry run');
  const connection = await mongoose.createConnection(uri).asPromise();
  try {
    const report = await runShopPhotoOrphans(connection, photos, storage, {
      apply,
      now: new Date(),
    });
    for (const line of describeReport(report, apply)) {
      console.log(line);
    }
    process.exitCode = orphanExitCode(report, apply);
  } finally {
    await connection.close();
  }
}

if (require.main === module) {
  // Only when run as a command: importing this module (its spec does) must not
  // load an environment file into the importing process.
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
  run().catch((err: unknown) => {
    console.error('Orphan check failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
