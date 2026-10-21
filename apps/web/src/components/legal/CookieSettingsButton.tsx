'use client';

import { openConsentPreferences } from '@/lib/analytics-consent';

/**
 * Reopens the consent banner from the cookie policy, where a visitor reads
 * how to change or withdraw a choice. The label comes from the server page.
 */
export function CookieSettingsButton({ label }: Readonly<{ label: string }>) {
  return (
    <button
      type='button'
      onClick={openConsentPreferences}
      className='rounded-full bg-primary px-xl py-sm text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
    >
      {label}
    </button>
  );
}
