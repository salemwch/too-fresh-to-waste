/**
 * `offers.offerCount` replaced `n === 1 ? 'offer' : 'offers'` in the
 * favourites and search rows. Arabic picks between six forms and French counts
 * 0 as singular; this proves each count lands on the form written for it and
 * never on the raw key.
 */
import i18n from '@/i18n';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

const CASES: ReadonlyArray<[string, number, string]> = [
  ['en', 1, '1 offer'],
  ['en', 2, '2 offers'],
  ['en', 0, '0 offers'],
  ['fr', 0, '0 offre'],
  ['fr', 1, '1 offre'],
  ['fr', 2, '2 offres'],
  ['ar', 0, 'لا توجد عروض'],
  ['ar', 1, 'عرض واحد'],
  ['ar', 2, 'عرضان'],
  ['ar', 3, '3 عروض'],
  ['ar', 11, '11 عرضًا'],
  ['ar', 100, '100 عرض'],
];

it.each(CASES)('%s, %i -> %s', async (locale, count, expected) => {
  await i18n.changeLanguage(locale);

  expect(i18n.t('offers.offerCount', { count })).toBe(expected);
});
