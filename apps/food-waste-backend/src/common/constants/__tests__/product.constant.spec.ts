/**
 * One copy of the product's identity: `PRODUCT_NAME` and
 * `PRODUCT_WEBSITE_URL` (product.constant.ts). The referral link once wrote
 * the website out a second time (loyalty.controller.ts), so a change of domain
 * would have left referral links on the old one; the email sender, payment
 * descriptions and the startup log each wrote the name. These fail on any
 * other copy in the backend's code, anywhere in a string (a subject, a
 * footer, an SMS); a comment or a test may still name them.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

import { PRODUCT_NAME, PRODUCT_WEBSITE_URL } from '../product.constant';

const SRC = join(__dirname, '..', '..', '..');
const HOME = 'common/constants/product.constant.ts';

/**
 * Copies of the name not yet reading PRODUCT_NAME, each with its reason.
 * Remove an entry when its file adopts the constant.
 */
const NAME_COPIES_PENDING = new Map<string, string>();

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return ['__tests__', 'node_modules', 'test'].includes(entry) ? [] : sourceFiles(path);
    }
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

/** Every source file, by its path under src, with its code minus comments. */
const CODE = sourceFiles(SRC).map(file => ({
  path: relative(SRC, file).split(sep).join('/'),
  code: readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, ''),
}));

/** The name in any string: identifiers cannot hold its spaces, so code minus comments is strings. */
const NAME = /Too Fresh To Waste/;

const filesMatching = (pattern: RegExp): string[] =>
  CODE.filter(file => file.path !== HOME && pattern.test(file.code)).map(file => file.path);

describe('the product identity', () => {
  it('is the real product', () => {
    expect(PRODUCT_NAME).toBe('Too Fresh To Waste');
    expect(PRODUCT_WEBSITE_URL).toBe('https://toofreshtowaste.com');
  });

  it('the website is written once; every other place reads PRODUCT_WEBSITE_URL', () => {
    // The site itself, not a subdomain (api., admin.) or an email address.
    expect(filesMatching(/https:\/\/toofreshtowaste\.com(?![\w.-])/)).toEqual([]);
  });

  it('the name is written once; every other place reads PRODUCT_NAME', () => {
    // Anywhere in the code once comments are gone: a subject, a footer, a sentence.
    const copies = filesMatching(NAME).filter(path => !NAME_COPIES_PENDING.has(path));
    expect(copies).toEqual([]);
  });

  it('lists only pending copies that still exist', () => {
    const named = new Set(filesMatching(NAME));
    expect([...NAME_COPIES_PENDING.keys()].filter(path => !named.has(path))).toEqual([]);
  });
});
