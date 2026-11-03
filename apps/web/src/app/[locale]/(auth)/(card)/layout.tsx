import Image from 'next/image';
import { setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/routing';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';

interface AuthCardLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

/**
 * The auth pages shown as a centred card under a minimal header (logo and
 * language switcher): accept-invitation. The messages come from the (auth)
 * layout above. The full-screen auth pages are not in this group, so nothing
 * of this header is ever hidden underneath them.
 */
export default async function AuthCardLayout({ children, params }: AuthCardLayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);

  return (
    <div className='min-h-screen flex flex-col bg-muted/30'>
      <header className='flex items-center justify-between px-2xl py-lg'>
        <Link href='/' className='flex items-center gap-sm'>
          <Image
            src='/images/green-header-center.png'
            alt='Too Fresh To Waste'
            width={160}
            height={40}
            className='h-10 w-auto'
          />
        </Link>
        <LanguageSwitcher buttonClassName='flex min-h-11 items-center gap-sm rounded-md border border-input bg-background px-md text-foreground transition-colors hover:bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2' />
      </header>

      <main className='flex-1 flex items-center justify-center px-lg py-4xl'>
        <div className='w-full max-w-md'>{children}</div>
      </main>

      <footer className='py-lg text-center text-sm text-muted-foreground'>
        &copy; {new Date().getFullYear()} Too Fresh To Waste
      </footer>
    </div>
  );
}
