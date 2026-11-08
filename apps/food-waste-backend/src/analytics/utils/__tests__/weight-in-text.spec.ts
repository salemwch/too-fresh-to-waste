import { WEIGHT_ESTIMATION_RULES } from '../../constants/sustainability.constants';
import { WEIGHT_IN_TEXT_CASES } from '../../../../test/helpers/weight-in-text-cases';

/**
 * The TypeScript reading of a weight in an offer's text. The aggregation reads
 * the same pattern; both are held to one table (`test/helpers/weight-in-text-cases.ts`).
 */
describe('WEIGHT_ESTIMATION_RULES.parseWeightFromText', () => {
  it.each(WEIGHT_IN_TEXT_CASES)('%s: %j', (_case, text, kg) => {
    const read = WEIGHT_ESTIMATION_RULES.parseWeightFromText(text);

    if (kg === null) {
      expect(read).toBeNull();
    } else {
      expect(read).toBeCloseTo(kg, 6);
    }
  });

  it('an empty text names no weight', () => {
    expect(WEIGHT_ESTIMATION_RULES.parseWeightFromText('')).toBeNull();
  });
});
