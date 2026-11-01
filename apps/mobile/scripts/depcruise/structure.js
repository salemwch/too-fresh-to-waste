/**
 * Source layering rules for apps/mobile/src, type imports included.
 * ADR: docs/decisions/0003-mobile-dependency-rules.md
 *
 * `pnpm check:deps` runs this file and runtime.js, each against its own
 * `*.known-violations.json` here: a listed violation is reported as ignored,
 * any other one fails. After fixing a listed one, run
 * `pnpm check:deps:baseline` so it cannot come back unnoticed.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
const { TEST_FILES, options } = require('./shared');

module.exports = {
  forbidden: [
    {
      name: 'ds-not-to-app-layers',
      severity: 'error',
      comment:
        'The design system is the bottom layer: it never imports features, screens, navigation ' +
        'or the Redux store, not even a type. Take the value as a prop, move the type down, or ' +
        'move the component out of design-system.',
      from: { path: '^src/design-system/', pathNot: TEST_FILES },
      to: { path: '^src/(features|screens|navigation|store)/' },
    },
    {
      name: 'alias-must-resolve',
      severity: 'error',
      comment:
        'An @/ or @foodwaste/shared import did not resolve through tsconfig.json paths, so no ' +
        'rule can see where it goes. Fix the import or the tsconfig paths.',
      from: {},
      to: { couldNotResolve: true, path: '^(@/|@foodwaste/shared)' },
    },
  ],
  options,
};
