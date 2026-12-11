import { setRequestLocale } from 'next-intl/server';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import {
  MARKETING_ERROR_NAMESPACES,
  MARKETING_LAYOUT_NAMESPACES,
} from '@/i18n/marketing-namespaces';
import { Footer } from '@/components/layout';
import { HeroesCta } from '@/components/sections';
import { AppLaunchModal } from '@/components/sections/AppLaunchModal';
import { ScrollRevealObserver } from '@/components/motion/ScrollRevealObserver';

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

  return (
    <>
      {/*
        Main content. Each page sends its own client components their messages
        (ClientMessages + MARKETING_ROUTE_NAMESPACES): the layout's provider
        wraps only the layout's components below, so no namespace is sent twice.
        The one provider around {children} carries only the error boundary's
        copy (error.tsx renders here in place of a page that failed); a page's
        own provider replaces it.
      */}
      <div id='main-content'>
        <ClientMessages namespaces={MARKETING_ERROR_NAMESPACES}>{children}</ClientMessages>
      </div>

      {/* One observer for every `.sr-*` entrance on the page (DESIGN.md §8.4). */}
      <ScrollRevealObserver />

      <ClientMessages namespaces={MARKETING_LAYOUT_NAMESPACES}>
        {/* Join local heroes (replaced the Brevo newsletter signup) */}
        <HeroesCta />

        {/* Footer */}
        <Footer />

        {/* App launch modal - triggered by all download buttons */}
        <AppLaunchModal />
      </ClientMessages>
    </>
  );
}
