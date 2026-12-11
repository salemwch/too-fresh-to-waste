import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminOffersPage from '../page';

import type { AdminOfferItem, BulkOfferActionPayload, BulkOfferActionResult } from '@/types/admin';

/**
 * The admin offers page after a bulk action. `POST /admin/offers/bulk-action`
 * answers `{ processed, failed, failedCount, failedReasons }`
 * (OfferManagementController): each offer goes through the rule of its
 * single-offer route, `failed` lists the offers left as they were and
 * `failedReasons` the refusal code of each (a reservation, a status that
 * cannot be shown or hidden, changed meanwhile, gone). The page used to clear
 * the selection whatever came back, so a refused offer looked done, and then
 * gave every refusal the reservation reason.
 *
 * `useBulkOfferAction` unwraps the envelope to that `data`, which is what the
 * mocked mutation hands to `onSuccess` here.
 */

type MutateOptions = {
  onSuccess?: (result: BulkOfferActionResult) => void;
  onError?: (error: unknown) => void;
};

const mutate = jest.fn<void, [BulkOfferActionPayload, MutateOptions | undefined]>();
let rows: AdminOfferItem[] = [];
let pending = false;

jest.mock('@/hooks/use-admin', () => ({
  useOfferStats: () => ({ data: undefined, isLoading: false }),
  useAdminOffers: () => ({
    data: { data: rows, meta: { total: rows.length } },
    isLoading: false,
  }),
  useLowPickupOffers: () => ({ data: undefined, isLoading: false }),
  usePriceViolations: () => ({ data: undefined, isLoading: false }),
  useDeletedOffers: () => ({ data: undefined, isLoading: false }),
  useBulkOfferAction: () => ({ mutate, isPending: pending }),
  useRestoreOffer: () => ({ mutate: jest.fn(), isPending: false }),
  useOfferDetail: () => ({ data: undefined, isLoading: false }),
  useExpiringOffers: () => ({ data: undefined, isLoading: false }),
  useTriggerAutoFeaturing: () => ({ mutate: jest.fn(), isPending: false }),
  useUpdateExpiredOffers: () => ({ mutate: jest.fn(), isPending: false }),
  useReserveOfferQuantity: () => ({ mutate: jest.fn(), isPending: false }),
  useCancelOfferReservation: () => ({ mutate: jest.fn(), isPending: false }),
}));

jest.mock('@/services/admin.service', () => ({ adminService: {} }));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const t = en.dashboard.adminOffers.bulk;

let intlErrors: IntlError[] = [];

const offer = (id: string, title: string): AdminOfferItem =>
  ({
    _id: id,
    title,
    status: 'active',
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60 },
    totalQuantity: 5,
    soldQuantity: 0,
    reservedQuantity: 0,
    availableQuantity: 5,
    pickupRate: 0,
    categories: [],
    isActive: true,
    isFeaturedManual: false,
    isFeaturedAuto: false,
    isFeatured: false,
    createdAt: '2026-10-25T08:00:00.000Z',
    establishment: { name: 'Boulangerie Lac' },
  }) as unknown as AdminOfferItem;

const RESERVED = offer('66a1b2c3d4e5f6789012ab01', 'Panier reserve');
const FREE = offer('66a1b2c3d4e5f6789012ab02', 'Panier libre');

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  rows = [RESERVED, FREE];
  pending = false;
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminOffersPage />
    </NextIntlClientProvider>,
  );

const rowOf = (title: string): HTMLElement => {
  const row = screen.getByText(title).closest('tr');
  if (!row) {
    throw new Error(`no row for ${title}`);
  }
  return row;
};

const selectBoth = (selectLabel: string) => {
  for (const title of [RESERVED.title, FREE.title]) {
    fireEvent.click(within(rowOf(title)).getByRole('checkbox', { name: selectLabel }));
  }
};

/** The options the page passed with the last bulk action. */
const lastOptions = (): MutateOptions | undefined => mutate.mock.calls.at(-1)?.[1];

/** The API's answer to the last bulk action. */
const answer = (result: BulkOfferActionResult) => {
  act(() => lastOptions()?.onSuccess?.(result));
};

