/**
 * What merchants write in an offer's title or description, and the kg per
 * bag it names (`null`: no weight, a count or no unit). Held by
 * `WEIGHT_ESTIMATION_RULES.parseWeightFromText` (`weight-in-text.spec.ts`) and
 * by `itemImpactOf`, which reads a weight through it (`item-impact.util.spec.ts`).
 */
export const WEIGHT_IN_TEXT_CASES: readonly (readonly [string, string, number | null])[] = [
  ['a count before a word starting with "g"', 'Panier de 12 galettes', null],
  ['a count before "gaufres"', 'Lot de 10 gaufres', null],
  ['a count before an accented word', '3 gâteaux au chocolat', null],
  ['a count before "grosses"', '4 grosses brioches', null],
  ['a count before "kilométrique"', 'Livraison 5 kilométrique', null],
  ['a figure with no unit', 'Panier pour 2 personnes', null],
  ['an Arabic title with no figure', 'سلة خضر طازجة', null],
  ['a count before an Arabic word starting with "غ"', 'وجبة لـ 2 غداء', null],
  ['an Arabic title in كغ', 'سلة خضر 2 كغ', 2],
  ['Arabic-Indic digits', 'سلة خضر ٢ كغ', 2],
  ['extended Arabic-Indic digits', 'سلة ۳ كغ', 3],
  ['the Persian spelling کیلو (not used in Tunisia) is not read', 'سلة 3 کیلو', null],
  ['the Arabic decimal mark in كلغ', 'خبز ١٫٥ كلغ', 1.5],
  ['كيلو', 'تفاح 3 كيلو', 3],
  ['كيلوغرام', 'بطاطا 2 كيلوغرام', 2],
  ['grams in غ', 'حلويات 500 غ', 0.5],
  ['غرام', 'جبن 250 غرام', 0.25],
  ['جرام', 'زيتون 300 جرام', 0.3],
  ['a pack with Arabic digits', 'ياغورت ٤ × ١٢٥ غ', 0.5],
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
  // French typography puts a no-break space between a figure and its unit.
  ['a no-break space before the unit', 'Panier 2\u00a0kg', 2],
  ['a narrow no-break space before the unit', 'Panier 1,5\u202fkg', 1.5],
];
