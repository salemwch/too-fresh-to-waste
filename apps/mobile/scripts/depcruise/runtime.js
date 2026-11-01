/**
 * Runtime module-graph rules for apps/mobile/src. Type-only imports are left
 * out: Babel erases them, so they cost nothing at startup and cannot form a
 * cycle. ADR: docs/decisions/0003-mobile-dependency-rules.md
 *
 * A separate file because a `reachable` rule cannot filter edges by dependency
 * type: with type imports kept, `import type { RootState } from '@/store'` in
 * src/hooks/redux.ts makes every molecule using a Redux hook "reach" the app.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
const { TEST_FILES, options } = require('./shared');

module.exports = {
  forbidden: [
    {
      name: 'atoms-molecules-shallow',
      severity: 'error',
      comment:
        'Performance rule 5: atoms and molecules keep a shallow module graph. They never reach ' +
        'services, the toast helpers or the i18n instance (src/i18n/index.ts, which loads every ' +
        'locale file), directly or through another module. useTranslation from react-i18next ' +
        'and the leaf src/i18n/direction.ts are allowed.',
      from: {
        path: '^src/design-system/components/(atoms|molecules)/',
        pathNot: TEST_FILES,
      },
      to: {
        path: [
          '^src/services/',
          '^src/features/[^/]+/services/',
          '^src/utils/toast',
          '^src/i18n/index\\.ts$',
          '^src/i18n/locales/',
          'react-native-toast-message',
        ],
        reachable: true,
      },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'This module is part of an import cycle: a value can be undefined at import time ' +
        'depending on which file Metro reaches first. Break it with a leaf module both sides ' +
        'import.',
      from: {},
      to: { circular: true },
    },
  ],
  options: { ...options, tsPreCompilationDeps: false },
};