const GONE = '66a1b2c3d4e5f6789012ab09';

/** A bulk answer: each failed id with its refusal code (`legacy`: an API from before `failedReasons`). */
const refusedWith = (
  processed: number,
  reasons: Record<string, string>,
  { legacy = false }: { legacy?: boolean } = {},
): BulkOfferActionResult => {
  const failed = Object.keys(reasons);
  return {
    processed,
    failed,
    failedCount: failed.length,
    ...(legacy ? {} : { failedReasons: reasons }),
  };
};

const refusedOne = refusedWith(1, { [RESERVED._id]: 'OFFER_HAS_RESERVATIONS' });

/** Each refusal code the API sends, the page's key for it, and a code the page does not know. */
const REASONS = [
  ['OFFER_HAS_RESERVATIONS', 'reserved'],
  ['OFFER_CANNOT_TOGGLE', 'statusNotAllowed'],
  ['OFFER_CHANGED', 'changed'],
  ['OFFER_NOT_FOUND', 'notFound'],
  ['BULK_ACTION_INTERRUPTED', 'interrupted'],
  ['SOMETHING_NEW', 'other'],
] as const;

const lines = (notice: HTMLElement): Array<string | null> =>
  within(notice)
    .getAllByRole('listitem')
    .map(li => li.textContent);

