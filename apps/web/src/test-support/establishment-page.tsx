import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import MerchantEstablishmentPage from '@/app/[locale]/(merchant)/merchant/establishment/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

const MESSAGES = { en, fr, ar } as const;

interface EstablishmentPageOptions {
  locale?: keyof typeof MESSAGES;
  /** Each translation error, so a suite can hold the page to none. */
  onError?: (error: IntlError) => void;
  /** The cache the page writes a saved shop into; a fresh one by default. */
  client?: QueryClient;
  /** Rendered beside the page under the same providers (a card reading the cache). */
  beside?: ReactNode;
}

/**
 * The merchant's shop page (`/merchant/establishment`) under the providers the
 * merchant layout gives it: messages, the Tunis time zone and a query cache.
 */
export function renderEstablishmentPage({
  locale = 'en',
  onError,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  beside,
}: EstablishmentPageOptions = {}) {
  const view = render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      {...(onError ? { onError } : {})}
    >
      <QueryClientProvider client={client}>
        {beside}
        <MerchantEstablishmentPage />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { ...view, client };
}
