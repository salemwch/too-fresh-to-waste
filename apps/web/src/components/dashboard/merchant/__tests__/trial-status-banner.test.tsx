import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { UserRole } from '@foodwaste/shared';

import ar from '../../../../messages/ar.json';
import en from '../../../../messages/en.json';
import fr from '../../../../messages/fr.json';
import { useAuthStore } from '@/lib/auth';
import { TrialStatusBanner } from '../trial-status-banner';

/**
 * Only the owner pays for a plan: POST /subscription/initiate is MERCHANT only.
 * The banner sits in the merchant shell, so a location manager saw it on every
 * page, Payments included, with a "Choose Your Plan" button that opened a
 * checkout the server refuses (403). A location manager now reads who renews
 * the plan instead; the owner keeps the button.
 */

const TODAY = Date.UTC(2026, 10, 4);
const DAY = 24 * 60 * 60 * 1000;

let establishment: Record<string, unknown> | undefined;

jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({ data: establishment }),
}));
jest.mock('@/hooks/useClock', () => ({ useToday: () => TODAY }));
jest.mock('../subscription-modal', () => ({
  SubscriptionModal: ({ open }: { open: boolean }) => (open ? <div role='dialog' /> : null),
}));

const STATES: Array<[string, Record<string, unknown>]> = [
  ['suspended', { subscriptionStatus: 'suspended' }],
  [
    'paid, ending in three days',
    { subscriptionStatus: 'paid', subscriptionExpiresAt: new Date(TODAY + 3 * DAY).toISOString() },
  ],
  [
    'trial, ending in three days',
    { subscriptionStatus: 'trial', trialEndsAt: new Date(TODAY + 3 * DAY).toISOString() },
  ],
];

const MESSAGES = { en, fr, ar } as const;

function renderAs(role: UserRole, locale: keyof typeof MESSAGES = 'en') {
  useAuthStore.setState({ user: { role } as never });
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <TrialStatusBanner />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe.each(STATES)('the plan banner when the subscription is %s', (_state, fields) => {
  beforeEach(() => {
    establishment = { _id: 'est-sousse', ...fields };
  });

  it('offers the owner the plan button', () => {
    renderAs(UserRole.MERCHANT);

    expect(screen.getByRole('button', { name: en.subscription.choosePlan })).toBeInTheDocument();
    expect(screen.queryByText(en.subscription.ownerChoosesPlan)).not.toBeInTheDocument();
  });

  it('tells a location manager who renews it, with no button to a refused checkout', () => {
    renderAs(UserRole.LOCATION_MANAGER);

    expect(screen.getByText(en.subscription.ownerChoosesPlan)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('says so to a location manager in %s too', locale => {
    renderAs(UserRole.LOCATION_MANAGER, locale);

    expect(screen.getByText(MESSAGES[locale].subscription.ownerChoosesPlan)).toBeInTheDocument();
  });
});

it('shows nothing to anyone while the establishment is not loaded', () => {
  establishment = undefined;
  const { container } = renderAs(UserRole.LOCATION_MANAGER);

  expect(container).toBeEmptyDOMElement();
});
