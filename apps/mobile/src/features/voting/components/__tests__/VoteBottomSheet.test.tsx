/**
 * VoteBottomSheet - one person, one vote.
 *
 * Points rank a season's players; since 2026-11-18 they no longer weight a
 * vote (owner decision, `big-prize-half-year-seasons.md`). The sheet used to
 * say "Your vote carries 1,234 pts" in its header and on its cast button; a
 * voter reading that would believe the opposite of how the tally counts. So
 * the cases check, in every language, that the sheet says one person one vote
 * and shows no points anywhere, and that a refusal reaches the voter in one
 * alert with the server's own message.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, PixelRatio } from 'react-native';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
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

const mockMutate = jest.fn();
jest.mock('../../hooks/useVoting', () => ({
  useVoteMutation: () => ({ mutate: mockMutate, isPending: false }),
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
/** Any vote weight: "pts", "pt", "points", "نقطة", "نقاط", "نقطتان". */
const POINTS = /\bpts?\b|points?|نقط|نقاط/iu;

const renderSheet = () => render(<VoteBottomSheet visible onClose={jest.fn()} prizes={PRIZES} />);

afterEach(async () => {
  mockMutate.mockReset();
  await i18n.changeLanguage('en');
});

describe.each([
  ['en', en.voting],
  ['fr', fr.voting],
  ['ar', ar.voting],
])('in %s', (language, copy) => {
  it('says one person, one vote, and shows no vote weight', async () => {
    await i18n.changeLanguage(language);

    const { getByText, queryByText, unmount } = renderSheet();

    expect(getByText(copy.onePersonOneVote)).toBeTruthy();
    expect(getByText(copy.castMyVote)).toBeTruthy();
    expect(screen.getByLabelText(copy.a11yCastMyVote)).toBeTruthy();
    expect(queryByText(POINTS)).toBeNull();
    expect(screen.queryByLabelText(POINTS)).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
    unmount();
  });
});

describe('casting', () => {
  it('sends the chosen prize', () => {
    renderSheet();

    fireEvent.press(screen.getByText('Electric Scooter'));
    fireEvent.press(screen.getByText(en.voting.castMyVote));

    expect(mockMutate).toHaveBeenCalledWith('p1', expect.any(Object));
  });

  // Every refusal (already voted, not enough bags, voting closed) carries the
  // server's message in the request's language; there is no special alert left.
  it.each([
    ['ALREADY_VOTED', 'You have already voted in this season.'],
    ['SNAPSHOT_NOT_READY', 'Voting is being prepared. Please try again in a few minutes.'],
  ])('shows the server message for %s in one alert', (code, message) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockMutate.mockImplementation(
      (_prizeId: string, options: { onError: (error: Error) => void }) => {
        options.onError(Object.assign(new Error(message), { code }));
      },
    );
    renderSheet();

    fireEvent.press(screen.getByText('Electric Scooter'));
    fireEvent.press(screen.getByText(en.voting.castMyVote));

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(en.voting.voteFailedTitle, message);
    alert.mockRestore();
  });

  it('falls back to our own copy when the server sent no message', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockMutate.mockImplementation(
      (_prizeId: string, options: { onError: (error: Error) => void }) => {
        options.onError(new Error(''));
      },
    );
    renderSheet();

    fireEvent.press(screen.getByText('Electric Scooter'));
    fireEvent.press(screen.getByText(en.voting.castMyVote));

    expect(alert).toHaveBeenCalledWith(en.voting.voteFailedTitle, en.voting.voteFailedBody);
    alert.mockRestore();
  });
});

describe('prize pictures', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks for a Cloudinary prize picture at the thumbnail size, not the original', () => {
    jest.spyOn(PixelRatio, 'getPixelSizeForLayoutSize').mockImplementation(dp => dp * 3);
    const original = 'https://res.cloudinary.com/tftw/image/upload/v1712/prizes/scooter.jpg';

    render(
      <VoteBottomSheet
        visible
        onClose={jest.fn()}
        prizes={[{ ...(PRIZES[0] as PrizeOption), imageUrl: original }]}
      />,
    );

    const image = screen.getByTestId('prize-thumbnail-image');
    expect((image.props as { source: { uri: string } }).source.uri).toBe(
      'https://res.cloudinary.com/tftw/image/upload/c_limit,w_200/f_webp/q_auto/v1712/prizes/scooter.jpg',
    );
  });

  it('shows the trophy for a prize with no picture', () => {
    renderSheet();

    expect(screen.getByTestId('prize-thumbnail-placeholder')).toBeTruthy();
  });
});
