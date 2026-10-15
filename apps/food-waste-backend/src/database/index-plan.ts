/**
 * What the release step does about one collection's indexes: compares what
 * its schema declares with what the database has. Pure, so every rule is unit
 * tested; database/migration-runner.ts does the reading and writing.
 *
 * Comparison rules are those of scripts/verify-indexes.ts (the CI audit): a
 * key pattern is compared field by field in order, a text index by being a
 * text index, and options by what changes behaviour (unique, sparse, TTL,
 * partial filter).
 */

type IndexKey = Record<string, number | string>;

/** A declared index as Mongoose returns it from `schema.indexes()`. */
export type DeclaredIndex = [IndexKey, Record<string, unknown> | undefined];

export interface LiveIndex {
  name: string;
  key: IndexKey;
  [option: string]: unknown;
}

interface PlannedIndex {
  key: IndexKey;
  /** Options to pass to createIndex: the schema's, minus Mongoose-internal keys. */
  options: Record<string, unknown>;
  description: string;
}

export interface IndexPlan {
  /** Missing, and the collection is small enough to build it now. */
  create: PlannedIndex[];
  /** Missing, but the collection is too large to build it during a deploy. */
  blocked: PlannedIndex[];
  /** Present with the schema's key but different options; needs a migration. */
  mismatched: string[];
}

interface SignificantOptions {
  unique: boolean;
  sparse: boolean;
  expireAfterSeconds: number | undefined;
  partialFilterExpression: string | undefined;
}

function canonicalKey(key: IndexKey): string {
  return Object.entries(key)
    .map(([field, value]) => `${field}:${value}`)
    .join(',');
}

function significantOptions(source: Record<string, unknown>): SignificantOptions {
  const partial = source['partialFilterExpression'];
  return {
    unique: source['unique'] === true,
    sparse: source['sparse'] === true,
    expireAfterSeconds:
      typeof source['expireAfterSeconds'] === 'number' ? source['expireAfterSeconds'] : undefined,
    partialFilterExpression:
      partial === undefined || partial === null ? undefined : JSON.stringify(partial),
  };
}

function describe(key: IndexKey, o: SignificantOptions): string {
  const parts = [
    o.unique ? 'unique' : '',
    o.sparse ? 'sparse' : '',
    o.expireAfterSeconds !== undefined ? `ttl=${o.expireAfterSeconds}s` : '',
    o.partialFilterExpression !== undefined ? `partial=${o.partialFilterExpression}` : '',
  ].filter(Boolean);
  return `{${canonicalKey(key)}}${parts.length > 0 ? ` [${parts.join(' ')}]` : ''}`;
}

function differ(a: SignificantOptions, b: SignificantOptions): boolean {
  return (
    a.unique !== b.unique ||
    a.sparse !== b.sparse ||
    a.expireAfterSeconds !== b.expireAfterSeconds ||
    a.partialFilterExpression !== b.partialFilterExpression
  );
}

/** MongoDB stores every text index as {_fts, _ftsx}, whatever fields it covers. */
function isText(key: IndexKey): boolean {
  return Object.values(key).includes('text') || '_fts' in key;
}

/** Mongoose keeps its own bookkeeping in index options (e.g. `_autoIndex`). */
function createOptions(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw ?? {}).filter(([k]) => !k.startsWith('_')));
}

/**
 * @param documents estimated documents in the collection (0 when it does not exist yet)
 * @param maxDocsToBuild above this, a missing index is blocked instead of built
 */
export function planIndexes(
  declared: readonly DeclaredIndex[],
  live: readonly LiveIndex[],
  documents: number,
  maxDocsToBuild: number,
): IndexPlan {
  const plan: IndexPlan = { create: [], blocked: [], mismatched: [] };
  const unmatched = live.filter(index => index.name !== '_id_');

  for (const [key, rawOptions] of declared) {
    const wanted = significantOptions(rawOptions ?? {});
    const position = unmatched.findIndex(index =>
      isText(key) ? isText(index.key) : canonicalKey(index.key) === canonicalKey(key),
    );

    if (position === -1) {
      const planned = {
        key,
        options: createOptions(rawOptions),
        description: describe(key, wanted),
      };
      (documents > maxDocsToBuild ? plan.blocked : plan.create).push(planned);
      continue;
    }

    const [found] = unmatched.splice(position, 1);
    const has = significantOptions(found as Record<string, unknown>);
    if (differ(wanted, has)) {
      plan.mismatched.push(
        `${String(found?.name)}: schema ${describe(key, wanted)}, database ${describe(key, has)}`,
      );
    }
  }

  return plan;
}
