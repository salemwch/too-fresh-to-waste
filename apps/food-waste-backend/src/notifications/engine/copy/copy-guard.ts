import type { NotificationCopyRule, NotificationRenderRule } from '@foodwaste/shared';

import type { ErrorCode } from '../../../common/errors/catalog/en';

import { graphemesOf, visibleLength } from './graphemes';

/**
 * The one guard over push wording: at save time on the admin's text and on
 * 72 worst-case renders, at send time on the real push. Code-only: no setting
 * reaches these limits or word lists.
 */

export const TITLE_MAX = 50;
export const BODY_MAX = 120;
/** `{shop}` and the new price end inside the body's first 60 graphemes (a collapsed push shows about that). */
export const LEAD_MAX = 60;

type GuardRule = NotificationCopyRule;

export interface GuardFailure {
  rule: GuardRule;
  /** Which part of a rendered push failed (checkNotification only). */
  part?: 'title' | 'body';
  token?: string;
  word?: string;
  max?: number;
}

/** What one slot may hold. */
export interface SlotRule {
  allowed: readonly string[];
  required: readonly string[];
  /** Urgency words are true only where the facts make them true: the scarce-stock phrase. */
  urgency: boolean;
}

/** A rendered push, with a copy whose values are all "x" (emoji kept), and where `{shop}` and the new price end in the body. */
export interface RenderedText {
  title: string;
  body: string;
  masked: { title: string; body: string };
  leadEnds: { shop: number | null; price: number | null };
}

export const GUARD_ERROR_CODES: Readonly<Record<GuardRule, ErrorCode>> = {
  empty: 'NOTIFICATION_COPY_EMPTY',
  too_long: 'NOTIFICATION_COPY_TOO_LONG',
  lead_position: 'NOTIFICATION_COPY_LEAD_POSITION',
  hidden_characters: 'NOTIFICATION_COPY_HIDDEN_CHARACTERS',
  token_not_allowed: 'NOTIFICATION_COPY_TOKEN_NOT_ALLOWED',
  token_required: 'NOTIFICATION_COPY_TOKEN_REQUIRED',
  urgency_word: 'NOTIFICATION_COPY_URGENCY_WORD',
  free_word: 'NOTIFICATION_COPY_FREE_WORD',
  capitals: 'NOTIFICATION_COPY_CAPITALS',
  emoji: 'NOTIFICATION_COPY_EMOJI',
  exclamation: 'NOTIFICATION_COPY_EXCLAMATION',
  link: 'NOTIFICATION_COPY_LINK',
};

/**
 * Invisible and formatting characters (bidi overrides, zero-width spaces,
 * marks, private use, line separators), except the joiners emoji and Arabic
 * need (U+200C, U+200D) and the isolates (U+2066-U+2069). The isolates are
 * allowed only in a rendered push (`checkNotification`), where the renderer
 * adds them; admin text (`checkTemplate`) also refuses them through ISOLATE.
 */
const HIDDEN = /(?![\u200C\u200D\u2066-\u2069])[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/u;
/** Admin wording may not hold bidi isolates: the renderer adds them to values only, and in text they can reverse what a price says. */
const ISOLATE = /[\u2066-\u2069]/;
const JOINERS = /[\u200C\u200D]/g;
const TOKEN = /\{([^{}]*)\}/g;
const BRACE = /[{}]/;
const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|tn|fr|io|app|ly|me|co)\b/i;
const CAPITALS = /(?<![\p{L}\p{N}])\p{Lu}{3,}(?![\p{L}\p{N}])/u;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const EXCLAMATION = /[!¡！]/g;
const ARABIC = /\p{Script=Arabic}/u;

