import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { OfferStatus } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOffer } from '@/types/dashboard';

import { OfferCard } from '../offer-card';
import { MERCHANT_OFFER_STATUS } from '../offer-status';

/**
 * The merchant's offer card in every status. A paused offer used to fall back
 * to the Draft badge with no button at all, so the merchant could not put it
 * back on sale; an active one had no way to pause. The card was also English
 * in every language.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const STATUSES = Object.values(OfferStatus);

const offerIn = (status: string): MerchantOffer => ({
  id: 'offer-1',
  title: 'Panier du jour',
  type: 'surprise_bag',
  pricing: {
    originalPrice: 20,
    discountedPrice: 8,
    discountPercentage: 60,
  } as MerchantOffer['pricing'],
  totalQuantity: 5,
  availableQuantity: 3,
  availableFrom: '2026-10-25T08:00:00.000Z',
  availableUntil: '2026-10-25T12:00:00.000Z',
  status,
  isFeatured: false,
  establishment: { name: 'Boulangerie A' },
  ctaState: 'available',
});

/** The offer's shop, with no photo: the card then draws its cover. */
const SHOP = { name: 'Boulangerie A', type: 'bakery', images: [] };

const handlers = {
  onPublish: jest.fn(),
  onMarkSoldOut: jest.fn(),
  onCancelOffer: jest.fn(),
  onDelete: jest.fn(),
  onReactivate: jest.fn(),
  onEdit: jest.fn(),
  onPause: jest.fn(),
  onResume: jest.fn(),
};

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderCard(locale: Locale, status: string) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <OfferCard
        offer={offerIn(status)}
        shop={SHOP}
        isEstablishmentApproved
        isPending={false}
        {...handlers}
      />
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].dashboard.merchantOffers;
}

/** What the card said in English whatever the language. */
const FORMER_ENGLISH = [
  'Publish Now',
  'Mark Sold Out',
  'Stop Sales',
  'Reactivate',
  'Not published',
  'bags left',
  'Low Stock',
  'Suspended by admin',
  'Surprise Bag',
];

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  it.each(STATUSES)('a %s offer shows its own status', status => {
    const t = renderCard(locale, status);
    const label = (t.card.status as Record<string, string>)[status];
    expect(MERCHANT_OFFER_STATUS[status].badgeKey).toBe(`card.status.${status}`);
    expect(label).toEqual(expect.any(String));
    expect(screen.getByText(label!)).toBeInTheDocument();
  });

  it('a paused offer reads Paused, not Draft, and offers Resume', () => {
    const t = renderCard(locale, OfferStatus.PAUSED);

    expect(screen.getByText(t.card.status.paused)).toBeInTheDocument();
    expect(screen.queryByText(t.card.status.draft)).toBeNull();
    expect(screen.queryByText(t.card.draftBanner)).toBeNull();
    expect(screen.getByText(t.card.pausedNote)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.card.pause })).toBeNull();
    expect(screen.queryByRole('button', { name: t.card.publishNow })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t.card.resume }));
    expect(handlers.onResume).toHaveBeenCalledTimes(1);
    expect(handlers.onPause).not.toHaveBeenCalled();
  });

  it('an active offer can be paused at once, with no confirmation', () => {
    const t = renderCard(locale, OfferStatus.ACTIVE);

    expect(screen.queryByRole('button', { name: t.card.resume })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t.card.pause }));
    expect(handlers.onPause).toHaveBeenCalledTimes(1);
    expect(handlers.onResume).not.toHaveBeenCalled();
  });

  it.each(STATUSES.filter(s => s !== OfferStatus.ACTIVE && s !== OfferStatus.PAUSED))(
    'a %s offer offers neither Pause nor Resume',
    status => {
      const t = renderCard(locale, status);
      expect(screen.queryByRole('button', { name: t.card.pause })).toBeNull();
      expect(screen.queryByRole('button', { name: t.card.resume })).toBeNull();
    },
  );

  if (locale !== 'en') {
    it.each(STATUSES)('a %s offer has no English left', status => {
      renderCard(locale, status);
      const text = document.body.textContent ?? '';
      for (const english of FORMER_ENGLISH) expect(text).not.toContain(english);
    });
  }
});

