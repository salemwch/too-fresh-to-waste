/**
 * What the pages need to know about Sign In With Google before its button
 * loads: whether it is configured, and the space the button takes. Kept apart
 * from the button so a page can ask without loading it.
 */

/** Inlined by Next at build time; read per call so tests can set it. */
export function googleClientId(): string {
  return process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? '';
}

export function isGoogleSignInConfigured(): boolean {
  return googleClientId().length > 0;
}

/** Google's large button is 40px tall; its slot (and its placeholder) holds that, so nothing moves. */
export const GOOGLE_BUTTON_SLOT_CLASS = 'min-h-[40px] w-full';
