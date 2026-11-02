import { NOTIFICATION_COPY_ERROR_CODES } from '@foodwaste/shared';

import {
  checkNotification,
  checkTemplate,
  GUARD_ERROR_CODES,
  type RenderedText,
  type SlotRule,
} from '../copy-guard';
import { FSI, PDI } from '../graphemes';

const BODY: SlotRule = {
  allowed: ['shop', 'price', 'pickup', 'stock', 'emoji'],
  required: ['shop', 'price', 'pickup'],
  urgency: false,
};
const TITLE: SlotRule = {
  allowed: ['shop', 'price', 'stock', 'pickup', 'emoji'],
  required: [],
  urgency: false,
};
const SCARCE: SlotRule = { allowed: ['left'], required: ['left'], urgency: true };
const rules = (text: string, rule: SlotRule = TITLE) => checkTemplate(text, rule).map(f => f.rule);

describe('checkTemplate', () => {
  it('accepts the default style of wording', () => {
    expect(checkTemplate('{stock} at {shop}: {price}. {pickup}.', BODY)).toEqual([]);
    expect(checkTemplate('Your saved bag is back {emoji}', TITLE)).toEqual([]);
  });

  it.each([
    ['empty', '', 'empty'],
    ['only spaces', '   ', 'empty'],
    ['a bidi override (Trojan Source)', 'Back \u202Eagain', 'hidden_characters'],
    ['a zero-width space', 'Back\u200Bagain', 'hidden_characters'],
    ['a private-use character (the renderer marks)', 'Back \uE000', 'hidden_characters'],
    ['a left-to-right mark', 'Back\u200E again', 'hidden_characters'],
    ['a link', 'See toofreshtowaste.com', 'link'],
    ['a www link', 'Go to www.example.org now', 'link'],
    ['an http link', 'https://x.tn', 'link'],
    ['"free"', 'Almost free food', 'free_word'],
    ['"gratuit"', 'Presque gratuit', 'free_word'],
    ['"offerte"', 'Boisson offerte', 'free_word'],
    ['"مجانا"', 'أكل مجانا', 'free_word'],
    ['"hurry"', 'Hurry, it is back', 'urgency_word'],
    ['"last" in any case', 'The LAST bag', 'urgency_word'],
    ['"dépêchez-vous", accents folded', 'Depechez-vous', 'urgency_word'],
    ['"plus que" across words', 'Il en reste plus que deux', 'urgency_word'],
    ['"بسرعة"', 'اطلب بسرعة', 'urgency_word'],
    ['"أسرع", hamza folded', 'اسرع', 'urgency_word'],
    ['three capitals', 'It is BACK', 'capitals'],
    ['two emoji', 'Back \u{1F950}\u{1F950}', 'emoji'],
    ['an emoji beside the emoji slot', 'Back {emoji} \u{1F950}', 'emoji'],
    ['two exclamation marks', 'Back! Again!', 'exclamation'],
    ['an unknown token', 'Back at {store}', 'token_not_allowed'],
    ['a stray brace', 'Back {at shop', 'token_not_allowed'],
    ['an empty token', 'Back {}', 'token_not_allowed'],
  ])('refuses %s', (_label, text, rule) => {
    expect(rules(text)).toContain(rule);
  });

  it('names the word, the token and the capitals it refused', () => {
    expect(checkTemplate('Hurry to {store}, BACK', TITLE)).toEqual(
      expect.arrayContaining([
        { rule: 'token_not_allowed', token: '{store}' },
        { rule: 'urgency_word', word: 'hurry' },
        { rule: 'capitals', word: 'BACK' },
      ]),
    );
  });

  it('requires every required token', () => {
    expect(checkTemplate('{shop}: {price}.', BODY)).toEqual([
      { rule: 'token_required', token: '{pickup}' },
    ]);
  });

  it('lets urgency words into the scarce-stock phrase only', () => {
    expect(checkTemplate('Only {left} left', SCARCE)).toEqual([]);
    expect(checkTemplate('Only {left} left', { ...SCARCE, urgency: false })).toEqual([
      { rule: 'urgency_word', word: 'only' },
    ]);
  });

  it('never reads the values: a token name is not a word', () => {
    expect(checkTemplate('{shop} {price} {pickup}', BODY)).toEqual([]);
  });

  it('allows the joiners emoji and Arabic need', () => {
    expect(rules('Back \u{1F468}\u200D\u{1F469}\u200D\u{1F467} م\u200Cن')).toEqual([]);
  });

  it.each([
    [
      'a balanced isolate pair (the renderer adds them to values, never to wording)',
      `Back ${FSI}x${PDI}`,
    ],
    ['a right-to-left isolate reversing a price (Trojan Source)', 'Back \u2067{price}\u2069'],
    ['an unbalanced isolate', 'Back \u2067 {price}'],
    ['a lone pop isolate', 'Back \u2069'],
  ])('refuses %s', (_label, text) => {
    expect(rules(text)).toContain('hidden_characters');
  });

  it('cannot be fooled by a joiner inside a forbidden word', () => {
    expect(rules('fr\u200Dee food')).toContain('free_word');
  });

  it('allows one emoji and one exclamation mark', () => {
    expect(rules('Back {emoji}!')).toEqual([]);
  });
});

