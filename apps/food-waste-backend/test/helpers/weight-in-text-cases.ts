/**
 * What merchants write in an offer's title or description, and the kg per
 * bag it names (`null`: no weight, a count or no unit). One table for both
 * readers of `WEIGHT_IN_TEXT`: the aggregation
 * (`sustainability-weight-source.integration.spec.ts`) and
 * `WEIGHT_ESTIMATION_RULES.parseWeightFromText` (`weight-in-text.spec.ts`).
 */
export const WEIGHT_IN_TEXT_CASES: readonly (readonly [string, string, number | null])[] = [
  ['a count before a word starting with "g"', 'Panier de 12 galettes', null],
  ['a count before "gaufres"', 'Lot de 10 gaufres', null],
  ['a count before an accented word', '3 gâteaux au chocolat', null],
  ['a count before "grosses"', '4 grosses brioches', null],
  ['a count before "kilométrique"', 'Livraison 5 kilométrique', null],
  ['a figure with no unit', 'Panier pour 2 personnes', null],
  ['an Arabic title with no Latin unit', 'سلة خضر طازجة', null],
  ['a decimal comma', 'Panier de legumes 1,5 kg', 1.5],
  ['a decimal point', 'Panier de legumes 1.5 kg', 1.5],
  ['a pack "6 x 80g"', 'Yaourts nature 6 x 80g', 0.48],
  ['a pack with "×"', 'Compotes 4×100 g', 0.4],
  ['kilos', 'Environ 2 kilos de pommes', 2],
  ['kilo', 'Un kilo? Non: 1 kilo de pain', 1],
  ['kilogrammes', 'Legumes 3 kilogrammes', 3],
  ['grammes', 'Pain de campagne 500 grammes', 0.5],
  ['gr', 'Fromage 250 gr', 0.25],
  ['a unit stuck to the figure', 'Panier 2kg', 2],
  ['a full stop after the unit', 'Viennoiseries, environ 750 g.', 0.75],
  ['a closing bracket after the unit', 'Panier (1 kg)', 1],
  ['upper case', 'PANIER 1.5 KG', 1.5],
];
