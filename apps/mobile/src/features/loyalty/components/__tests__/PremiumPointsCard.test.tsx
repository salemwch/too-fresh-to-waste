/**
 * PremiumPointsCard Component - Unit Tests
 * Tests the voting star animation presence, visibility, and reset behavior.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

// ---------------------------------------------------------------------------
// Mock dependencies
// ---------------------------------------------------------------------------
jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MockText = ({ children, style }: { children?: unknown; style?: any }) =>
    mockReact.createElement(mockRN.Text, { style }, children as React.ReactNode);
  const MockIcon = () => mockReact.createElement(mockRN.View, null);
  const MockAvatar = () => mockReact.createElement(mockRN.View, { testID: 'avatar' });
  return { Text: MockText, Icon: MockIcon, Avatar: MockAvatar };
});

jest.mock('@/design-system/providers', () => ({
  useTheme: () => ({
    colors: { primary: '#1E4448', surface: '#FFFFFF', onSurfaceVariant: '#888' },
  }),
}));

// The card reads identity through useCurrentUser, not Redux directly. Mocking
// the hook (rather than wrapping in a QueryClientProvider) keeps this a unit
// test of the card: no real /auth/me, and none of apiClient → i18n → mmkv is
// pulled into the module graph just to render a name.
jest.mock('@/features/auth/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: {
      firstName: 'John',
      lastName: 'Doe',
      profileImage: null,
      avatar: null,
    },
    isRefreshing: false,
    isFresh: true,
  }),
}));

jest.mock('../../constants/tiers', () => ({
  getTierConfig: () => ({
    name: 'Silver',
    labelKey: 'loyalty.tiers.silver',
    gradientStart: '#C0C0C0',
    gradientEnd: '#E0E0E0',
    textColor: '#333',
    minPoints: 500,
    multiplier: 1.5,
    icon: 'star',
  }),
  getTierProgress: () => 0.6,
  getPointsToNextTier: () => 200,
  // The real one: the badge text is what these tests read.
  tierLabel:
    jest.requireActual<typeof import('../../constants/tiers')>('../../constants/tiers').tierLabel,
}));

// Records the props the card gives the counter, so a test can read its role.
const mockCounterProps = jest.fn<void, [{ value: number; variant?: string }]>();

jest.mock('../AnimatedCounter', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    AnimatedCounter: (props: { value: number; variant?: string }) => {
      mockCounterProps(props);
      return mockReact.createElement(
        mockRN.Text,
        { testID: 'animated-counter' },
        String(props.value),
      );
    },
  };
});

// ---------------------------------------------------------------------------
// Import component after mocks
// ---------------------------------------------------------------------------
import { PremiumPointsCard } from '../PremiumPointsCard';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('PremiumPointsCard', () => {
  const defaultProps = {
    availablePoints: 1500,
    lifetimePointsEarned: 3000,
    currentTier: 'Silver' as const,
  };

  it('renders card with points and tier', () => {
    const { getByText, getByTestId } = render(<PremiumPointsCard {...defaultProps} />);

    expect(getByTestId('animated-counter')).toBeTruthy();
    expect(getByText('Available points')).toBeTruthy();
    expect(getByText('Silver')).toBeTruthy();
  });

  it('shows the points as the headline figure of the card (the stat role)', () => {
    mockCounterProps.mockClear();
    render(<PremiumPointsCard {...defaultProps} />);

    expect(mockCounterProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: 1500, variant: 'stat' }),
    );
  });

  // In English the label and the server's value read the same, so these run in
  // French and Arabic, where printing `currentTier` as is would show.
  describe.each([
    ['fr', fr.loyalty.tiers.silver],
    ['ar', ar.loyalty.tiers.silver],
  ])('in %s', (locale, label) => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each(['Silver', 'silver'])('names the tier %p in the reader language', async tier => {
      await i18n.changeLanguage(locale);

      const { getByText, queryByText } = render(
        <PremiumPointsCard {...defaultProps} currentTier={tier as 'Silver'} />,
      );

      expect(label).not.toBe('Silver');
      expect(getByText(label)).toBeTruthy();
      expect(queryByText(tier)).toBeNull();
    });
  });

  it('names a tier this build does not know by the name the server sent, not Bronze', () => {
    const { getByText, queryByText } = render(
      <PremiumPointsCard {...defaultProps} currentTier={'Diamond' as 'Silver'} />,
    );

    expect(getByText('Diamond')).toBeTruthy();
    expect(queryByText('Bronze')).toBeNull();
  });

  it('renders user name from the current-user hook', () => {
    const { getByText } = render(<PremiumPointsCard {...defaultProps} />);
    expect(getByText('John')).toBeTruthy();
    expect(getByText('Doe')).toBeTruthy();
  });

  it('shows progress caption with points to next tier', () => {
    const { getByText } = render(<PremiumPointsCard {...defaultProps} />);
    expect(getByText('200 pts to next tier')).toBeTruthy();
  });

  // ── Voting Star Tests ──

  it('does NOT show star when votingLive is false', () => {
    const { queryByText } = render(<PremiumPointsCard {...defaultProps} votingLive={false} />);
    expect(queryByText('⭐')).toBeNull();
  });

  it('does NOT show star when votingLive is undefined', () => {
    const { queryByText } = render(<PremiumPointsCard {...defaultProps} />);
    expect(queryByText('⭐')).toBeNull();
  });

  it('shows star when votingLive is true', () => {
    const { getByText } = render(<PremiumPointsCard {...defaultProps} votingLive={true} />);
    expect(getByText('⭐')).toBeTruthy();
  });

  it('hides star when votingLive changes from true to false', () => {
    const { rerender, queryByText } = render(
      <PremiumPointsCard {...defaultProps} votingLive={true} />,
    );

    expect(queryByText('⭐')).toBeTruthy();

    rerender(<PremiumPointsCard {...defaultProps} votingLive={false} />);

    expect(queryByText('⭐')).toBeNull();
  });

  it('shows star again when votingLive changes from false to true', () => {
    const { rerender, queryByText, getByText } = render(
      <PremiumPointsCard {...defaultProps} votingLive={false} />,
    );

    expect(queryByText('⭐')).toBeNull();

    rerender(<PremiumPointsCard {...defaultProps} votingLive={true} />);

    expect(getByText('⭐')).toBeTruthy();
  });
});
