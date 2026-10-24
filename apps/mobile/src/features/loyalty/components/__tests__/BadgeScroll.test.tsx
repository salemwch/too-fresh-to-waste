/**
 * BadgeScroll - the earned and locked badges on the loyalty screen.
 *
 * Each badge's name comes from its metadata as an i18n key, and is translated
 * where it is drawn. A cell that rendered the key itself would show
 * "loyalty.badges.ecoWarrior.title" to every reader, so this renders the real
 * list in Arabic and checks the names a reader sees.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { BadgeScroll } from '../BadgeScroll';
import { BadgeType } from '../../types/loyalty.types';

import type { Badge } from '../../types/loyalty.types';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Icon: () => null,
  };
});

const earned = (type: BadgeType): Badge => ({
  type,
  earnedAt: '2026-10-01T10:00:00.000Z',
  // The server's English name; the cell must not need it.
  name: 'Eco Warrior',
  description: '',
  iconUrl: '',
});

const RAW_KEY = /^loyalty\.badges\.[A-Za-z_.]+$/u;

afterEach(async () => {
  await i18n.changeLanguage('en');
});

it.each([
  ['fr', fr.loyalty.badges.ecoWarrior.title],
  ['ar', ar.loyalty.badges.ecoWarrior.title],
])('in %s, names an earned badge in the reader language', async (locale, title) => {
  await i18n.changeLanguage(locale);

  const { getByText, queryByText } = render(
    <BadgeScroll earnedBadges={[earned(BadgeType.ECO_WARRIOR)]} />,
  );

  expect(getByText(title)).toBeTruthy();
  expect(queryByText('Eco Warrior')).toBeNull();
  expect(queryByText(RAW_KEY)).toBeNull();
});

// Locked badges are drawn from the same metadata, with no server name at all.
it('in ar, names the locked badges too', async () => {
  await i18n.changeLanguage('ar');

  const { getByText, queryByText } = render(
    <BadgeScroll earnedBadges={[earned(BadgeType.ECO_WARRIOR)]} />,
  );

  expect(getByText(ar.loyalty.badges.newcomer.title)).toBeTruthy();
  expect(getByText(ar.loyalty.badges.frequentSaver.title)).toBeTruthy();
  expect(getByText(ar.loyalty.badges.header)).toBeTruthy();
  expect(queryByText(RAW_KEY)).toBeNull();
});
