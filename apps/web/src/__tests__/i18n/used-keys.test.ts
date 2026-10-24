/**
 * @jest-environment node
 */

/**
 * Every translation key the code reads exists in en, fr and ar.
 *
 * ## Why this suite exists
 *
 * `registration-chains.test.ts` proves the locales agree with each other and
 * that nav entries, links and route-group namespaces resolve. Nothing proved
 * that a `t('key')` in a component resolves at all. The merchant loyalty page
 * shipped 21 keys that exist in no locale (17 literal, and 4 tier names built
 * from a template), so every label on it rendered as a
 * raw `dashboard.loyalty.stats.nextTier` path, and `tsc`, the build and the
 * locale-parity check all stayed green: three locales that agree on a missing
 * key agree perfectly.
 *
 * The keys are found by the TypeScript compiler, not by a regex
 * (src/test-support/translation-keys.ts): each `t` is followed to the
 * `useTranslations` / `getTranslations` call that made it, per scope, and into
 * same-file helpers it is passed to. A key built at runtime is checked when
 * every value it can take is known from the code (`as 'gold' | 'silver'`, a
 * conditional between literals), and counted as dynamic otherwise.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import {
  formatMissing,
  lookup,
  missingKeys,
  resolves,
  scanFiles,
  scanSources,
  sourceFilesUnder,
  type KeyScan,
} from '@/test-support/translation-keys';

const SRC = join(__dirname, '..', '..');
const LOCALES = { en, fr, ar } as const;

const CLIENT = "import { useTranslations } from 'next-intl';\n";
const SERVER = "import { getTranslations } from 'next-intl/server';\n";

/** The full paths a fixture reads, sorted. */
const pathsOf = (scan: KeyScan) => [...new Set(scan.uses.map(u => u.path))].sort();

// ─── The scanner, on fixtures ────────────────────────────────────────────────

