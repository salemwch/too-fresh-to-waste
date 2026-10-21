'use client';

import type { ReactNode } from 'react';
import { useAppLaunchModal } from '@/lib/app-launch-modal.store';
import {
  getStoreUrl,
  getPrimaryStoreUrl,
  isAppleMobileDevice,
  type AppPlatform,
} from '@/lib/app-store-links';

interface AppDownloadButtonProps {
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
  /**
   * Which store this button is for. Omit for a generic "Download the app" CTA,
   * which resolves to the primary (Android) store.
   *
   * Passing this matters once one platform is published and the other is not:
   * an `ios` button keeps opening the launch modal while `android` becomes a
   * real link, rather than both guessing.
   */
  platform?: AppPlatform;
  /**
   * Side effect to run when the CTA is activated, in *both* branches - closing
   * the mobile menu, for instance. Kept separate from the navigation so a call
   * site cannot accidentally replace the link behaviour with its own handler.
   */
  onActivate?: () => void;
  /** For CTAs inside a menu, which need `role='menuitem'` on the focusable. */
  role?: string;
}

/**
 * A download CTA: a link to the store when that platform is published, the
 * launch modal ("coming soon on the App Store") when it is not.
 *
 * A generic CTA links to Google Play, the only published store. On an iPhone
 * it opens the App Store listing instead once there is one, and the modal
 * until then, so an iPhone visitor is never sent to Google Play.
 *
 * Call sites do not choose between the two - that is the whole point. See
 * `@/lib/app-store-links` for why the decision is centralised and how
 * publishing flips it.
 */
export function AppDownloadButton({
  children,
  className,
  'aria-label': ariaLabel,
  platform,
  onActivate,
  role,
}: AppDownloadButtonProps) {
  const { open } = useAppLaunchModal();
  const href = platform ? getStoreUrl(platform) : getPrimaryStoreUrl();

  if (href) {
    return (
      <a
        href={href}
        onClick={event => {
          onActivate?.();
          if (platform || !isAppleMobileDevice()) return;
          event.preventDefault();
          const ios = getStoreUrl('ios');
          if (ios) window.open(ios, '_blank', 'noopener,noreferrer');
          else open();
        }}
        {...(role ? { role } : {})}
        // The store is another origin, so this leaves the site. `noopener`
        // denies the opened page access to `window.opener`; `noreferrer`
        // follows it because `noopener` alone is ignored by older browsers.
        target='_blank'
        rel='noopener noreferrer'
        className={className}
        aria-label={ariaLabel}
      >
        {children}
      </a>
    );
  }

  return (
    <button
      type='button'
      onClick={() => {
        onActivate?.();
        open();
      }}
      className={className}
      aria-label={ariaLabel}
      {...(role ? { role } : {})}
    >
      {children}
    </button>
  );
}
