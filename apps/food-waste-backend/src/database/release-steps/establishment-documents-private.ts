import { createClient } from '@supabase/supabase-js';
import type { mongo } from 'mongoose';

import {
  ownPublicObjectPath,
  publicStorageBucketName,
  publicStorageFromEnv,
  publicStorageUrlPrefix,
  type PublicStorage,
} from '../../common/utils/own-public-storage-url';
import {
  DOCUMENT_PATH_FIELDS,
  isEstablishmentDocumentPath,
} from '../../establishments/utils/establishment-document-path.util';

import type { ReleaseStep } from './release-step';

const COLLECTION = 'establishments';

/** Establishments per cursor batch, and paths per storage delete. */
const BATCH_SIZE = 100;

/** The `legalDocuments` fields that hold one document each. */
const FIELDS: readonly string[] = Object.values(DOCUMENT_PATH_FIELDS);

/** The storage calls the move needs; the specs answer them in memory. */
export interface DocumentStorage {
  /** Why nothing can be moved now (the private bucket is missing or public), or null. */
  unavailable(): Promise<string | null>;
  /** Copies `path` from the public bucket to the private one. An object already there counts as copied. */
  copyToPrivate(path: string): Promise<void>;
  deletePrivate(path: string): Promise<void>;
  /** Deletes these paths from the public bucket; a path with no object there is no error. */
  deletePublic(paths: readonly string[]): Promise<void>;
}

export type DocumentStorageSetup =
  { storage: DocumentStorage; publicStorage: PublicStorage } | { reason: string };

/**
 * The real storage, from the environment the release step runs in. Nothing
 * is moved unless SUPABASE_PRIVATE_BUCKET is set explicitly: the app's
 * default name is a convenience for a fresh setup, not proof that the owner
 * created that bucket as private.
 */
export function documentStorageFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DocumentStorageSetup {
  const privateBucket = env['SUPABASE_PRIVATE_BUCKET']?.trim();
  if (!privateBucket) {
    return { reason: 'SUPABASE_PRIVATE_BUCKET is not set' };
  }
  const url = env['SUPABASE_URL']?.trim();
  const key = env['SUPABASE_SERVICE_ROLE_KEY'];
  const publicStorage = publicStorageFromEnv(env);
  if (!url || !key || publicStorage === null) {
    return { reason: 'SUPABASE_URL (https) and SUPABASE_SERVICE_ROLE_KEY are not both set' };
  }
  const publicBucket = publicStorageBucketName(env['SUPABASE_STORAGE_BUCKET']);
  const client = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const fail = (what: string, error: { message: string }): Error =>
    new Error(`${what}: ${error.message}`);
  const storage: DocumentStorage = {
    async unavailable() {
      const { data, error } = await client.storage.getBucket(privateBucket);
      if (error || !data) {
        return `the private bucket "${privateBucket}" does not exist or cannot be read`;
      }
      return data.public ? `the bucket "${privateBucket}" is public` : null;
    },
    async copyToPrivate(path) {
      const { error } = await client.storage
        .from(publicBucket)
        .copy(path, path, { destinationBucket: privateBucket });
      const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
      if (error && statusCode !== '409' && !/already exists/i.test(error.message)) {
        throw fail(`copy of ${path}`, error);
      }
    },
    async deletePrivate(path) {
      const { error } = await client.storage.from(privateBucket).remove([path]);
      if (error) {
        throw fail(`private delete of ${path}`, error);
      }
    },
    async deletePublic(paths) {
      const { error } = await client.storage.from(publicBucket).remove([...paths]);
      if (error) {
        throw fail(`public delete of ${paths.length} path(s)`, error);
      }
    },
  };
  return { storage, publicStorage };
}

interface StoredDocuments {
  _id: mongo.ObjectId;
  legalDocuments?: Record<string, unknown> & {
    additionalDocuments?: Array<{ url?: unknown }>;
  };
}

interface Tally {
  moved: number;
  failed: number;
  changed: number;
  notOurs: number;
}

