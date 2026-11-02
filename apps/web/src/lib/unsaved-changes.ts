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
 *   here, and sign-out and the language switcher ask through `leave()`;
 * - the browser's Back / Forward to another page is cancelled through the
 *   Navigation API's `navigate` event, where the browser lets a traversal be
 *   cancelled (Chromium; elsewhere it is not held, DESIGN.md §19-E52).
 *
 * A stopped navigation waits in `pending` until the user answers the prompt
 * (`<UnsavedChangesGuard>`): `confirm()` runs it, `cancel()` drops it, and a
 * form saved or undone meanwhile lets it go ahead (nothing is lost now). Once
 * confirmed, the guard stands down until the forms that held it are gone (or
 * a Back / Forward lands on this page with them still dirty), so
 * the navigation (even one that ends in a full page load, like sign-out) is
 * never asked about twice. Not held: `next/navigation` called directly
 * (DESIGN.md §19-E52).
 */

type Leave = () => void;

/** Why a form let go: saved or undone (`clean`), or it left the page (`gone`). */
export type ReleaseReason = 'clean' | 'gone';

/**
 * The part of the Navigation API used here. TypeScript's DOM lib does not
 * type it yet (5.9), and not every browser has it.
 */
interface NavigateEventLike extends Event {
  readonly navigationType: 'push' | 'replace' | 'reload' | 'traverse';
  readonly destination: { readonly key: string; readonly url: string };
}
interface NavigationLike extends EventTarget {
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
}

const navigationApi = (): NavigationLike | null =>
  typeof window !== 'undefined' && 'navigation' in window
    ? (window as Window & { navigation: NavigationLike }).navigation
    : null;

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
/** The page the user chose to leave (`location.pathname`), while `leaving`. */
let leftFrom: string | null = null;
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
 * The browser's Back / Forward (or `history.go`) to another page, stopped
 * before the URL changes, and taken again with `traverseTo` once confirmed: a
 * jump of several entries from the history menu lands where it was aimed.
 * Chromium refuses to cancel a second Back with no user action in between
 * (`cancelable` is false); that one goes ahead and the form goes with it.
 */
function holdTraverse(event: Event): void {
  const navigation = event as NavigateEventLike;
  if (!isHeld() || navigation.navigationType !== 'traverse' || !event.cancelable) return;
  const target = new URL(navigation.destination.url, window.location.href);
  // Another tab of this page (a query or hash) keeps its forms mounted.
  if (target.pathname === window.location.pathname) return;
  event.preventDefault();
  const { key } = navigation.destination;
  waiting = () => {
    const step = navigationApi()?.traverseTo(key);
    // Interrupted (another navigation started, the entry is gone): the page stayed, so it holds again.
    step?.committed.catch(() => {
      leaving = false;
    });
    step?.finished.catch(() => undefined);
  };
  emit();
}

/**
 * A history step landed back on the page the user chose to leave, with its
 * forms still mounted: a confirmed Back / Forward that stayed on this page
 * (another tab of it). The forms are still dirty, so the guard holds again. A
 * step to another page leaves the guard down until Next.js has rendered it
 * and the forms unmount, so nothing asks over a URL that already changed.
 */
function stillHere(): void {
  if (window.location.pathname === leftFrom) leaving = false;
}

function listen(on: boolean): void {
  if (typeof window === 'undefined') return;
  if (on) {
    window.addEventListener('beforeunload', warnBeforeUnload);
    window.addEventListener('click', holdLinkClick, true);
    window.addEventListener('popstate', stillHere);
    navigationApi()?.addEventListener('navigate', holdTraverse);
  } else {
    window.removeEventListener('beforeunload', warnBeforeUnload);
    window.removeEventListener('click', holdLinkClick, true);
    window.removeEventListener('popstate', stillHere);
    navigationApi()?.removeEventListener('navigate', holdTraverse);
  }
}

export const unsavedChanges = {
  hold(id: string): void {
    if (holders.includes(id)) return;
    holders = [...holders, id];
    if (holders.length === 1) listen(true);
    emit();
  },

  /**
   * The form no longer holds the page. When it was the last one and a
   * navigation waits for an answer: a form saved or undone (`clean`) has
   * nothing left to lose, so the navigation the user asked for goes ahead; a
   * form that left the page (`gone`) takes the question with it, and the page
   * never moves without an answer.
   */
  release(id: string, reason: ReleaseReason = 'gone'): void {
    if (!holders.includes(id)) return;
    holders = holders.filter(holder => holder !== id);
    if (holders.length > 0) {
      emit();
      return;
    }
    listen(false);
    leaving = false;
    const go = waiting;
    waiting = null;
    emit();
    if (go && reason === 'clean') go();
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
    leftFrom = window.location.pathname;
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
