/**
 * babel/inline-sentry-conventions.js: Sentry's attribute-name imports become
 * string constants, and anything it cannot inline safely fails the build.
 *
 * check:release-bundle proves the module is gone from the real bundle; this
 * proves each inlined value is the one the import would have produced.
 */
import { join } from 'node:path';

import { transformSync } from '@babel/core';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../../babel/inline-sentry-conventions.js') as object;

const SOURCE = '@sentry/conventions/attributes';
const sentryCoreDir = join(
  require.resolve('@sentry/core/package.json', {
    paths: [join(require.resolve('@sentry/react-native/package.json'), '..')],
  }),
  '..',
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const attributes = require(require.resolve(SOURCE, { paths: [sentryCoreDir] })) as Record<
  string,
  unknown
>;
// A file inside @sentry/core, so the plugin resolves the copy that package really loads.
const filename = join(sentryCoreDir, 'build/esm/__inline_test__.js');

const transform = (code: string) =>
  transformSync(code, { filename, babelrc: false, configFile: false, plugins: [plugin] })?.code ??
  '';

describe('inline-sentry-conventions', () => {
  it('replaces named imports with the exact string each import would produce', () => {
    const out = transform(
      `import { HTTP_REQUEST_METHOD, URL_FULL as U } from '${SOURCE}';\nexport const pair = [HTTP_REQUEST_METHOD, U];`,
    );
    expect(out).not.toContain(SOURCE);
    // eslint-disable-next-line no-new-func
    const pair = new Function(`${out.replace('export const pair =', 'return')}`)() as string[];
    expect(pair).toEqual([attributes['HTTP_REQUEST_METHOD'], attributes['URL_FULL']]);
    expect(typeof attributes['HTTP_REQUEST_METHOD']).toBe('string');
  });

  it('turns a named re-export into an exported constant', () => {
    const out = transform(`export { URL_FULL } from '${SOURCE}';`);
    expect(out).not.toContain(SOURCE);
    expect(out).toContain(`export const URL_FULL = "${String(attributes['URL_FULL'])}"`);
  });

  it('leaves every other module alone', () => {
    const out = transform(`import { a } from '@sentry/conventions/op';\nimport b from 'x';`);
    expect(out).toContain('@sentry/conventions/op');
    expect(out).toContain("from 'x'");
  });

  it.each([
    [
      'a name the module does not export',
      `import { NOT_A_REAL_ATTRIBUTE } from '${SOURCE}';`,
      /no export named/,
    ],
    [
      'an object export, which would be copied per importer',
      `import { ATTRIBUTE_METADATA } from '${SOURCE}';`,
      /only strings and numbers/,
    ],
    ['a namespace import', `import * as all from '${SOURCE}';`, /only named imports/],
    ['a default import', `import all from '${SOURCE}';`, /only named imports/],
    ['export *', `export * from '${SOURCE}';`, /cannot be inlined/],
  ])('fails the build on %s', (_case, code, message) => {
    expect(() => transform(code)).toThrow(message);
  });

  it('inlines every import in the Sentry builds the app bundles', () => {
    // The real files, not a fixture: a new import shape in a Sentry upgrade
    // either inlines here or fails here, before it reaches a release.
    const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const roots = ['@sentry/core', '@sentry/browser-utils', '@sentry/browser', '@sentry/react'].map(
      pkg => join(require.resolve(`${pkg}/package.json`, { paths: [sentryCoreDir] }), '..'),
    );
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.m?js$/.test(entry.name) && fs.readFileSync(full, 'utf8').includes(SOURCE)) {
          importers.push(full);
        }
      }
    };
    roots.forEach(root => walk(join(root, 'build')));
    const esmImporters = importers.filter(file => /[\\/]esm[\\/]/.test(file));
    expect(esmImporters.length).toBeGreaterThan(0);
    for (const file of esmImporters) {
      const out =
        transformSync(fs.readFileSync(file, 'utf8'), {
          filename: file,
          babelrc: false,
          configFile: false,
          sourceType: 'module',
          plugins: [plugin],
        })?.code ?? '';
      expect(out).not.toMatch(new RegExp(`from ['"]${SOURCE}['"]`));
    }
  });
});
