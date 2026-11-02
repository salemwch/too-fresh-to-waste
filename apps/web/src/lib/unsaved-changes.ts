/**
 * The unsaved-changes guard (DESIGN.md §15.6), one per page.
 *
 * A form that would lose work if the page changed holds the guard while it is
 * dirty. While anything holds it:
 *
 * - the browser asks before a reload, a closed tab or leaving the site
 *   (`beforeunload`, whose text the browser writes);
 * - a click on a link to another page of the app is stopped on `window`, in
 *   the capture phase, before Next.js's router sees it (React listens on the
 *   document, below the window);
 * - `useRouter` from `@/i18n/routing` sends push, replace, back and forward
 *   here, and sign-out and the language switcher ask through `leave()`.
 *
 * A stopped navigation waits in `pending` until the user answers the prompt
 * (`<UnsavedChangesGuard>`): `confirm()` runs it, `cancel()` drops it. Once
 * confirmed, the guard stands down until the forms that held it are gone (or
 * a Back / Forward lands on this page with them still dirty), so
 * the navigation (even one that ends in a full page load, like sign-out) is
 * never asked about twice. Not held: the browser's Back / Forward and
 * `next/navigation` called directly (DESIGN.md §19-E52).
 */

type Leave = () => void;

export interface UnsavedChangesSnapshot {
  /** The guard that shows the prompt: the latest form to hold. */
  readonly top: string | null;
  /** A navigation is waiting for the user's answer. */
  readonly pending: boolean;
}

const IDLE: UnsavedChangesSnapshot = Object.freeze({ top: null, pending: false });

let holders: readonly string[] = [];
let waiting: Leave | null = null;
/** The user chose to leave: nothing is held until the forms that held the page let go. */
let leaving = false;
let snapshot: UnsavedChangesSnapshot = IDLE;
const listeners = new Set<() => void>();

function emit(): void {
  const top = holders.at(-1) ?? null;
  const pending = waiting !== null;
  if (top !== snapshot.top || pending !== snapshot.pending) {
    snapshot = top === null && !pending ? IDLE : { top, pending };
  }
  listeners.forEach(listener => listener());
}

const isHeld = (): boolean => !leaving && holders.length > 0;

function warnBeforeUnload(event: BeforeUnloadEvent): void {
  if (isHeld()) event.preventDefault();
}

/** A plain left click on a same-site link to another page: anything else loses nothing here. */
function linkLeavingPage(event: MouseEvent): HTMLAnchorElement | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if ((anchor.target !== '' && anchor.target !== '_self') || anchor.hasAttribute('download')) {
    return null;
  }
  const url = new URL(anchor.href, window.location.href);
  // Another site is a full page load, which `beforeunload` already asks about.
  if (url.origin !== window.location.origin) return null;
  // The same page with another query or hash (the admin tabs) keeps its forms mounted.
  if (url.pathname === window.location.pathname) return null;
  return anchor;
}

function holdLinkClick(event: MouseEvent): void {
  if (!isHeld()) return;
  const anchor = linkLeavingPage(event);
  if (!anchor) return;
  event.preventDefault();
  event.stopPropagation();
  // Clicked again once confirmed (the guard then stands down), so Next.js's Link
  // navigates with its own props: replace, scroll, prefetch.
  waiting = () => anchor.click();
  emit();
}

/**
 * A history step landed in this document while the forms are still mounted:
 * a confirmed Back / Forward that stayed on this page (another tab of it). The
 * forms are still dirty, so the guard holds again. A step to another page
 * unmounts them right after, which releases the guard anyway.
 */
function stillHere(): void {
  leaving = false;
}

function listen(on: boolean): void {
  if (typeof window === 'undefined') return;
  if (on) {
    window.addEventListener('beforeunload', warnBeforeUnload);
    window.addEventListener('click', holdLinkClick, true);
    window.addEventListener('popstate', stillHere);
  } else {
    window.removeEventListener('beforeunload', warnBeforeUnload);
    window.removeEventListener('click', holdLinkClick, true);
    window.removeEventListener('popstate', stillHere);
  }
}

export const unsavedChanges = {
  hold(id: string): void {
    if (holders.includes(id)) return;
    holders = [...holders, id];
    if (holders.length === 1) listen(true);
    emit();
  },

  release(id: string): void {
    if (!holders.includes(id)) return;
    holders = holders.filter(holder => holder !== id);
    if (holders.length === 0) {
      listen(false);
      leaving = false;
      // The prompt goes with the last form; the page never moves without an answer.
      waiting = null;
    }
    emit();
  },

  /**
   * Runs `leave` now when nothing is held or the target is this page
   * (`targetPathname` with its locale prefix, as in `location.pathname`);
   * otherwise it waits for the prompt.
   */
  leave(leave: Leave, targetPathname?: string | null): void {
    const samePage =
      typeof window !== 'undefined' &&
      targetPathname !== undefined &&
      targetPathname !== null &&
      targetPathname === window.location.pathname;
    if (!isHeld() || samePage) {
      leave();
      return;
    }
    waiting = leave;
    emit();
  },

  /** "Discard and leave": the waiting navigation runs, unheld. */
  confirm(): void {
    const go = waiting;
    waiting = null;
    emit();
    if (!go) return;
    leaving = true;
    go();
  },

  /** "Keep editing": the waiting navigation is dropped. */
  cancel(): void {
    if (waiting === null) return;
    waiting = null;
    emit();
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  getSnapshot: (): UnsavedChangesSnapshot => snapshot,
  getServerSnapshot: (): UnsavedChangesSnapshot => IDLE,
};
