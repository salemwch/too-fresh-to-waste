/**
 * Every free-text search goes through RegexSecurityUtil's word search
 * (buildWordsSearch / addWordsSearch / wordsMatch), so it forgives spelling the
 * same way everywhere and stays escaped and ReDoS-safe (2026-10-18).
 *
 * Two kinds of check, both because review found ways back to the old
 * behaviour that compiled, built and passed every test:
 *
 * 1. FORBIDDEN forms in service code: `$text` (whole words only, and illegal
 *    after the soft-delete middleware's `$match`, which made several searches
 *    answer 500), a `$regex` or `RegExp` built from input in place, and the
 *    old literal helpers. A file whose regex is not a search is in ALLOWED,
 *    with why.
 * 2. SITES: every known search, with the fields it searches and which of them
 *    are identifiers matched literally. Removing a search, dropping a field,
 *    or turning an e-mail into a forgiving field (or a name into a literal
 *    one) fails here, not in production.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/**
 * file -> the forbidden forms it may use, and why each is not a free-text
 * search. Exemptions are per form, so an exempt file is still checked for
 * every other one.
 */
const ALLOWED: Record<string, { forms: string[]; why: string }> = {
  'common/utils/regex-security.util.ts': {
    forms: ['all'],
    why: 'the one place search regexes are built',
  },
  'loyalty/services/gamification.service.ts': {
    forms: ['a $regex built in place', 'new RegExp('],
    why: 'exact referral-code lookup, anchored and escaped',
  },
  'users/services/privacy-compliance.service.ts': {
    forms: ['a $regex built in place'],
    why: 'constant audit-action pattern, no user input',
  },
  'auth/services/password-policy.service.ts': {
    forms: ['an inline regex escape'],
    why: 'escapes user details for an in-memory password-strength check, not a query',
  },
  'analytics/services/analytics.service.ts': {
    forms: ['$regexMatch'],
    why: 'constant food-category patterns, no user input',
  },
  'search/services/search-suggestion.service.ts': {
    forms: ['$regexMatch'],
    why: 'ranks by a pattern from buildWordPattern, the safe builder',
  },
  'common/decorators/sanitize.decorator.ts': {
    forms: ['new RegExp('],
    why: 'strips HTML tags from a fixed tag list',
  },
  'main.ts': { forms: ['new RegExp('], why: 'CORS origins from configuration, not user input' },
  'websocket/websocket.gateway.ts': {
    forms: ['new RegExp('],
    why: 'CORS origins from configuration, not user input',
  },
};

const exempt = (name: string, form: string): boolean =>
  ALLOWED[name]?.forms.some(f => f === 'all' || f === form) ?? false;

