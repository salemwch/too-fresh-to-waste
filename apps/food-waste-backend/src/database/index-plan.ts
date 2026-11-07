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

export type IndexKey = Record<string, number | string>;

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

/** Options that change what an index does. Anything else is cosmetic. */
export interface SignificantOptions {
  unique: boolean;
  sparse: boolean;
  expireAfterSeconds: number | undefined;
  partialFilterExpression: string | undefined;
}

/** Canonical string for a key pattern. Field order is significant and preserved. */
export function canonicalKey(key: IndexKey): string {
  return Object.entries(key)
    .map(([field, value]) => `${field}:${value}`)
    .join(',');
}

export function significantOptions(source: Record<string, unknown>): SignificantOptions {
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

function optionParts(o: SignificantOptions): string[] {
  return [
    o.unique ? 'unique' : '',
    o.sparse ? 'sparse' : '',
    o.expireAfterSeconds !== undefined ? `ttl=${o.expireAfterSeconds}s` : '',
    o.partialFilterExpression !== undefined ? `partial=${o.partialFilterExpression}` : '',
  ].filter(Boolean);
}

/** The options alone, as the audit prints them: `unique sparse ...`, or `none`. */
export function describeOptions(o: SignificantOptions): string {
  const parts = optionParts(o);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function describe(key: IndexKey, o: SignificantOptions): string {
  const parts = optionParts(o);
  return `{${canonicalKey(key)}}${parts.length > 0 ? ` [${parts.join(' ')}]` : ''}`;
}

export function optionsDiffer(a: SignificantOptions, b: SignificantOptions): boolean {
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

/** The name MongoDB gives an index created without one: `field_value` pairs joined by `_`. */
function defaultIndexName(key: IndexKey): string {
  return Object.entries(key)
    .map(([field, value]) => `${field}_${value}`)
    .join('_');
}

/** A declared index's explicit name, or the one MongoDB gives it by default. */
function declaredName(key: IndexKey, options: Record<string, unknown> | undefined): string {
  const explicit = options?.['name'];
  return typeof explicit === 'string' ? explicit : defaultIndexName(key);
}

/**
 * The live index each declared one is, in declaration order (undefined when
 * the database has none). First the live index of the same key that carries
 * the declared name, then, for the declarations left, the first live index of
 * the same key; each live index is paired once. Pairing by key alone swapped
 * two declarations of one key (reviews: the sparse `orderId_1` and the unique
 * `one_live_review_per_order`) whenever the database listed them in the other
 * order, and reported both as mismatched.
 */
export function pairWithLive<T extends { name: string; key: IndexKey }>(
  declared: readonly DeclaredIndex[],
  live: readonly T[],
): (T | undefined)[] {
  const remaining = [...live];
  const take = (matches: (index: T) => boolean): T | undefined => {
    const position = remaining.findIndex(matches);
    return position === -1 ? undefined : remaining.splice(position, 1)[0];
  };
  const sameKey =
    (key: IndexKey) =>
    (index: T): boolean =>
      isText(key) ? isText(index.key) : canonicalKey(index.key) === canonicalKey(key);
  const byName = declared.map(([key, options]) =>
    take(index => index.name === declaredName(key, options) && sameKey(key)(index)),
  );
  return declared.map(([key], i) => byName[i] ?? take(sameKey(key)));
}

/**
 * The index a schema declares under `name` (its explicit name, or the one
 * MongoDB gives it by default), as createIndex takes it; undefined when the
 * schema declares no such index.
 */
export function declaredIndexNamed(
  declared: readonly DeclaredIndex[],
  name: string,
): { key: IndexKey; options: Record<string, unknown> } | undefined {
  const found = declared.find(([key, options]) => declaredName(key, options) === name);
  return found ? { key: found[0], options: createOptions(found[1]) } : undefined;
}

/** Whether a live index has the options a declared one asks for, by the rules above. */
export function hasDeclaredOptions(
  declaredOptions: Record<string, unknown>,
  live: Record<string, unknown>,
): boolean {
  return !optionsDiffer(significantOptions(declaredOptions), significantOptions(live));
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
  const pairs = pairWithLive(
    declared,
    live.filter(index => index.name !== '_id_'),
  );

  for (const [i, [key, rawOptions]] of declared.entries()) {
    const wanted = significantOptions(rawOptions ?? {});
    const found = pairs[i];

    if (found === undefined) {
      const planned = {
        key,
        options: createOptions(rawOptions),
        description: describe(key, wanted),
      };
      (documents > maxDocsToBuild ? plan.blocked : plan.create).push(planned);
      continue;
    }

    const has = significantOptions(found as Record<string, unknown>);
    if (optionsDiffer(wanted, has)) {
      plan.mismatched.push(
        `${found.name}: schema ${describe(key, wanted)}, database ${describe(key, has)}`,
      );
    }
  }

  return plan;
}
