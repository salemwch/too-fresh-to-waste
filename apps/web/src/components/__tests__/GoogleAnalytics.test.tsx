/**
 * GoogleAnalytics behind explicit consent, with the real loader: these
 * assertions are about the <script> elements actually in the document, which
 * is what decides whether the browser contacts Google.
 *
 * jsdom has no requestIdleCallback, so the start runs on the 2 s fallback
 * timer; fake timers stand in for "the page is idle".
 */
import { act, render } from '@testing-library/react';

import {
  CONSENT_STORAGE_KEY,
  resetUnstoredConsentForTests,
  writeConsent,
} from '@/lib/analytics-consent';
import { GA_INIT_SCRIPT_ID, GA_SCRIPT_ID } from '@/lib/google-analytics';

import { GoogleAnalytics } from '../GoogleAnalytics';

const ID = 'G-95R7PQKMC6';

const googleScripts = () =>
  Array.from(document.querySelectorAll('script')).filter(
    s => s.id === GA_SCRIPT_ID || s.id === GA_INIT_SCRIPT_ID || /google/.test(s.src),
  );

/** Lets the page go idle: the start waits for it. */
const idle = () => act(() => jest.advanceTimersByTime(5000));

const originalDnt = Object.getOwnPropertyDescriptor(Navigator.prototype, 'doNotTrack');
const setDnt = (value: string | null) =>
  Object.defineProperty(Navigator.prototype, 'doNotTrack', {
    configurable: true,
    get: () => value,
  });

beforeEach(() => jest.useFakeTimers());

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  for (const s of googleScripts()) s.remove();
  Reflect.deleteProperty(window, 'gtag');
  Reflect.deleteProperty(window, 'dataLayer');
  Reflect.deleteProperty(window, `ga-disable-${ID}`);
  localStorage.clear();
  resetUnstoredConsentForTests();
  // jsdom has no doNotTrack of its own: an override must be removed, not kept.
  if (originalDnt) Object.defineProperty(Navigator.prototype, 'doNotTrack', originalDnt);
  else Reflect.deleteProperty(Navigator.prototype, 'doNotTrack');
});

describe('before any choice', () => {
  it('a fresh visit loads nothing from Google and queues nothing', () => {
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });

  it.each([
    ['an invalid value', 'yes'],
    ['an empty value', ''],
  ])('a stored preference that is %s counts as no choice', (_label, value) => {
    localStorage.setItem(CONSENT_STORAGE_KEY, value);
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
  });

  it('storage the browser refuses to read counts as no choice', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
  });

  it('leftover _ga cookies from before consent was asked are deleted', () => {
    document.cookie = '_ga=GA1.1.1.1; path=/';
    render(<GoogleAnalytics measurementId={ID} />);

    expect(document.cookie).not.toMatch(/_ga/);
  });
});

describe('explicit acceptance', () => {
  it('starts GA once the choice is recorded, after the page is idle', () => {
    render(<GoogleAnalytics measurementId={ID} />);
    expect(googleScripts()).toHaveLength(0);

    act(() => writeConsent('accepted'));
    // Recorded, not yet idle: still nothing.
    expect(googleScripts()).toHaveLength(0);

    idle();
    expect(googleScripts().map(s => s.id)).toEqual([GA_INIT_SCRIPT_ID, GA_SCRIPT_ID]);
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('accepted');
  });

  it('an acceptance stored on an earlier visit starts GA on this one', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(2);
  });

  it('a choice made in another tab applies here too', () => {
    render(<GoogleAnalytics measurementId={ID} />);
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: CONSENT_STORAGE_KEY }));
    });
    idle();

    expect(googleScripts()).toHaveLength(2);
  });

  it('still respects Do Not Track', () => {
    setDnt('1');
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
  });

  it('stays off when disabled by flag', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    render(<GoogleAnalytics measurementId={ID} enabled={false} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
  });
});

describe('explicit rejection', () => {
  it('Decline loads nothing', () => {
    render(<GoogleAnalytics measurementId={ID} />);
    act(() => writeConsent('declined'));
    idle();

    expect(googleScripts()).toHaveLength(0);
  });

  it('a rejection stored on an earlier visit loads nothing on this one', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'declined');
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(0);
  });
});

describe('withdrawal', () => {
  it('stops GA on this page at once and deletes its cookies', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    render(<GoogleAnalytics measurementId={ID} />);
    idle();
    window.gtag = jest.fn();
    document.cookie = '_ga=GA1.1.1.1; path=/';

    act(() => writeConsent('declined'));

    expect(window[`ga-disable-${ID}`]).toBe(true);
    expect(window.gtag).toHaveBeenCalledWith('consent', 'update', { analytics_storage: 'denied' });
    expect(document.cookie).not.toMatch(/_ga/);
  });

  it('withdrawn before the page went idle: GA never starts', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    render(<GoogleAnalytics measurementId={ID} />);
    act(() => writeConsent('declined'));
    idle();

    expect(googleScripts()).toHaveLength(0);
  });
});

describe('no duplicate initialisation', () => {
  it('accept, withdraw, accept again: one tag, switched back on', () => {
    render(<GoogleAnalytics measurementId={ID} />);
    act(() => writeConsent('accepted'));
    idle();
    act(() => writeConsent('declined'));
    act(() => writeConsent('accepted'));
    idle();

    expect(googleScripts()).toHaveLength(2);
    expect(window[`ga-disable-${ID}`]).toBe(false);
  });

  it('a remount (a navigation that re-renders the layout) adds no second tag', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    const first = render(<GoogleAnalytics measurementId={ID} />);
    idle();
    first.unmount();
    render(<GoogleAnalytics measurementId={ID} />);
    idle();

    expect(googleScripts()).toHaveLength(2);
  });
});
