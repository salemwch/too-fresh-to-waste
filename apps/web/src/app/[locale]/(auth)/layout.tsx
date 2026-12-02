import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { pickMessages } from '@/lib/pick-messages';
import { NOINDEX_METADATA } from '@/lib/seo-metadata';

// Authenticated / transactional area — must never enter the search index.
export const metadata = NOINDEX_METADATA;

// Only the namespaces used by auth client components (login, register,
// forgot-password, reset-password, verify-email, accept-invitation, the
// language switcher they all carry).
// Saves ~83 % of the serialised translation payload vs. sending all messages.
const AUTH_NAMESPACES = ['auth', 'merchantSignup', 'common', 'dialog', 'languageSwitcher'] as const;

interface AuthLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

/**
 * Messages only, no chrome. Login, forgot-password, reset-password and
 * verify-email draw their own full-screen layout (`AuthSplitLayout`) with
 * the logo and the language switcher in it. The logo-and-switcher header this
 * layout used to draw sat underneath them, hidden but still in the Tab order;
 * it now belongs to the `(card)` group, the pages that show it.
 */
export default async function AuthLayout({ children, params }: AuthLayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const allMessages = await getMessages();
  const messages = pickMessages(allMessages, AUTH_NAMESPACES);

  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
