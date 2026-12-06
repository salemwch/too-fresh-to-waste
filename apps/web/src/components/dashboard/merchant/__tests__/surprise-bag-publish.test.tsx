import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';

import { OneOffOfferPanel } from '../one-off-offer-panel';

import type { CreateOneOffOfferPayload } from '@/types/dashboard';

/**
 * The create panel's two ways out (owner, 2026-12-02): "Publish now" puts the
 * offer on sale in the same request (`POST /offers` with `publish: true`),
 * "Save as draft" keeps it for the Offers page. It used to say "Live on the
 * app the moment you hit publish" and "{count} bags published successfully!"
 * while the server saved a draft, and to replace every refusal with
 * "Publishing failed. Please try again.".
 */

interface Shop {
  _id: string;
  name: string;
  status?: string;
  subscriptionStatus?: string;
}

const APPROVED: Shop = {
  _id: 'est-1',
  name: 'Boulangerie A',
  status: 'active',
  subscriptionStatus: 'paid',
};

const mockCreate = jest.fn();
let mockShop: Shop | null = APPROVED;
let mockShopLoading = false;

jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({ data: mockShop, isLoading: mockShopLoading }),
  useCreateOneOffOffer: () => ({ mutateAsync: mockCreate, isPending: false }),
}));
jest.mock('../price-guidance', () => ({ PriceGuidance: () => null }));

const bag = en.dashboard.surpriseBag;

/** A refusal as the API client rejects with it: the API's own body under `response.data`. */
function refused(code: string, message: string, errorId: string) {
  return Object.assign(new Error('Request failed with status code 403'), {
    isAxiosError: true,
    response: { status: 403, data: { status: 403, code, message, errorId } },
  });
}

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  mockShop = APPROVED;
  mockShopLoading = false;
  // Morning in Tunis, so the default lunch preset is still ahead.
  jest.useFakeTimers({ now: new Date('2026-03-10T08:00:00.000Z'), advanceTimers: true });
});

afterEach(() => {
  jest.useRealTimers();
});

function renderPanel(locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'ar' ? ar : en}
      timeZone='Africa/Tunis'
    >
      <OneOffOfferPanel open onClose={() => undefined} />
    </NextIntlClientProvider>,
  );
}

const publishNowButton = () => screen.getByRole('button', { name: bag.publishNow });
const saveDraftButton = () => screen.getByRole('button', { name: bag.saveDraft });

async function sentPayload(): Promise<CreateOneOffOfferPayload> {
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  return (mockCreate.mock.calls[0]?.[0] as { payload: CreateOneOffOfferPayload }).payload;
}

