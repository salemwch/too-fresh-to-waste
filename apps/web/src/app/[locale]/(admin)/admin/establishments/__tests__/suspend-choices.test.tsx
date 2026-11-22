/**
 * Suspending a store from the admin establishments page sends the kind of
 * suspension and what happens to its open orders (`suspensionKind`,
 * `openOrders`), defaulting to administrative + cancel. A safety suspension
 * never sends `keep`: the backend refuses it (400
 * SAFETY_SUSPENSION_CANCELS_ORDERS). Reactivating sends neither field.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import en from '@/messages/en.json';
import type { AdminEstablishment } from '@/types/admin';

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

let mockDetail: AdminEstablishment;
const mockStatusMutate = jest.fn();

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
        if (name === 'useUpdateEstablishmentStatus') {
          return () => ({ mutate: mockStatusMutate, isPending: false });
        }
        return idle;
      },
    },
  );
});

const t = en.dashboard.admin.establishments;

function openActionDialog(actionLabel: string) {
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <AdminEstablishmentsPage />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
  fireEvent.click(screen.getByRole('button', { name: actionLabel }));
  // The review sheet is a dialog too; the confirmation opens on top of it.
  const dialogs = screen.getAllByRole('dialog');
  return dialogs[dialogs.length - 1]!;
}

const sentPayload = () => mockStatusMutate.mock.calls.at(-1)?.[0]?.payload;

beforeEach(() => {
  mockStatusMutate.mockReset();
});

describe('suspending a store', () => {
  beforeEach(() => {
    mockDetail = establishment('active');
  });

  const suspend = () => openActionDialog(t.actions.suspend);
  it('opens the confirmation for this store', () => {
    expect(within(suspend()).getByText(t.confirmSuspend.title)).toBeInTheDocument();
  });

  const confirm = (dialog: HTMLElement) =>
    fireEvent.click(within(dialog).getByRole('button', { name: t.actions.suspend }));

  it('sends administrative + cancel when the admin changes nothing', () => {
    confirm(suspend());
    expect(sentPayload()).toEqual({
      status: 'suspended',
      reason: '',
      suspensionKind: 'administrative',
      openOrders: 'cancel',
    });
  });

  it('sends the kind and the open-orders choice the admin picked', () => {
    const dialog = suspend();
    fireEvent.click(
      within(dialog).getByRole('radio', {
        name: new RegExp(t.confirmSuspend.kindTitle.subscription),
      }),
    );
    fireEvent.click(
      within(dialog).getByRole('radio', {
        name: new RegExp(t.confirmSuspend.openOrdersTitle.keep),
      }),
    );
    confirm(dialog);
    expect(sentPayload()).toMatchObject({ suspensionKind: 'subscription', openOrders: 'keep' });
  });

  it('sends cancel for safety even after "keep" was picked', () => {
    const dialog = suspend();
    fireEvent.click(
      within(dialog).getByRole('radio', {
        name: new RegExp(t.confirmSuspend.openOrdersTitle.keep),
      }),
    );
    fireEvent.click(
      within(dialog).getByRole('radio', { name: new RegExp(t.confirmSuspend.kindTitle.safety) }),
    );
    confirm(dialog);
    expect(sentPayload()).toMatchObject({ suspensionKind: 'safety', openOrders: 'cancel' });
  });
});

describe('suspending a second time', () => {
  it('starts again from the defaults, not from the last choice', () => {
    mockDetail = establishment('active');
    const first = openActionDialog(t.actions.suspend);
    fireEvent.click(
      within(first).getByRole('radio', {
        name: new RegExp(t.confirmSuspend.kindTitle.subscription),
      }),
    );
    fireEvent.click(
      within(first).getByRole('radio', { name: new RegExp(t.confirmSuspend.openOrdersTitle.keep) }),
    );
    fireEvent.click(within(first).getByRole('button', { name: en.dashboard.adminShared.cancel }));

    fireEvent.click(screen.getByRole('button', { name: t.actions.suspend }));
    const dialogs = screen.getAllByRole('dialog');
    const second = dialogs[dialogs.length - 1]!;
    fireEvent.click(within(second).getByRole('button', { name: t.actions.suspend }));
    expect(sentPayload()).toMatchObject({ suspensionKind: 'administrative', openOrders: 'cancel' });
  });
});

describe('reactivating a store', () => {
  it('sends neither suspension field', () => {
    mockDetail = establishment('suspended');
    const dialog = openActionDialog(t.actions.reactivate);
    expect(within(dialog).queryAllByRole('radio')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: t.actions.reactivate }));
    expect(sentPayload()).toEqual({ status: 'active', reason: '' });
  });
});
