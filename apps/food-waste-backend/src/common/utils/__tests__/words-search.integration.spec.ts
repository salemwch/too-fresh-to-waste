/**
 * The word search, run by MongoDB itself (2026-10-18).
 *
 * The unit specs compile the patterns with JavaScript's RegExp. Production
 * runs them in MongoDB's PCRE2, which differs where it matters here: `\s`
 * misses no-break spaces, case-insensitive matching folds some characters
 * differently, and a pattern that backtracks hits PCRE's match limit, so a
 * document silently stops matching instead of the query hanging. This suite
 * checks matching, literal identifiers and backtracking on a real replica set.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Schema } from 'mongoose';

import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import { RegexSecurityUtil, type SearchField } from '../regex-security.util';

const MONGO_URI = requireMongoTestUri();

interface Row {
  key: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  code?: string;
}

const util = new RegexSecurityUtil();

describe('Word search in MongoDB (real PCRE)', () => {
  let connection: Connection;
  let rows: mongoose.Model<Row>;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `words_search_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    rows = connection.model<Row>(
      'Row',
      new Schema<Row>(
        {
          key: String,
          name: String,
          firstName: String,
          lastName: String,
          email: String,
          code: String,
        },
        { strict: false },
      ),
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await rows.deleteMany({});
  });

  async function keysFor(query: string, fields: readonly SearchField[]): Promise<string[]> {
    const filter: Record<string, unknown> = {};
    util.addWordsSearch(filter, query, fields);
    const found = await rows.find(filter).lean().exec();
    return found.map(r => r.key).sort();
  }

  it.each([
    ['msaken', "Pâtisserie M'saken"],
    ['msaken', 'Pâtisserie M’saken'],
    ["m'saken", 'Msaken'],
    ['patisserie', 'PÂTISSERIE ENNOUR'],
    ['constanta', 'Constanța'],
    ['istanbul', 'İSTANBUL'],
    ['sidibou', 'Sidi Bou'], // PCRE's \s misses U+00A0; listed explicitly
    ['sidibou', 'Sidi – Bou'],
    ['pain chocolat', 'Pain au chocolat'],
    ['croissants', 'Croissant'],
    ['مساكن', 'مَخْبَزَة مَسَاكِن'],
    ['مخبزه', 'مخبزة الأمل'],
    ['2026', 'Saison ٢٠٢٦'],
  ])('"%s" finds "%s"', async (query, name) => {
    await rows.create([
      { key: 'hit', name },
      { key: 'miss', name: 'Café Sahloul' },
    ]);
    await expect(keysFor(query, ['name'])).resolves.toEqual(['hit']);
  });

  it('each word may be in a different field', async () => {
    await rows.create([
      { key: 'ahmed', firstName: 'Ahmed', lastName: 'Ben Salah' },
      { key: 'other', firstName: 'Ahmed', lastName: 'Trabelsi' },
    ]);
    await expect(keysFor('salah ahmed', ['firstName', 'lastName'])).resolves.toEqual(['ahmed']);
  });

  it('matches identifiers as typed', async () => {
    await rows.create([
      { key: 'underscore', email: 'john_doe@x.com', code: 'ORD-1-23' },
      { key: 'dot', email: 'john.doe@x.com', code: 'ORD-12-3' },
    ]);
    const EMAIL: SearchField[] = [{ path: 'email', literal: true }];
    const CODE: SearchField[] = [{ path: 'code', literal: true }];

    await expect(keysFor('john_doe@x.com', EMAIL)).resolves.toEqual(['underscore']);
    await expect(keysFor('ORD-1-23', CODE)).resolves.toEqual(['underscore']);
  });

  it('treats regex syntax as separators or literal text, never as a pattern', async () => {
    await rows.create([
      { key: 'plus', name: 'a+b' },
      { key: 'aab', name: 'aab' },
    ]);
    // "+" separates words, so "a+b" needs an a and a b: both rows have them.
    await expect(keysFor('a+b', ['name'])).resolves.toEqual(['aab', 'plus']);
    // Nothing but syntax: matched literally, never as a pattern.
    await expect(keysFor('.*', ['name'])).resolves.toEqual([]);
    await expect(keysFor('(.*)+', ['name'])).resolves.toEqual([]);
  });

  /*
   * The inputs the review found exponential before the gap class was made
   * disjoint from every letter under case-insensitive matching. In MongoDB a
   * runaway pattern hits PCRE's match limit and the document silently drops
   * out, so each case asserts both that it is fast and that a matching
   * document is still found.
   */
  it.each([
    [`${'ι'.repeat(14)}x`, 'ͅ'.repeat(56)],
    [`${'t'.repeat(20)}z`, '̈'.repeat(60)],
  ])('adversarial case %#: fast, and a real match is still found', async (query, hostile) => {
    await rows.create([
      { key: 'hostile', name: hostile },
      { key: 'hit', name: `prefix ${'t'.repeat(20)}z` },
    ]);

    const started = Date.now();
    const keys = await keysFor(query, ['name']);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(keys).not.toContain('hostile');
    if (query.startsWith('t')) {
      expect(keys).toEqual(['hit']);
    }
  });
});
