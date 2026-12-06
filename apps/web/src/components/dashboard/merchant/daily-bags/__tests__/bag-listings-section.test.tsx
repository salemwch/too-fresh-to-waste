import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { BagListing } from '@/services/availability.service';

import { BagListingsSection } from '../bag-listings-section';

/**
 * The Offers page's Surprise Bags: the shop's bags with their status, the
 * default bag reading "Finish your Surprise Bag" until it is set up, switch
 * off and on, and the form that sets one up (value promise, week, sale time,
 * pickup window, the automatic switch off unless turned on). Real hooks, only
 * the HTTP services replaced.
 */

jest.mock('@/services/availability.service', () => ({
  availabilityService: {
    listBagListings: jest.fn(),
    createBagListing: jest.fn(),
    updateBagListing: jest.fn(),
    deactivateBagListing: jest.fn(),
    activateBagListing: jest.fn(),
    setBagListingImage: jest.fn(),
  },
}));
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMyEstablishment: jest.fn() },
}));

type Mocks = Record<string, jest.Mock>;
const mockBags = (
  jest.requireMock('@/services/availability.service') as { availabilityService: Mocks }
).availabilityService;
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as { dashboardService: Mocks }
).dashboardService;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.bagListings;
const form = copy.form;

const envelope = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } });

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const week = Object.fromEntries(
  DAYS.map(day => [day, { enabled: true, quantity: 6 }]),
) as NonNullable<BagListing['weekly']>;

