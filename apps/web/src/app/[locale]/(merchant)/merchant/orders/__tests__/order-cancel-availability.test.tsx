import { fireEvent, render, screen } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import { OrderDetailContent } from '@/components/dashboard/merchant/orders/orders-page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOrder, OrderStatus } from '@/types/dashboard';

/**
 * Once the driver has collected the food the backend refuses ordinary
 * cancellation (409 ORDER_OUT_FOR_DELIVERY): only the driver's failed-delivery
 * report can end the order. The merchant sees Cancel disabled with the reason,
 * never a button that fails. Every earlier status still cancels.
 *
 * Rendered with the real messages, as the merchant layout provides them.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** The text a `dashboard.merchantOrders` key renders to. */
const label = (locale: Locale, key: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'dashboard.merchantOrders' as never,
    }) as unknown as (key: string) => string
  )(key);

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      {ui}
    </NextIntlClientProvider>,
  );
}

const order = (status: OrderStatus): MerchantOrder => ({
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status,
  paymentStatus: 'paid',
  paymentDetails: { method: 'pay_on_delivery', currency: 'TND' },
  customerId: {
    _id: 'cust-1',
    firstName: 'Amira',
    lastName: 'Ben Ali',
    email: 'amira@example.com',
  },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  pickupDetails: { pickupCode: '123456' },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const cancelButton = (locale: Locale = 'en') =>
  screen.queryByRole('button', { name: label(locale, 'cancelOrder') });

const unavailableNote = (locale: Locale = 'en') => label(locale, 'cancelUnavailableOutForDelivery');

describe('merchant order detail - cancelling', () => {
  describe('out for delivery', () => {
    it.each(['en', 'fr', 'ar'] as const)(
      'shows Cancel disabled with the translated reason (%s)',
      locale => {
        renderIn(
          locale,
          <OrderDetailContent order={order('out_for_delivery')} onCancel={jest.fn()} />,
        );

        const button = cancelButton(locale);
        expect(button).toHaveAttribute('aria-disabled', 'true');
        const note = screen.getByText(unavailableNote(locale));
        // The reason is tied to the control, so a screen reader announces it.
        expect(button).toHaveAttribute('aria-describedby', note.id);
        expect(note.id).not.toBe('');
      },
    );

    it('cannot start a cancellation by click or keyboard', () => {
      const onCancel = jest.fn();
      renderIn('en', <OrderDetailContent order={order('out_for_delivery')} onCancel={onCancel} />);

      const button = cancelButton() as HTMLElement;
      fireEvent.click(button);
      button.focus();
      fireEvent.keyDown(button, { key: 'Enter' });
      fireEvent.keyUp(button, { key: ' ' });

      expect(onCancel).not.toHaveBeenCalled();
      // Still reachable by keyboard, so the reason can be read.
      expect(button).toHaveFocus();
    });
  });

  describe('before the driver collects, cancelling still works', () => {
    it.each<OrderStatus>([
      'pending',
      'pending_payment',
      'reserved',
      'confirmed',
      'ready_for_pickup',
      'driver_assigned',
    ])('%s: Cancel is enabled and opens the cancellation', status => {
      const onCancel = jest.fn();
      renderIn('en', <OrderDetailContent order={order(status)} onCancel={onCancel} />);

      const button = cancelButton() as HTMLElement;
      expect(button).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByText(unavailableNote())).not.toBeInTheDocument();

      fireEvent.click(button);

      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  });

  it.each<OrderStatus>(['picked_up', 'completed', 'delivered', 'cancelled', 'expired'])(
    '%s: no Cancel is offered at all (unchanged)',
    status => {
      renderIn('en', <OrderDetailContent order={order(status)} onCancel={jest.fn()} />);

      expect(cancelButton()).not.toBeInTheDocument();
      expect(screen.queryByText(unavailableNote())).not.toBeInTheDocument();
    },
  );
});
