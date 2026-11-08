import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import { EditOfferModal } from '../edit-offer-modal';
import type { MerchantOffer, UpdateOfferPayload } from '@/types/dashboard';

/**
 * The weight per bag in the edit dialog: it opens on the stored weight, sends
 * it only when the merchant changed it ("1.5 kg", or '' to clear it), and
 * refuses what the create panel refuses, with the same sentence.
 */

const bag = en.dashboard.surpriseBag;
const s = en.dashboard.merchantOffers;
const INVALID = bag.errors.weightInvalid
  .replace('{min, number}', '0.1')
  .replace('{max, number}', '50');

function offerWith(estimatedWeight?: string): MerchantOffer {
  return {
    id: 'offer-1',
    title: 'Panier du jour',
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 5,
    availableQuantity: 5,
    availableUntil: '2026-03-10T13:00:00.000Z',
    status: 'active',
    isFeatured: false,
    establishment: { name: 'Boulangerie A' },
    ctaState: 'available',
    ...(estimatedWeight === undefined ? {} : { estimatedWeight }),
  };
}

function open(estimatedWeight?: string) {
  const onConfirm = jest.fn<void, [UpdateOfferPayload]>();
  render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <EditOfferModal
        offer={offerWith(estimatedWeight)}
        isPending={false}
        onClose={() => undefined}
        onConfirm={onConfirm}
      />
    </NextIntlClientProvider>,
  );
  return onConfirm;
}

/** The label reads "Weight per bag (kg)" followed by "optional". */
const weightBox = (): HTMLElement =>
  screen.getByRole('textbox', { name: /^Weight per bag \(kg\)/ });

const typeWeight = (value: string) => fireEvent.change(weightBox(), { target: { value } });

const save = () => fireEvent.click(screen.getByRole('button', { name: s.editSave }));

const sent = (onConfirm: jest.Mock<void, [UpdateOfferPayload]>): UpdateOfferPayload => {
  expect(onConfirm).toHaveBeenCalledTimes(1);
  return onConfirm.mock.calls[0]?.[0] ?? {};
};

describe('the edit dialog weight per bag', () => {
  it.each([
    ['"1.5 kg"', '1.5 kg', '1.5'],
    ['"0.75 kg"', '0.75 kg', '0.75'],
    ['no weight', undefined, ''],
    ['an older free-text weight, kept as written', 'environ 2 kg', 'environ 2 kg'],
  ])('opens on %s', (_case, stored, shown) => {
    open(stored);

    expect(weightBox()).toHaveValue(shown);
  });

  it.each([
    ['a stored weight', '1.5 kg'],
    ['no weight', undefined],
    ['an older free-text weight', 'environ 2 kg'],
  ])('is not sent when left as it opened (%s)', (_case, stored) => {
    const onConfirm = open(stored);

    save();

    expect(sent(onConfirm)).not.toHaveProperty('estimatedWeight');
  });

  it.each([
    ['2', '2 kg'],
    ['2,5', '2.5 kg'],
    [' 0.4 ', '0.4 kg'],
    ['٢٫٥', '2.5 kg'],
  ])('sends %j as %j', (typed, wire) => {
    const onConfirm = open('1.5 kg');
    typeWeight(typed);

    save();

    expect(sent(onConfirm).estimatedWeight).toBe(wire);
  });

  it('sets a weight on an offer that had none', () => {
    const onConfirm = open();
    typeWeight('1,2');

    save();

    expect(sent(onConfirm).estimatedWeight).toBe('1.2 kg');
  });

  it('emptying the box clears the weight', () => {
    const onConfirm = open('1.5 kg');
    typeWeight('');

    save();

    expect(sent(onConfirm).estimatedWeight).toBe('');
  });

  it('only spaces is emptying it too', () => {
    const onConfirm = open('1.5 kg');
    typeWeight('   ');

    save();

    expect(sent(onConfirm).estimatedWeight).toBe('');
  });

  it.each([
    ['above 50 kg', '80'],
    ['below 0.1 kg', '0.05'],
    ['a unit typed in', '2kg'],
    ['words', 'lourd'],
  ])('refuses %s (%j): says why, sends nothing', (_case, typed) => {
    const onConfirm = open('1.5 kg');
    typeWeight(typed);

    save();

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(INVALID);
    expect(weightBox()).toHaveAttribute('aria-invalid', 'true');
  });

  it('a corrected weight clears the refusal and saves', () => {
    const onConfirm = open('1.5 kg');
    typeWeight('80');
    save();
    expect(onConfirm).not.toHaveBeenCalled();

    typeWeight('8');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(weightBox()).toHaveAttribute('aria-invalid', 'false');
    save();
    expect(sent(onConfirm).estimatedWeight).toBe('8 kg');
  });

  it('an older free-text weight that is edited is held to the rule', () => {
    const onConfirm = open('environ 2 kg');
    typeWeight('environ 3 kg');

    save();

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(INVALID);
  });
});
