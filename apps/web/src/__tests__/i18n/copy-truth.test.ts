/**
 * Public copy must describe how the product works today (2026-10-21).
 *
 * - Payment: online payment is built but switched off on the server
 *   (`FEATURE_ONLINE_PAYMENT`) until the Konnect account exists. Customers pay
 *   on the spot at pickup, or on delivery. "Online payment is coming soon" is
 *   true; "pay in the app" is not.
 * - Pickup: the merchant reads a code off the dashboard and gives it at the
 *   counter, and the customer types it into the app. Neither app has a QR
 *   code or a scanner, so "scan their code" and "show your code" are false.
 *
 * Every one of these sentences once sat in the copy, in all three locales and
 * in twelve blog posts (four posts, each in three languages), while the
 * homepage said the opposite. Nothing in the
 * build notices a sentence, so this reads every message and every post.
 *
 * When online payment goes live, update the payment patterns and the copy
 * together; this test is then the list of places to change.
 */
import fs from 'fs';
import path from 'path';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

/**
 * Left out on purpose:
 * - `dashboard`: the merchant app, where an "Online payment" column labels
 *   orders that really were paid online (the feature exists; it is only off).
 * - `legal`: the terms describe online payment as the future option it is
 *   ("when online payment is offered"), which the payment patterns would flag.
 *   The legal block at the end of this file holds it to the facts instead.
 */
const EXCLUDED_NAMESPACES = new Set(['dashboard', 'legal']);

const FALSE_CLAIMS = [
  {
    claim: 'customers pay online or in the app',
    pattern: new RegExp(
      [
        // fr
        'pai(e|ent|ez)\\s+(en ligne|dans l.app|depuis l.app)',
        'payez\\s+(en toute sécurité|en ligne|dans l.app)',
        'pay(er|é)\\s+(en ligne|dans l.app|depuis l.app)',
        'régle(z|r)\\s+en ligne',
        '(réserve(z|nt)|choisissez) et pa(yez|ient)',
        'paiement (se fait|est traité)[^.]{0,40}(application|ligne)',
        'paiement en ligne(?!\\s+arrive)',
        // en
        '\\bpa(y|ys|ying|id)\\s+(securely\\s+)?(in-app|online|in the app|through the app)',
        '(reserve|choose) (and|&) pay',
        '\\bpay securely',
        'payment is (handled )?(securely )?in-app',
        'online payment(?! is coming)',
        // ar
        '(يدفعون|ادفع|تدفع|الدفع)\\s+(بأمان\\s+)?(داخل|من) التطبيق',
        'يحجزون ويدفعون',
        '(احجز|اختر) وادفع',
        'ادفع (بشكل آمن|بأمان)',
        '(يدفعون|ادفع|تدفع|الدفع)\\s+عبر (الإنترنت|التطبيق)',
        'الدفع الإلكتروني(?! قادم)',
      ].join('|'),
      'i',
    ),
  },
  {
    claim: 'the merchant scans a code',
    pattern: /scann|\bscan\b|\bQR\b|امسح|تمسح|يمسح/i,
  },
  {
    claim: 'the customer shows a code',
    pattern: /montrez? (votre|ton) code|show your (in-app )?code|اعرض رمزك/i,
  },
  {
    // Removed from five sign-in panels on 2026-10-21: no such merchant exists.
    claim: 'the invented "Green Grocers Amsterdam" testimonial',
    pattern: /Green Grocers|Sarah K\./i,
  },
  {
    // Shops set their own price (offers allow any price above zero) at 40-90%
    // off; there is no 3 TND floor.
    claim: 'bags start at 3 TND',
    pattern:
      /(dès|from|start at|à partir de) 3 TND|démarrent[^.]{0,20}à 3 TND|من 3 (دينار|دنانير)/i,
  },
  {
    // The season's prize is voted by the community from a catalogue, and the
    // number of winners is set per season: never "the top 3 win a smartphone".
    claim: 'the top 3 win a smartphone',
    pattern:
      /(gagnent|gagnez|gagner) un smartphone|wins? a smartphone|compete for (a )?smartphones?|(يربح|يربحون|اربح)[^.]{0,30}هاتف(ًا|ا)? ذكي|نافس على هاتف ذكي/i,
  },
  {
    // Offers run 40-90% off (offer.schema.ts discountPercentage, min 40 max 90):
    // "up to 70%" understates it and "half price or less" is false below 50%.
    claim: 'discounts stop at 70%, or are half price or less',
    pattern:
      /(up to|jusqu['’]à|حتى|يصل إلى)\s*(<circled>)?\s*-?70\s?%|50\s*(–|-|to|à|إلى)\s*-?70\s?%|half price or less|moitié prix ou moins|بنصف السعر أو أقل/i,
  },
  {
    // Nothing establishes it, and the copy says "Made in Tunisia" instead.
    claim: 'the first app or marketplace in Tunisia',
    pattern:
      /première (marketplace|application|appli)[^.]{0,30}(tunisienne|en Tunisie)|Tunisia's first|أول (منصة|تطبيق)/i,
  },
] as const;

function strings(node: unknown, key: string, out: Array<[string, string]>) {
  if (typeof node === 'string') out.push([key, node]);
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) strings(v, key ? `${key}.${k}` : k, out);
  }
  return out;
}