describe('the two buttons', () => {
  it('"Publish now" asks the server to put the offer on sale, and says it is on sale', async () => {
    renderPanel();

    fireEvent.click(publishNowButton());

    expect((await sentPayload()).publish).toBe(true);
    expect(await screen.findByText('1 bag is on sale now!')).toBeInTheDocument();
    expect(screen.queryByText(bag.draftSuccess)).not.toBeInTheDocument();
  });

  it('keeps the plural: 3 bags are on sale now', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: bag.increaseQuantity }));
    fireEvent.click(screen.getByRole('button', { name: bag.increaseQuantity }));

    fireEvent.click(publishNowButton());

    expect((await sentPayload()).totalQuantity).toBe(3);
    expect(await screen.findByText('3 bags are on sale now!')).toBeInTheDocument();
  });

  it('"Save as draft" asks for a draft, and says where to publish it', async () => {
    renderPanel();

    fireEvent.click(saveDraftButton());

    expect((await sentPayload()).publish).toBe(false);
    expect(await screen.findByText(bag.draftSuccess)).toBeInTheDocument();
    expect(screen.queryByText(/is on sale now!/)).not.toBeInTheDocument();
  });

  it('a double click on "Publish now" sends one request, and only that button shows progress', async () => {
    let settle: (value: unknown) => void = () => undefined;
    mockCreate.mockReturnValue(new Promise(resolve => (settle = resolve)));
    renderPanel();

    const button = publishNowButton();
    fireEvent.click(button);
    fireEvent.click(button);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: bag.publishing })).toBeDisabled();
    // The other button keeps its own label, and waits too.
    expect(saveDraftButton()).toBeDisabled();
    fireEvent.click(saveDraftButton());
    expect(mockCreate).toHaveBeenCalledTimes(1);

    await act(async () => settle({}));
    expect(await screen.findByText('1 bag is on sale now!')).toBeInTheDocument();
  });

  it('a double click on "Save as draft" sends one request, and only that button shows progress', async () => {
    let settle: (value: unknown) => void = () => undefined;
    mockCreate.mockReturnValue(new Promise(resolve => (settle = resolve)));
    renderPanel();

    const button = saveDraftButton();
    fireEvent.click(button);
    fireEvent.click(button);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: bag.savingDraft })).toBeDisabled();
    expect(publishNowButton()).toBeDisabled();

    await act(async () => settle({}));
    expect(await screen.findByText(bag.draftSuccess)).toBeInTheDocument();
  });

  it('once saved, neither button sends again while the panel closes', async () => {
    renderPanel();

    fireEvent.click(publishNowButton());
    await screen.findByText('1 bag is on sale now!');

    expect(publishNowButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
    fireEvent.click(saveDraftButton());
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});

describe('what the server says when it refuses', () => {
  it("a 403 shows the server's own reason and its reference, not a generic line", async () => {
    const reason = 'Your establishment is awaiting approval. You can publish once it is approved.';
    mockCreate.mockRejectedValue(refused('ESTABLISHMENT_PENDING_APPROVAL', reason, 'ERR-7F3A'));
    renderPanel();

    fireEvent.click(publishNowButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(reason);
    expect(alert).toHaveTextContent('Reference: ERR-7F3A');
    expect(screen.queryByText(bag.errors.createFailed)).not.toBeInTheDocument();
    // Nothing was saved, so the form stays open for another try.
    expect(publishNowButton()).toBeEnabled();
    expect(saveDraftButton()).toBeEnabled();
  });

  it('no answer from the API (offline) shows the translated fallback and no reference', async () => {
    mockCreate.mockRejectedValue(new Error('Network Error'));
    renderPanel();

    fireEvent.click(saveDraftButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(bag.errors.createFailed);
    expect(alert).not.toHaveTextContent(/Reference/);
  });

  it('a new try clears the reference of the failure before it', async () => {
    mockCreate
      .mockRejectedValueOnce(refused('SHOP_PAUSED', 'Your shop is paused.', 'ERR-1'))
      .mockRejectedValueOnce(new Error('Network Error'));
    renderPanel();

    fireEvent.click(publishNowButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Reference: ERR-1');
    fireEvent.click(publishNowButton());

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(bag.errors.createFailed),
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent(/Reference/);
  });

  it("a form error after a refusal shows no reference: it is not the server's", async () => {
    mockCreate.mockRejectedValueOnce(refused('SHOP_PAUSED', 'Your shop is paused.', 'ERR-2'));
    renderPanel();
    fireEvent.click(publishNowButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Reference: ERR-2');

    fireEvent.change(screen.getByRole('textbox', { name: bag.description }), {
      target: { value: 'Too short' },
    });
    fireEvent.click(publishNowButton());

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(bag.errors.descriptionTooShort.replace('{min}', '20'));
    expect(alert).not.toHaveTextContent(/Reference/);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});

describe('what the shop may do', () => {
  it('awaiting approval: "Publish now" is closed with the reason, "Save as draft" still saves', async () => {
    mockShop = { ...APPROVED, status: 'pending' };
    renderPanel();

    expect(publishNowButton()).toBeDisabled();
    expect(screen.getByText(bag.publishNeedsApproval)).toBeInTheDocument();
    fireEvent.click(publishNowButton());
    expect(mockCreate).not.toHaveBeenCalled();

    fireEvent.click(saveDraftButton());
    expect((await sentPayload()).publish).toBe(false);
  });

  it('a suspended subscription: both are closed, with the reason (the server saves no draft either)', () => {
    mockShop = { ...APPROVED, subscriptionStatus: 'suspended' };
    renderPanel();

    expect(publishNowButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
    expect(screen.getByText(bag.blockedSuspended)).toBeInTheDocument();
    expect(screen.queryByText(bag.publishNeedsApproval)).not.toBeInTheDocument();
  });

  it('an approved shop on a running plan: both open, no reason shown', () => {
    renderPanel();

    expect(publishNowButton()).toBeEnabled();
    expect(saveDraftButton()).toBeEnabled();
    expect(screen.queryByText(bag.publishNeedsApproval)).not.toBeInTheDocument();
    expect(screen.queryByText(bag.blockedSuspended)).not.toBeInTheDocument();
  });

  it('while the shop is loading: no reason is said before it is known', () => {
    mockShop = null;
    mockShopLoading = true;
    renderPanel();

    expect(screen.queryByText(bag.publishNeedsApproval)).not.toBeInTheDocument();
    expect(screen.queryByText(bag.blockedSuspended)).not.toBeInTheDocument();
    expect(publishNowButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
  });
});

describe('in Arabic', () => {
  const arBag = ar.dashboard.surpriseBag;

  it('renders the buttons, the reason and the confirmation from the keys, never a key path', async () => {
    mockShop = { ...APPROVED, status: 'pending' };
    const { baseElement } = renderPanel('ar');

    expect(screen.getByRole('button', { name: arBag.publishNow })).toBeDisabled();
    expect(screen.getByText(arBag.publishNeedsApproval)).toBeInTheDocument();
    expect(screen.getByText(arBag.subtitle)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: arBag.saveDraft }));

    expect(await screen.findByText(arBag.draftSuccess)).toBeInTheDocument();
    expect(baseElement.textContent).not.toMatch(/dashboard\.surpriseBag|surpriseBag\.|common\./);
  });

  it('says how many bags are on sale with the Arabic plural', async () => {
    renderPanel('ar');
    fireEvent.click(screen.getByRole('button', { name: arBag.increaseQuantity }));

    fireEvent.click(screen.getByRole('button', { name: arBag.publishNow }));

    expect(await screen.findByText('كيسان معروضان للبيع الآن!')).toBeInTheDocument();
  });

  it("shows the server's reason and its reference in Arabic", async () => {
    mockCreate.mockRejectedValue(refused('SHOP_PAUSED', 'متجرك متوقف مؤقتًا.', 'ERR-9'));
    renderPanel('ar');

    fireEvent.click(screen.getByRole('button', { name: arBag.publishNow }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('متجرك متوقف مؤقتًا.');
    expect(alert).toHaveTextContent('ERR-9');
    expect(alert.textContent).not.toMatch(/common\.errorReference/);
  });
});

describe('a shop that cannot publish says why, by its state', () => {
  // Each establishment status the API refuses publishing for, and the line
  // under "Publish now" (`shopPublishBlock`). It used to say "once approved"
  // for every one of them, a suspended or closed shop included.
  it.each([
    ['pending', 'publishNeedsApproval'],
    ['suspended', 'publishShopSuspended'],
    ['rejected', 'publishShopRejected'],
    ['inactive', 'publishShopInactive'],
  ] as const)(
    '%s: "Publish now" closed, its own reason, drafts still saved',
    async (status, key) => {
      mockShop = { ...APPROVED, status };
      renderPanel();

      expect(publishNowButton()).toBeDisabled();
      expect(screen.getByText(bag[key])).toBeInTheDocument();
      for (const other of [
        'publishNeedsApproval',
        'publishShopSuspended',
        'publishShopRejected',
        'publishShopInactive',
        'blockedSuspended',
      ] as const) {
        if (other !== key) expect(screen.queryByText(bag[other])).not.toBeInTheDocument();
      }
      fireEvent.click(saveDraftButton());
      expect((await sentPayload()).publish).toBe(false);
    },
  );

  it('in Arabic, a suspended shop reads its own reason', () => {
    mockShop = { ...APPROVED, status: 'suspended' };
    renderPanel('ar');

    expect(screen.getByText(ar.dashboard.surpriseBag.publishShopSuspended)).toBeInTheDocument();
  });
});

describe('the offer photo (the photo field shared with the Surprise Bag form)', () => {
  const FILE = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'tarte.jpg', { type: 'image/jpeg' });
  const pick = async () => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
    fireEvent.change(input as HTMLInputElement, { target: { files: [FILE] } });
    expect(await screen.findByText('tarte.jpg')).toBeInTheDocument();
  };

  it('a picked photo goes with the offer', async () => {
    renderPanel();
    await pick();
    fireEvent.click(publishNowButton());
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]?.[0] as { imageFile: File | null }).imageFile).toBe(FILE);
  });

  it('a photo taken back is not sent', async () => {
    renderPanel();
    await pick();
    fireEvent.click(screen.getByRole('button', { name: bag.removeImage }));
    expect(screen.getByText(bag.uploadCta)).toBeInTheDocument();
    fireEvent.click(publishNowButton());
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]?.[0] as { imageFile: File | null }).imageFile).toBeNull();
  });
});
