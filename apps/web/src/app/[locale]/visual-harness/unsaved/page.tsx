/**
 * Unsaved-changes harness (DESIGN.md §15.6): one form that holds the page while
 * it has text, and a link back to the main harness, so
 * `tests/visual/unsaved-changes.spec.ts` can step through real browser history
 * between two pages of the app. Gated like the main harness: a 404 unless
 * NEXT_PUBLIC_VISUAL_HARNESS is set by the Playwright webServer.
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';

import { locales, type Locale } from '@/i18n/config';
import { pickMessages } from '@/lib/pick-messages';

import { UnsavedHarnessForm } from './unsaved-form';

export const dynamic = 'force-static';

export function generateStaticParams() {
  return locales.map(locale => ({ locale }));
}

export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
  title: 'Visual harness: unsaved changes',
};

export default async function UnsavedHarnessPage({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  if (process.env.NEXT_PUBLIC_VISUAL_HARNESS !== '1') notFound();

  const { locale } = await params;
  if (!locales.includes(locale as Locale)) notFound();
  setRequestLocale(locale as Locale);
  const messages = pickMessages(await getMessages(), ['common'] as const);

  return (
    <main className='mx-auto max-w-5xl space-y-xl p-lg'>
      <h1 className='font-heading text-3xl font-bold'>Unsaved changes</h1>
      <NextIntlClientProvider messages={messages}>
        <UnsavedHarnessForm />
      </NextIntlClientProvider>
    </main>
  );
}
