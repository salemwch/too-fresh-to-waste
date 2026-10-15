/**
 * planIndexes: for one collection, which declared indexes the release step
 * builds now, which it refuses to build automatically (too large), and which
 * exist with options the schema no longer matches.
 */
import { planIndexes, type DeclaredIndex, type LiveIndex } from '../index-plan';

const ID: LiveIndex = { name: '_id_', key: { _id: 1 } };
const LIMIT = 100_000;

describe('planIndexes', () => {
  it('builds a missing index on a small collection, with the schema options', () => {
    const declared: DeclaredIndex[] = [
      [
        { customerId: 1, idempotencyKey: 1 },
        { unique: true, name: 'uniq_key', _autoIndex: true },
      ],
    ];

    const plan = planIndexes(declared, [ID], 10, LIMIT);

    expect(plan.create).toHaveLength(1);
    expect(plan.create[0]?.options).toEqual({ unique: true, name: 'uniq_key' });
    expect(plan.blocked).toEqual([]);
  });

  it('builds on a collection that does not exist yet (no documents)', () => {
    expect(planIndexes([[{ a: 1 }, undefined]], [], 0, LIMIT).create).toHaveLength(1);
  });

  it('builds at exactly the limit and blocks one document past it', () => {
    const declared: DeclaredIndex[] = [[{ a: 1 }, {}]];

    expect(planIndexes(declared, [ID], LIMIT, LIMIT).create).toHaveLength(1);
    expect(planIndexes(declared, [ID], LIMIT + 1, LIMIT).blocked).toHaveLength(1);
    expect(planIndexes(declared, [ID], LIMIT + 1, LIMIT).create).toEqual([]);
  });

  it('leaves an index that is already there alone', () => {
    const live: LiveIndex[] = [ID, { name: 'a_1_b_-1', key: { a: 1, b: -1 } }];

    const plan = planIndexes([[{ a: 1, b: -1 }, {}]], live, 10, LIMIT);

    expect(plan).toEqual({ create: [], blocked: [], mismatched: [] });
  });

  it('treats field order as part of the key: {b, a} is not {a, b}', () => {
    const live: LiveIndex[] = [ID, { name: 'b_1_a_1', key: { b: 1, a: 1 } }];

    expect(planIndexes([[{ a: 1, b: 1 }, {}]], live, 10, LIMIT).create).toHaveLength(1);
  });

  it('matches any text index to a declared text index', () => {
    const live: LiveIndex[] = [ID, { name: 'search', key: { _fts: 'text', _ftsx: 1 } }];

    expect(planIndexes([[{ title: 'text', body: 'text' }, {}]], live, 10, LIMIT).create).toEqual(
      [],
    );
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['unique', { unique: true }, {}],
    ['a TTL window', { expireAfterSeconds: 3600 }, { expireAfterSeconds: 60 }],
    ['a partial filter', { partialFilterExpression: { k: { $type: 'string' } } }, {}],
    ['sparse', { sparse: true }, {}],
  ])('reports, never rebuilds, an index whose %s differs from the schema', (_case, wanted, has) => {
    const live: LiveIndex[] = [ID, { name: 'a_1', key: { a: 1 }, ...has }];

    const plan = planIndexes([[{ a: 1 }, wanted]], live, 10, LIMIT);

    expect(plan.create).toEqual([]);
    expect(plan.mismatched).toHaveLength(1);
    expect(plan.mismatched[0]).toContain('a_1');
  });

  it('matches each live index once, so two declarations of one key do not both pass', () => {
    const live: LiveIndex[] = [ID, { name: 'a_1', key: { a: 1 } }];

    const plan = planIndexes(
      [
        [{ a: 1 }, {}],
        [{ a: 1 }, {}],
      ],
      live,
      10,
      LIMIT,
    );

    expect(plan.create).toHaveLength(1);
  });
});
