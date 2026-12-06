import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import SecurityPage from '../page';

/**
 * Unlocking a locked account that the API refuses: the toast says it failed
 * (the server's reason, or "Could not unlock" when no answer came), never the
 * success line, which it once borrowed as its fallback.
 */

const mockToastError = jest.fn();
const mockToastSuccess = jest.fn();
jest.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: (...args: unknown[]) => mockToastSuccess(...args),
  },
}));

const unlock = jest.fn();
jest.mock('@/hooks/use-admin', () => ({
  useSecurityStats: () => ({ data: undefined, isLoading: false, isRefetchError: false }),
  useLockedAccounts: () => ({
    data: {
      data: {
        accounts: [
          {
            _id: '66a1b2c3d4e5f6789012ab01',
            firstName: 'Amira',
            lastName: 'Trabelsi',
            email: 'amira@example.tn',
            role: 'consumer',
            failedLoginAttempts: 5,
            accountLockedUntil: '2026-12-02T10:00:00.000Z',
          },
        ],
        total: 1,
      },
    },
    isLoading: false,
  }),
  useUnlockAccount: () => ({ mutateAsync: unlock, isPending: false }),
  useClearIpBlocks: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useFailedLoginAttempts: () => ({ data: undefined, isLoading: false }),
}));

jest.mock('@/components/dashboard/security/two-step-section', () => ({
  TwoStepSection: () => null,
}));
jest.mock('@/components/dashboard/security/sessions-list', () => ({
  SessionsList: () => null,
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale) =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <SecurityPage />
    </NextIntlClientProvider>,
  );

const unlockFirstRow = (locale: Locale) => {
  const t = MESSAGES[locale].adminSecurity.lockedAccounts;
  fireEvent.click(screen.getByRole('button', { name: t.unlock }));
  fireEvent.click(screen.getByRole('button', { name: t.unlockConfirm }));
};

describe('unlocking a locked account that fails', () => {
  it.each(['en', 'fr', 'ar'] as const)(
    'says it could not unlock when no answer came (%s), never the success line',
    async locale => {
      unlock.mockRejectedValueOnce(new Error('Network Error'));
      renderPage(locale);

      unlockFirstRow(locale);

      const t = MESSAGES[locale].adminSecurity.lockedAccounts;
      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
      expect(mockToastError).toHaveBeenCalledWith(t.unlockFailed, undefined);
      expect(t.unlockFailed).not.toBe(t.unlocked);
      expect(mockToastSuccess).not.toHaveBeenCalled();
    },
  );

  it("shows the server's reason and its reference when the API answered", async () => {
    unlock.mockRejectedValueOnce({
      response: {
        data: {
          code: 'USER_NOT_FOUND',
          message: 'This account no longer exists.',
          errorId: 'ERR-42',
        },
      },
    });
    renderPage('en');

    unlockFirstRow('en');

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith('This account no longer exists.', {
      description: 'Reference: ERR-42',
    });
  });
});
