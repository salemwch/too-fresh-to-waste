import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { MARKETING_NAMESPACES } from '@/i18n/marketing-namespaces';
import { pickMessages } from '@/lib/pick-messages';
import { Footer } from '@/components/layout';
import { HeroesCta } from '@/components/sections';
import { AppLaunchModal } from '@/components/sections/AppLaunchModal';

// Marketing pages are static content — revalidate every 24h (ISR).
// Vercel serves cached HTML instantly; regenerates in background when stale.
// Lower this value if marketing copy changes frequently.
export const revalidate = 86400;

interface MarketingLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

export default async function MarketingLayout({ children, params }: MarketingLayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const allMessages = await getMessages();
  const messages = pickMessages(allMessages, MARKETING_NAMESPACES);

  return (
    <NextIntlClientProvider messages={messages}>
      {/* Main content */}
      <div id='main-content'>{children}</div>

      {/* Join local heroes (replaced the Brevo newsletter signup) */}
      <HeroesCta />

      {/* Footer */}
      <Footer />

      {/* App launch modal - triggered by all download buttons */}
      <AppLaunchModal />
    </NextIntlClientProvider>
  );
}
