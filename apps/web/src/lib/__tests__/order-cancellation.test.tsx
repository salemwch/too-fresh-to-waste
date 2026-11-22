import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactNode } from 'react';
import { ORDER_CANCELLATION_CODES } from '@foodwaste/shared';

import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import ar from '@/messages/ar.json';

import {
  ORDER_CANCELLATION_LABEL_KEYS,
  isOrderCancellationCode,
  useOrderCancellationLabel,
} from '../order-cancellation';

/**
 * The label the admin and merchant order views show for a platform
 * cancellation. An order without a code, or with one this build does not know
 * (an API newer than the web), shows no label, never a raw key.
 */

const MESSAGES = { en, fr, ar } as const;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function labelIn(locale: keyof typeof MESSAGES) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      {children}
    </NextIntlClientProvider>
  );
  return renderHook(() => useOrderCancellationLabel(), { wrapper }).result.current;
}

describe('useOrderCancellationLabel', () => {
  it.each(['en', 'fr', 'ar'] as const)('labels every shared code in %s', locale => {
    const label = labelIn(locale);
    const block = MESSAGES[locale].dashboard.orderCancellation;
    for (const code of ORDER_CANCELLATION_CODES) {
      expect(label(code)).toBe(block[ORDER_CANCELLATION_LABEL_KEYS[code]]);
    }
  });

  it('gives distinct labels, so the reasons can be told apart', () => {
    const label = labelIn('en');
    const labels = ORDER_CANCELLATION_CODES.map(code => label(code));
    expect(new Set(labels).size).toBe(ORDER_CANCELLATION_CODES.length);
  });

  it.each([undefined, null, '', 'ADMIN_CANCELLED', 'store_suspended', 42])(
    'gives no label for %p',
    value => {
      expect(labelIn('en')(value)).toBeNull();
    },
  );
});

describe('isOrderCancellationCode', () => {
  it('accepts exactly the shared codes', () => {
    for (const code of ORDER_CANCELLATION_CODES) expect(isOrderCancellationCode(code)).toBe(true);
    expect(isOrderCancellationCode('toString')).toBe(false);
  });
});
