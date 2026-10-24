/**
 * Every plural key carries every form its language has.
 *
 * i18next picks the form with Intl.PluralRules. French has three categories
 * (one, many, other: "many" is 1 000 000 and the like), Arabic six. A form the
 * bundle lacks is looked up in the fallback language instead, so a French
 * reader with a million points read English, and an Arabic count fell back to
 * a form written for another number.
 *
 * The categories come from the runtime's CLDR data, not a list written here,
 * so a language added to SUPPORTED is checked against its real rules.
 */
import ar from '../locales/ar.json';
import en from '../locales/en.json';
import fr from '../locales/fr.json';

const SUPPORTED = { en, fr, ar } as const;
const SUFFIX = /_(?:zero|one|two|few|many|other)$/u;

function leafPaths(node: unknown, path = '', out: string[] = []): string[] {
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      leafPaths(value, path === '' ? key : `${path}.${key}`, out);
    }
  } else {
    out.push(path);
  }
  return out;
}

/** Each plural key (without its suffix) and the forms the bundle has for it. */
function pluralForms(bundle: unknown): Map<string, Set<string>> {
  const forms = new Map<string, Set<string>>();
  for (const path of leafPaths(bundle)) {
    const match = SUFFIX.exec(path);
    if (match === null) continue;
    const base = path.slice(0, match.index);
    forms.set(base, (forms.get(base) ?? new Set()).add(match[0].slice(1)));
  }
  return forms;
}

it('reads the real rules: French has "many", Arabic six forms', () => {
  expect(new Intl.PluralRules('fr').resolvedOptions().pluralCategories).toContain('many');
  expect(new Intl.PluralRules('ar').resolvedOptions().pluralCategories).toHaveLength(6);
});

it('finds the plural keys, so it cannot pass on an empty read', () => {
  expect(pluralForms(en).size).toBeGreaterThan(20);
});

describe.each(Object.entries(SUPPORTED))('%s', (locale, bundle) => {
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;

  it('has every form of every plural key', () => {
    const missing: string[] = [];
    for (const [base, has] of pluralForms(bundle)) {
      const lacking = categories.filter(category => !has.has(category));
      if (lacking.length > 0) missing.push(`${base}: ${lacking.join(', ')}`);
    }

    expect(missing.sort()).toEqual([]);
  });

  it('has the same plural keys as English', () => {
    expect([...pluralForms(bundle).keys()].sort()).toEqual([...pluralForms(en).keys()].sort());
  });
});
