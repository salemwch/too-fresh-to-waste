import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import MerchantProfilePage from '../page';

/**
 * The leaderboard switch on the merchant profile was English in every
 * language, and so was the line shown when saving it failed with no answer.
 * It now speaks the page's language; a refusal still shows the server's own
 * reason and its reference, and the switch goes back to where it was.
 */

const mockMutate = jest.fn();
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useUpdateLeaderboardPreference: () => ({ mutateAsync: mockMutate, isPending: false }),
}));
jest.mock('@/components/dashboard/merchant/password-change-section', () => ({
  PasswordChangeSection: () => null,
}));
jest.mock('@/services/user.service', () => ({ userService: {} }));

const mockPatchUser = jest.fn();
let mockUser: { firstName: string; leaderboardAnonymous?: boolean | null } = {
  firstName: 'Salma',
};
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: unknown) => unknown) =>
    select({ user: mockUser, patchUser: mockPatchUser }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const OLD_ENGLISH = [
  'Show my real name and photo',
  'Appears in the merchant rankings leaderboard',
  'Visit the Leaderboard page to set your initial preference.',
  'Failed to save preference. Please try again.',
];

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockUser = { firstName: 'Salma', leaderboardAnonymous: true };
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <MerchantProfilePage />
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].dashboard.merchantProfile.leaderboard;
}

function expectNoOldEnglish() {
  const text = document.body.textContent ?? '';
  for (const line of OLD_ENGLISH) expect(text).not.toContain(line);
}

describe.each(['fr', 'ar'] as const)('the leaderboard switch in %s', locale => {
  it('says what it does in the page language', () => {
    const t = renderIn(locale);
    expect(screen.getByText(t.title)).toBeInTheDocument();
    expect(screen.getByText(t.showRealName)).toBeInTheDocument();
    expect(screen.getByText(t.showRealNameHint)).toBeInTheDocument();
    expect(screen.queryByText(t.setFirst)).toBeNull();
    expectNoOldEnglish();
  });

  it('before a first choice, points to the leaderboard page in the page language', () => {
    mockUser = { firstName: 'Salma', leaderboardAnonymous: null };
    const t = renderIn(locale);
    expect(screen.getByText(t.setFirst)).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('a save with no answer says its own translated line, and goes back', async () => {
    mockMutate.mockRejectedValue(new Error('Network Error'));
    const t = renderIn(locale);

    fireEvent.click(screen.getByRole('switch', { name: t.showRealName }));

    expect(await screen.findByText(t.saveFailed)).toBeInTheDocument();
    expect(screen.queryByText('Network Error')).toBeNull();
    expect(mockPatchUser).toHaveBeenNthCalledWith(1, { leaderboardAnonymous: false });
    expect(mockPatchUser).toHaveBeenNthCalledWith(2, { leaderboardAnonymous: true });
    expectNoOldEnglish();
  });
});

it("a refused save shows the server's reason and its reference", async () => {
  mockMutate.mockRejectedValue({
    response: { status: 403, data: { message: 'Compte en pause.', errorId: 'ERR-9' } },
  });
  const t = renderIn('fr');

  fireEvent.click(screen.getByRole('switch', { name: t.showRealName }));

  expect(await screen.findByText('Compte en pause.')).toBeInTheDocument();
  expect(screen.getByText(fr.common.errorReference.replace('{id}', 'ERR-9'))).toBeInTheDocument();
  expect(screen.queryByText(t.saveFailed)).toBeNull();
});

describe('the switch, to assistive technology', () => {
  it.each([
    [true, 'false'],
    [false, 'true'],
  ] as const)(
    'anonymous %s: a switch named by its choice, checked %s, described by its hint',
    (anonymous, checked) => {
      mockUser = { firstName: 'Salma', leaderboardAnonymous: anonymous };
      const t = renderIn('ar');

      const toggle = screen.getByRole('switch', { name: t.showRealName });
      expect(toggle).toHaveAttribute('aria-checked', checked);
      expect(toggle).toHaveAccessibleDescription(t.showRealNameHint);
    },
  );

  it('is reached from the keyboard: a native button in the tab order', () => {
    const t = renderIn('fr');
    const toggle = screen.getByRole('switch', { name: t.showRealName });

    toggle.focus();

    expect(toggle).toHaveFocus();
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle).not.toHaveAttribute('tabindex', '-1');
    expect(toggle).toBeEnabled();
  });

  it('before a first choice, it is off and cannot be used yet', () => {
    mockUser = { firstName: 'Salma', leaderboardAnonymous: null };
    const t = renderIn('en');

    const toggle = screen.getByRole('switch', { name: t.showRealName });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeDisabled();
  });
});

describe('the knob, in Arabic (right to left)', () => {
  it.each([
    [false, 'justify-end'],
    [true, 'justify-start'],
  ] as const)(
    'anonymous %s: the knob is placed by flex alignment (%s), never by a translate-x',
    (anonymous, alignment) => {
      mockUser = { firstName: 'Salma', leaderboardAnonymous: anonymous };
      const t = renderIn('ar');

      const toggle = screen.getByRole('switch', { name: t.showRealName });
      // `justify-end` is the end of the track in both directions; a translate-x
      // moves right in Arabic too, so "on" pointed the wrong way.
      expect(toggle).toHaveClass(alignment);
      const placed = [toggle, ...toggle.querySelectorAll('*')].map(node => node.className);
      expect(placed.join(' ')).not.toMatch(/translate-x|left-\[/u);
    },
  );
});