const FORBIDDEN: Array<[string, RegExp]> = [
  ['$text', /['"]?\$text['"]?\s*[:\]]|\.\$text\b/],
  ['a $regex built in place', /['"]?\$regex['"]?\s*:\s*(?!string\b)/],
  ['$regexMatch', /\$regexMatch/],
  ['new RegExp(', /new RegExp\(/],
  ['escapeRegexPattern(', /escapeRegexPattern\(/],
  [
    'an old literal search helper',
    /\b(?:buildSafeRegexQuery|buildPrefixSearch|buildSuffixSearch|buildWordBoundarySearch)\(/,
  ],
  ['an inline regex escape', /replace\(\/\[\.\*\+\?\^\$\{\}\(\)\|\[\\\]\\\\\]\/g/],
];

/**
 * Every free-text search, by file: each entry must appear in the file's code
 * (whitespace ignored). A field written `{ path: 'x', literal: true }` is an
 * identifier; a bare 'x' is natural language.
 */
const SITES: Record<string, string[]> = {
  'admin/services/announcement.service.ts': [
    "addWordsSearch(filter, query.search, ['title', 'content'])",
  ],
  'admin/services/geozone.service.ts': [
    "addWordsSearch(filter, query.search, ['name', 'displayName'])",
  ],
  'admin/services/support-ticket.service.ts': [
    "addWordsSearch(filter, query.search, ['subject', 'description'])",
  ],
  'admin/services/team-management.service.ts': [
    "addWordsSearch(filter, query.search, ['firstName', 'lastName', { path: 'email', literal: true },])",
  ],
  'admin/services/user-management.service.ts': [
    "addWordsSearch(filter, search, ['firstName', 'lastName', { path: 'email', literal: true },])",
    "addWordsSearch(filter, city, ['address.city'])",
    "addWordsSearch(filter, country, ['address.country'])",
  ],
  'admin/services/establishment-management.service.ts': [
    "addWordsSearch(filter, search, ['name', 'description', { path: 'email', literal: true },])",
    "addWordsSearch(filter, city, ['address.city'])",
  ],
  'admin/services/order-management.service.ts': [
    "addWordsSearch(match, query.search, [{ path: 'orderNumber', literal: true },])",
  ],
  'admin/services/offer-management.service.ts': [
    "addWordsSearch(match, query.search, ['title', 'description'])",
  ],
  'admin/services/commission-management.service.ts': [
    "addWordsSearch(postMatch, query.search, ['establishmentName', 'merchantName'])",
  ],
  'payments/payments.service.ts': [
    "addWordsSearch(query, filters.search, [{ path: 'transactionId', literal: true }, { path: 'merchantTransactionId', literal: true },])",
  ],
  'moderation/services/report.service.ts': [
    "addWordsSearch(matchConditions, queryDto.search, ['description', 'resolutionNotes',])",
  ],
  'orders/order.service.ts': [
    "buildWordsSearch(safeFilters.search, [{ path: 'orderNumber', literal: true }, 'items.offerTitle',])",
  ],
  'users/user.service.ts': [
    "addWordsSearch(filter, query, ['firstName', 'lastName', { path: 'email', literal: true },])",
  ],
  'establishments/establishments.service.ts': ["addWordsSearch(filter, filters.search, ['name'])"],
  'offers/offers.service.ts': ["buildWordsSearch(filters.search, ['title', 'description'])"],
  'reviews/reviews.service.ts': [
    "addWordsSearch(matchStage, filters.search, ['title', 'comment', 'sentimentAnalysis.keywords',])",
  ],
  'notifications/services/opt-out-manager.service.ts': [
    "addWordsSearch(filter, query.search, ['phoneNumber', 'reason', 'source'])",
  ],
  'geolocation/services/proximity-search.service.ts': [
    "addWordsSearch(matchConditions, searchDto.query, ['name', 'address.city', 'address.street',])",
    "buildWordsSearch(searchDto.query, ['title', 'description', 'establishment.name',])",
  ],
  'search/services/search-suggestion.service.ts': [
    "wordsMatch(query, ['text'])",
    "wordsMatch(query, ['aliases'])",
    "wordsMatch(query, ['query'])",
    '...this.textStageTypes(types)',
  ],
};

function serviceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['__tests__', 'test', 'migrations'].includes(entry.name) ? [] : serviceFiles(path);
    }
    return entry.name.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('free-text search registration', () => {
  const files = serviceFiles(SRC).map(file => ({
    name: relative(SRC, file).split('\\').join('/'),
    // Comments may mention $text; only code counts.
    code: readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, ''),
  }));
  const codeOf = (name: string) => files.find(f => f.name === name)?.code;
  const compact = (text: string) => text.replace(/\s+/g, '');

  it('scans the backend (not vacuous)', () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it.each(FORBIDDEN)('no service uses %s', (form, pattern) => {
    const offenders = files
      .filter(({ name, code }) => !exempt(name, form) && pattern.test(code))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it('every exemption is still needed', () => {
    for (const [name, { forms }] of Object.entries(ALLOWED)) {
      const code = codeOf(name);
      expect(code).toBeDefined();
      for (const form of forms.filter(f => f !== 'all')) {
        const pattern = FORBIDDEN.find(([f]) => f === form)?.[1];
        expect(pattern?.test(code!)).toBe(true);
      }
    }
  });

  it.each(Object.entries(SITES))('%s searches the fields it should', (name, calls) => {
    const code = codeOf(name);
    expect(code).toBeDefined();
    for (const call of calls) {
      expect(compact(code!)).toContain(compact(call));
    }
  });

  it('no service searches outside the registered sites', () => {
    const unregistered = files
      .filter(({ code }) => /addWordsSearch\(|wordsMatch\(|buildWordsSearch\(/.test(code))
      .map(({ name }) => name)
      .filter(name => !(name in SITES) && !exempt(name, 'all'));
    expect(unregistered).toEqual([]);
  });
});