/** Every value a store's documents hold, with how to compare-and-set it. */
function storedValues(
  doc: StoredDocuments,
): Array<{ value: unknown; filter: object; set: object; arrayFilters?: object[] }> {
  const docs = doc.legalDocuments ?? {};
  const values: Array<{ value: unknown; filter: object; set: object; arrayFilters?: object[] }> =
    FIELDS.map(field => ({
      value: docs[field],
      filter: { [`legalDocuments.${field}`]: docs[field] },
      set: { [`legalDocuments.${field}`]: null },
    }));
  for (const entry of docs.additionalDocuments ?? []) {
    values.push({
      value: entry.url,
      filter: { 'legalDocuments.additionalDocuments.url': entry.url },
      set: { 'legalDocuments.additionalDocuments.$[doc].url': null },
      arrayFilters: [{ 'doc.url': entry.url }],
    });
  }
  return values;
}

/**
 * Strings starting with `prefix`, as a range on the index order rather than a
 * regex: `[prefix, prefix with its last character raised by one)`, which is
 * exactly the strings that start with it (binary comparison, the default
 * collation).
 */
function startsWith(prefix: string): { $gte: string; $lt: string } {
  const last = prefix.charCodeAt(prefix.length - 1);
  return { $gte: prefix, $lt: `${prefix.slice(0, -1)}${String.fromCharCode(last + 1)}` };
}

/** A filter matching every establishment whose documents hold `condition`. */
function anyDocument(condition: object): { $or: object[] } {
  return {
    $or: [
      ...FIELDS.map(field => ({ [`legalDocuments.${field}`]: condition })),
      { 'legalDocuments.additionalDocuments.url': condition },
    ],
  };
}

/** Which of `values` any establishment (deleted ones too) still stores as a document. */
async function storedAnywhere(
  establishments: mongo.Collection<StoredDocuments>,
  values: readonly string[],
): Promise<Set<string>> {
  const wanted = new Set(values);
  const found = new Set<string>();
  if (wanted.size === 0) {
    return found;
  }
  const cursor = establishments
    .find(anyDocument({ $in: [...wanted] }))
    .project<StoredDocuments>({ legalDocuments: 1 });
  for await (const doc of cursor) {
    for (const { value } of storedValues(doc)) {
      if (typeof value === 'string' && wanted.has(value)) {
        found.add(value);
      }
    }
  }
  return found;
}

/** The same `$set`, with the new value. */
function setTo(set: object, value: string): Record<string, string> {
  const key = Object.keys(set)[0] ?? '';
  return { [key]: value };
}

/**
 * Legal documents uploaded before they were private sit in the PUBLIC bucket
 * and the establishment stores their public URL. Each one of our own
 * (`establishments/<id>/documents/` of that establishment) is copied to the
 * private bucket at the same path, the stored URL is replaced by the path
 * (compare-and-set on the URL read: a document replaced meanwhile keeps the
 * new one, and the copy is removed), then the public copy is deleted. Every
 * deploy also deletes the public copy of every stored private path, so a
 * delete that failed once is done by the next deploy. A URL on another host,
 * or of another establishment's folder, is left as it is and counted.
 *
 * Converts nothing, and says why, while SUPABASE_PRIVATE_BUCKET is not set or
 * that bucket is missing or public. A storage failure is counted and logged,
 * never thrown: the document stays where it was and the next deploy tries
 * again.
 */
export function establishmentDocumentsPrivateStep(setup: () => DocumentStorageSetup): ReleaseStep {
  return {
    name: 'establishment-documents-private',
    description:
      'Move legal documents still in the public bucket to SUPABASE_PRIVATE_BUCKET and store their path',
    async run({ db, log, dryRun }) {
      const establishments = db.collection<StoredDocuments>(COLLECTION);
      const found = setup();
      if ('reason' in found) {
        log(`${COLLECTION}: legal documents not moved to a private bucket: ${found.reason}`);
        return;
      }
      const { storage, publicStorage } = found;
      const prefix = publicStorageUrlPrefix(publicStorage) ?? '';
      const holdsPublic = anyDocument(startsWith(prefix));
      if (dryRun) {
        const count = await establishments.countDocuments(holdsPublic);
        log(`${COLLECTION}: ${count} establishment(s) hold legal documents in the public bucket`);
        return;
      }
      const why = await storage.unavailable();
      if (why !== null) {
        log(`${COLLECTION}: legal documents not moved to a private bucket: ${why}`);
        return;
      }

      const tally: Tally = { moved: 0, failed: 0, changed: 0, notOurs: 0 };
      const cursor = establishments
        .find(holdsPublic)
        .project<StoredDocuments>({ legalDocuments: 1 })
        .batchSize(BATCH_SIZE);
      for await (const doc of cursor) {
        await moveOne(establishments, storage, publicStorage, prefix, doc, tally);
      }
      log(
        `${COLLECTION}: ${tally.moved} legal document(s) moved to the private bucket, ${tally.failed} failed (next deploy), ${tally.changed} replaced meanwhile, ${tally.notOurs} public link(s) not of the establishment's own folder left as they are`,
      );

      const removed = await deletePublicCopies(establishments, storage, prefix, log);
      log(`${COLLECTION}: public copies checked for ${removed} private document path(s)`);
    },
  };
}

