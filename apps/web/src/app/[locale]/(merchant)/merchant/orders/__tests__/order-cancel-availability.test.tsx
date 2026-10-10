import { fireEvent, render, screen } from '@testing-library/react';

import { OrderDetailContent } from '@/components/dashboard/merchant/orders/orders-page';
import type { MerchantOrder, OrderStatus } from '@/types/dashboard';

/**
 * Once the driver has collected the food the backend refuses ordinary
 * cancellation (409 ORDER_OUT_FOR_DELIVERY): only the driver's failed-delivery
 * report can end the order. The merchant sees Cancel disabled with the reason,
 * never a button that fails. Every earlier status still cancels.
 *
 * `t` is passed directly (as in order-money.test.tsx), so no provider is needed.
 */

const LABELS = {
  en: {
    cancelOrder: 'Cancel Order',
    cancelUnavailableOutForDelivery:
      'The driver has already collected this order, so it can no longer be cancelled. If the delivery cannot be completed, the driver will report it.',
  },
  fr: {
    cancelOrder: 'Annuler la commande',
    cancelUnavailableOutForDelivery:
      'Le livreur a déjà récupéré cette commande, elle ne peut donc plus être annulée. Si la livraison ne peut pas aboutir, le livreur le signalera.',
  },
  ar: {
    cancelOrder: 'إلغاء الطلب',
    cancelUnavailableOutForDelivery:
      'استلم السائق هذا الطلب بالفعل، لذلك لم يعد بالإمكان إلغاؤه. إذا تعذّر إتمام التوصيل، فسيبلّغ السائق عن ذلك.',
  },
} as const;

const makeT = (locale: keyof typeof LABELS) => {
  const table: Record<string, string> = LABELS[locale];
  return (key: string) => table[key] ?? key;
};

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

const cancelButton = (locale: keyof typeof LABELS = 'en') =>
  screen.queryByRole('button', { name: LABELS[locale].cancelOrder });

describe('merchant order detail - cancelling', () => {
  describe('out for delivery', () => {
    it.each(['en', 'fr', 'ar'] as const)(
      'shows Cancel disabled with the translated reason (%s)',
      locale => {
        render(
          <OrderDetailContent
            order={order('out_for_delivery')}
            t={makeT(locale)}
            onCancel={jest.fn()}
          />,
        );

        const button = cancelButton(locale);
        expect(button).toHaveAttribute('aria-disabled', 'true');
        const note = screen.getByText(LABELS[locale].cancelUnavailableOutForDelivery);
        // The reason is tied to the control, so a screen reader announces it.
        expect(button).toHaveAttribute('aria-describedby', note.id);
        expect(note.id).not.toBe('');
      },
    );

    it('cannot start a cancellation by click or keyboard', () => {
      const onCancel = jest.fn();
      render(
        <OrderDetailContent
          order={order('out_for_delivery')}
          t={makeT('en')}
          onCancel={onCancel}
        />,
      );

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
      render(<OrderDetailContent order={order(status)} t={makeT('en')} onCancel={onCancel} />);

      const button = cancelButton() as HTMLElement;
      expect(button).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByText(LABELS.en.cancelUnavailableOutForDelivery)).not.toBeInTheDocument();

      fireEvent.click(button);

      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  });

  it.each<OrderStatus>(['picked_up', 'completed', 'delivered', 'cancelled', 'expired'])(
    '%s: no Cancel is offered at all (unchanged)',
    status => {
      render(<OrderDetailContent order={order(status)} t={makeT('en')} onCancel={jest.fn()} />);

      expect(cancelButton()).not.toBeInTheDocument();
      expect(screen.queryByText(LABELS.en.cancelUnavailableOutForDelivery)).not.toBeInTheDocument();
    },
  );
});
