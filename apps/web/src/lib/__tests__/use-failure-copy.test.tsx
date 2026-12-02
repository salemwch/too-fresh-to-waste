import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';
import { useFailureCopy } from '../use-failure-copy';

/**
 * `useFailureCopy`: the server's reason when it gave one, the caller's
 * fallback only when no answer came, and the reference line in the page's
 * language whenever the API logged the failure.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

function wrapperFor(locale: Locale) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        {children}
      </NextIntlClientProvider>
    );
  };
}

const failure = (data: unknown) => ({ response: { status: 403, data } });
const REFUSAL = {
  code: 'SHOP_PAUSED',
  message: 'Votre boutique est en pause.',
  errorId: 'ERR-1764684000000-ABCD1234',
};

describe('useFailureCopy', () => {
  it("keeps the server's reason instead of the fallback", () => {
    const { result } = renderHook(() => useFailureCopy(), { wrapper: wrapperFor('fr') });

    expect(result.current(failure(REFUSAL), 'Échec de la publication.').message).toBe(
      REFUSAL.message,
    );
  });

  it.each([
    ['en', 'Reference: ERR-1764684000000-ABCD1234'],
    ['fr', 'Référence : ERR-1764684000000-ABCD1234'],
    ['ar', 'المرجع: ERR-1764684000000-ABCD1234'],
  ] as const)('labels the reference in %s', (locale, expected) => {
    const { result } = renderHook(() => useFailureCopy(), { wrapper: wrapperFor(locale) });

    expect(result.current(failure(REFUSAL), 'fallback').reference).toBe(expected);
  });

  it('uses the fallback, with no reference, when no answer came', () => {
    const { result } = renderHook(() => useFailureCopy(), { wrapper: wrapperFor('en') });

    expect(result.current(new Error('Network Error'), 'Check your connection.')).toEqual({
      message: 'Check your connection.',
      reference: null,
    });
  });

  it('keeps the same function across renders', () => {
    const { result, rerender } = renderHook(() => useFailureCopy(), {
      wrapper: wrapperFor('en'),
    });
    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });
});
