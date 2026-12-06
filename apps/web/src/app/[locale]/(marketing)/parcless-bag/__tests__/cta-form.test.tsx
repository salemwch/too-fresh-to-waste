/**
 * The /parcless-bag sign-up (owner decision 2026-11-03): it sends a real
 * enterprise inquiry, tagged so the admin can tell it from a /companies one,
 * and says what happened. Until then it showed "Received" and sent nothing.
 *
 * `fetch` is mocked at the network boundary; everything above it is real.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import ParclessBagClient from '../_components/ParclessBagClient';
import { unsavedChanges } from '@/lib/unsaved-changes';

const CTA = en.parclessBag.cta;
const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const renderPage = (locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ParclessBagClient />
    </NextIntlClientProvider>,
  );

const cta = () => within(document.getElementById('cta')!);
/** A field found the way a user finds it: by its visible label. */
const field = (label: string) => cta().getByLabelText(new RegExp(`^${label}`));

const TYPED = {
  companyName: 'Boulangerie Ennasr',
  email: 'contact@ennasr.tn',
  firstName: 'Amira',
  lastName: 'Ben Salah',
  phone: '+216 20 000 000',
} as const;

const fillAndSend = () => {
  (Object.keys(TYPED) as (keyof typeof TYPED)[]).forEach(name =>
    fireEvent.change(field(CTA.fields[name]), { target: { value: TYPED[name] } }),
  );
  fireEvent.submit(field(CTA.fields.email).closest('form')!);
};

it('names every field with a visible label, lets the browser fill it, and requires it', () => {
  renderPage();
  const expected = {
    companyName: ['text', 'organization'],
    email: ['email', 'email'],
    firstName: ['text', 'given-name'],
    lastName: ['text', 'family-name'],
    phone: ['tel', 'tel'],
  } as const;

  (Object.keys(expected) as (keyof typeof expected)[]).forEach(name => {
    const input = field(CTA.fields[name]);
    expect(input).toHaveAttribute('type', expected[name][0]);
    expect(input).toHaveAttribute('autocomplete', expected[name][1]);
    expect(input).toBeRequired();
  });
});

it('sends the five fields to the enterprise inquiry route, tagged as Parcless', async () => {
  fetchMock.mockResolvedValue({ ok: true });
  renderPage();

  fillAndSend();

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toMatch(/\/enterprise\/inquiry$/);
  expect(init.method).toBe('POST');
  expect(JSON.parse(String(init.body))).toEqual({ ...TYPED, message: 'Parcless Bag programme' });
});

it('disables the button while sending, keeping its label', async () => {
  let accept: (value: { ok: boolean }) => void = () => undefined;
  fetchMock.mockReturnValue(new Promise(resolve => (accept = resolve)));
  renderPage();

  fillAndSend();

  const button = cta().getByRole('button', { name: new RegExp(CTA.submit) });
  expect(button).toBeDisabled();
  accept({ ok: true });
  await screen.findByText(CTA.submitted);
});

