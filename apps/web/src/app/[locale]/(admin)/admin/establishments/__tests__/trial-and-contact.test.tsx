/**
 * Two shortcuts on the establishment sheet: a trial extended by 30 days in
 * one tap, and the merchant's email and phone as links that open the mail app
 * and the dialler, instead of text to copy.
 *
 * The trial goes through `useExtendEstablishmentTrial` with the same payload
 * the dialog sends (`ExtendTrialDto`: `extendByDays`, `sendNotification`);
 * the backend extends from the current end when it is still ahead, from now
 * otherwise (`EstablishmentManagementService.extendTrial`).
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { MISSING_VALUE } from '@/lib/format';
import { adminEstablishmentDetail } from '@/test-support/admin-establishment-fixtures';
import type { AdminEstablishmentDetail, ExtendTrialPayload } from '@/types/admin';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

interface MutateOptions {
  onSuccess?: () => void;
  onError?: () => void;
}

let mockDetail: AdminEstablishmentDetail;
let mockTrialPending = false;
/** How the trial request ends: the backend's answer. */
let mockTrialOutcome: 'success' | 'error' = 'success';
const mockExtend = jest.fn(
  (_vars: { id: string; payload: ExtendTrialPayload }, options?: MutateOptions) => {
    if (mockTrialOutcome === 'success') options?.onSuccess?.();
    if (mockTrialOutcome === 'error') options?.onError?.();
  },
);

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() }),
}));

jest.mock('@/hooks/use-admin', () => {
  const idle = () => ({ data: undefined, isLoading: false, mutate: jest.fn(), isPending: false });
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === '__esModule') return true;
        // The pending card is the way into the detail sheet.
        if (name === 'usePendingApprovals') {
          return () => ({ data: [mockDetail], isLoading: false });
        }
        if (name === 'useEstablishmentDetail') {
          return (id: string | null) => ({ data: id ? mockDetail : undefined, isLoading: false });
        }
        if (name === 'useExtendEstablishmentTrial') {
          return () => ({ mutate: mockExtend, isPending: mockTrialPending });
        }
        return idle;
      },
    },
  );
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockTrialPending = false;
  mockTrialOutcome = 'success';
  mockDetail = adminEstablishmentDetail({
    id: 'est-1',
    name: 'Boulangerie Lac',
    email: 'contact@boulangerie-lac.tn',
    phone: '+216 98 111 222',
    subscriptionStatus: 'trial',
    trialEndsAt: '2026-12-10T23:00:00.000Z',
    owner: { id: 'o', firstName: 'Salma', lastName: 'Trabelsi', email: 'salma@example.tn' },
  });
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function openDetail(locale: Locale = 'en') {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminEstablishmentsPage />
    </NextIntlClientProvider>,
  );
  const t = MESSAGES[locale].dashboard.admin.establishments;
  fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
  return within(screen.getByRole('dialog'));
}

describe('One-tap trial extension', () => {
  it.each([
    ['en', '+30 days'],
    ['fr', '+30 jours'],
    ['ar', '+30 يومًا'],
  ] as const)('in %s, extends the trial by 30 days and says so', (locale, label) => {
    const sheet = openDetail(locale);

    fireEvent.click(sheet.getByRole('button', { name: label }));

    expect(mockExtend).toHaveBeenCalledTimes(1);
    expect(mockExtend).toHaveBeenCalledWith(
      { id: 'est-1', payload: { extendByDays: 30, sendNotification: true } },
      expect.any(Object),
    );
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('names the days in the confirmation', () => {
    const sheet = openDetail();

    fireEvent.click(sheet.getByRole('button', { name: '+30 days' }));

    expect(toast.success).toHaveBeenCalledWith('Trial extended by 30 days.');
  });

  it('says the trial was not extended when the backend refuses, and stays open', () => {
    mockTrialOutcome = 'error';
    const sheet = openDetail();

    fireEvent.click(sheet.getByRole('button', { name: '+30 days' }));

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      en.dashboard.admin.establishments.detail.extendTrialFailed,
      expect.objectContaining({ duration: Infinity }),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('cannot be tapped twice while the first extension is on its way', () => {
    mockTrialPending = true;
    const sheet = openDetail();

    const button = sheet.getByRole('button', { name: '+30 days' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mockExtend).not.toHaveBeenCalled();
  });

  it.each(['paid', 'suspended'] as const)(
    'is offered only on a trial, not on a %s plan (the dialog stays)',
    subscriptionStatus => {
      mockDetail = { ...mockDetail, subscriptionStatus };
      const sheet = openDetail();

      expect(sheet.queryByRole('button', { name: '+30 days' })).toBeNull();
      expect(
        sheet.getByRole('button', { name: en.dashboard.admin.establishments.detail.extendTrial }),
      ).toBeInTheDocument();
    },
  );

  it('the dialog says the same when it extends', () => {
    const sheet = openDetail();
    fireEvent.click(
      sheet.getByRole('button', { name: en.dashboard.admin.establishments.detail.extendTrial }),
    );
    const dialog = screen.getAllByRole('dialog').at(-1) as HTMLElement;

    fireEvent.click(
      within(dialog).getByRole('button', {
        name: en.dashboard.admin.establishments.extendTrial.confirm,
      }),
    );

    expect(mockExtend).toHaveBeenCalledWith(
      { id: 'est-1', payload: expect.objectContaining({ extendByDays: 30 }) },
      expect.any(Object),
    );
    expect(toast.success).toHaveBeenCalledWith('Trial extended by 30 days.');
  });
});

describe('Contact links', () => {
  it('opens the mail app on the shop and the owner, and the dialler on the phone', () => {
    const sheet = openDetail();

    expect(sheet.getByRole('link', { name: 'contact@boulangerie-lac.tn' })).toHaveAttribute(
      'href',
      'mailto:contact@boulangerie-lac.tn',
    );
    // Spaces would break the number on some diallers: digits and the `+` only.
    expect(sheet.getByRole('link', { name: '+216 98 111 222' })).toHaveAttribute(
      'href',
      'tel:+21698111222',
    );
    expect(sheet.getByRole('link', { name: 'Salma Trabelsi · salma@example.tn' })).toHaveAttribute(
      'href',
      'mailto:salma@example.tn',
    );
  });

  it('links nothing when the shop left no email or phone', () => {
    mockDetail = { ...mockDetail, email: '', phone: '' };
    const sheet = openDetail();

    expect(sheet.queryByRole('link', { name: /@boulangerie-lac/ })).toBeNull();
    expect(sheet.queryByRole('link', { name: /98 111/ })).toBeNull();
    expect(sheet.queryAllByRole('link', { name: MISSING_VALUE })).toHaveLength(0);
  });
});
