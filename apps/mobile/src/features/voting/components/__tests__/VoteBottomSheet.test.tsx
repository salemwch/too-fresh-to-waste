/**
 * VoteBottomSheet - what it tells the voter their vote is worth.
 *
 * The weight appears twice, in the header and on the cast button, and both go
 * through a plural (Arabic has six forms) and are formatted in the reader's
 * language. In English "1,234 pts" reads the same either way, so the cases run
 * in French and Arabic.
 *
 * Number formatting runs in French: Node's ICU formats 'ar' with Latin digits
 * and a comma, the same as 'en', so Arabic cannot tell `toLocaleString()` from
 * `toLocaleString('ar')`. French groups with a narrow no-break space.
 */
import { render, screen } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { VoteBottomSheet } from '../VoteBottomSheet';

import type { PrizeOption } from '../../types/voting.types';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Icon: () => null,
  };
});

// The mutation is not under test: nothing here casts a vote.
jest.mock('../../hooks/useVoting', () => ({
  useVoteMutation: () => ({ mutate: jest.fn(), isPending: false }),
}));

const PRIZES: PrizeOption[] = [
  {
    _id: 'p1',
    name: 'Electric Scooter',
    description: 'A scooter',
    imageUrl: '',
    category: 'mobility',
    value: '1500 TND',
  },
];

const RAW_KEY = /^voting\.[A-Za-z_.]+$/u;

const renderSheet = (pointsSnapshot: number) =>
  render(
    <VoteBottomSheet visible onClose={jest.fn()} prizes={PRIZES} pointsSnapshot={pointsSnapshot} />,
  );

const fill = (template: string, formatted: string) => template.replace('{{formatted}}', formatted);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('in fr, a weight in the thousands', () => {
  const formatted = (1234).toLocaleString('fr');

  // Preconditions: French grouping differs from English and from this runtime's
  // default, so the cases can tell the two calls apart.
  it('is a case where the formatting is observable', () => {
    expect(formatted).not.toBe((1234).toLocaleString('en'));
    expect(formatted).not.toBe((1234).toLocaleString());
  });

  it('is grouped the French way on the cast button', async () => {
    await i18n.changeLanguage('fr');

    const { getByText, queryByText } = renderSheet(1234);

    expect(getByText(fill(fr.voting.castFinalVote_other, formatted))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('is grouped the French way in the header', async () => {
    await i18n.changeLanguage('fr');

    const { getByText } = renderSheet(1234);

    expect(getByText(fill(fr.voting.voteWeight_other, formatted))).toBeTruthy();
  });
});

describe('in ar, the cast button', () => {
  // "few" (3-10) is the form that differs from the rest, so the pair proves
  // the count reaches the plural rather than that some form renders.
  it.each([
    [5, ar.voting.castFinalVote_few],
    [11, ar.voting.castFinalVote_many],
  ])('reads %i points in the right plural form', async (points, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = renderSheet(points);

    expect(getByText(fill(template, points.toLocaleString('ar')))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('announces two points in the dual', async () => {
    await i18n.changeLanguage('ar');

    renderSheet(2);

    expect(screen.getByLabelText(ar.voting.a11yCastFinal_two)).toBeTruthy();
  });
});

describe('in ar, the header', () => {
  // The dual and the singular are whole phrases with no number in them, so a
  // missing count cannot produce either.
  it.each([
    [1, ar.voting.voteWeight_one],
    [2, ar.voting.voteWeight_two],
    [7, ar.voting.voteWeight_few],
  ])('says a weight of %i in its own form', async (points, template) => {
    await i18n.changeLanguage('ar');

    const { getByText } = renderSheet(points);

    expect(getByText(fill(template, points.toLocaleString('ar')))).toBeTruthy();
  });
});
