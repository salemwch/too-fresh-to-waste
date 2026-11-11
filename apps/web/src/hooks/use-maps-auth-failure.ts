'use client';

import { useEffect, useState } from 'react';

/**
 * Google's hook for "your key was refused".
 *
 * `loadError` from `useJsApiLoader` only fires when the *script tag* fails -
 * network down, bad URL. A key that loads but is then refused is a different
 * path: the script runs, and the Maps API paints its own grey "This page can't
 * load Google Maps correctly" panel over the map. It is what an HTTP referrer
 * restriction that does not include the current origin produces, and what a
 * disabled billing account produces. `gm_authFailure` is the documented global
 * the Maps API calls in exactly those cases.
 * https://developers.google.com/maps/documentation/javascript/events#auth-errors
 */
declare global {
  interface Window {
    // `| undefined` explicitly: under `exactOptionalPropertyTypes` an optional
    // property may not be *assigned* undefined, and the cleanup below restores
    // exactly that when there was no previous handler.
    gm_authFailure?: (() => void) | undefined;
  }
}

/**
 * True once Google refused the key on this page. Chains rather than
 * overwrites: the global is page-wide, and clobbering another map's handler
 * would silently disable its error reporting. Restored on unmount.
 */
export function useMapsAuthFailure(): boolean {
  const [authFailed, setAuthFailed] = useState(false);

  useEffect(() => {
    const previous = window.gm_authFailure;
    window.gm_authFailure = () => {
      setAuthFailed(true);
      previous?.();
    };
    return () => {
      window.gm_authFailure = previous;
    };
  }, []);

  return authFailed;
}