async function moveOne(
  establishments: mongo.Collection<StoredDocuments>,
  storage: DocumentStorage,
  publicStorage: PublicStorage,
  prefix: string,
  doc: StoredDocuments,
  tally: Tally,
): Promise<void> {
  const id = doc._id.toHexString();
  for (const { value, filter, set, arrayFilters } of storedValues(doc)) {
    if (typeof value !== 'string' || !value.startsWith(prefix)) {
      continue;
    }
    const path = ownPublicObjectPath(value, publicStorage);
    if (!isEstablishmentDocumentPath(id, path)) {
      tally.notOurs += 1;
      continue;
    }
    try {
      await storage.copyToPrivate(path);
    } catch {
      tally.failed += 1;
      continue;
    }
    let written: { modifiedCount: number };
    try {
      written = await establishments.updateOne(
        { _id: doc._id, ...filter },
        { $set: setTo(set, path) },
        arrayFilters ? { arrayFilters } : {},
      );
    } catch {
      // The copy stays: the next deploy finds it there and writes again.
      tally.failed += 1;
      continue;
    }
    if (written.modifiedCount === 1) {
      tally.moved += 1;
      continue;
    }
    // Replaced, removed, or its establishment deleted since it was read: the
    // copy goes unless an establishment stores its path (another run of this
    // step won the write), and the public object goes once no establishment,
    // this one or another, links it.
    tally.changed += 1;
    try {
      const held = await storedAnywhere(establishments, [path, value]);
      if (!held.has(path)) {
        await storage.deletePrivate(path);
      }
      if (!held.has(value)) {
        await storage.deletePublic([path]);
      }
    } catch {
      tally.failed += 1;
    }
  }
}

/**
 * Deletes the public copy of every stored private document path, in batches,
 * except one whose public URL an establishment still stores (one written by
 * hand on another establishment is never moved). A path with no public copy
 * (most of them) costs nothing. Returns how many paths were checked; a failed
 * batch is logged and left to the next deploy.
 */
async function deletePublicCopies(
  establishments: mongo.Collection<StoredDocuments>,
  storage: DocumentStorage,
  publicPrefix: string,
  log: (message: string) => void,
): Promise<number> {
  const cursor = establishments
    .find(anyDocument(startsWith('establishments/')))
    .project<StoredDocuments>({ legalDocuments: 1 })
    .batchSize(BATCH_SIZE);
  let batch: string[] = [];
  let checked = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) {
      return;
    }
    try {
      // A document path is plain characters, so its public URL is the prefix and the path.
      const linked = await storedAnywhere(
        establishments,
        batch.map(path => `${publicPrefix}${path}`),
      );
      const unlinked = batch.filter(path => !linked.has(`${publicPrefix}${path}`));
      if (unlinked.length > 0) {
        await storage.deletePublic(unlinked);
      }
      checked += batch.length;
    } catch (error) {
      log(
        `${COLLECTION}: public copies of ${batch.length} document(s) not deleted, next deploy: ${(error as Error).message}`,
      );
    }
    batch = [];
  };
  for await (const doc of cursor) {
    const id = doc._id.toHexString();
    for (const { value } of storedValues(doc)) {
      if (isEstablishmentDocumentPath(id, value)) {
        batch.push(value);
      }
      if (batch.length >= BATCH_SIZE) {
        await flush();
      }
    }
  }
  await flush();
  return checked;
}

export const establishmentDocumentsPrivate = establishmentDocumentsPrivateStep(() =>
  documentStorageFromEnv(),
);
