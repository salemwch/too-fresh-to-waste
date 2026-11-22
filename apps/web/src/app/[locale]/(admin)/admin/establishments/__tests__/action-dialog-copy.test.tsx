/**
 * Every action an admin takes on a store (approve, reject, suspend,
 * reactivate) opens a confirmation whose title, description and button come
 * from the locale file. The keys used to be built from the action name at
 * runtime and cast, so nothing noticed that `confirmReactivate` existed in no
 * locale: the dialog showed `dashboard.admin.establishments.confirmReactivate.title`.
 *
 * The status and type filters are translated too.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { AdminEstablishment } from '@/types/admin';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let mockDetail: AdminEstablishment;

jest.mock('@/hooks/use-admin', () => {
  const idle = () => ({ data: undefined, isLoading: false, mutate: jest.fn(), isPending: false });
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === '__esModule') return true;
        // The pending card is the way into the review sheet; the sheet reads
        // the detail, whose status decides which action it offers.
        if (name === 'usePendingApprovals') {
          return () => ({ data: [{ ...mockDetail, status: 'pending' }], isLoading: false });
        }
        if (name === 'useEstablishmentDetail') {
          return (id: string | null) => ({ data: id ? mockDetail : undefined, isLoading: false });
        }
        return idle;
      },
    },
  );
});

const establishment = (status: string): AdminEstablishment => ({
  id: 'a',
  name: 'Shop a',
  type: 'bakery' as AdminEstablishment['type'],
  status: status as AdminEstablishment['status'],
  isVerified: true,
  isActive: status === 'active',
  createdAt: '2026-11-09T10:00:00.000Z',
  updatedAt: '2026-11-09T10:00:00.000Z',
});

/** Each action, the store status that offers it, and the copy its dialog shows. */
const ACTIONS = [
  { action: 'approve', status: 'pending', copy: 'confirmApprove', reason: false },
  { action: 'reject', status: 'pending', copy: 'confirmReject', reason: true },
  { action: 'suspend', status: 'active', copy: 'confirmSuspend', reason: true },
  { action: 'reactivate', status: 'suspended', copy: 'confirmReactivate', reason: false },
] as const;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <AdminEstablishmentsPage />
    </NextIntlClientProvider>,
  );
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].dashboard.admin.establishments;

  it.each(ACTIONS)(
    '$action opens a confirmation with its translated copy',
    ({ action, status, copy, reason }) => {
      mockDetail = establishment(status);
      renderPage(locale);

      fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
      const sheet = screen.getByRole('dialog');
      fireEvent.click(within(sheet).getByRole('button', { name: t.actions[action] }));

      // The review sheet is a dialog too; the confirmation opens on top of it.
      const dialogs = screen.getAllByRole('dialog');
      const dialog = within(dialogs[dialogs.length - 1]!);
      const text = t[copy];
      expect(dialog.getByText(text.title)).toBeInTheDocument();
      expect(dialog.getByText(text.description)).toBeInTheDocument();
      expect(dialog.getByRole('button', { name: t.actions[action] })).toBeInTheDocument();
      if (reason && 'reasonLabel' in text) {
        // A required field adds an asterisk inside the label.
        expect(
          dialog.getByText(text.reasonLabel, { selector: 'label', exact: false }),
        ).toBeInTheDocument();
        expect(dialog.getByPlaceholderText(text.reasonPlaceholder)).toBeInTheDocument();
      } else {
        expect(dialog.queryByRole('textbox')).toBeNull();
      }
    },
  );

  it('labels the status and type filters', () => {
    mockDetail = establishment('active');
    renderPage(locale);
    const badges = MESSAGES[locale].common.badges.establishment;
    const types = MESSAGES[locale].dashboard.merchantEstablishment;

    fireEvent.click(screen.getAllByRole('combobox')[0]!);
    let listbox = within(screen.getByRole('listbox'));
    for (const label of [
      badges.active,
      badges.pending,
      badges.suspended,
      badges.rejected,
      badges.inactive,
    ]) {
      expect(listbox.getByRole('option', { name: label })).toBeInTheDocument();
    }
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

    fireEvent.click(screen.getAllByRole('combobox')[1]!);
    listbox = within(screen.getByRole('listbox'));
    for (const label of [
      types.typeRestaurant,
      types.typeBakery,
      types.typeCafe,
      types.typeGroceryStore,
      types.typeFastFood,
      types.typeSupermarket,
      types.typeHotel,
      types.typeOther,
    ]) {
      expect(listbox.getByRole('option', { name: label })).toBeInTheDocument();
    }
  });
});
