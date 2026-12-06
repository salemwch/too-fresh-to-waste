import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { WebSocketEvents } from '@foodwaste/shared';
import { NextIntlClientProvider, createTranslator, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import { useMerchantOrdersSocket } from '../use-merchant-orders-socket';
import { useAuthStore } from '@/lib/auth';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import type { ReactNode } from 'react';

/**
 * The toast an order arriving shows on every merchant page. It was English
 * whatever the merchant reads ("New order #...!", "New order created! Check
 * it."); it now speaks the page's language.
 */

jest.mock('sonner', () => ({ toast: { success: jest.fn() } }));

const handlers = new Map<string, (payload: unknown) => void>();
const fakeSocket = {
  on: jest.fn((event: string, cb: (payload: unknown) => void) => {
    handlers.set(event, cb);
  }),
  emit: jest.fn(),
  disconnect: jest.fn(),
};
jest.mock('socket.io-client', () => ({ io: jest.fn(() => fakeSocket) }));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const success = jest.mocked(toast.success);

let intlErrors: IntlError[] = [];
beforeEach(() => {
  handlers.clear();
  jest.clearAllMocks();
  intlErrors = [];
  useAuthStore.setState({ isAuthenticated: true });
});
afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function mount(locale: Locale) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </NextIntlClientProvider>
  );
  renderHook(() => useMerchantOrdersSocket(), { wrapper });
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.newOrderToast',
  });
}

const arrive = (data: Record<string, unknown>) =>
  act(() => {
    handlers.get(WebSocketEvents.ORDER_NEW)?.({ data });
  });

describe.each(Object.keys(MESSAGES) as Locale[])('the new order toast in %s', locale => {
  it('names the order by its number', () => {
    const t = mount(locale);

    arrive({ orderId: 'order-9', orderNumber: 'ORD-9', customerName: 'Hela' });

    expect(success).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledWith(
      t('title', { number: 'ORD-9' }),
      expect.objectContaining({ description: t('description') }),
    );
    expect(t('title', { number: 'ORD-9' })).toContain('ORD-9');
  });

  it('an order without a number still reads as a sentence', () => {
    const t = mount(locale);

    // Only the unwrapped form may leave the number out (`newOrderPayloadSchema`).
    act(() => {
      handlers.get(WebSocketEvents.ORDER_NEW)?.({ orderId: 'order-9' });
    });

    expect(success).toHaveBeenCalledWith(
      t('titleNoNumber'),
      expect.objectContaining({ description: t('description') }),
    );
  });
});

it('the English copy is no longer the old fixed line', () => {
  mount('fr');
  arrive({ orderId: 'order-9', orderNumber: 'ORD-9' });

  const [title, options] = success.mock.calls[0] ?? [];
  expect(title).not.toMatch(/New order/u);
  expect(JSON.stringify(options)).not.toMatch(/Check it/u);
});
