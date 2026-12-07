import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import { EditOfferModal } from '../edit-offer-modal';
import type { MerchantOffer, UpdateOfferPayload } from '@/types/dashboard';

/**
 * The edit dialog's discount is snapped to its options, so an offer priced off
 * them - a dynamic pricing level such as 5.000 of 20.000 (75 %) - must not be
 * re-priced by a save that never touched a price: that would raise the price
 * and stop the bag's dynamic pricing (`.claude/work/dynamic-pricing.md`).
 */

const s = en.dashboard.merchantOffers;

const levelOffer: MerchantOffer = {
  id: 'offer-1',
  title: 'Panier du jour',
  type: 'surprise_bag',
  pricing: { originalPrice: 20, discountedPrice: 5, discountPercentage: 75, currency: 'TND' },
  totalQuantity: 5,
  availableQuantity: 5,
  availableUntil: '2026-03-10T13:00:00.000Z',
  status: 'active',
  isFeatured: false,
  establishment: { name: 'Boulangerie A' },
  ctaState: 'available',
  priceReduced: true,
};

function open() {
  const onConfirm = jest.fn<void, [UpdateOfferPayload]>();
  render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <EditOfferModal
        offer={levelOffer}
        isPending={false}
        onClose={() => undefined}
        onConfirm={onConfirm}
      />
    </NextIntlClientProvider>,
  );
  return onConfirm;
}

const save = () => fireEvent.click(screen.getByRole('button', { name: s.editSave }));
const sent = (onConfirm: jest.Mock<void, [UpdateOfferPayload]>): UpdateOfferPayload => {
  expect(onConfirm).toHaveBeenCalledTimes(1);
  return onConfirm.mock.calls[0]?.[0] ?? {};
};

describe('the edit dialog on an offer priced off its discount options', () => {
  it('a name-only edit sends the name and no prices', () => {
    const onConfirm = open();
    fireEvent.change(screen.getByLabelText(s.editFieldTitle), {
      target: { value: 'Panier du soir' },
    });

    save();

    expect(sent(onConfirm)).toEqual({ title: 'Panier du soir' });
  });

  it('a discount chosen by the merchant sends the new prices', () => {
    const onConfirm = open();
    fireEvent.click(screen.getByRole('button', { name: '-60%' }));

    save();

    expect(sent(onConfirm).pricing).toEqual({ originalPrice: 20, discountedPrice: 8 });
  });

  it('a new value price sends the prices at the shown discount', () => {
    const onConfirm = open();
    fireEvent.change(screen.getByLabelText(s.editFieldPrice), { target: { value: '30' } });

    save();

    expect(sent(onConfirm).pricing?.originalPrice).toBe(30);
  });
});