describe('AdminOffersPage bulk actions', () => {
  it('hiding: an offer a customer reserved is named as not changed, why, and stays selected', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    expect(mutate).toHaveBeenCalledWith(
      { action: 'disable', offerIds: [RESERVED._id, FREE._id] },
      expect.anything(),
    );
    answer(refusedOne);

    const notice = screen.getByRole('alert');
    expect(within(notice).getByText('1 offer was not changed')).toBeInTheDocument();
    expect(lines(notice)).toEqual([
      "1 is held by a customer's reservation: try again once that order is picked up or ends.",
    ]);
    expect(within(notice).getByText(t.refused.stillSelected)).toBeInTheDocument();
    // The refused row is marked with its reason and still ticked; the hidden one is neither.
    expect(within(rowOf(RESERVED.title)).getByText(t.refused.badges.reserved)).toBeInTheDocument();
    expect(within(rowOf(FREE.title)).queryByText(t.refused.badges.reserved)).toBeNull();
    expect(within(rowOf(RESERVED.title)).getByRole('checkbox')).toBeChecked();
    expect(within(rowOf(FREE.title)).getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('1 offer updated');
  });

  it('deleting: the dialog closes and the refused offer is named the same way', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.delete }));
    fireEvent.change(screen.getByLabelText(`${t.deleteReason} *`), {
      target: { value: 'Doublon' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 offers' }));
    expect(mutate).toHaveBeenCalledWith(
      { action: 'delete', offerIds: [RESERVED._id, FREE._id], reason: 'Doublon' },
      expect.anything(),
    );
    answer(refusedOne);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      within(screen.getByRole('alert')).getByText('1 offer was not changed'),
    ).toBeInTheDocument();
    expect(within(rowOf(RESERVED.title)).getByText(t.refused.badges.reserved)).toBeInTheDocument();
  });

  it('every offer changed: no notice, the selection is cleared, the count is confirmed', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    answer({ processed: 2, failed: [], failedCount: 0, failedReasons: {} });

    expect(screen.queryByRole('alert')).toBeNull();
    for (const badge of Object.values(t.refused.badges)) {
      expect(screen.queryByText(badge)).toBeNull();
    }
    for (const box of screen.getAllByRole('checkbox', { name: en.common.table.selectRow })) {
      expect(box).not.toBeChecked();
    }
    expect(toast.success).toHaveBeenCalledWith('2 offers updated');
  });

  it('every offer refused, for different reasons: each row says its own, and no success is claimed', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.enable }));
    answer(
      refusedWith(0, {
        [FREE._id]: 'OFFER_CANNOT_TOGGLE',
        [RESERVED._id]: 'OFFER_CHANGED',
      }),
    );

    const notice = screen.getByRole('alert');
    expect(within(notice).getByText('2 offers were not changed')).toBeInTheDocument();
    // One line per reason, the ones worth retrying first.
    expect(lines(notice)).toEqual([
      '1 changed while the action ran: check it and try again.',
      '1 is neither active nor a draft, so it cannot be shown or hidden.',
    ]);
    expect(within(rowOf(RESERVED.title)).getByText(t.refused.badges.changed)).toBeInTheDocument();
    expect(
      within(rowOf(FREE.title)).getByText(t.refused.badges.statusNotAllowed),
    ).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('counts each reason, and an offer that no longer exists leaves the selection', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    answer(
      refusedWith(0, {
        [GONE]: 'OFFER_NOT_FOUND',
        [RESERVED._id]: 'OFFER_HAS_RESERVATIONS',
        [FREE._id]: 'OFFER_HAS_RESERVATIONS',
      }),
    );

    const notice = screen.getByRole('alert');
    expect(within(notice).getByText('3 offers were not changed')).toBeInTheDocument();
    expect(lines(notice)).toEqual([
      "2 are held by customers' reservations: try again once those orders are picked up or end.",
      '1 no longer exists: it was deleted meanwhile.',
    ]);
    expect(within(notice).getByText(t.refused.stillSelected)).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('lists the reasons in one order, the ones worth retrying first, whatever order the API sent', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    answer(
      refusedWith(0, {
        '66a1b2c3d4e5f6789012ab05': 'SOMETHING_NEW',
        [GONE]: 'OFFER_NOT_FOUND',
        [FREE._id]: 'OFFER_CANNOT_TOGGLE',
        [RESERVED._id]: 'OFFER_CHANGED',
        '66a1b2c3d4e5f6789012ab06': 'OFFER_HAS_RESERVATIONS',
        '66a1b2c3d4e5f6789012ab07': 'BULK_ACTION_INTERRUPTED',
      }),
    );

    expect(lines(screen.getByRole('alert'))).toEqual([
      '1 was not done: the action stopped on an unexpected error. Check it and try again.',
      "1 is held by a customer's reservation: try again once that order is picked up or ends.",
      '1 changed while the action ran: check it and try again.',
      '1 is neither active nor a draft, so it cannot be shown or hidden.',
      '1 no longer exists: it was deleted meanwhile.',
      '1 could not be changed.',
    ]);
  });

  it('only offers that no longer exist: nothing stays selected, and the notice does not say so', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.feature }));
    answer(refusedWith(2, { [GONE]: 'OFFER_NOT_FOUND' }));

    const notice = screen.getByRole('alert');
    expect(lines(notice)).toEqual(['1 no longer exists: it was deleted meanwhile.']);
    expect(within(notice).queryByText(t.refused.stillSelected)).toBeNull();
    for (const box of screen.getAllByRole('checkbox', { name: en.common.table.selectRow })) {
      expect(box).not.toBeChecked();
    }
  });

  it.each([
    ['a code this page does not know', false],
    ['an API from before failedReasons', true],
  ])('%s: the offer is named as not changed, with no reason guessed', (_case, legacy) => {
    renderPage();
    selectBoth(en.common.table.selectRow);

    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    answer(refusedWith(1, { [RESERVED._id]: 'SOMETHING_NEW' }, { legacy }));

    const notice = screen.getByRole('alert');
    expect(lines(notice)).toEqual(['1 could not be changed.']);
    expect(within(notice).getByText(t.refused.stillSelected)).toBeInTheDocument();
    expect(within(rowOf(RESERVED.title)).getByText(t.refused.badges.other)).toBeInTheDocument();
    expect(within(rowOf(RESERVED.title)).getByRole('checkbox')).toBeChecked();
  });

  it('dismissing the notice removes it and the row marks, and keeps the offer selected', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);
    fireEvent.click(screen.getByRole('button', { name: t.disable }));
    answer(refusedOne);

    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: t.refused.dismiss }),
    );

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(t.refused.badges.reserved)).toBeNull();
    // Still selected, ready to try again.
    expect(within(rowOf(RESERVED.title)).getByRole('checkbox')).toBeChecked();
  });

  it('a request that failed says why, stays until dismissed, and keeps the selection', () => {
    renderPage();
    selectBoth(en.common.table.selectRow);
    fireEvent.click(screen.getByRole('button', { name: t.disable }));

    act(() =>
      lastOptions()?.onError?.({
        response: { data: { status: 403, code: 'FORBIDDEN', message: 'Server says no' } },
      }),
    );
    act(() => lastOptions()?.onError?.(new Error('Network Error')));

    expect(toast.error).toHaveBeenNthCalledWith(1, 'Server says no', {
      id: 'admin-offers-bulk-error',
      duration: Infinity,
      onDismiss: expect.any(Function),
    });
    expect(toast.error).toHaveBeenNthCalledWith(2, t.result.error, {
      id: 'admin-offers-bulk-error',
      duration: Infinity,
      onDismiss: expect.any(Function),
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  // Every reason in every locale, through the plural form two offers take
  // (Arabic `two`, French and English `other`): each line and badge is that
  // locale's own text, and no message is missing (afterEach).
  describe.each(['en', 'fr', 'ar'] as const)('%s', locale => {
    const refusedIn = (l: Locale) =>
      createTranslator({
        locale: l,
        messages: MESSAGES[l],
        namespace: 'dashboard.adminOffers.bulk.refused',
      });

    it.each(REASONS)('%s: the reason line and the row badges are translated', (code, key) => {
      const messages = MESSAGES[locale];
      const bulk = messages.dashboard.adminOffers.bulk;
      renderPage(locale);
      selectBoth(messages.common.table.selectRow);
      fireEvent.click(screen.getByRole('button', { name: bulk.disable }));
      answer(refusedWith(0, { [RESERVED._id]: code, [FREE._id]: code }));

      const line = refusedIn(locale)(`reasons.${key}`, { count: 2 });
      expect(line).not.toMatch(/reasons\.|[{}]/u);
      if (locale !== 'en') {
        expect(line).not.toBe(refusedIn('en')(`reasons.${key}`, { count: 2 }));
      }
      expect(lines(screen.getByRole('alert'))).toEqual([line]);
      if (key !== 'notFound') {
        expect(screen.getAllByText(bulk.refused.badges[key])).toHaveLength(2);
      }
    });
  });

  it.each([
    ['fr', '2 offres n’ont pas été modifiées'],
    ['ar', 'عرضان لم يتغيّرا'],
  ] as const)('%s: the title takes its plural form', (locale, title) => {
    const bulk = MESSAGES[locale].dashboard.adminOffers.bulk;
    renderPage(locale);
    selectBoth(MESSAGES[locale].common.table.selectRow);
    fireEvent.click(screen.getByRole('button', { name: bulk.disable }));
    answer(
      refusedWith(0, {
        [RESERVED._id]: 'OFFER_HAS_RESERVATIONS',
        [FREE._id]: 'OFFER_HAS_RESERVATIONS',
      }),
    );

    expect(within(screen.getByRole('alert')).getByText(title)).toBeInTheDocument();
  });

  // Arabic has six plural forms; the counts a bulk of up to 100 offers reaches
  // pick `one`, `two`, `few` (3-10) and `many` (11-99).
  it.each([
    [1, 'عرض واحد محجوز لزبون: حاول مجددًا بعد استلام الطلب أو انتهائه.'],
    [2, 'عرضان محجوزان لزبائن: حاول مجددًا بعد استلام الطلبين أو انتهائهما.'],
    [3, '3 عروض محجوزة لزبائن: حاول مجددًا بعد استلام تلك الطلبات أو انتهائها.'],
    [11, '11 عرضًا محجوزًا لزبائن: حاول مجددًا بعد استلام تلك الطلبات أو انتهائها.'],
  ] as const)('ar, %i reserved: the reason line takes its plural form', (count, line) => {
    const bulk = ar.dashboard.adminOffers.bulk;
    renderPage('ar');
    selectBoth(ar.common.table.selectRow);
    fireEvent.click(screen.getByRole('button', { name: bulk.disable }));
    const ids = Array.from(
      { length: count },
      (_, i) => `66a1b2c3d4e5f6789012${String(i).padStart(4, '0')}`,
    );
    answer(refusedWith(0, Object.fromEntries(ids.map(id => [id, 'OFFER_HAS_RESERVATIONS']))));

    expect(lines(screen.getByRole('alert'))).toEqual([line]);
  });
});

describe('AdminOffersPage delete dialog', () => {
  /** Opens the delete dialog with the first `count` rows selected. */
  const openDialog = (locale: Locale, count: 1 | 2): HTMLElement => {
    const messages = MESSAGES[locale];
    renderPage(locale);
    const titles = [RESERVED.title, FREE.title].slice(0, count);
    for (const title of titles) {
      fireEvent.click(
        within(rowOf(title)).getByRole('checkbox', { name: messages.common.table.selectRow }),
      );
    }
    fireEvent.click(
      screen.getByRole('button', { name: messages.dashboard.adminOffers.bulk.delete }),
    );
    return screen.getByRole('dialog');
  };

  // Arabic picks `one` for 1 and `two` for 2 (six plural forms), French and
  // English `one` / `other`: each count is read through its own form.
  it.each([
    ['en', 1, '1', 'You are about to delete 1 offer.', 'Delete 1 offer', 'Cancel'],
    ['en', 2, '2', 'You are about to delete 2 offers.', 'Delete 2 offers', 'Cancel'],
    ['fr', 1, '1', 'Vous allez supprimer 1 offre.', 'Supprimer 1 offre', 'Annuler'],
    ['fr', 2, '2', 'Vous allez supprimer 2 offres.', 'Supprimer 2 offres', 'Annuler'],
    ['ar', 1, 'عرض واحد', 'أنت على وشك حذف عرض واحد.', 'حذف عرض واحد', 'إلغاء'],
    ['ar', 2, 'عرضين', 'أنت على وشك حذف عرضين.', 'حذف عرضين', 'إلغاء'],
  ] as const)(
    '%s, %i selected: the text, the count and both buttons are translated',
    (locale, count, emphasis, sentence, confirm, cancel) => {
      const dialog = openDialog(locale, count);

      // The count is emphasised, and the sentence reads through it.
      expect(within(dialog).getByText(emphasis).tagName).toBe('STRONG');
      expect(dialog.textContent).toContain(sentence);
      expect(within(dialog).getByRole('button', { name: confirm })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: cancel })).toBeInTheDocument();
      // No English left in the dialog.
      expect(dialog.textContent).not.toContain('offer(s)');
      if (locale !== 'en') {
        expect(dialog.textContent).not.toMatch(/You are about|Cancel|Delete \d/u);
      }
    },
  );

  it.each(['en', 'fr', 'ar'] as const)('%s: a deletion in flight says so', locale => {
    const dialog = openDialog(locale, 2);
    // The request is sent: the next render reads it in flight.
    pending = true;
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Doublon' } });

    expect(
      within(dialog).getByRole('button', {
        name: MESSAGES[locale].dashboard.adminOffers.bulk.deleteDialog.deleting,
      }),
    ).toBeDisabled();
  });

  it('cancel closes the dialog and deletes nothing', () => {
    const dialog = openDialog('en', 2);

    fireEvent.click(within(dialog).getByRole('button', { name: t.deleteDialog.cancel }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe('AdminOffersPage featured mark', () => {
  it('names a hand-featured offer for a screen reader, and outlines its star in primary ink', () => {
    rows = [{ ...FREE, isFeaturedManual: true } as AdminOfferItem, RESERVED];
    renderPage();

    const star = within(rowOf(FREE.title)).getByRole('img', {
      name: en.dashboard.adminOffers.columns.featured,
    });
    // Gold alone is 2.38:1 on white; the primary outline carries the 3:1 a mark needs.
    expect(star).toHaveClass('text-primary-500');
    expect(within(rowOf(RESERVED.title)).queryByRole('img')).toBeNull();
  });
});
