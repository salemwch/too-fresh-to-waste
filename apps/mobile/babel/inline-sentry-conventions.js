/**
 * Babel plugin: replaces `import { X } from '@sentry/conventions/attributes'`
 * with `const X = '<value>'`, so the module itself never reaches the bundle.
 *
 * WHY
 * ---
 * @sentry/core, browser-utils and friends import a few dozen attribute-name
 * strings from @sentry/conventions/attributes (26 in the mobile bundle today).
 * That module also defines ATTRIBUTE_METADATA and ATTRIBUTE_TYPE - ~280 KB of
 * object literals describing every OpenTelemetry attribute - and Metro has no
 * tree shaking, so all of it shipped, 313 KB of the release JS, and was built
 * at launch when @sentry/core loaded.
 *
 * SAFETY
 * ------
 * The values are read at build time from the same copy the importing file
 * would load (resolved from that file), so the inlined string is the one the
 * import would have produced. An ES import of a constant cannot change after
 * load, so `const` is the same binding semantics. Anything this plugin cannot
 * prove safe fails the build instead of being guessed at:
 *   - a name the module does not export
 *   - a value that is not a string or number (inlining an object would copy
 *     it per importer and break identity)
 *   - a namespace import or `export *` (unbounded set of names)
 * A CommonJS `require` of the module is left alone; check:release-bundle fails
 * if the module reaches the bundle by any route.
 *
 * Wired in babel.config.js; guarded by src/__tests__/inlineSentryConventions.test.ts.
 */
'use strict';

const path = require('node:path');

const SOURCE = '@sentry/conventions/attributes';
const modulesByPath = new Map();

function attributesFor(filename) {
  const from = filename ? path.dirname(filename) : process.cwd();
  const resolved = require.resolve(SOURCE, { paths: [from] });
  if (!modulesByPath.has(resolved)) modulesByPath.set(resolved, require(resolved));
  return modulesByPath.get(resolved);
}

module.exports = function inlineSentryConventions({ types: t }) {
  const inlinedValue = (nodePath, attributes, name) => {
    if (!Object.prototype.hasOwnProperty.call(attributes, name)) {
      throw nodePath.buildCodeFrameError(`${SOURCE} has no export named ${name}`);
    }
    const value = attributes[name];
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw nodePath.buildCodeFrameError(
        `${SOURCE} export ${name} is a ${typeof value}; only strings and numbers are inlined`,
      );
    }
    return t.valueToNode(value);
  };

  const importedName = spec => (t.isIdentifier(spec) ? spec.name : spec.value);

  return {
    name: 'inline-sentry-conventions',
    visitor: {
      Program(programPath, state) {
        let changed = false;
        for (const statement of programPath.get('body')) {
          const { node } = statement;
          if (!node.source || node.source.value !== SOURCE) continue;

          if (statement.isExportAllDeclaration()) {
            throw statement.buildCodeFrameError(`export * from '${SOURCE}' cannot be inlined`);
          }
          const attributes = attributesFor(state.filename);

          if (statement.isImportDeclaration()) {
            const declarators = node.specifiers.map(spec => {
              if (!t.isImportSpecifier(spec)) {
                throw statement.buildCodeFrameError(
                  `only named imports from '${SOURCE}' can be inlined`,
                );
              }
              const value = inlinedValue(statement, attributes, importedName(spec.imported));
              return t.variableDeclarator(t.identifier(spec.local.name), value);
            });
            // A bare `import '...'` runs nothing worth keeping: the module only defines constants.
            if (declarators.length === 0) statement.remove();
            else statement.replaceWith(t.variableDeclaration('const', declarators));
            changed = true;
          } else if (statement.isExportNamedDeclaration()) {
            const declarators = node.specifiers.map(spec => {
              if (!t.isExportSpecifier(spec)) {
                throw statement.buildCodeFrameError(
                  `only named re-exports from '${SOURCE}' can be inlined`,
                );
              }
              const value = inlinedValue(statement, attributes, importedName(spec.local));
              return t.variableDeclarator(t.identifier(importedName(spec.exported)), value);
            });
            statement.replaceWith(
              t.exportNamedDeclaration(t.variableDeclaration('const', declarators)),
            );
            changed = true;
          }
        }
        // The import bindings were replaced by consts; let later plugins see the new bindings.
        if (changed) programPath.scope.crawl();
      },
    },
  };
};
