import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import fr from '../../../../../messages/fr.json';
import CompaniesPage from '../page';

jest.mock('@/components/layout', () => ({ Header: () => null }));

/**
 * /companies had the worst LCP on the site (6.2 s, Lighthouse mobile,
 * 2026-10-27): its hero copy was framer-motion `initial={{ opacity: 0 }}`, so
 * the server HTML painted it invisible and it appeared only after hydration.
 * The entrance is CSS now; `page.ssr.test.tsx` checks the server HTML itself,
 * and these tests hold the rest of what moved off framer-motion.
 */

type Messages = typeof en;
const page = (messages: Messages = en, locale = 'en') => (
  <NextIntlClientProvider locale={locale} messages={messages}>
    <CompaniesPage />
  </NextIntlClientProvider>
);

/** An IntersectionObserver whose entries the test decides. */
function installObserver() {
  const callbacks: IntersectionObserverCallback[] = [];
  class TestObserver {
    constructor(callback: IntersectionObserverCallback) {
      callbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  Object.assign(globalThis, { IntersectionObserver: TestObserver });
  const emit = (isIntersecting: boolean) =>
    act(() => {
      for (const callback of callbacks) {
        callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
      }
    });
  return { showAll: () => emit(true), reportOffScreen: () => emit(false) };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  jest.useRealTimers();
});

describe('/companies hero', () => {
  it('enters with CSS, and only when the reader allows motion', () => {
    render(page());
    const heading = screen.getByRole('heading', { level: 1 });

    expect(heading.className).toMatch(/\bmotion-safe:animate-rise\b/);
  });
});

describe('/companies figures', () => {
  it('counts a figure up once it is on screen, and lands on the text as written', () => {
    jest.useFakeTimers();
    const observer = installObserver();
    render(page());

    expect(screen.getByText('0.00 kg')).toBeInTheDocument();
    observer.reportOffScreen();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    // Off screen, even with the observer reporting: nothing counts.
    expect(screen.getByText('0.00 kg')).toBeInTheDocument();

    observer.showAll();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByText('5.25 kg')).toBeInTheDocument();
    expect(screen.getByText('70%')).toBeInTheDocument();
  });

  it('keeps the French decimal comma all the way to the end', () => {
    jest.useFakeTimers();
    const observer = installObserver();
    render(page(fr as Messages, 'fr'));

    observer.showAll();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByText('5,25 kg')).toBeInTheDocument();
  });

  it('counts at once, to the figures as written, where there is no IntersectionObserver', () => {
    jest.useFakeTimers();
    render(page());
    act(() => {
      jest.advanceTimersByTime(5000);
    });

    expect(screen.getByText('5.25 kg')).toBeInTheDocument();
    expect(screen.getByText('8%')).toBeInTheDocument();
    expect(screen.getByText('70%')).toBeInTheDocument();
  });
});

describe('/companies enterprise form', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('replaces the form with the thank-you once the API accepts', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    const { container } = render(page());

    fireEvent.submit(container.querySelector('form')!);

    expect(await screen.findAllByText(en.companies.form.success)).not.toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/enterprise\/inquiry$/),
      expect.objectContaining({ method: 'POST' }),
    );
    // The page has two forms (hero and closing); the one sent is replaced.
    expect(container.querySelectorAll('form')).toHaveLength(1);
  });

  it('keeps the form and says so when the API refuses', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const { container } = render(page());

    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(screen.getByText(en.companies.form.error)).toBeInTheDocument());
    expect(container.querySelectorAll('form')).toHaveLength(2);
  });

  it('is never hidden behind the scroll reveal: it is a control, often above the fold', () => {
    const { container } = render(page());

    for (const form of container.querySelectorAll('form')) {
      expect(form.closest('[class*="sr-"]')).toBeNull();
    }
  });
});
