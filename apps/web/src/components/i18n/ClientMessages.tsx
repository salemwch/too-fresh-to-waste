import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';

import { pickMessages } from '@/lib/pick-messages';

/**
 * Sends the client components below it only these translation namespaces.
 *
 * A server component: the messages are picked during the render that is
 * prerendered anyway, so they arrive in the page's RSC payload with the HTML -
 * no client-side fetch, no waterfall. Locale, time zone and formats come from
 * the request config, as for any NextIntlClientProvider rendered on the
 * server. Providers replace rather than merge, so `namespaces` must cover
 * every client component inside (see src/i18n/marketing-namespaces.ts).
 */
export async function ClientMessages({
  namespaces,
  children,
}: Readonly<{ namespaces: readonly string[]; children: React.ReactNode }>) {
  const messages = pickMessages(await getMessages(), namespaces);
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