/** Lower case, accents, hamza and tashkeel removed (NFD marks), joiners and tatweel removed, punctuation as spaces, padded. */
const fold = (text: string): string =>
  ` ${text
    .replace(JOINERS, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ـ/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

/** Words of false urgency, in every language at once (a French word in Arabic copy is still refused). */
const URGENCY_WORDS = [
  'only',
  'last',
  'hurry',
  'quick',
  'quickly',
  'fast',
  'soon',
  'limited',
  'few',
  'rush',
  'miss',
  'gone',
  'remaining',
  'countdown',
  'seulement',
  'plus que',
  'dernier',
  'dernière',
  'derniers',
  'dernières',
  'vite',
  'dépêchez',
  'pressez',
  'bientôt',
  'limité',
  'limitée',
  'limités',
  'limitées',
  'quelques',
  'manquez',
  'restant',
  'restante',
  'restants',
  'restantes',
  'فقط',
  'آخر',
  'أسرع',
  'بسرعة',
  'قريبا',
  'محدود',
  'محدودة',
  'لا تفوت',
  'متبقي',
  'متبقية',
  'بقي',
] as const;

/** The bags are sold, never given: "free" in any language is untrue. */
const FREE_WORDS = [
  'free',
  'freebie',
  'gratis',
  'gratuit',
  'gratuite',
  'gratuits',
  'gratuites',
  'offert',
  'offerte',
  'offerts',
  'offertes',
  'مجاني',
  'مجانا',
  'مجانية',
  'ببلاش',
  'بلاش',
] as const;

const folded = (words: readonly string[]) =>
  words.map(word => ({ word, folded: fold(word).trim() }));
const URGENCY = folded(URGENCY_WORDS);
const FREE = folded(FREE_WORDS);

/** The first listed word in the text: Latin by whole words, Arabic by substring (it takes prefixes). */
function firstWord(
  text: string,
  words: readonly { word: string; folded: string }[],
): string | undefined {
  const haystack = fold(text);
  const hit = words.find(({ folded: w }) =>
    ARABIC.test(w) ? haystack.includes(w) : haystack.includes(` ${w} `),
  );
  return hit?.word;
}

const countPictographs = (text: string): number =>
  graphemesOf(text).filter(g => PICTOGRAPH.test(g)).length;
const countExclamations = (text: string): number => (text.match(EXCLAMATION) ?? []).length;

/** One slot's text, before any value is filled in. */
export function checkTemplate(text: string, rule: SlotRule): GuardFailure[] {
  if (text.trim() === '') {
    return [{ rule: 'empty' }];
  }
  const failures: GuardFailure[] = [];
  if (HIDDEN.test(text) || ISOLATE.test(text)) {
    failures.push({ rule: 'hidden_characters' });
  }
  const tokens = Array.from(text.matchAll(TOKEN), match => match[1] ?? '');
  for (const token of new Set(tokens)) {
    if (!rule.allowed.includes(token)) {
      failures.push({ rule: 'token_not_allowed', token: `{${token}}` });
    }
  }
  const prose = text.replace(TOKEN, ' ');
  if (BRACE.test(prose)) {
    failures.push({ rule: 'token_not_allowed', token: prose.includes('{') ? '{' : '}' });
  }
  for (const token of rule.required) {
    if (!tokens.includes(token)) {
      failures.push({ rule: 'token_required', token: `{${token}}` });
    }
  }
  // Emoji are counted with their joiners (a family is one); words, links and
  // capitals are read without them, so a joiner cannot hide "fr\u200Dee".
  const visible = prose;
  const words = visible.replace(JOINERS, '');
  if (LINK.test(words)) {
    failures.push({ rule: 'link' });
  }
  const free = firstWord(words, FREE);
  if (free !== undefined) {
    failures.push({ rule: 'free_word', word: free });
  }
  const urgent = rule.urgency ? undefined : firstWord(words, URGENCY);
  if (urgent !== undefined) {
    failures.push({ rule: 'urgency_word', word: urgent });
  }
  const capitals = CAPITALS.exec(words);
  if (capitals !== null) {
    failures.push({ rule: 'capitals', word: capitals[0] });
  }
  if (countPictographs(visible) + tokens.filter(token => token === 'emoji').length > 1) {
    failures.push({ rule: 'emoji' });
  }
  if (countExclamations(words) > 1) {
    failures.push({ rule: 'exclamation' });
  }
  return failures;
}

/** A failure of a rendered push: only the shared render rules (the preview labels each). */
export interface RenderFailure extends GuardFailure {
  rule: NotificationRenderRule;
}

/** A rendered push: what the phone will show. */
export function checkNotification(rendered: RenderedText): RenderFailure[] {
  const failures: RenderFailure[] = [];
  for (const part of ['title', 'body'] as const) {
    const text = rendered[part];
    if (text.trim() === '') {
      failures.push({ rule: 'empty', part });
    }
    if (HIDDEN.test(text)) {
      failures.push({ rule: 'hidden_characters', part });
    }
    const max = part === 'title' ? TITLE_MAX : BODY_MAX;
    if (visibleLength(text) > max) {
      failures.push({ rule: 'too_long', part, max });
    }
    if (BRACE.test(rendered.masked[part])) {
      failures.push({ rule: 'token_not_allowed', part, token: '{' });
    }
  }
  const { shop, price } = rendered.leadEnds;
  if (shop === null || price === null || shop > LEAD_MAX || price > LEAD_MAX) {
    failures.push({ rule: 'lead_position', part: 'body', max: LEAD_MAX });
  }
  const { title, body } = rendered.masked;
  if (countPictographs(title) + countPictographs(body) > 1) {
    failures.push({ rule: 'emoji', part: countPictographs(title) > 1 ? 'title' : 'body' });
  }
  if (countExclamations(title) + countExclamations(body) > 1) {
    failures.push({ rule: 'exclamation', part: countExclamations(title) > 1 ? 'title' : 'body' });
  }
  return failures;
}