describe('the key scanner', () => {
  it('resolves a translator to the namespace it was created with', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}export function A() { const t = useTranslations('shop.cart'); return t('title'); }`,
    });
    expect(pathsOf(scan)).toEqual(['shop.cart.title']);
    expect(scan.translators).toBe(1);
  });

  it('reads keys as full paths when useTranslations has no namespace', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}export function A() { const t = useTranslations(); return t('common.save'); }`,
    });
    expect(pathsOf(scan)).toEqual(['common.save']);
  });

  it('reads every getTranslations form', () => {
    const scan = scanSources({
      'a.tsx': `${SERVER}export async function A({ locale }: { locale: string }) {
        const t1 = await getTranslations('legal');
        const t2 = await getTranslations({ locale, namespace: 'footer' });
        const t3 = await getTranslations({ locale });
        return [t1('title'), t2('rights'), t3('common.close')];
      }`,
    });
    expect(pathsOf(scan)).toEqual(['common.close', 'footer.rights', 'legal.title']);
    expect(scan.translators).toBe(3);
  });

  it('follows an aliased import and ignores a useTranslations from anywhere else', () => {
    const scan = scanSources({
      'a.tsx': `import { useTranslations as useT } from 'next-intl';
        import { useTranslations } from './my-own-hook';
        export function A() { const t = useT('a'); const u = useTranslations('b'); return [t('x'), u('y')]; }`,
    });
    expect(pathsOf(scan)).toEqual(['a.x']);
  });

  it('keeps each scope to its own translator, and never confuses a shadowing t', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}
        function One() { const t = useTranslations('one'); return t('title'); }
        function Two() {
          const t = useTranslations('two');
          const inner = () => { const t = (k: string) => k; return t('not.a.key'); };
          return [t('title'), inner()];
        }
        export { One, Two };`,
    });
    expect(pathsOf(scan)).toEqual(['one.title', 'two.title']);
  });

  it('records which call reads the key: t, t.rich, t.markup, t.raw, t.has', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}export function A() {
        const t = useTranslations('n');
        return [t('a'), t.rich('b', {}), t.markup('c', {}), t.raw('d'), t.has('e')];
      }`,
    });
    expect(scan.uses.map(u => [u.path, u.kind])).toEqual([
      ['n.a', 'call'],
      ['n.b', 'rich'],
      ['n.c', 'markup'],
      ['n.d', 'raw'],
      ['n.e', 'has'],
    ]);
  });

  it('expands keys whose values are all known, and counts the rest as dynamic', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}export function A({ tier, open, name }: { tier: string; open: boolean; name: string }) {
        const t = useTranslations('n');
        return [
          t(\`tiers.\${tier.toLowerCase() as 'gold' | 'silver'}\`),
          t(open ? 'open' : 'closed'),
          t(\`status.\${name}\`),
          t(name),
        ];
      }`,
    });
    expect(pathsOf(scan)).toEqual(['n.closed', 'n.open', 'n.tiers.gold', 'n.tiers.silver']);
    expect(scan.uses.every(u => u.derived)).toBe(true);
    expect(scan.dynamicKeys.map(d => d.text)).toEqual(['`status.${name}`', 'name']);
  });

  it('counts a computed key the code guards with t.has as guarded, not missing', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}export function A({ s }: { s: string }) {
        const t = useTranslations('n');
        return t.has(\`status.\${s}\`) ? t(\`status.\${s}\`) : s;
      }`,
    });
    expect(scan.uses).toEqual([]);
    expect(scan.guardedKeys).toHaveLength(2);
  });

  it('follows a translator passed to a same-file component or helper, under every namespace it receives', () => {
    const scan = scanSources({
      'a.tsx': `${CLIENT}
        function Row({ t }: { t: ReturnType<typeof useTranslations> }) { return t('row'); }
        function label(x: number, t: ReturnType<typeof useTranslations>) { return t('label', { x }); }
        export function A() {
          const t = useTranslations('first');
          const u = useTranslations('second');
          return [<Row t={t} />, <Row t={u} />, label(1, t)];
        }`,
    });
    expect(pathsOf(scan)).toEqual(['first.label', 'first.row', 'second.row']);
  });

  it('reports a translator it cannot see the namespace of, instead of guessing', () => {
    const scan = scanSources({
      'a.tsx': `${SERVER}${CLIENT}
        export function Exported({ t }: { t: ReturnType<typeof useTranslations> }) { return t('x'); }
        export async function Doc({ doc }: { doc: string }) {
          const t = await getTranslations({ namespace: \`legal.\${doc}\` });
          return t('title');
        }`,
    });
    expect(scan.uses).toEqual([]);
    expect(scan.unresolvedTranslators.map(u => u.line)).toEqual([4, 6]);
  });

  it('treats a parameter typed as a bare (key: string) => string as a translator too', () => {
    const scan = scanSources({
      // Exported, so its callers in other files cannot be seen: reported.
      'lib/a.ts': `export function message(e: unknown, t: (key: string) => string) {
        return e ? t('networkError') : t('loginError');
      }`,
      // A prop declared on an interface, followed to its member type.
      'b.tsx': `interface Props { t: (key: string, values?: Record<string, number>) => string }
        export function Modal({ t }: Props) { return t('edit.title'); }`,
      // Same file, so the namespace its caller passes is known: checked.
      'c.tsx': `${CLIENT}
        function Row({ t }: { t: (key: string) => string }) { return t('row'); }
        export function C() { const t = useTranslations('n'); return <Row t={t} />; }`,
    });
    expect(scan.unresolvedTranslators.map(u => u.file).sort()).toEqual(['b.tsx', 'lib/a.ts']);
    expect(pathsOf(scan)).toEqual(['n.row']);
  });

  it('does not take a function with another shape for a translator', () => {
    const scan = scanSources({
      'a.ts': `export function f(get: (id: number) => string, has: (key: string) => boolean) {
        return [get(1), has('x')];
      }`,
    });
    expect(scan.unresolvedTranslators).toEqual([]);
    expect(scan.uses).toEqual([]);
  });

  it('a key resolves for t() only as a string; t.raw and t.has accept any value', () => {
    const messages = {
      n: { plural: '{count, plural, one {# bag} other {# bags}}', map: { a: 'A' } },
    };
    expect(resolves(messages, { path: 'n.plural', kind: 'call' })).toBe(true);
    // `t('map')` on an object is next-intl's INSUFFICIENT_PATH: the raw key renders.
    expect(resolves(messages, { path: 'n.map', kind: 'call' })).toBe(false);
    expect(resolves(messages, { path: 'n.map', kind: 'raw' })).toBe(true);
    expect(resolves(messages, { path: 'n.missing', kind: 'has' })).toBe(false);
  });

  it('reports a typo and a missing locale by file, line, key and locale', () => {
    const scan = scanSources({
      'page.tsx': `${CLIENT}export function A() {
        const t = useTranslations('n');
        return [t('title'), t('titel'), t('onlyEn')];
      }`,
    });
    const locales = {
      en: { n: { title: 'T', onlyEn: 'E' } },
      fr: { n: { title: 'T' } },
      ar: { n: { title: 'T' } },
    };
    expect(formatMissing(missingKeys(scan, locales))).toEqual([
      'page.tsx:4  n.titel  (en, fr, ar)',
      'page.tsx:4  n.onlyEn  (fr, ar)',
    ]);
  });
});