const rendered = (
  title: string,
  body: string,
  leadEnds = { shop: 10, price: 30 },
): RenderedText => ({
  title,
  body,
  masked: { title, body },
  leadEnds,
});

describe('checkNotification', () => {
  it('accepts a push at exactly the limits', () => {
    expect(
      checkNotification(rendered('t'.repeat(50), 'b'.repeat(120), { shop: 60, price: 60 })),
    ).toEqual([]);
  });

  it.each([
    [
      'a title one grapheme too long',
      rendered('t'.repeat(51), 'body'),
      { rule: 'too_long', part: 'title', max: 50 },
    ],
    [
      'a body one grapheme too long',
      rendered('title', 'b'.repeat(121)),
      { rule: 'too_long', part: 'body', max: 120 },
    ],
    [
      'the shop past 60',
      rendered('title', 'body', { shop: 61, price: 30 }),
      { rule: 'lead_position', part: 'body', max: 60 },
    ],
    [
      'the price past 60',
      rendered('title', 'body', { shop: 10, price: 61 }),
      { rule: 'lead_position', part: 'body', max: 60 },
    ],
    [
      'no shop in the body',
      rendered('title', 'body', { shop: null, price: 30 } as never),
      { rule: 'lead_position', part: 'body', max: 60 },
    ],
    ['an empty title', rendered(' ', 'body'), { rule: 'empty', part: 'title' }],
    [
      'a token left unreplaced',
      rendered('title', 'Back at {shop}'),
      { rule: 'token_not_allowed', part: 'body', token: '{' },
    ],
    [
      'two emoji across title and body',
      rendered('Back \u{1F950}', 'at x \u{1F950}'),
      { rule: 'emoji', part: 'body' },
    ],
    [
      'two "!" across title and body',
      rendered('Back!', 'at x!'),
      { rule: 'exclamation', part: 'body' },
    ],
  ])('refuses %s', (_label, push, failure) => {
    expect(checkNotification(push)).toContainEqual(failure);
  });

  it('accepts the isolates the renderer adds to values', () => {
    expect(checkNotification(rendered(`Back ${FSI}x${PDI}`, `${FSI}Chez Ali${PDI}: x`))).toEqual(
      [],
    );
  });

  it('counts graphemes, not code units, and not the isolates', () => {
    const name = `${FSI}${'é'.repeat(50)}${PDI}`;
    expect(checkNotification(rendered(name, 'body'))).toEqual([]);
  });
});

