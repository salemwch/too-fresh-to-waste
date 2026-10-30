/**
 * A wave's fair order and its size (spec "Waves"): never told first, then
 * the longest since the last favourite-back push, ties to the earliest saver
 * and then the lower id, so two planners order the same list the same way.
 */
import { orderCandidates, type WaveCandidate, waveSize } from '../wave-order';

const at = (iso: string) => new Date(`2026-10-${iso}Z`);
const ids = (list: readonly WaveCandidate[]) => list.map(c => c.userId);
const candidate = (userId: string, addedAt: Date | null): WaveCandidate => ({ userId, addedAt });

describe('orderCandidates', () => {
  const saved = at('01T10:00:00.000');

  it('puts the never told first, then the oldest told, then the most recently told', () => {
    const list = [
      candidate('a'.repeat(24), saved),
      candidate('b'.repeat(24), saved),
      candidate('c'.repeat(24), saved),
      candidate('d'.repeat(24), saved),
    ];
    const told = new Map([
      ['a'.repeat(24), at('29T10:00:00.000')],
      ['c'.repeat(24), at('20T10:00:00.000')],
      ['d'.repeat(24), at('29T09:00:00.000')],
    ]);

    expect(ids(orderCandidates(list, told))).toEqual([
      'b'.repeat(24),
      'c'.repeat(24),
      'd'.repeat(24),
      'a'.repeat(24),
    ]);
  });

  it('among the never told, the earliest saver goes first', () => {
    const list = [
      candidate('a'.repeat(24), at('03T10:00:00.000')),
      candidate('b'.repeat(24), at('01T10:00:00.000')),
      candidate('c'.repeat(24), at('02T10:00:00.000')),
    ];

    expect(ids(orderCandidates(list, new Map()))).toEqual([
      'b'.repeat(24),
      'c'.repeat(24),
      'a'.repeat(24),
    ]);
  });

  it('told at the same instant: the earliest saver goes first', () => {
    const when = at('28T10:00:00.000');
    const list = [
      candidate('a'.repeat(24), at('05T10:00:00.000')),
      candidate('b'.repeat(24), at('04T10:00:00.000')),
    ];
    const told = new Map([
      ['a'.repeat(24), when],
      ['b'.repeat(24), new Date(when.getTime())],
    ]);

    expect(ids(orderCandidates(list, told))).toEqual(['b'.repeat(24), 'a'.repeat(24)]);
  });

  it('a tie on everything goes to the lower id, whatever the input order', () => {
    const list = [
      candidate('f'.repeat(24), saved),
      candidate('0'.repeat(24), saved),
      candidate('9'.repeat(24), saved),
    ];

    expect(ids(orderCandidates(list, new Map()))).toEqual([
      '0'.repeat(24),
      '9'.repeat(24),
      'f'.repeat(24),
    ]);
    expect(ids(orderCandidates([...list].reverse(), new Map()))).toEqual([
      '0'.repeat(24),
      '9'.repeat(24),
      'f'.repeat(24),
    ]);
  });

  it('a saver with no saved date goes after those with one', () => {
    const list = [candidate('a'.repeat(24), null), candidate('b'.repeat(24), saved)];

    expect(ids(orderCandidates(list, new Map()))).toEqual(['b'.repeat(24), 'a'.repeat(24)]);
  });

  it('never told beats told, whatever the saved dates', () => {
    const list = [
      candidate('a'.repeat(24), at('01T00:00:00.000')),
      candidate('b'.repeat(24), at('29T00:00:00.000')),
    ];
    const told = new Map([['a'.repeat(24), at('01T00:00:00.000')]]);

    expect(ids(orderCandidates(list, told))).toEqual(['b'.repeat(24), 'a'.repeat(24)]);
  });

  it('leaves its input as it was, and an empty list is empty', () => {
    const list = [candidate('b'.repeat(24), saved), candidate('a'.repeat(24), saved)];

    orderCandidates(list, new Map());

    expect(ids(list)).toEqual(['b'.repeat(24), 'a'.repeat(24)]);
    expect(orderCandidates([], new Map())).toEqual([]);
  });
});

describe('waveSize', () => {
  it.each([
    [0, 1, 0],
    [0, 3, 0],
    [1, 1, 1],
    [1, 3, 3],
    [3, 1, 3],
    [3, 3, 9],
  ])('%i bag(s) at %i people a bag: %i', (bags, peoplePerBag, size) => {
    expect(waveSize(bags, peoplePerBag)).toBe(size);
  });

  it('rounds up a part of a person', () => {
    expect(waveSize(1, 1.5)).toBe(2);
  });

  it.each([
    ['negative bags', -2, 3],
    ['bags that are not a number', Number.NaN, 3],
    ['infinite bags', Number.POSITIVE_INFINITY, 3],
    ['no people a bag', 3, 0],
    ['negative people a bag', 3, -1],
    ['people a bag that are not a number', 3, Number.NaN],
  ])('%s: nobody', (_label, bags, peoplePerBag) => {
    expect(waveSize(bags, peoplePerBag)).toBe(0);
  });
});
