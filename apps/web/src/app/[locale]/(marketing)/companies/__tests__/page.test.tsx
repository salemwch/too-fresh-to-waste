import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import fr from '../../../../../messages/fr.json';
import CompaniesPage from '../page';
import { unsavedChanges } from '@/lib/unsaved-changes';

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

  it('only fades under reduced motion, on every element that rises (§8.3 rule 3)', () => {
    const { container } = render(page());
    const rising = Array.from(container.querySelectorAll('[class*="motion-safe:animate-rise"]'));

    // The eyebrow, the headline, the paragraph and each stat card.
    expect(rising.length).toBeGreaterThanOrEqual(4);
    rising.forEach(element => expect(element.className).toMatch(/\bmotion-reduce:animate-fade\b/));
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

    sendHeroForm(container);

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

    sendHeroForm(container);

    await waitFor(() => expect(screen.getByText(en.companies.form.error)).toBeInTheDocument());
    expect(container.querySelectorAll('form')).toHaveLength(2);
  });

  it('announces a refusal as an alert, in the error red rather than coral (§2.3)', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const { container } = render(page());

    sendHeroForm(container);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.companies.form.error);
    expect(alert).toHaveClass('text-error');
    expect(alert).not.toHaveClass('text-accent-500');
  });

  it('moves focus to the thank-you and announces it, so the reader is not left on a vanished button', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    const { container } = render(page());

    sendHeroForm(container);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(en.companies.form.success);
    await waitFor(() =>
      expect(document.activeElement).toHaveTextContent(en.companies.form.success),
    );
    expect(status).toContainElement(document.activeElement as HTMLElement);
  });

  it('lets the browser fill each field, and offers the phone keypad for the number', () => {
    render(page());

    expect(field(FIELDS.businessName)).toHaveAttribute('autocomplete', 'organization');
    expect(field(FIELDS.email)).toHaveAttribute('autocomplete', 'email');
    expect(field(FIELDS.firstName)).toHaveAttribute('autocomplete', 'given-name');
    expect(field(FIELDS.lastName)).toHaveAttribute('autocomplete', 'family-name');
    expect(field(FIELDS.phone)).toHaveAttribute('autocomplete', 'tel');
    expect(field(FIELDS.phone)).toHaveAttribute('type', 'tel');
  });

  const FIELDS = en.companies.form.fields;
  /** A label as a pattern: its text, then the required mark if any. */
  const labelled = (label: string) =>
    new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  /** The first (hero) form's field for a label, found the way a user finds it. */
  const field = (label: string) => screen.getAllByLabelText(labelled(label))[0]!;
  const sentBody = () =>
    JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
  /**
   * Sends the hero form with an address the API accepts, the rest left as is:
   * the address is checked before sending, and the browser's `required`
   * (which fireEvent.submit skips) is not what these tests are about.
   */
  const sendHeroForm = (container: HTMLElement) => {
    const form = container.querySelector('form')!;
    fireEvent.change(form.querySelector('input[name="email"]')!, {
      target: { value: 'csr@monoprix.tn' },
    });
    fireEvent.submit(form);
  };

  it('sends what was typed into each field, under the API names', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(page());

    fireEvent.change(field(FIELDS.businessName), { target: { value: 'Monoprix' } });
    fireEvent.change(field(FIELDS.email), { target: { value: 'csr@monoprix.tn' } });
    fireEvent.change(field(FIELDS.firstName), { target: { value: 'Amira' } });
    fireEvent.change(field(FIELDS.lastName), { target: { value: 'Ben Salah' } });
    fireEvent.change(field(FIELDS.phone), { target: { value: '+216 20 000 000' } });
    fireEvent.change(field(FIELDS.message), { target: { value: '40 stores' } });
    fireEvent.submit(field(FIELDS.email).closest('form')!);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBody()).toEqual({
      companyName: 'Monoprix',
      email: 'csr@monoprix.tn',
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phone: '+216 20 000 000',
      message: '40 stores',
    });
  });

  it('leaves the optional message out rather than sending it empty', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    const { container } = render(page());

    sendHeroForm(container);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty('message');
  });

  it('stops each field at the API’s own length limit', () => {
    render(page());
    const limits = [
      [FIELDS.businessName, 200],
      [FIELDS.email, 255],
      [FIELDS.firstName, 100],
      [FIELDS.lastName, 100],
      [FIELDS.phone, 30],
      [FIELDS.message, 1000],
    ] as const;

    limits.forEach(([label, max]) =>
      screen
        .getAllByLabelText(labelled(label))
        .forEach(input => expect(input).toHaveAttribute('maxlength', String(max))),
    );
  });

  it('does not send an address the API refuses: it marks it, says what to do and focuses it', async () => {
    render(page());
    const email = field(FIELDS.email);

    fireEvent.change(email, { target: { value: 'csr@monoprix' } });
    fireEvent.submit(email.closest('form')!);

    await waitFor(() => expect(email).toHaveFocus());
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(en.enterpriseInquiry.errors.email);
    expect(email).toHaveClass('border-error');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks the field a 400 names, with its own message instead of the general alert', async () => {
    // The phone is optional here and required by the API: the 400 says so, under the field.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        code: 'VALIDATION_FAILED',
        errors: [{ field: 'phone', code: 'VALIDATION_REQUIRED', message: 'required' }],
      }),
    });
    const { container } = render(page());

    sendHeroForm(container);

    const phone = field(FIELDS.phone);
    await waitFor(() => expect(phone).toHaveFocus());
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(phone).toHaveAccessibleDescription(en.enterpriseInquiry.errors.phone);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field(FIELDS.email)).toHaveValue('csr@monoprix.tn');
  });

  describe('unsent work and the unsaved-changes guard', () => {
    afterEach(() => act(() => unsavedChanges.cancel()));

    it('holds the page while either form has something typed, so a language switch asks first', async () => {
      render(page());
      const leave = jest.fn();

      fireEvent.change(screen.getAllByLabelText(labelled(FIELDS.message))[1]!, {
        target: { value: '40 stores' },
      });
      act(() => unsavedChanges.leave(leave));

      expect(leave).not.toHaveBeenCalled();
      expect(await screen.findByRole('dialog')).toHaveTextContent(
        en.common.unsavedChanges.leaveTitle.replace('{what}', en.enterpriseInquiry.unsavedWhat),
      );
    });

    it('lets go once sent', async () => {
      fetchMock.mockResolvedValue({ ok: true });
      const { container } = render(page());
      sendHeroForm(container);
      await screen.findByRole('status');
      const leave = jest.fn();

      act(() => unsavedChanges.leave(leave));

      expect(leave).toHaveBeenCalledTimes(1);
    });
  });

  it('names every field for assistive tech, in both forms, with ids that never collide', () => {
    const { container } = render(page());

    for (const label of Object.values(FIELDS)) {
      expect(screen.getAllByLabelText(labelled(label))).toHaveLength(2);
    }
    const ids = Array.from(container.querySelectorAll('form [id]'), element => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is never hidden behind the scroll reveal: it is a control, often above the fold', () => {
    const { container } = render(page());

    for (const form of container.querySelectorAll('form')) {
      expect(form.closest('[class*="sr-"]')).toBeNull();
    }
  });
});
