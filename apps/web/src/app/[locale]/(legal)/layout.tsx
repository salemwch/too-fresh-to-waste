import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { pickMessages } from '@/lib/pick-messages';
import { Header, Footer } from '@/components/layout';
import { AppLaunchModal } from '@/components/sections/AppLaunchModal';

// Legal pages are static — revalidate once a month.
export const revalidate = 2592000;

// Only the namespaces needed by the client components below. The footer's App
// Store button opens the launch modal, so the modal and its messages live here
// too; without them that button did nothing on a legal page.
const LEGAL_NAMESPACES = [
  'header',
  'footer',
  'nav',
  'common',
  'dialog',
  'appLaunchModal',
  'languageSwitcher',
] as const;

interface LegalLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

export default async function LegalLayout({ children, params }: LegalLayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const allMessages = await getMessages();
  const messages = pickMessages(allMessages, LEGAL_NAMESPACES);

  return (
    <NextIntlClientProvider messages={messages}>
      <Header />
      <main id='main-content'>{children}</main>
      <Footer />
      <AppLaunchModal />
    </NextIntlClientProvider>
  );
}
