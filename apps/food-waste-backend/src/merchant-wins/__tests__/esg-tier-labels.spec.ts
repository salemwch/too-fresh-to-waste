/**
 * The My wins page labels each milestone by the tier name the server sends
 * (`t(`tiers.${name}`)`), a key built at runtime that the web key checks
 * cannot see. A tier added or renamed here with no label would render as a
 * raw key in every language; this holds the two sides together.
 */
import { readFileSync } from 'node:fs';

import { repoPath } from '../../../test/helpers/repo-path';
import { ESG_TIERS } from '../../sustainability/services/sustainability.service';

const LOCALES = ['en', 'fr', 'ar'] as const;

describe('every ESG tier has a My wins label', () => {
  it.each(LOCALES)('in %s', locale => {
    const messages = JSON.parse(
      readFileSync(repoPath('apps', 'web', 'src', 'messages', `${locale}.json`), 'utf8'),
    ) as { dashboard: { merchantWins: { tiers: Record<string, unknown> } } };
    const labels = messages.dashboard.merchantWins.tiers;

    for (const tier of ESG_TIERS) {
      expect(typeof labels[tier.name]).toBe('string');
    }
    expect(Object.keys(labels).sort()).toEqual(ESG_TIERS.map(t => t.name).sort());
  });
});