const ACTIVE: BagListing = {
  id: 'listing-2',
  establishmentId: 'shop-1',
  name: 'Panier du soir',
  description: 'Pains, viennoiseries et gâteaux du jour.',
  categories: [],
  pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
  valuePromise: { originalPrice: 20, acceptedAt: '2026-12-01T10:00:00.000Z' },
  pickupWindow: { start: '19:00', end: '21:00' },
  saleTime: '18:30',
  weekly: week,
  autoPublish: false,
  dynamicPricing: { enabled: false, deepestDiscount: 70 },
  status: 'active',
  isDefault: false,
  missing: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const DEFAULT_SETUP: BagListing = {
  id: 'listing-1',
  establishmentId: 'shop-1',
  name: 'Panier surprise',
  categories: [],
  autoPublish: false,
  dynamicPricing: { enabled: false, deepestDiscount: 70 },
  status: 'setup_needed',
  isDefault: true,
  missing: ['description', 'pricing', 'valuePromise', 'pickupWindow', 'saleTime', 'weekly'],
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of [...Object.values(mockBags), ...Object.values(mockDashboard)]) fn.mockReset();
  mockDashboard.getMyEstablishment.mockResolvedValue(
    envelope([{ _id: 'shop-1', name: 'Boulangerie A', status: 'active' }]),
  );
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function renderSection(listings: BagListing[] | object, locale: Locale = 'en') {
  if (listings instanceof Array) mockBags.listBagListings.mockResolvedValue(envelope(listings));
  else mockBags.listBagListings.mockRejectedValue(listings);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>
        <BagListingsSection />
        <Toaster />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const rowOf = async (text: string) => (await screen.findByText(text)).closest('li') as HTMLElement;

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe('the Surprise Bags section', () => {
  it("lists the shop's bags; the default one reads Finish your Surprise Bag while it is being set up", async () => {
    renderSection([DEFAULT_SETUP, ACTIVE]);

    const first = await rowOf(copy.status.setup_needed);
    expect(within(first).getAllByText(copy.finish).length).toBeGreaterThan(0);
    expect(within(first).getByText(copy.defaultBadge)).toBeInTheDocument();
    expect(within(first).queryByRole('button', { name: copy.deactivate })).toBeNull();
    expect(mockBags.listBagListings).toHaveBeenCalledWith('shop-1');

    const second = await rowOf('Panier du soir');
    expect(within(second).getByText(/Asks you every day at 18:30/)).toBeInTheDocument();
  });

  it('switches an active bag off, and an inactive one on', async () => {
    renderSection([
      ACTIVE,
      { ...ACTIVE, id: 'listing-3', name: 'Panier du midi', status: 'inactive' },
    ]);
    mockBags.deactivateBagListing.mockResolvedValue(envelope({ ...ACTIVE, status: 'inactive' }));
    mockBags.activateBagListing.mockResolvedValue(envelope(ACTIVE));

    fireEvent.click(
      within(await rowOf('Panier du soir')).getByRole('button', { name: copy.deactivate }),
    );
    fireEvent.click(
      within(await rowOf('Panier du midi')).getByRole('button', { name: copy.activate }),
    );

    await waitFor(() => expect(mockBags.deactivateBagListing).toHaveBeenCalledWith('listing-2'));
    await waitFor(() => expect(mockBags.activateBagListing).toHaveBeenCalledWith('listing-3'));
  });

  it('a refused switch says the server reason and its reference', async () => {
    renderSection([{ ...ACTIVE, status: 'inactive' }]);
    mockBags.activateBagListing.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          status: 400,
          code: 'DAILY_BAG_SETUP_NEEDED',
          message: 'Finish setting up this Surprise Bag first.',
          errorId: 'ERR-BAG-2',
        },
      },
    });

    fireEvent.click(
      within(await rowOf('Panier du soir')).getByRole('button', { name: copy.activate }),
    );

    expect(
      await screen.findByText('Finish setting up this Surprise Bag first.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/ERR-BAG-2/)).toBeInTheDocument();
  });

  it('sets up a new bag: the automatic switch is off, and the promise is required', async () => {
    renderSection([]);
    mockBags.createBagListing.mockResolvedValue(envelope(ACTIVE));

    fireEvent.click(await screen.findByRole('button', { name: copy.add }));
    const dialog = await screen.findByRole('dialog', { name: form.titleNew });
    expect(within(dialog).getByText(form.automaticHint)).toBeInTheDocument();
    expect(within(dialog).getByRole('switch', { name: form.automatic })).toHaveAttribute(
      'aria-checked',
      'false',
    );

    fill(form.name, 'Panier du soir');
    fill(form.description, 'Pains, viennoiseries et gâteaux du jour.');
    fill(form.originalPrice, '20');
    fireEvent.click(within(dialog).getByRole('button', { name: '-60%' }));
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(form.errors.promise);
    expect(mockBags.createBagListing).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I promise every bag/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: form.days.sunday }));
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    await waitFor(() => expect(mockBags.createBagListing).toHaveBeenCalledTimes(1));
    const [shopId, body] = mockBags.createBagListing.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(shopId).toBe('shop-1');
    expect(body).toMatchObject({
      name: 'Panier du soir',
      pricing: { originalPrice: 20, discountedPrice: 8 },
      acceptValuePromise: true,
      autoPublish: false,
      saleTime: '18:00',
      pickupWindow: { start: '19:00', end: '21:00' },
    });
    expect((body.weekly as Record<string, unknown>).sunday).toEqual({
      enabled: false,
      quantity: 5,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('finishes the default bag through PATCH, its existing parts kept', async () => {
    renderSection([DEFAULT_SETUP]);
    mockBags.updateBagListing.mockResolvedValue(envelope({ ...DEFAULT_SETUP, status: 'active' }));

    fireEvent.click(await screen.findByRole('button', { name: copy.finish }));
    const dialog = await screen.findByRole('dialog', { name: form.titleFinish });
    expect(screen.getByLabelText(form.name)).toHaveValue('Panier surprise');

    fill(form.description, 'Pains, viennoiseries et gâteaux du jour.');
    fill(form.originalPrice, '15');
    fireEvent.click(within(dialog).getByRole('button', { name: '-60%' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I promise every bag/ }));
    fireEvent.click(within(dialog).getByRole('switch', { name: form.automatic }));
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    await waitFor(() =>
      expect(mockBags.updateBagListing).toHaveBeenCalledWith(
        'listing-1',
        expect.objectContaining({ autoPublish: true, acceptValuePromise: true }),
      ),
    );
    expect(mockBags.createBagListing).not.toHaveBeenCalled();
  });

  it('a refused save keeps the form open with the reason and its reference', async () => {
    renderSection([ACTIVE]);
    mockBags.updateBagListing.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          status: 400,
          code: 'DAILY_BAG_SALE_TIME',
          message: 'The bags must go on sale before the pickup ends.',
          errorId: 'ERR-BAG-5',
        },
      },
    });

    fireEvent.click(within(await rowOf('Panier du soir')).getByRole('button', { name: copy.edit }));
    const dialog = await screen.findByRole('dialog', { name: form.titleEdit });
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    expect(
      await within(dialog).findByText('The bags must go on sale before the pickup ends.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/ERR-BAG-5/)).toBeInTheDocument();
  });

  it('no bag yet: says so and offers to set one up', async () => {
    renderSection([]);
    expect(await screen.findByText(copy.empty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.add })).toBeInTheDocument();
  });

  it('the feature switched off hides the section', async () => {
    const { container } = renderSection({
      isAxiosError: true,
      response: {
        status: 403,
        data: { status: 403, code: 'DAILY_BAGS_UNAVAILABLE', message: 'Not available yet.' },
      },
    });
    await waitFor(() => expect(container.querySelector('[aria-hidden="true"]')).toBeNull());
    expect(container.textContent).toBe('');
  });

  it('a failed read says so, and Retry reads again', async () => {
    renderSection({ isAxiosError: true, message: 'Network Error' });
    expect(await screen.findByText(copy.loadFailed, {}, { timeout: 3000 })).toBeInTheDocument();
    mockBags.listBagListings.mockResolvedValue(envelope([ACTIVE]));
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('Panier du soir')).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('reads in %s, the form included', async locale => {
    renderSection([DEFAULT_SETUP], locale);
    const words = MESSAGES[locale].dashboard.bagListings;
    fireEvent.click(await screen.findByRole('button', { name: words.finish }));
    expect(await screen.findByRole('dialog', { name: words.form.titleFinish })).toBeInTheDocument();
    expect(screen.getByText(words.form.automaticHint)).toBeInTheDocument();
  });

  describe("the bag's photo (owner, 2026-12-06)", () => {
    const PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/panier.webp';
    const FILE = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'panier.jpg', {
      type: 'image/jpeg',
    });
    const fileInput = (dialog: HTMLElement) =>
      dialog.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;

    /** Picks `FILE` in the form and waits for its preview. */
    async function pickPhoto(dialog: HTMLElement) {
      const input = fileInput(dialog);
      expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
      fireEvent.change(input, { target: { files: [FILE] } });
      expect(
        await within(dialog).findByRole('button', { name: form.photoRemove }),
      ).toBeInTheDocument();
    }

    /** A new bag's form filled in completely, as `sets up a new bag` does. */
    async function newBagForm(): Promise<HTMLElement> {
      fireEvent.click(await screen.findByRole('button', { name: copy.add }));
      const dialog = await screen.findByRole('dialog', { name: form.titleNew });
      fill(form.name, 'Panier du soir');
      fill(form.description, 'Pains, viennoiseries et gâteaux du jour.');
      fill(form.originalPrice, '20');
      fireEvent.click(within(dialog).getByRole('button', { name: '-60%' }));
      fireEvent.click(within(dialog).getByRole('checkbox', { name: /I promise every bag/ }));
      return dialog;
    }

    it('a new bag is set up first, then its photo is sent for that bag', async () => {
      renderSection([]);
      mockBags.createBagListing.mockResolvedValue(envelope(ACTIVE));
      mockBags.setBagListingImage.mockResolvedValue(envelope({ ...ACTIVE, image: PHOTO }));
      const dialog = await newBagForm();
      expect(within(dialog).getByText(form.photoReminder)).toBeInTheDocument();

      await pickPhoto(dialog);
      expect(within(dialog).queryByText(form.photoReminder)).toBeNull();
      expect(within(dialog).getByText('panier.jpg')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      await waitFor(() =>
        expect(mockBags.setBagListingImage).toHaveBeenCalledWith('listing-2', FILE),
      );
      expect(mockBags.createBagListing).toHaveBeenCalledTimes(1);
      expect(mockBags.createBagListing.mock.invocationCallOrder[0]).toBeLessThan(
        mockBags.setBagListingImage.mock.invocationCallOrder[0] as number,
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a photo taken back before saving is not sent', async () => {
      renderSection([]);
      mockBags.createBagListing.mockResolvedValue(envelope(ACTIVE));
      const dialog = await newBagForm();
      await pickPhoto(dialog);

      fireEvent.click(within(dialog).getByRole('button', { name: form.photoRemove }));
      expect(within(dialog).getByText(form.photoReminder)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mockBags.setBagListingImage).not.toHaveBeenCalled();
    });

    it('a bag with a photo shows it in the form; Replace sends the new one for that bag', async () => {
      renderSection([{ ...ACTIVE, image: PHOTO }]);
      mockBags.updateBagListing.mockResolvedValue(envelope({ ...ACTIVE, image: PHOTO }));
      mockBags.setBagListingImage.mockResolvedValue(envelope({ ...ACTIVE, image: PHOTO }));

      fireEvent.click(
        within(await rowOf('Panier du soir')).getByRole('button', { name: copy.edit }),
      );
      const dialog = await screen.findByRole('dialog', { name: form.titleEdit });
      expect(within(dialog).getByRole('img', { name: form.photoPreviewAlt })).toHaveAttribute(
        'src',
        PHOTO,
      );
      expect(within(dialog).getByText(form.photoReplace)).toBeInTheDocument();
      expect(within(dialog).queryByText(form.photoReminder)).toBeNull();

      await pickPhoto(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      await waitFor(() =>
        expect(mockBags.setBagListingImage).toHaveBeenCalledWith('listing-2', FILE),
      );
      expect(mockBags.updateBagListing).toHaveBeenCalledWith('listing-2', expect.any(Object));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('the list is read again once the photo is saved, so the new one shows', async () => {
      renderSection([ACTIVE]);
      mockBags.updateBagListing.mockResolvedValue(envelope(ACTIVE));
      let answer: (value: unknown) => void = () => undefined;
      mockBags.setBagListingImage.mockReturnValue(
        new Promise(resolve => {
          answer = resolve;
        }),
      );
      fireEvent.click(
        within(await rowOf('Panier du soir')).getByRole('button', { name: copy.edit }),
      );
      const dialog = await screen.findByRole('dialog', { name: form.titleEdit });
      await pickPhoto(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));
      await waitFor(() => expect(mockBags.setBagListingImage).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(mockBags.listBagListings).toHaveBeenCalledTimes(2));

      mockBags.listBagListings.mockResolvedValue(envelope([{ ...ACTIVE, image: PHOTO }]));
      answer(envelope({ ...ACTIVE, image: PHOTO }));

      expect(await screen.findByRole('img', { name: 'Photo of Panier du soir' })).toHaveAttribute(
        'src',
        PHOTO,
      );
      expect(mockBags.listBagListings).toHaveBeenCalledTimes(3);
    });

    it('a save with no new photo sends none', async () => {
      renderSection([{ ...ACTIVE, image: PHOTO }]);
      mockBags.updateBagListing.mockResolvedValue(envelope({ ...ACTIVE, image: PHOTO }));

      fireEvent.click(
        within(await rowOf('Panier du soir')).getByRole('button', { name: copy.edit }),
      );
      const dialog = await screen.findByRole('dialog', { name: form.titleEdit });
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mockBags.setBagListingImage).not.toHaveBeenCalled();
    });

    it('a refused photo keeps the new bag: the form says so, and the next Save changes that bag', async () => {
      renderSection([]);
      mockBags.createBagListing.mockResolvedValue(envelope(ACTIVE));
      mockBags.updateBagListing.mockResolvedValue(envelope(ACTIVE));
      mockBags.setBagListingImage.mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            status: 400,
            code: 'FILE_TOO_LARGE',
            message: 'This file is too large. The limit is 10 MB.',
            errorId: 'ERR-PHOTO-1',
          },
        },
      });
      const dialog = await newBagForm();
      await pickPhoto(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      const alert = await within(dialog).findByRole('alert');
      expect(alert).toHaveTextContent(form.errors.photoNotSaved);
      expect(alert).toHaveTextContent('This file is too large. The limit is 10 MB.');
      expect(alert).toHaveTextContent(/ERR-PHOTO-1/);
      expect(screen.getByRole('dialog', { name: form.titleEdit })).toBeInTheDocument();
      // The bag is saved: the list reads it again.
      await waitFor(() => expect(mockBags.listBagListings).toHaveBeenCalledTimes(2));

      mockBags.setBagListingImage.mockResolvedValueOnce(envelope({ ...ACTIVE, image: PHOTO }));
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mockBags.createBagListing).toHaveBeenCalledTimes(1);
      expect(mockBags.updateBagListing).toHaveBeenCalledWith('listing-2', expect.any(Object));
      expect(mockBags.setBagListingImage).toHaveBeenCalledTimes(2);
      expect(mockBags.setBagListingImage).toHaveBeenLastCalledWith('listing-2', FILE);
    });

    it('a photo that never got an answer says to try again', async () => {
      renderSection([]);
      mockBags.createBagListing.mockResolvedValue(envelope(ACTIVE));
      mockBags.setBagListingImage.mockRejectedValue({
        isAxiosError: true,
        message: 'Network Error',
      });
      const dialog = await newBagForm();
      await pickPhoto(dialog);
      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

      const alert = await within(dialog).findByRole('alert');
      expect(alert).toHaveTextContent(form.errors.photoNotSaved);
      expect(alert).toHaveTextContent(form.errors.photoRetry);
    });

    it('the list shows each photo, and the reminder for a bag with none', async () => {
      renderSection([
        { ...ACTIVE, image: PHOTO },
        { ...ACTIVE, id: 'listing-3', name: 'Panier du midi' },
      ]);

      const withPhoto = await rowOf('Panier du soir');
      expect(
        within(withPhoto).getByRole('img', { name: 'Photo of Panier du soir' }),
      ).toHaveAttribute('src', PHOTO);
      expect(within(withPhoto).queryByText(copy.photoReminder)).toBeNull();

      // No bag photo, a shop with none: the cover, named by the shop (§13.18).
      const without = await rowOf('Panier du midi');
      expect(within(without).getByRole('img', { name: 'Boulangerie A' })).toBe(
        within(without).getByTestId('offer-cover'),
      );
      expect(without.querySelector('img')).toBeNull();
      expect(within(without).getByText(copy.photoReminder)).toBeInTheDocument();
    });

    it("a bag with no photo shows its shop's photo, with the bag's alt", async () => {
      const SHOP_PHOTO = 'https://example.supabase.co/storage/v1/object/public/shops/vitrine.webp';
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([
          { _id: 'shop-1', name: 'Boulangerie A', status: 'active', images: [SHOP_PHOTO] },
        ]),
      );
      renderSection([{ ...ACTIVE, id: 'listing-3', name: 'Panier du midi' }]);
      const bag = await rowOf('Panier du midi');
      expect(within(bag).getByRole('img', { name: 'Photo of Panier du midi' })).toHaveAttribute(
        'src',
        SHOP_PHOTO,
      );
      expect(within(bag).getByText(copy.photoReminder)).toBeInTheDocument();
    });

    it.each(['fr', 'ar'] as const)('the photo field and reminders read in %s', async locale => {
      renderSection([{ ...ACTIVE, image: undefined }], locale);
      const words = MESSAGES[locale].dashboard.bagListings;
      const bag = await rowOf('Panier du soir');
      expect(within(bag).getByText(words.photoReminder)).toBeInTheDocument();

      fireEvent.click(within(bag).getByRole('button', { name: words.edit }));
      const dialog = await screen.findByRole('dialog', { name: words.form.titleEdit });
      expect(within(dialog).getByText(words.form.photo)).toBeInTheDocument();
      expect(within(dialog).getByText(words.form.photoHint)).toBeInTheDocument();
      expect(within(dialog).getByText(words.form.photoCta)).toBeInTheDocument();
      expect(within(dialog).getByText(words.form.photoReminder)).toBeInTheDocument();
    });
  });
});

