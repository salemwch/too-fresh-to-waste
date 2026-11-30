/**
 * Every per-bag impact figure the site writes in its copy is the one the
 * backend computes with (`IMPACT_PER_BAG`, packages/shared, owner 2026-11-23).
 *
 * The figures were hand-copied into the messages as 5.25 kg CO₂e and 2,250 L
 * from unsourced "ADEME" factors, and the merchant ESG page called its own
 * estimates "certified" and "formatted for an ISO 14001 audit". A figure in a
 * JSON file has no compiler: change the methodology and this fails until the
 * copy says the same thing in en, fr and ar.
 *
 * Source-text assertions on purpose: the defect is the text.
 */

import { IMPACT_METHODOLOGY, IMPACT_PER_BAG } from '@foodwaste/shared';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

const at = (messages: unknown, path: string): string => {
  const value = path
    .split('.')
    .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], messages);
  if (typeof value !== 'string') {
    throw new Error(`${path} is not a message`);
  }
  return value;
};

/** "2.5" or the French "2,5"; a figure never reads as part of a longer number. */
const figure = (value: number): RegExp =>
  new RegExp(`(^|[^\\d.,])${String(value).replace('.', '[.,]')}($|[^\\d.,])`);

const CO2 = figure(IMPACT_PER_BAG.co2Kg);
const WATER = figure(IMPACT_PER_BAG.waterLitres);

describe.each(LOCALES)('per-bag impact copy states the methodology - %s', (_l, messages) => {
  it.each([
    ['the home planet chip', 'section3.benefits.planet.chip', [CO2, WATER]],
    ['the consumer page CO₂', 'consumer.planet.co2Value', [CO2]],
    ['the consumer page water', 'consumer.planet.waterValue', [WATER]],
    ['the /companies hero stat', 'companies.hero.stats.0.value', [CO2]],
    ['the /esg metric', 'esg.contribution.items.0.metric', [CO2]],
    ['the revenue calculator footnote', 'revenueCalculator.footnote', [CO2, WATER]],
  ] as const)('%s', (_what, path, figures) => {
    const text = at(messages, path);
    for (const expected of figures) {
      expect(text).toMatch(expected);
    }
  });

  it('names its source wherever the bag figure is explained', () => {
    for (const path of [
      'companies.hero.stats.0.source',
      'esg.contribution.items.0.metricLabel',
      'revenueCalculator.footnote',
      'dashboard.merchantEsg.methodology',
    ]) {
      expect(at(messages, path)).toMatch(/FAO/);
    }
  });

  it('states the weight and meal rules the figures use, and no others', () => {
    const method = at(messages, 'dashboard.merchantEsg.methodology');
    expect(method).toMatch(figure(IMPACT_METHODOLOGY.kgPerBag));
    expect(method).toMatch(figure(IMPACT_METHODOLOGY.gramsPerMeal));
    expect(method).toMatch(figure(IMPACT_METHODOLOGY.waterLitresPerKg));
    // Only an unknown-category surprise bag comes to 1 kg. The old wording
    // claimed it more widely.
    expect(method).not.toMatch(
      /(when the shop states no weight|quand le commerce n'indique pas de poids|إذا لم يذكر المتجر الوزن)/,
    );
    expect(method).not.toMatch(
      /(Known food categories|catégories d'aliments connues|لفئات الطعام المعروفة)/,
    );
  });

  // One CO₂ factor for every food (method 3, owner 2026-11-24): no copy may
  // promise a factor per food group, which the backend no longer has.
  it.each(['dashboard.merchantEsg.methodology', 'storePage.planet.method'])(
    '%s says one CO₂ factor for every food, and none per food group',
    path => {
      const text = at(messages, path);
      expect(text).toMatch(
        /(same CO₂ factor counts for every food|même facteur CO₂ vaut pour tous les aliments|معامل (CO₂ )?واحد (لثاني أكسيد الكربون )?لكل أنواع الطعام)/,
      );
      expect(text).toMatch(/(Estimates|Estimations|تقديرات)/);
      expect(text).not.toMatch(/(own CO₂ factor|propre facteur|خاص ب)/);
    },
  );

  it('promises no per-food-group CO₂ factor anywhere', () => {
    const all = JSON.stringify(messages);
    expect(all).not.toMatch(/(own CO₂ factor|leur propre facteur CO₂|معامل CO₂ خاص)/);
  });

  it('never tells the reader the CO₂ is not an estimate', () => {
    const all = JSON.stringify(messages);
    expect(all).not.toMatch(/(not estimates|pas des estimations|لا تقديرات)/);
  });

  it('carries none of the old figures or the unsourced method anywhere', () => {
    const all = JSON.stringify(messages);
    expect(all).not.toMatch(/ADEME/);
    expect(all).not.toMatch(/5[.,]25 ?(kg|KG|كغ)/);
    expect(all).not.toMatch(/2[,.\s ]?250 ?(L|لتر)/);
  });

  it('does not call the merchant report certified or audit-formatted', () => {
    const merchantReport = JSON.stringify([
      at(messages, 'dashboard.reportingBar.description'),
      at(messages, 'dashboard.campaign.nextTierReward'),
      at(messages, 'subscription.proFeature4'),
      (messages as { dashboard: { merchantEsg: unknown } }).dashboard.merchantEsg,
    ]);
    expect(merchantReport).not.toMatch(/ISO 14001/);
    // The methodology says the figures are NOT certified; nothing claims they are.
    expect(merchantReport).not.toMatch(/(Data certified|Données certifiées|البيانات مُعتمدة)/);
    expect(merchantReport).not.toMatch(/(a certified|certifié et|سنوي معتمد)/);
  });
});