it('replaces the form with the thank-you, focused and announced, and leaves it there', async () => {
  fetchMock.mockResolvedValue({ ok: true });
  jest.useFakeTimers();
  try {
    renderPage();
    fillAndSend();

    const message = await cta().findByText(CTA.submitted);
    expect(message.closest('[role="status"]')).not.toBeNull();
    await waitFor(() => expect(message).toHaveFocus());
    expect(document.querySelector('#cta form')).toBeNull();

    // The old form reset itself after 3.5 s; the thank-you now stays.
    jest.advanceTimersByTime(10_000);
    expect(cta().getByText(CTA.submitted)).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  ['the API refuses', () => fetchMock.mockResolvedValue({ ok: false, status: 400 })],
  ['the network fails', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
])('when %s, says so in an alert and keeps every value typed', async (_case, arrange) => {
  arrange();
  renderPage();

  fillAndSend();

  const alert = await cta().findByRole('alert');
  expect(alert).toHaveTextContent(CTA.error);
  await waitFor(() => expect(alert).toHaveFocus());
  (Object.keys(TYPED) as (keyof typeof TYPED)[]).forEach(name =>
    expect(field(CTA.fields[name])).toHaveValue(TYPED[name]),
  );
  expect(cta().getByRole('button', { name: new RegExp(CTA.submit) })).toBeEnabled();
});

it.each([
  ['a refusal', 403],
  ['a rate limit', 429],
  ['a server failure', 500],
])(
  "on %s, shows the server's reason and its reference instead of the form's line",
  async (_case, status) => {
    fetchMock.mockResolvedValue({
      ok: false,
      status,
      json: () => Promise.resolve({ code: 'X', message: 'Service en pause.', errorId: 'ERR-21' }),
    });
    renderPage();

    fillAndSend();

    const alert = await cta().findByRole('alert');
    expect(alert).toHaveTextContent('Service en pause.');
    expect(alert).toHaveTextContent(en.common.errorReference.replace('{id}', 'ERR-21'));
    expect(alert).not.toHaveTextContent(CTA.error);
    await waitFor(() => expect(alert).toHaveFocus());
  },
);

it('a second send that fails with no answer drops the first reason and reference', async () => {
  fetchMock.mockResolvedValueOnce({
    ok: false,
    status: 500,
    json: () => Promise.resolve({ message: 'Service en pause.', errorId: 'ERR-21' }),
  });
  renderPage();
  fillAndSend();
  expect(await cta().findByText('Service en pause.')).toBeInTheDocument();

  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  fireEvent.submit(field(CTA.fields.email).closest('form')!);

  const alert = await cta().findByText(CTA.error);
  expect(alert.closest('[role="alert"]')).not.toHaveTextContent(/ERR-21|Service en pause/u);
});

it('keeps the form out of the scroll reveal: it is a control (§8.4)', () => {
  renderPage();

  expect(document.querySelector('#cta form')?.closest('[class*="sr-"]')).toBeNull();
});

it('labels every field in Arabic too', () => {
  renderPage('ar');
  const AR = ar.parclessBag.cta.fields;

  Object.values(AR).forEach(label => expect(field(label)).toBeInTheDocument());
});

describe('what the API will accept, checked before and after sending', () => {
  const ERRORS = en.enterpriseInquiry.errors;
  const LIMITS = {
    companyName: 200,
    email: 255,
    firstName: 100,
    lastName: 100,
    phone: 30,
  } as const;

  it('stops each field at the API’s own length limit', () => {
    renderPage();

    (Object.keys(LIMITS) as (keyof typeof LIMITS)[]).forEach(name =>
      expect(field(CTA.fields[name])).toHaveAttribute('maxlength', String(LIMITS[name])),
    );
  });

  it.each(['name@company', 'a b@ennasr.tn', 'Name <name@ennasr.tn>'])(
    'does not send %s, which the API refuses: it marks the address, says what to do and focuses it',
    async email => {
      renderPage();
      (Object.keys(TYPED) as (keyof typeof TYPED)[]).forEach(name =>
        fireEvent.change(field(CTA.fields[name]), {
          target: { value: name === 'email' ? email : TYPED[name] },
        }),
      );
      fireEvent.submit(field(CTA.fields.email).closest('form')!);

      const input = field(CTA.fields.email);
      await waitFor(() => expect(input).toHaveFocus());
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(ERRORS.email);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('sends an address the API takes even where a narrower pattern would not', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    renderPage();
    (Object.keys(TYPED) as (keyof typeof TYPED)[]).forEach(name =>
      fireEvent.change(field(CTA.fields[name]), {
        target: { value: name === 'email' ? "o'brien!x@ennasr.tn" : TYPED[name] },
      }),
    );
    fireEvent.submit(field(CTA.fields.email).closest('form')!);

    await screen.findByText(CTA.submitted);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks the address when the reader leaves it, and again as they fix it', () => {
    renderPage();
    const input = field(CTA.fields.email);

    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'false');

    fireEvent.change(input, { target: { value: 'contact@ennasr' } });
    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(input, { target: { value: 'contact@ennasr.tn' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAccessibleDescription();
  });

  it('marks the field a 400 names, with its own message instead of the general alert', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        errors: [{ field: 'phone', code: 'VALIDATION_MAX_LENGTH', message: 'too long' }],
      }),
    });
    renderPage();

    fillAndSend();

    const phone = field(CTA.fields.phone);
    await waitFor(() => expect(phone).toHaveFocus());
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(phone).toHaveAccessibleDescription(ERRORS.phone);
    expect(field(CTA.fields.email)).toHaveAttribute('aria-invalid', 'false');
    expect(cta().queryByRole('alert')).toBeNull();
    (Object.keys(TYPED) as (keyof typeof TYPED)[]).forEach(name =>
      expect(field(CTA.fields[name])).toHaveValue(TYPED[name]),
    );

    fireEvent.change(phone, { target: { value: '+216 20 000 001' } });
    expect(phone).toHaveAttribute('aria-invalid', 'false');
  });

  it('falls back to the general alert when a 400 names no field of this form', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ errors: [{ field: 'message', code: 'VALIDATION_TEXT', message: 'x' }] }),
    });
    renderPage();

    fillAndSend();

    expect(await cta().findByRole('alert')).toHaveTextContent(CTA.error);
  });

  it('says the field messages in Arabic too', async () => {
    renderPage('ar');
    const input = field(ar.parclessBag.cta.fields.email);
    fireEvent.change(input, { target: { value: 'name@company' } });
    fireEvent.blur(input);

    expect(input).toHaveAccessibleDescription(ar.enterpriseInquiry.errors.email);
  });
});

describe('unsent work and the unsaved-changes guard', () => {
  afterEach(() => act(() => unsavedChanges.cancel()));

  it('holds the page while something is typed, so a language switch asks first', async () => {
    renderPage();
    const leave = jest.fn();

    act(() => unsavedChanges.leave(leave));
    expect(leave).toHaveBeenCalledTimes(1);

    fireEvent.change(field(CTA.fields.companyName), { target: { value: 'Ennasr' } });
    act(() => unsavedChanges.leave(leave));

    expect(leave).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole('dialog', {
        name: en.common.unsavedChanges.leaveTitle.replace(
          '{what}',
          en.enterpriseInquiry.unsavedWhat,
        ),
      }),
    ).toBeInTheDocument();
  });

  it('lets go once the inquiry is sent', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    renderPage();
    fillAndSend();
    await screen.findByText(CTA.submitted);
    const leave = jest.fn();

    act(() => unsavedChanges.leave(leave));

    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('lets go when the form leaves the page', () => {
    const { unmount } = renderPage();
    fireEvent.change(field(CTA.fields.companyName), { target: { value: 'Ennasr' } });
    unmount();
    const leave = jest.fn();

    act(() => unsavedChanges.leave(leave));

    expect(leave).toHaveBeenCalledTimes(1);
  });
});
