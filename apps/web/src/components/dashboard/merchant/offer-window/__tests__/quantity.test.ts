import { stepQuantity } from '../quantity';

/**
 * The − n + stepper of both offer forms: one step at a time, never past its
 * bounds, and a box that holds no whole number starts again at the lowest.
 */

describe('stepQuantity', () => {
  it.each([
    ['5', 1, '6'],
    ['5', -1, '4'],
    ['2', -1, '1'],
    ['999', 1, '1000'],
  ])('%s %+d is %s', (text, delta, next) => {
    expect(stepQuantity(text, delta, 1, 1000)).toBe(next);
  });

  it('stops at the lowest: 1 minus one is still 1', () => {
    expect(stepQuantity('1', -1, 1, 1000)).toBe('1');
  });

  it('stops at the highest: 1000 plus one is still 1000', () => {
    expect(stepQuantity('1000', 1, 1, 1000)).toBe('1000');
  });

  it('a number typed past a bound comes back inside it with the first step', () => {
    expect(stepQuantity('1500', -1, 1, 1000)).toBe('1000');
    expect(stepQuantity('0', 1, 1, 1000)).toBe('1');
    expect(stepQuantity('150', 1, 1, 100)).toBe('100');
  });

  it.each(['', '  ', 'abc', '2.5'])('a box holding %j starts again at the lowest', text => {
    expect(stepQuantity(text, 1, 1, 1000)).toBe('1');
    expect(stepQuantity(text, -1, 1, 1000)).toBe('1');
  });

  it('reads a number with spaces around it', () => {
    expect(stepQuantity(' 7 ', 1, 1, 1000)).toBe('8');
  });
});
