/**
 * Migration 20261122-03: a vote opened before the release closes at its
 * season end, on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/open-votes-close
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { openVotesCloseAtSeasonEnd } from '../migrations/20261122-03-open-votes-close-at-season-end';

const END = new Date('2027-06-30T23:00:00.000Z');
const OPENED = new Date('2027-05-10T09:00:00.000Z');
const OLD_CLOSE = new Date('2027-05-12T09:00:00.000Z');

describe('Migration 20261122-03 open votes close at the season end (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_open_votes_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const cycles = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('votingcycles');
  };
  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await openVotesCloseAtSeasonEnd.up({ db: connection.db, connection, log: m => logs.push(m) });
  };
  const season = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await cycles().insertOne({
      _id,
      name: 'Season',
      cycleStartDate: new Date('2026-12-31T23:00:00.000Z'),
      cycleEndDate: END,
      ballotOpensAt: OPENED,
      ballotClosesAt: OLD_CLOSE,
      ...fields,
    });
    return _id;
  };
  const closesAt = async (id: Types.ObjectId): Promise<string | undefined> => {
    const doc = await cycles().findOne({ _id: id });
    return (doc?.['ballotClosesAt'] as Date | undefined)?.toISOString();
  };

  it('is registered, so the release step runs it', () => {
    expect(MIGRATIONS).toContain(openVotesCloseAtSeasonEnd);
  });

  it('moves the close of an open vote from 48 h after it opened to the season end', async () => {
    const open = await season({ status: 'BALLOT_OPEN' });

    await run();

    expect(await closesAt(open)).toBe(END.toISOString());
    expect(logs.join('\n')).toMatch(/1 open vote/);
  });

  it.each(['ACTIVE', 'TALLYING', 'COMPLETED', 'EXPIRED', 'ARCHIVED', 'DRAFT'])(
    'leaves a %s season as it is',
    async status => {
      const other = await season({ status });

      await run();

      expect(await closesAt(other)).toBe(OLD_CLOSE.toISOString());
    },
  );

  it('gives a vote opened after its end date an instant already past, for the close to tally', async () => {
    const late = await season({
      status: 'BALLOT_OPEN',
      ballotOpensAt: new Date('2027-07-01T08:00:00.000Z'),
      ballotClosesAt: new Date('2027-07-03T08:00:00.000Z'),
    });

    await run();

    expect(await closesAt(late)).toBe(END.toISOString());
  });

  it('writes nothing on a second run', async () => {
    await season({ status: 'BALLOT_OPEN' });
    await run();
    logs.length = 0;

    await run();

    expect(logs.join('\n')).toMatch(/0 open vote/);
  });
});
