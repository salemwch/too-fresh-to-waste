import { IMPACT_METHODOLOGY } from '@foodwaste/shared';
import { PDFPage } from 'pdf-lib';

import { PdfReportService } from '../services/pdf-report.service';

/**
 * The method lines printed on the ESG carbon balance report state the factors
 * the figures use (`IMPACT_METHODOLOGY`) and say only what the calculation
 * does: a weight the shop wrote, else an estimate by category and offer type;
 * five food groups with their own CO2 factor. No database: the text alone.
 */
const carbon = {
  bagsSaved: 3,
  carbonKgAvoided: 7.5,
  carKmEquivalent: 40,
  energyKwhSaved: 2,
  foodWeightKg: 3,
  packagingKgSaved: 0.3,
  treesEquivalent: 0.4,
  waterLitersAvoided: 570,
};
const social = { estimatedValueTnd: 12, mealsDistributed: 6, peopleServedEstimate: 6 };
const tier = { allTiers: [], currentBadge: 'seed', currentLabel: 'Graine' };

describe('Carbon balance report - method lines', () => {
  let text: string;
  let lowestMethodY = Infinity;

  beforeAll(async () => {
    const drawn: string[] = [];
    const spy = jest.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (
      t: string,
      options?: { y?: number },
    ) {
      drawn.push(t);
      if (t.includes('ni auditées') && options?.y !== undefined) {
        lowestMethodY = options.y;
      }
    });
    await new PdfReportService().generateCarbonBalanceReport({
      merchantName: 'Chez Ali',
      tier,
      goal: {},
      carbon,
      social,
      generatedAt: new Date('2026-11-23T10:00:00Z'),
    } as never);
    spy.mockRestore();
    text = drawn.join('\n');
  });

  it('prints the factors the figures use, with their sources', () => {
    const decimal = (n: number): string => String(n).replace('.', ',');
    expect(text).toContain(`${decimal(IMPACT_METHODOLOGY.co2KgPerKg)} kg CO2e`);
    expect(text).toContain(
      `${IMPACT_METHODOLOGY.waterLitresPerKg} L d'eau bleue par kg (FAO 2013)`,
    );
    expect(text).toContain(`${IMPACT_METHODOLOGY.gramsPerMeal} g par repas (WRAP)`);
  });

  it('says how a weight is found: the shop’s, else an estimate by category and offer type', () => {
    expect(text).toContain('Poids indiqué par le commerce, sinon estimé selon la catégorie');
    expect(text).toContain("type d'offre");
    // Not "1 kg per bag": only a surprise bag of unknown category comes to 1 kg.
    expect(text).not.toContain('par panier sans poids indiqué');
  });

  it('names the five food groups that have their own CO2 factor, and no others', () => {
    expect(text).toContain(
      'Viande, poisson, produits laitiers, légumes et fruits ont leur propre facteur CO2',
    );
    expect(text).not.toContain('catégories d');
  });

  it('says the figures are estimates, neither audited nor certified', () => {
    expect(text).toContain('ni auditées ni certifiées');
  });

  it('keeps the last method line above the footer band (30 pt)', () => {
    expect(lowestMethodY).toBeGreaterThan(30 + 8);
  });

  it('prints the site address in one piece', () => {
    expect(text).toContain('www.toofreshtowaste.com');
  });
});
