/**
 * The inbox logo (`public/bimi/logo.svg`), named by the `default._bimi` DNS
 * record. Mailbox providers reject the whole BIMI record when the file breaks
 * the SVG Tiny Portable/Secure profile, and nothing else checks it: the page
 * never renders it, and a browser draws an invalid file without complaint.
 *
 * Profile: https://datatracker.ietf.org/doc/draft-svg-tiny-ps-abrotman/
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const WEB_ROOT = join(__dirname, '..', '..', '..');
const LOGO_PATH = join(WEB_ROOT, 'public', 'bimi', 'logo.svg');
const BRAND_LEAF_PATH = join(WEB_ROOT, '..', 'mobile', 'src', 'assets', 'images', 'green-logo.svg');

const logo = readFileSync(LOGO_PATH, 'utf8');
const rootTag = /<svg\b[^>]*>/.exec(logo)?.[0] ?? '';
const pathData = (svg: string): string[] =>
  Array.from(svg.matchAll(/<path\b[^>]*\sd="([^"]+)"/g), match => match[1] ?? '');

describe('BIMI inbox logo', () => {
  it('declares the SVG Tiny PS profile on the root element', () => {
    expect(rootTag).toMatch(/\sversion="1\.2"/);
    expect(rootTag).toMatch(/\sbaseProfile="tiny-ps"/);
    expect(rootTag).toMatch(/\sxmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  });

  it('puts no x or y on the root element', () => {
    expect(rootTag).not.toMatch(/\s(x|y)="/);
  });

  it('is square, the shape every inbox crops to', () => {
    const viewBox = /\sviewBox="([^"]+)"/.exec(rootTag)?.[1]?.split(/\s+/).map(Number) ?? [];
    expect(viewBox).toHaveLength(4);
    expect(viewBox[2]).toBeGreaterThan(0);
    expect(viewBox[2]).toBe(viewBox[3]);
  });

  it('names the brand in a title, the first child of the root', () => {
    expect(logo).toMatch(/<svg\b[^>]*>\s*<title>Too Fresh To Waste<\/title>/);
  });

  it('has a solid background over the whole square, so no inbox shows through', () => {
    expect(logo).toMatch(/<rect width="1200" height="1200" fill="#[0-9A-Fa-f]{6}"\/>/);
  });

  it.each(['<script', '<style', '<image', '<foreignObject', '<a ', 'href=', '<animate', '<set '])(
    'contains nothing the profile forbids: %s',
    forbidden => {
      expect(logo).not.toContain(forbidden);
    },
  );

  it('stays under the 32 KB the providers accept', () => {
    expect(statSync(LOGO_PATH).size).toBeLessThan(32 * 1024);
  });

  it('draws the brand leaf exactly as the app does', () => {
    expect(pathData(logo)).toEqual(pathData(readFileSync(BRAND_LEAF_PATH, 'utf8')));
  });
});
