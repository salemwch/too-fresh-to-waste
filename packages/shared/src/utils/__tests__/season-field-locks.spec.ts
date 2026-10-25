import { CycleStatus } from '../../enums/voting.enum';
import { seasonFieldsLockedIn } from '../season-field-locks';

const WHILE_ACTIVE = ['prizes', 'minimumBags', 'seasonBagTarget', 'cycleStartDate'];
const AFTER_ACTIVE = [...WHILE_ACTIVE, 'cycleEndDate', 'recipientCount'];

describe('seasonFieldsLockedIn', () => {
  it.each([
    [CycleStatus.DRAFT, []],
    [CycleStatus.ACTIVE, WHILE_ACTIVE],
    [CycleStatus.BALLOT_OPEN, AFTER_ACTIVE],
    [CycleStatus.TALLYING, AFTER_ACTIVE],
    [CycleStatus.COMPLETED, AFTER_ACTIVE],
    [CycleStatus.EXPIRED, AFTER_ACTIVE],
    [CycleStatus.ARCHIVED, AFTER_ACTIVE],
  ])('%s locks exactly its fields', (status, expected) => {
    expect([...seasonFieldsLockedIn(status)].sort()).toEqual([...expected].sort());
  });

  it('covers every status, so a status added later is decided here', () => {
    const decided = Object.values(CycleStatus).map(status => seasonFieldsLockedIn(status));
    expect(decided).toHaveLength(7);
  });

  it('a season not created yet locks nothing', () => {
    expect(seasonFieldsLockedIn(null)).toEqual([]);
    expect(seasonFieldsLockedIn(undefined)).toEqual([]);
  });

  it('never locks the name or the discount percent (a claim locks that)', () => {
    for (const status of Object.values(CycleStatus)) {
      expect(seasonFieldsLockedIn(status)).not.toContain('name');
      expect(seasonFieldsLockedIn(status)).not.toContain('discountPercent');
    }
  });

  it('returns the same frozen list each time, so callers can cache by identity', () => {
    expect(seasonFieldsLockedIn(CycleStatus.ACTIVE)).toBe(seasonFieldsLockedIn(CycleStatus.ACTIVE));
    expect(Object.isFrozen(seasonFieldsLockedIn(CycleStatus.ACTIVE))).toBe(true);
  });
});

describe('seasonFieldsLockedIn with a status it does not know', () => {
  it('locks the most, never nothing', () => {
    expect([...seasonFieldsLockedIn('PAUSED')].sort()).toEqual([...AFTER_ACTIVE].sort());
  });
});
