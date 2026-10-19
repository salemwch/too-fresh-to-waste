import {
  deleteAnalyticsCookies,
  GA_INIT_SCRIPT_ID,
  GA_SCRIPT_ID,
  startGoogleAnalytics,
  stopGoogleAnalytics,
} from '../google-analytics';

const ID = 'G-95R7PQKMC6';

const gaScripts = () =>
  Array.from(document.querySelectorAll('script')).filter(
    s => s.id === GA_SCRIPT_ID || s.id === GA_INIT_SCRIPT_ID || s.src.includes('googletagmanager'),
  );

afterEach(() => {
  for (const s of gaScripts()) s.remove();
  // The init script runs in jsdom and defines these on its inner global, which
  // a plain `delete` through the test's window proxy refuses.
  Reflect.deleteProperty(window, 'gtag');
  Reflect.deleteProperty(window, 'dataLayer');
  Reflect.deleteProperty(window, `ga-disable-${ID}`);
  for (const name of document.cookie.split(';').map(c => c.split('=')[0]?.trim())) {
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
});

describe('startGoogleAnalytics', () => {
  it('inserts the queue and the tag, once, however often it is called', () => {
    startGoogleAnalytics(ID);
    startGoogleAnalytics(ID);
    startGoogleAnalytics(ID);

    expect(gaScripts().map(s => s.id)).toEqual([GA_INIT_SCRIPT_ID, GA_SCRIPT_ID]);
    const tag = document.getElementById(GA_SCRIPT_ID) as HTMLScriptElement;
    expect(tag.src).toBe(`https://www.googletagmanager.com/gtag/js?id=${ID}`);
    expect(tag.async).toBe(true);
  });

  it('queues the consent defaults before the tag is configured', () => {
    startGoogleAnalytics(ID);

    // jsdom runs the inline script, so this is the queue gtag.js would read.
    const queue = (window.dataLayer ?? []).map(entry => Array.from(entry as ArrayLike<unknown>));
    expect(queue.map(([command]) => command)).toEqual(['consent', 'js', 'config']);
    expect(queue[0]).toEqual([
      'consent',
      'default',
      {
        analytics_storage: 'granted',
        // No advertising storage, ever: the site runs no ads.
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      },
    ]);
    expect(queue[2]).toEqual(['config', ID]);
  });

  it.each([
    ['empty', ''],
    ['a Universal Analytics id', 'UA-1234-1'],
    ['an attempt to break out of the inline script', "G-1');alert(1);('"],
  ])('refuses a measurement id that is %s', (_label, id) => {
    startGoogleAnalytics(id);
    expect(gaScripts()).toHaveLength(0);
  });

  it('accepted again after a withdrawal: switched back on, no second tag', () => {
    startGoogleAnalytics(ID);
    window.gtag = jest.fn();
    stopGoogleAnalytics(ID);

    startGoogleAnalytics(ID);

    expect(gaScripts()).toHaveLength(2);
    expect(window[`ga-disable-${ID}`]).toBe(false);
    expect(window.gtag).toHaveBeenLastCalledWith('consent', 'update', {
      analytics_storage: 'granted',
    });
  });
});

describe('stopGoogleAnalytics', () => {
  it('switches the property off, records the denial, deletes the GA cookies', () => {
    document.cookie = '_ga=GA1.1.1.1; path=/';
    document.cookie = '_ga_95R7PQKMC6=GS2.1.s1; path=/';
    document.cookie = 'NEXT_LOCALE=fr; path=/';
    window.gtag = jest.fn();

    stopGoogleAnalytics(ID);

    expect(window[`ga-disable-${ID}`]).toBe(true);
    expect(window.gtag).toHaveBeenCalledWith('consent', 'update', { analytics_storage: 'denied' });
    expect(document.cookie).not.toMatch(/_ga/);
    // Only analytics cookies go.
    expect(document.cookie).toContain('NEXT_LOCALE=fr');
  });

  it('before GA ever ran: nothing to call, still switched off', () => {
    stopGoogleAnalytics(ID);
    expect(window[`ga-disable-${ID}`]).toBe(true);
    expect(gaScripts()).toHaveLength(0);
  });
});

it('deleteAnalyticsCookies leaves a page with no GA cookies untouched', () => {
  document.cookie = 'NEXT_LOCALE=ar; path=/';
  deleteAnalyticsCookies();
  expect(document.cookie).toBe('NEXT_LOCALE=ar');
});