it('every status has a tab and a badge of its own', () => {
  const tabs = STATUSES.map(status => MERCHANT_OFFER_STATUS[status].tabKey);
  const badges = STATUSES.map(status => MERCHANT_OFFER_STATUS[status].badgeKey);
  expect(new Set(tabs).size).toBe(STATUSES.length);
  expect(new Set(badges).size).toBe(STATUSES.length);
});

describe.each(['en', 'fr', 'ar'] as const)('the daily Surprise Bag marker in %s', locale => {
  const marker = MESSAGES[locale].dashboard.merchantOffers.card.dailyBag;

  function renderOffer(offer: MerchantOffer) {
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <OfferCard
          offer={offer}
          shop={SHOP}
          isEstablishmentApproved
          isPending={false}
          {...handlers}
        />
      </NextIntlClientProvider>,
    );
  }

  it("shows on a day of one of the shop's bags (`listingId`)", () => {
    renderOffer({ ...offerIn(OfferStatus.ACTIVE), listingId: 'listing-1' });
    expect(screen.getByText(marker)).toBeInTheDocument();
  });

  it('is absent from an offer made by hand', () => {
    renderOffer(offerIn(OfferStatus.ACTIVE));
    expect(screen.queryByText(marker)).toBeNull();
  });
});

describe.each(['en', 'fr', 'ar'] as const)('"Price reduced" in %s (owner, 2026-12-06)', locale => {
  const label = MESSAGES[locale].dashboard.merchantOffers.card.priceReduced;

  function renderOffer(offer: MerchantOffer) {
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <OfferCard
          offer={offer}
          shop={SHOP}
          isEstablishmentApproved
          isPending={false}
          {...handlers}
        />
      </NextIntlClientProvider>,
    );
  }

  it('shows while dynamic pricing has lowered the price, and the card keeps its two prices', () => {
    const offer = {
      ...offerIn(OfferStatus.ACTIVE),
      listingId: 'listing-1',
      priceReduced: true,
      pricing: {
        ...offerIn(OfferStatus.ACTIVE).pricing,
        discountedPrice: 6,
        discountPercentage: 70,
      },
    };
    renderOffer(offer);
    expect(screen.getByText(label)).toBeInTheDocument();
    // The current price and the original struck through: never a third price.
    // Latin or Arabic-Indic digits, a dot, comma or Arabic decimal separator, three decimals.
    const prices = (document.body.textContent ?? '').match(/[\d٠-٩]+[.,٫][\d٠-٩]{3}/g) ?? [];
    expect(prices).toHaveLength(2);
  });

  it.each([
    ['false', false],
    ['missing', undefined],
  ])('is absent when the field is %s', (_, priceReduced) => {
    const offer = offerIn(OfferStatus.ACTIVE);
    renderOffer(priceReduced === undefined ? offer : { ...offer, priceReduced });
    expect(screen.queryByText(label)).toBeNull();
  });
});

describe('the picture on the card (DESIGN.md §13.18)', () => {
  const PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/o1.webp';

  function renderWith(offer: MerchantOffer) {
    render(
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <OfferCard
          offer={offer}
          shop={SHOP}
          isEstablishmentApproved
          isPending={false}
          {...handlers}
        />
      </NextIntlClientProvider>,
    );
  }

  it('no offer photo and a shop with none: the 72px cover named by the shop, not an initial', () => {
    renderWith(offerIn(OfferStatus.ACTIVE));
    const cover = screen.getByRole('img', { name: 'Boulangerie A' });
    expect(cover).toHaveClass('size-[72px]', 'bg-brand-cream');
    expect(cover).toHaveAttribute('data-cover-type', 'bakery');
    expect(screen.queryByText('P')).toBeNull();
  });

  it.each([
    OfferStatus.EXPIRED,
    OfferStatus.CANCELLED,
    OfferStatus.SOLD_OUT,
    OfferStatus.SUSPENDED,
  ])('a %s offer greys its photo', status => {
    renderWith({ ...offerIn(status), image: PHOTO });
    expect(screen.getByRole('img', { name: 'Panier du jour' })).toHaveClass('grayscale-[30%]');
  });

  it.each([OfferStatus.ACTIVE, OfferStatus.DRAFT, OfferStatus.PAUSED])(
    'a %s offer keeps its photo in colour',
    status => {
      renderWith({ ...offerIn(status), image: PHOTO });
      expect(screen.getByRole('img', { name: 'Panier du jour' })).not.toHaveClass(
        'grayscale-[30%]',
      );
    },
  );
});