/**
 * The bag form in the offer window (owner concept F, 2026-12-06): the price as
 * a value and a discount chip, the week as one stepper with day toggles or a
 * number per day, New and Edit the same window.
 */
describe('the bag form in the offer window', () => {
  const window = form;

  async function openEdit(listing: BagListing): Promise<HTMLElement> {
    renderSection([listing]);
    mockBags.updateBagListing.mockResolvedValue(envelope(listing));
    fireEvent.click(
      within(await rowOf(listing.name ?? '')).getByRole('button', { name: copy.edit }),
    );
    return screen.findByRole('dialog', { name: window.titleEdit });
  }

  async function savedBody(dialog: HTMLElement): Promise<Record<string, unknown>> {
    fireEvent.click(within(dialog).getByRole('button', { name: window.save }));
    await waitFor(() => expect(mockBags.updateBagListing).toHaveBeenCalledTimes(1));
    return (mockBags.updateBagListing.mock.calls[0] as [string, Record<string, unknown>])[1];
  }

  const quantities = (body: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(body.weekly as Record<string, { enabled: boolean; quantity: number }>).map(
        ([day, value]) => [day, value.quantity],
      ),
    );

  it('a saved price opens on its chip, with what the customer pays worked out', async () => {
    const dialog = await openEdit(ACTIVE);
    expect(within(dialog).getByRole('button', { name: '-60%' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByLabelText(window.originalPrice)).toHaveValue('20');
    expect(within(dialog).getAllByText(/8\.000/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/They save .*12\.000/)).toBeInTheDocument();
  });

  it('a saved price no chip gives is kept exactly, with no chip, until one is picked', async () => {
    const odd: BagListing = {
      ...ACTIVE,
      pricing: { originalPrice: 20, discountedPrice: 7.5, discountPercentage: 63, currency: 'TND' },
    };
    const dialog = await openEdit(odd);
    for (const chip of ['-40%', '-50%', '-60%', '-70%', '-80%', '-90%']) {
      expect(within(dialog).getByRole('button', { name: chip })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    }
    expect(
      within(dialog).getByText('Your saved price is kept (63% off). Pick a discount to change it.'),
    ).toBeInTheDocument();
    expect((await savedBody(dialog)).pricing).toEqual({ originalPrice: 20, discountedPrice: 7.5 });
  });

  it('picking a chip on a kept price sends the chip price', async () => {
    const dialog = await openEdit({
      ...ACTIVE,
      pricing: { originalPrice: 20, discountedPrice: 7.5, discountPercentage: 63, currency: 'TND' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '-70%' }));
    expect((await savedBody(dialog)).pricing).toEqual({ originalPrice: 20, discountedPrice: 6 });
  });

  it('a new original value keeps the chip: the customer price follows it', async () => {
    const dialog = await openEdit(ACTIVE);
    fireEvent.change(within(dialog).getByLabelText(window.originalPrice), {
      target: { value: '12.5' },
    });
    // The promise box stays ticked from the saved bag, and is given again for the new value.
    expect(within(dialog).getByRole('checkbox', { name: /I promise every bag/ })).toBeChecked();
    expect((await savedBody(dialog)).pricing).toEqual({ originalPrice: 12.5, discountedPrice: 5 });
  });

  it('one stepper sets every selling day; a day switched off keeps its number', async () => {
    const dialog = await openEdit({
      ...ACTIVE,
      weekly: { ...ACTIVE.weekly, sunday: { enabled: false, quantity: 2 } } as NonNullable<
        BagListing['weekly']
      >,
    });
    const each = within(dialog).getByLabelText(window.sameEach);
    expect(each).toHaveValue('6');
    fireEvent.click(within(dialog).getByRole('button', { name: window.increaseEach }));
    fireEvent.click(within(dialog).getByRole('button', { name: window.increaseEach }));
    expect(each).toHaveValue('8');
    expect(within(dialog).getByText('48 bags a week')).toBeInTheDocument();

    const body = await savedBody(dialog);
    expect(quantities(body)).toEqual({
      monday: 8,
      tuesday: 8,
      wednesday: 8,
      thursday: 8,
      friday: 8,
      saturday: 8,
      sunday: 2,
    });
    expect((body.weekly as Record<string, { enabled: boolean }>).sunday?.enabled).toBe(false);
  });

  it('the stepper stops at 1 and at 1000, the limits the form checks', async () => {
    const dialog = await openEdit(ACTIVE);
    const each = within(dialog).getByLabelText(window.sameEach);
    const fewer = within(dialog).getByRole('button', { name: window.decreaseEach });
    const more = within(dialog).getByRole('button', { name: window.increaseEach });

    fireEvent.change(each, { target: { value: '1' } });
    expect(fewer).toBeDisabled();
    expect(more).toBeEnabled();
    fireEvent.click(fewer);
    expect(each).toHaveValue('1');

    fireEvent.change(each, { target: { value: '1000' } });
    expect(more).toBeDisabled();
    expect(fewer).toBeEnabled();
    fireEvent.click(more);
    expect(each).toHaveValue('1000');
  });

  it('the box keeps digits only and has no spin arrows', async () => {
    const dialog = await openEdit(ACTIVE);
    const each = within(dialog).getByLabelText(window.sameEach);
    fireEvent.change(each, { target: { value: '1a2.' } });
    expect(each).toHaveValue('12');
    expect(dialog.querySelector('input[type="number"]')).toBeNull();
  });

  it('a different number per day: each day keeps its own number when the mode is switched back and forth', async () => {
    const dialog = await openEdit(ACTIVE);
    fireEvent.click(within(dialog).getByRole('button', { name: window.perDay }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'One bag more on Friday' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'One bag fewer on Monday' }));
    expect(within(dialog).getByLabelText('Bags on Friday')).toHaveValue('7');
    expect(within(dialog).getByLabelText('Bags on Monday')).toHaveValue('5');

    fireEvent.click(within(dialog).getByRole('button', { name: window.sameLink }));
    expect(within(dialog).getByText(window.mixedHint)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: window.perDay }));

    expect(within(dialog).getByLabelText('Bags on Friday')).toHaveValue('7');
    expect(within(dialog).getByLabelText('Bags on Monday')).toHaveValue('5');
    expect(within(dialog).getByLabelText('Bags on Tuesday')).toHaveValue('6');
    const body = await savedBody(dialog);
    expect(quantities(body)).toMatchObject({ monday: 5, tuesday: 6, friday: 7 });
  });

  it('a saved week with different numbers opens on the number per day', async () => {
    const dialog = await openEdit({
      ...ACTIVE,
      weekly: { ...ACTIVE.weekly, saturday: { enabled: true, quantity: 10 } } as NonNullable<
        BagListing['weekly']
      >,
    });
    expect(within(dialog).getByLabelText('Bags on Saturday')).toHaveValue('10');
    expect(within(dialog).getByLabelText('Bags on Monday')).toHaveValue('6');
    expect(within(dialog).queryByLabelText(window.sameEach)).toBeNull();
  });

  it('a day switched back on while every day sells one number takes that number', async () => {
    const dialog = await openEdit({
      ...ACTIVE,
      weekly: { ...ACTIVE.weekly, sunday: { enabled: false, quantity: 2 } } as NonNullable<
        BagListing['weekly']
      >,
    });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: window.days.sunday }));
    expect(within(dialog).getByRole('checkbox', { name: window.days.sunday })).toBeChecked();
    expect(quantities(await savedBody(dialog)).sunday).toBe(6);
  });

  it('New and Edit are the same window: card, price, week and times', async () => {
    renderSection([ACTIVE]);
    fireEvent.click(await screen.findByRole('button', { name: copy.add }));
    const created = await screen.findByRole('dialog', { name: window.titleNew });
    const parts = (dialog: HTMLElement) =>
      within(dialog)
        .getAllByRole('heading', { level: 3 })
        .map(heading => heading.textContent);
    const newParts = parts(created);
    expect(newParts).toEqual([window.priceTitle, window.week, window.timesTitle]);
    // No price and no chip yet on a new bag.
    expect(within(created).getByLabelText(window.originalPrice)).toHaveValue('');
    expect(
      within(created)
        .queryAllByRole('button', { pressed: true })
        .map(chip => chip.textContent),
    ).toEqual([]);
    fireEvent.click(within(created).getByRole('button', { name: window.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(await rowOf('Panier du soir')).getByRole('button', { name: copy.edit }));
    const edited = await screen.findByRole('dialog', { name: window.titleEdit });
    expect(parts(edited)).toEqual(newParts);
  });

  it('the card shows the name as typed, the shop, and both prices', async () => {
    const dialog = await openEdit(ACTIVE);
    fireEvent.change(within(dialog).getByLabelText(window.name), {
      target: { value: 'Panier gourmand' },
    });
    expect(within(dialog).getByText('Panier gourmand')).toBeInTheDocument();
    // What the merchant typed takes its own direction: a Latin name in Arabic truncates at its end.
    expect(within(dialog).getByText('Panier gourmand')).toHaveAttribute('dir', 'auto');
    expect(within(dialog).getByLabelText(window.name)).toHaveAttribute('dir', 'auto');
    expect(within(dialog).getByLabelText(window.description)).toHaveAttribute('dir', 'auto');
    expect(within(dialog).getAllByText('Boulangerie A').length).toBeGreaterThan(0);
    // No photo, a shop with none: the card's picture is the full cover, named by the shop.
    expect(within(dialog).getByTestId('offer-cover')).toHaveAttribute(
      'aria-label',
      'Boulangerie A',
    );
  });

  it.each(['fr', 'ar'] as const)(
    'reads in %s, with the stepper in the reading order',
    async locale => {
      renderSection([ACTIVE], locale);
      const words = MESSAGES[locale].dashboard.bagListings;
      fireEvent.click(
        within(await rowOf('Panier du soir')).getByRole('button', { name: words.edit }),
      );
      const dialog = await screen.findByRole('dialog', { name: words.form.titleEdit });
      expect(within(dialog).getByText(words.form.priceTitle)).toBeInTheDocument();
      expect(
        within(dialog).getByText(MESSAGES[locale].dashboard.offerWindow.customerPays),
      ).toBeInTheDocument();
      for (const day of Object.keys(words.form.days) as (keyof typeof words.form.days)[]) {
        expect(within(dialog).getByRole('checkbox', { name: words.form.days[day] })).toBeChecked();
      }

      // − before the box before +, by DOM order alone: Arabic (dir=rtl) shows − on the right.
      const fewer = within(dialog).getByRole('button', { name: words.form.decreaseEach });
      const box = within(dialog).getByLabelText(words.form.sameEach);
      const more = within(dialog).getByRole('button', { name: words.form.increaseEach });
      expect(fewer.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(box.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const group = box.parentElement as HTMLElement;
      expect(group.className).not.toMatch(/row-reverse/);
      expect(group).not.toHaveAttribute('dir');
    },
  );
});

describe('dynamic pricing in the bag form (owner, 2026-12-06)', () => {
  const dynamic = form.dynamic;
  const NOT_DEEPER = {
    isAxiosError: true,
    response: {
      status: 400,
      data: {
        status: 400,
        code: 'DYNAMIC_PRICE_NOT_DEEPER',
        message: 'The deepest discount must be deeper than the bag’s own discount.',
        errorId: 'ERR-DYN-1',
      },
    },
  };

  async function editForm(listing: BagListing = ACTIVE, locale: Locale = 'en') {
    renderSection([listing], locale);
    const words = MESSAGES[locale].dashboard.bagListings;
    fireEvent.click(
      within(await rowOf(listing.name ?? '')).getByRole('button', { name: words.edit }),
    );
    return screen.findByRole('dialog', { name: words.form.titleEdit });
  }

  const deepestGroup = (dialog: HTMLElement) =>
    within(dialog).getByRole('group', { name: dynamic.deepest });
  const levelsOf = (dialog: HTMLElement) =>
    within(within(dialog).getByRole('list', { name: dynamic.levels })).getAllByRole('listitem');

  it('is off by default, says when the price goes down, and shows no levels', async () => {
    renderSection([]);
    fireEvent.click(await screen.findByRole('button', { name: copy.add }));
    const dialog = await screen.findByRole('dialog', { name: form.titleNew });

    expect(within(dialog).getByRole('switch', { name: dynamic.title })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(within(dialog).getByText(dynamic.hint)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: dynamic.deepest })).toBeNull();
    expect(within(dialog).queryByRole('list', { name: dynamic.levels })).toBeNull();
  });

  it('switched on: 70 % is picked, the five levels are shown, and both are sent', async () => {
    mockBags.updateBagListing.mockResolvedValue(envelope(ACTIVE));
    const dialog = await editForm();

    fireEvent.click(within(dialog).getByRole('switch', { name: dynamic.title }));
    expect(within(deepestGroup(dialog)).getByRole('button', { name: '-70%' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // 20 TND at -60 % (8 TND) down to -70 % (6 TND), each level rounded up to 50 millimes.
    expect(levelsOf(dialog).map(level => level.textContent?.replace(/\s/g, ' '))).toEqual([
      'TND 8.000-60%',
      'TND 7.500-63%',
      'TND 7.000-65%',
      'TND 6.500-68%',
      'TND 6.000-70%',
    ]);

    fireEvent.click(within(deepestGroup(dialog)).getByRole('button', { name: '-80%' }));
    expect(levelsOf(dialog).at(-1)).toHaveTextContent('TND 4.000-80%');
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    await waitFor(() =>
      expect(mockBags.updateBagListing).toHaveBeenCalledWith(
        'listing-2',
        expect.objectContaining({ dynamicPricing: { enabled: true, deepestDiscount: 80 } }),
      ),
    );
  });

  it('a bag saved with it off sends it off, its deepest discount kept', async () => {
    mockBags.updateBagListing.mockResolvedValue(envelope(ACTIVE));
    const dialog = await editForm({
      ...ACTIVE,
      dynamicPricing: { enabled: false, deepestDiscount: 90 },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));
    await waitFor(() =>
      expect(mockBags.updateBagListing).toHaveBeenCalledWith(
        'listing-2',
        expect.objectContaining({ dynamicPricing: { enabled: false, deepestDiscount: 90 } }),
      ),
    );
  });

  it('a bag saved with it on opens on its levels', async () => {
    const dialog = await editForm({
      ...ACTIVE,
      dynamicPricing: { enabled: true, deepestDiscount: 90 },
    });
    expect(within(dialog).getByRole('switch', { name: dynamic.title })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(levelsOf(dialog).at(-1)).toHaveTextContent('TND 2.000-90%');
  });

  const { pricing: _pricing, ...UNPRICED } = ACTIVE;
  describe.each([
    {
      reason: 'invalid_price',
      listing: { ...UNPRICED, missing: ['pricing'] } as BagListing,
      words: dynamic.refusal.invalid_price,
    },
    {
      reason: 'start_out_of_range',
      // A price stored before the chips, 35 % off: the form keeps it as it is.
      listing: {
        ...ACTIVE,
        pricing: {
          originalPrice: 20,
          discountedPrice: 13,
          discountPercentage: 35,
          currency: 'TND',
        },
      } as BagListing,
      words: dynamic.refusal.start_out_of_range,
    },
    {
      reason: 'deepest_out_of_range',
      listing: { ...ACTIVE, dynamicPricing: { enabled: true, deepestDiscount: 95 } },
      words: dynamic.refusal.deepest_out_of_range,
    },
    {
      reason: 'deepest_not_deeper',
      listing: { ...ACTIVE, dynamicPricing: { enabled: true, deepestDiscount: 60 } },
      words: dynamic.refusal.deepest_not_deeper.replace('{percent}', '60'),
    },
  ])('refusal $reason', ({ listing, words }) => {
    it('is worded in place of the levels, and Save sends nothing', async () => {
      const dialog = await editForm(listing);
      if (!listing.dynamicPricing.enabled) {
        fireEvent.click(within(dialog).getByRole('switch', { name: dynamic.title }));
      }
      expect(within(dialog).queryByRole('list', { name: dynamic.levels })).toBeNull();
      expect(within(dialog).getByText(words)).toBeInTheDocument();

      fireEvent.click(within(dialog).getByRole('button', { name: form.save }));
      expect(within(dialog).getByRole('alert')).toBeInTheDocument();
      expect(mockBags.updateBagListing).not.toHaveBeenCalled();
    });
  });

  it('a deepest discount no deeper than the bag own: Save names the refusal', async () => {
    const dialog = await editForm({
      ...ACTIVE,
      dynamicPricing: { enabled: true, deepestDiscount: 60 },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      dynamic.refusal.deepest_not_deeper.replace('{percent}', '60'),
    );
  });

  it('the server refusal is said in the form, with its reference', async () => {
    mockBags.updateBagListing.mockRejectedValue(NOT_DEEPER);
    const dialog = await editForm({
      ...ACTIVE,
      dynamicPricing: { enabled: true, deepestDiscount: 70 },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));
    expect(
      await within(dialog).findByText(
        'The deepest discount must be deeper than the bag’s own discount.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/ERR-DYN-1/)).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
    const words = MESSAGES[locale].dashboard.bagListings.form.dynamic;
    const dialog = await editForm(
      { ...ACTIVE, dynamicPricing: { enabled: true, deepestDiscount: 60 } },
      locale,
    );
    expect(within(dialog).getByRole('switch', { name: words.title })).toBeInTheDocument();
    expect(within(dialog).getByText(words.hint)).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: words.deepest })).toBeInTheDocument();
    expect(
      within(dialog).getByText(words.refusal.deepest_not_deeper.replace('{percent}', '60')),
    ).toBeInTheDocument();
  });
});
