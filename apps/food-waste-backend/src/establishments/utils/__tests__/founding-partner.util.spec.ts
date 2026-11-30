import { foundingPartnerDateFor, isFoundingPartnerApproval } from '../founding-partner.util';

describe('Founding Partner cutoff (approved on or before 2026-12-31, Tunis)', () => {
  it.each([
    ['the last instant of 31 December in Tunis', '2026-12-31T23:59:59.999+01:00', true],
    [
      'midnight starting 1 January in Tunis (still 31 December in UTC)',
      '2026-12-31T23:00:00Z',
      false,
    ],
    ['1 January', '2027-01-01T08:00:00+01:00', false],
    ['an approval in November', '2026-11-23T10:00:00+01:00', true],
  ])('%s', (_label, at, expected) => {
    expect(isFoundingPartnerApproval(new Date(at))).toBe(expected);
  });

  it('an unparseable date never qualifies', () => {
    expect(isFoundingPartnerApproval(new Date('nope'))).toBe(false);
  });
});

describe('foundingPartnerDateFor (the stored value)', () => {
  const created = new Date('2026-10-01T09:00:00+01:00');
  const verified = new Date('2026-10-03T09:00:00+01:00');

  it('is the approval date when the store has one', () => {
    expect(foundingPartnerDateFor({ verifiedAt: verified, createdAt: created })).toEqual(verified);
  });

  it('is the creation date when the store was never verified', () => {
    expect(foundingPartnerDateFor({ createdAt: created })).toEqual(created);
  });

  it('is null when that date is after the cutoff', () => {
    expect(
      foundingPartnerDateFor({
        verifiedAt: new Date('2027-01-02T00:00:00+01:00'),
        createdAt: created,
      }),
    ).toBeNull();
  });

  it('is null when the store has no date at all', () => {
    expect(foundingPartnerDateFor({})).toBeNull();
  });
});
