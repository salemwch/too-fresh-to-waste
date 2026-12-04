import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { OFFER_ITEM_IDS } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { apiClient } from '@/lib/api-client';
import { dashboardService } from '@/services/dashboard.service';
import type { CreateSurpriseBagPayload } from '@/types/dashboard';

import { OneOffOfferPanel } from '../one-off-offer-panel';

/**
 * What an offer holds, chosen in the create form: any canonical category and
 * any number of the shop's own named items (`OFFER_ITEM_IDS`, checked by
 * `OfferItemSchema`), sent as `items` (JSON) or `items[i][id]` /
 * `items[i][name]` (multipart, with a photo). The offer's categories follow
 * from them on the server.
 */

const mockCreate = jest.fn();

jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({
    data: { _id: 'est-1', name: 'Boulangerie A', status: 'active', subscriptionStatus: 'paid' },
    isLoading: false,
  }),
  useCreateSurpriseBag: () => ({ mutateAsync: mockCreate, isPending: false }),
}));
jest.mock('../price-guidance', () => ({ PriceGuidance: () => null }));
jest.mock('@/lib/api-client', () => ({ apiClient: { post: jest.fn() } }));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  jest.useFakeTimers({ now: new Date('2026-03-10T08:00:00.000Z'), advanceTimers: true });
});

afterEach(() => {
  jest.useRealTimers();
  expect(intlErrors).toEqual([]);
});

function renderPanel(locale: Locale = 'en') {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <OneOffOfferPanel open onClose={() => undefined} />
    </NextIntlClientProvider>,
  );
}

const items = () => screen.getByRole('group', { name: en.dashboard.surpriseBag.items.label });
const chip = (name: string) => within(items()).getByRole('button', { name });
const otherBox = () =>
  screen.getByRole('textbox', {
    name: `${en.dashboard.offerItems.other} - ${en.dashboard.surpriseBag.items.otherName}`,
  });

function addOther(name: string) {
  fireEvent.change(otherBox(), { target: { value: name } });
  fireEvent.click(
    within(items()).getByRole('button', { name: en.dashboard.surpriseBag.items.add }),
  );
}

async function publishedPayload(): Promise<CreateSurpriseBagPayload> {
  fireEvent.click(screen.getByRole('button', { name: en.dashboard.surpriseBag.publishNow }));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  return (mockCreate.mock.calls[0]?.[0] as { payload: CreateSurpriseBagPayload }).payload;
}

describe('the item picker', () => {
  it('sends no items when none is chosen, as before', async () => {
    renderPanel();
    expect(await publishedPayload()).not.toHaveProperty('items');
  });

  it('sends every category chosen and each named item, in the order chosen', async () => {
    renderPanel();
    fireEvent.click(chip('Bakery'));
    fireEvent.click(chip('Dessert'));
    addOther('  Makroudh  ');

    expect(chip('Bakery')).toHaveAttribute('aria-pressed', 'true');
    expect((await publishedPayload()).items).toEqual([
      { id: 'bakery' },
      { id: 'dessert' },
      { id: 'other', name: 'Makroudh' },
    ]);
  });

  it('a second tap takes a category back out', async () => {
    renderPanel();
    fireEvent.click(chip('Pizza'));
    fireEvent.click(chip('Pizza'));

    expect(chip('Pizza')).toHaveAttribute('aria-pressed', 'false');
    expect(await publishedPayload()).not.toHaveProperty('items');
  });

  it('a named item can be removed', async () => {
    renderPanel();
    addOther('Makroudh');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Makroudh' }));

    expect(await publishedPayload()).not.toHaveProperty('items');
  });

  it.each(['M', ' ', 'x'.repeat(61)])('refuses the name %j, and adds nothing', async name => {
    renderPanel();
    fireEvent.change(otherBox(), { target: { value: name } });
    fireEvent.click(
      within(items()).getByRole('button', { name: en.dashboard.surpriseBag.items.add }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent(en.dashboard.surpriseBag.items.nameLength);
    expect(await publishedPayload()).not.toHaveProperty('items');
  });

  it('refuses a named item already in the list, however it is cased', async () => {
    renderPanel();
    addOther('Makroudh');
    addOther('MAKROUDH ');

    expect(screen.getByRole('alert')).toHaveTextContent(en.dashboard.surpriseBag.items.duplicate);
    expect((await publishedPayload()).items).toEqual([{ id: 'other', name: 'Makroudh' }]);
  });

  it('Enter in the name box adds the item instead of sending the form', () => {
    renderPanel();
    fireEvent.change(otherBox(), { target: { value: 'Bambalouni' } });
    fireEvent.keyDown(otherBox(), { key: 'Enter' });

    expect(screen.getByRole('button', { name: 'Remove Bambalouni' })).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it.each(['en', 'fr', 'ar'] as const)('names every item in %s', locale => {
    renderPanel(locale);
    const labels = MESSAGES[locale].dashboard.offerItems;
    for (const id of OFFER_ITEM_IDS) {
      expect(labels[id]).toEqual(expect.any(String));
      if (id !== 'other') expect(screen.getByRole('button', { name: labels[id] })).toBeVisible();
    }
  });
});

describe('createSurpriseBag with a photo', () => {
  it('sends each item as items[i][id] and items[i][name]', () => {
    const post = apiClient.post as jest.Mock;
    post.mockResolvedValue({ data: {} });
    const payload = {
      title: 'Panier',
      items: [{ id: 'bakery' }, { id: 'other', name: 'Makroudh' }],
    } as unknown as CreateSurpriseBagPayload;

    void dashboardService.createSurpriseBag(payload, new File(['x'], 'bag.png'));

    const body = post.mock.calls[0]?.[1] as FormData;
    expect([...body.entries()].filter(([key]) => key.startsWith('items'))).toEqual([
      ['items[0][id]', 'bakery'],
      ['items[1][id]', 'other'],
      ['items[1][name]', 'Makroudh'],
    ]);
    // The flat `items` field a plain append would send ("[object Object]") is not there.
    expect(body.has('items')).toBe(false);
  });
});