const MESSAGES = { fr, en, ar } as const;

describe.each(Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>)('messages (%s)', locale => {
  // Whitespace folded as for the posts: a non-breaking space must not hide a claim.
  const entries = strings(MESSAGES[locale], '', [])
    .filter(([key]) => !EXCLUDED_NAMESPACES.has(key.split('.')[0] ?? ''))
    .map(([key, text]) => [key, text.replace(/\s+/g, ' ')] as const);

  it('has messages to check', () => {
    expect(entries.length).toBeGreaterThan(1000);
  });

  it.each(FALSE_CLAIMS)('never says $claim', ({ pattern }) => {
    const offending = entries.filter(([, text]) => pattern.test(text)).map(([key]) => key);
    expect(offending).toEqual([]);
  });
});

const BLOG_ROOT = path.join(__dirname, '..', '..', 'content', 'blog');

describe.each(['fr', 'en', 'ar'])('blog posts (%s)', locale => {
  const dir = path.join(BLOG_ROOT, locale);
  // Lines are joined: MDX wraps prose, and a claim can straddle a line break.
  const posts = fs
    .readdirSync(dir)
    .filter(file => file.endsWith('.mdx'))
    .map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8').replace(/\s+/g, ' ')]);

  it('has posts to check', () => {
    expect(posts.length).toBeGreaterThan(0);
  });

  it.each(FALSE_CLAIMS)('never says $claim', ({ pattern }) => {
    const offending = posts.filter(([, text]) => pattern.test(text ?? '')).map(([file]) => file);
    expect(offending).toEqual([]);
  });
});

/**
 * Copy that lives in source, not the messages: the city data, the /locations
 * index, and the SEO config (which keeps its non-ASCII text as `\uXXXX`
 * escapes, so they are decoded before matching).
 */
const SOURCE_FILES = [
  'content/locations.ts',
  'app/[locale]/(marketing)/locations/page.tsx',
  'config/seo.config.ts',
] as const;

describe.each(SOURCE_FILES)('copy in %s', file => {
  const source = fs
    .readFileSync(path.join(__dirname, '..', '..', file), 'utf8')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ');

  it.each(FALSE_CLAIMS)('never says $claim', ({ pattern }) => {
    expect(source).not.toMatch(pattern);
  });
});

describe('city structured data', () => {
  // seo.md rule 6: the JSON-LD may only say what the page says, and no page
  // states a price floor (each shop sets its own price).
  it('states no minimum bag price', () => {
    const schema = fs.readFileSync(
      path.join(__dirname, '..', '..', 'components', 'seo', 'schemas', 'service-area-schema.tsx'),
      'utf8',
    );
    expect(schema).not.toMatch(/minPrice|PriceSpecification/);
  });
});

/**
 * The legal texts (2026-10-21): nothing is prepaid while online payment is off,
 * so nothing is "collected at reservation" and a missed pickup is not charged;
 * the customer types the merchant's code in, never confirms on their own.
 */
const LEGAL_FALSE_CLAIMS = [
  {
    claim: 'payment is collected at reservation',
    pattern: /au moment de la réservation|at the time of reservation|وقت الحجز/i,
  },
  {
    claim: 'payment is taken when you reserve',
    pattern: /réservez et payez|reserve and pay for|تحجز كيسًا وتدفع/i,
  },
  {
    claim: 'a missed pickup is charged',
    pattern:
      /néanmoins vous être facturée|peuvent rester facturées|may still be charged|قد تُحتسب عليك/i,
  },
  {
    claim: 'payments go through an online processor today',
    pattern: /Payments are processed through|handles payment authori[sz]ation/i,
  },
  {
    // Delivery has no area gate, only a fee by distance (MAX_DELIVERY_KM is gone).
    claim: 'delivery is limited to defined areas',
    pattern: /defined areas?|zones? définies?|(مناطق|نطاق) محد/i,
  },
  {
    // A reservation can be cancelled until 1 hour before the window opens
    // (order.service.ts, CANCELLATION_WINDOW_CLOSED), not until it ends.
    claim: 'a reservation can be cancelled until the window ends',
    pattern:
      /before the end of the pickup window|avant la fin du créneau|قبل انتهاء فترة الاستلام/i,
  },
  {
    claim: 'the customer confirms the handover alone',
    pattern: /swipe it|validez-la|وأكّده في التطبيق/i,
  },
] as const;

describe.each(Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>)('legal (%s)', locale => {
  const legal = MESSAGES[locale].legal;
  const text = strings(legal, '', [])
    .map(([, s]) => s)
    .join(' ')
    .replace(/\s+/g, ' ');

  it.each(LEGAL_FALSE_CLAIMS)('never says $claim', ({ pattern }) => {
    expect(text).not.toMatch(pattern);
  });

  it('numbers the terms from 1, with every subsection under its own section', () => {
    legal.termsAndConditions.sections.forEach((section, i) => {
      expect(section.heading.startsWith(`${i + 1}. `)).toBe(true);
      ('subsections' in section ? section.subsections : []).forEach((sub, j) => {
        if ('heading' in sub && sub.heading) {
          expect(sub.heading.startsWith(`${i + 1}.${j + 1} `)).toBe(true);
        }
      });
    });
  });
});