// ─── The real tree ───────────────────────────────────────────────────────────

describe('every key used in src/ resolves in en, fr and ar', () => {
  let scan: KeyScan;

  beforeAll(() => {
    scan = scanFiles(SRC, sourceFilesUnder(SRC));
  }, 60_000);

  it('finds translators and keys to check, so this suite is not vacuous', () => {
    expect(scan.files).toBeGreaterThan(300);
    expect(scan.translators).toBeGreaterThan(200);
    expect(scan.uses.length).toBeGreaterThan(2000);
    // Computed keys proven by their literal types, e.g. the loyalty tier names.
    expect(scan.uses.filter(u => u.derived).length).toBeGreaterThan(20);
    // Counted so a reader can see what is skipped; not a target.
    expect(scan.dynamicKeys.length).toBeGreaterThan(0);
  });

  it('every key resolves in en, fr and ar', () => {
    // One line per site and key: `file:line  full.key.path  (locales missing it)`.
    expect(formatMissing(missingKeys(scan, LOCALES))).toEqual([]);
  });

  /**
   * A translator the scanner cannot resolve hides its keys from the check
   * above, so each one is named here with what covers it instead. A new one
   * fails this test: resolve it (a literal namespace, or a helper in the same
   * file), or cover its keys and add it below with the reason.
   */
  it('names every translator whose namespace is only known at runtime', () => {
    expect(scan.unresolvedTranslators.map(u => u.file)).toEqual([
      // `legal.${document}`: covered by the next test.
      'components/legal/legal-document.tsx',
    ]);
  });

  it('the legal document finds title and sections under every document a page passes it', () => {
    const pages = sourceFilesUnder(join(SRC, 'app', '[locale]', '(legal)'))
      .map(file => readFileSync(file, 'utf8'))
      .flatMap(source => [...source.matchAll(/<LegalDocument[\s\S]*?document='([^']+)'/g)])
      .map(match => match[1]!);
    expect(pages.length).toBe(6);

    for (const [locale, messages] of Object.entries(LOCALES)) {
      for (const document of pages) {
        expect([locale, document, typeof lookup(messages, `legal.${document}.title`)]).toEqual([
          locale,
          document,
          'string',
        ]);
        expect([
          locale,
          document,
          Array.isArray(lookup(messages, `legal.${document}.sections`)),
        ]).toEqual([locale, document, true]);
      }
    }
  });
});