describe('checkTemplate: what exactly is refused, and named', () => {
  it.each([
    ['http without the s', 'See http://localhost', 'link'],
    ['https without a known ending', 'See https://localhost', 'link'],
  ])('refuses a link: %s', (_label, text, rule) => {
    expect(rules(text)).toContain(rule);
  });

  it.each([
    ['at the end', 'It is BACK', 'BACK'],
    ['before a full stop', 'It is BACK.', 'BACK'],
    ['before a comma', 'BACK, again', 'BACK'],
    ['in the middle', 'It is BACK now', 'BACK'],
    ['in French with an accent', 'ÉTÉ chaud', 'ÉTÉ'],
  ])('names the capitals %s whole', (_label, text, word) => {
    expect(checkTemplate(text, TITLE)).toContainEqual({ rule: 'capitals', word });
  });

  it.each([
    ['a letter stuck to the capitals', 'BACKx now'],
    ['a digit stuck to the capitals', 'BACK2 now'],
    ['a digit in front of the capitals', '2BACK now'],
    ['two capitals only', 'OK now'],
  ])('does not call %s capitals', (_label, text) => {
    expect(rules(text)).not.toContain('capitals');
  });

  it.each([
    ['inside a longer Latin word', 'The blasting bag'],
    ['inside "fastidious"', 'A fastidious baker'],
  ])('reads Latin words whole, not as a substring: %s', (_label, text) => {
    expect(rules(text)).toEqual([]);
  });

  it.each([
    ['with a prefix (and)', 'اطلب وبسرعة', 'urgency_word'],
    ['with the article', 'خبز الآخر', 'urgency_word'],
    ['free with a prefix', 'أكل ومجانا', 'free_word'],
  ])('reads Arabic words with their prefixes: %s', (_label, text, rule) => {
    expect(rules(text)).toContain(rule);
  });

  it('sees through a tatweel stretching a forbidden Arabic word', () => {
    expect(rules('أكل مجـــانا')).toContain('free_word');
  });

  it('sees through punctuation of any length between the words of a phrase', () => {
    expect(rules('Il en reste plus - que deux')).toContain('urgency_word');
    expect(rules('Il en reste plus ... que deux')).toContain('urgency_word');
  });

  it('keeps a value token from gluing the words around it into a forbidden word', () => {
    expect(rules('fr{shop}ee food')).not.toContain('free_word');
    expect(rules('BA{shop}CK again')).not.toContain('capitals');
  });

  it.each([
    ['a stray closing brace', 'Back } now', [{ rule: 'token_not_allowed', token: '}' }]],
    ['a stray opening brace', 'Back {at shop', [{ rule: 'token_not_allowed', token: '{' }]],
    [
      'a closing brace after a good token',
      '{shop} back }',
      [{ rule: 'token_not_allowed', token: '}' }],
    ],
  ])('names the stray brace: %s', (_label, text, failures) => {
    expect(checkTemplate(text, { allowed: ['shop'], required: [], urgency: false })).toEqual(
      failures,
    );
  });

  it('names each unknown token once', () => {
    expect(checkTemplate('{a} {b} {a}', { allowed: [], required: [], urgency: false })).toEqual([
      { rule: 'token_not_allowed', token: '{a}' },
      { rule: 'token_not_allowed', token: '{b}' },
    ]);
  });
});

describe('checkNotification: parts and hidden characters', () => {
  it.each([
    ['a bidi override in the title', rendered('Back \u202E', 'body'), 'title'],
    ['a zero-width space in the body', rendered('Back', 'bo\u200Bdy'), 'body'],
    ['a private-use character in the body', rendered('Back', 'body \uE000'), 'body'],
  ])('refuses %s, naming its part', (_label, push, part) => {
    expect(checkNotification(push)).toContainEqual({ rule: 'hidden_characters', part });
  });

  it('allows the joiners emoji and Arabic need in a rendered push', () => {
    expect(checkNotification(rendered('Back \u{1F468}\u200D\u{1F469}', 'م\u200Cن at x'))).toEqual(
      [],
    );
  });

  it.each([
    [
      'two emoji in the title',
      rendered('Back \u{1F950}\u{1F950}', 'body'),
      { rule: 'emoji', part: 'title' },
    ],
    [
      'two emoji in the body',
      rendered('Back', 'body \u{1F950}\u{1F950}'),
      { rule: 'emoji', part: 'body' },
    ],
    ['two "!" in the title', rendered('Back!!', 'body'), { rule: 'exclamation', part: 'title' }],
    ['two "!" in the body', rendered('Back', 'body!!'), { rule: 'exclamation', part: 'body' }],
  ])('names the part for %s', (_label, push, failure) => {
    expect(checkNotification(push)).toEqual([failure]);
  });

  it('accepts one emoji and one "!" in all, in either part', () => {
    expect(checkNotification(rendered('Back!', 'body'))).toEqual([]);
    expect(checkNotification(rendered('Back', 'body!'))).toEqual([]);
    expect(checkNotification(rendered('Back \u{1F950}', 'body'))).toEqual([]);
  });
});

describe('GUARD_ERROR_CODES', () => {
  it.each(Object.entries(GUARD_ERROR_CODES))(
    '%s answers a code the web admin maps (%s)',
    (_rule, code) => {
      expect(NOTIFICATION_COPY_ERROR_CODES).toContain(code);
    },
  );
});
