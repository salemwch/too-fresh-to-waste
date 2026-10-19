import { render } from '@testing-library/react';

import { GoogleAnalytics } from '../GoogleAnalytics';

/*
 * next/script injects into document.head through its own loader, so it is
 * replaced by a marker that keeps the two things this component decides:
 * which scripts render, and with what strategy.
 */
jest.mock('next/script', () => ({
  __esModule: true,
  default: ({
    id,
    src,
    strategy,
    children,
  }: {
    id: string;
    src?: string;
    strategy?: string;
    children?: string;
  }) => (
    <div data-testid='script' data-id={id} data-src={src ?? ''} data-strategy={strategy ?? ''}>
      {children}
    </div>
  ),
}));

const ID = 'G-95R7PQKMC6';

function scripts(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid="script"]'));
}

describe('GoogleAnalytics', () => {
  const originalDnt = Object.getOwnPropertyDescriptor(Navigator.prototype, 'doNotTrack');

  afterEach(() => {
    localStorage.clear();
    if (originalDnt) Object.defineProperty(Navigator.prototype, 'doNotTrack', originalDnt);
  });

  const setDnt = (value: string | null): void => {
    Object.defineProperty(Navigator.prototype, 'doNotTrack', {
      configurable: true,
      get: () => value,
    });
  };

  it('loads gtag after the page has loaded, never during hydration', () => {
    const { container } = render(<GoogleAnalytics measurementId={ID} />);

    const rendered = scripts(container);
    expect(rendered).toHaveLength(2);
    expect(rendered.map(s => s.dataset['strategy'])).toEqual(['lazyOnload', 'lazyOnload']);
    expect(rendered[1]?.dataset['src']).toBe(`https://www.googletagmanager.com/gtag/js?id=${ID}`);
  });

  it('queues the config command on dataLayer, so nothing sent before gtag.js arrives is lost', () => {
    const { container } = render(<GoogleAnalytics measurementId={ID} />);

    const init = scripts(container)[0]?.textContent ?? '';
    expect(init).toContain('window.dataLayer = window.dataLayer || [];');
    expect(init).toContain(`gtag('config', '${ID}');`);
  });

  it('renders nothing once the visitor has declined cookies', () => {
    localStorage.setItem('cookie-consent', 'declined');
    const { container } = render(<GoogleAnalytics measurementId={ID} />);
    expect(scripts(container)).toHaveLength(0);
  });

  it('renders nothing when Do Not Track is on', () => {
    setDnt('1');
    const { container } = render(<GoogleAnalytics measurementId={ID} />);
    expect(scripts(container)).toHaveLength(0);
  });

  it('ignores Do Not Track when told not to respect it', () => {
    setDnt('1');
    const { container } = render(<GoogleAnalytics measurementId={ID} respectDNT={false} />);
    expect(scripts(container)).toHaveLength(2);
  });

  it('renders nothing when disabled', () => {
    const { container } = render(<GoogleAnalytics measurementId={ID} enabled={false} />);
    expect(scripts(container)).toHaveLength(0);
  });

  it.each([
    ['empty', ''],
    ['not a GA4 id', 'UA-12345-1'],
    ['an attempt to break out of the inline script', "G-1');alert(1);('"],
  ])('refuses a measurement id that is %s', (_label, measurementId) => {
    const { container } = render(<GoogleAnalytics measurementId={measurementId} />);
    expect(scripts(container)).toHaveLength(0);
  });
});
