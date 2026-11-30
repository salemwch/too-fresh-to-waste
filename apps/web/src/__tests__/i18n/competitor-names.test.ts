/**
 * The public site never names a competitor (owner rule, 2026-11-30).
 *
 * The companies page and the surprise-bag post named one, in all three
 * locales, and nothing in the build reads a sentence. This reads every file
 * the site ships text from: the messages, the blog posts, the source and
 * `public/`. Comparison wording ("anti-waste app in Tunisia") needs no name.
 */
import fs from 'fs';
import path from 'path';

import { sourceFilesUnder } from '@/test-support/translation-keys';

const COMPETITOR = /too\s*good\s*to\s*go|toogoodtogo|\btgtg\b/i;

const TEXT_FILES = /\.(tsx?|json|mdx?|txt|xml|html|webmanifest)$/;
const WEB_ROOT = path.join(__dirname, '..', '..', '..');

const files = ['src', 'public'].flatMap(dir =>
  sourceFilesUnder(path.join(WEB_ROOT, dir), TEXT_FILES),
);

describe('competitor names', () => {
  it('has the messages, the posts and the source to check', () => {
    const relative = files.map(file => path.relative(WEB_ROOT, file).split(path.sep).join('/'));
    expect(relative).toEqual(
      expect.arrayContaining([
        'src/messages/fr.json',
        'src/messages/en.json',
        'src/messages/ar.json',
        'src/content/blog/fr/qu-est-ce-qu-un-panier-surprise.mdx',
        'src/app/[locale]/layout.tsx',
      ]),
    );
  });

  it('never names one in shipped text', () => {
    // Whitespace folded: MDX wraps prose, so a name can straddle a line break.
    const offending = files
      .filter(file => COMPETITOR.test(fs.readFileSync(file, 'utf8').replace(/\s+/g, ' ')))
      .map(file => path.relative(WEB_ROOT, file).split(path.sep).join('/'));
    expect(offending).toEqual([]);
  });
});
