/**
 * The careers application form, against the real message files.
 *
 * It replaced a form that only pretended to submit: it waited 1.2s, showed
 * "success" and sent nothing. So the request itself is the first thing pinned
 * here - the exact body the API contract expects - and then every state a
 * real applicant can reach (.claude/work/careers-applications.md).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { API_BASE_URL } from '@/lib/api-base-url';

import { ApplicationForm, apiLength, apiText, type PositionOption } from '../ApplicationForm';

import type { ComponentProps } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const POSITIONS: PositionOption[] = [
  { value: 'backend', label: 'Backend Developer' },
  { value: 'frontend', label: 'Frontend Developer - Mobile & Web' },
  { value: 'open', label: 'Open application' },
];

const LETTER =
  'I have built React Native apps for three years and I care deeply about food waste in Tunis.';

const renderIn = (locale: 'en' | 'fr' | 'ar' = 'en') => {
  const messages = { en, fr, ar }[locale];
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      onError={error => {
        // A missing key in any locale fails the test instead of rendering a key path.
        throw error;
      }}
    >
      <ApplicationForm positions={POSITIONS} />
    </NextIntlClientProvider>,
  );
};

const form = en.careers.form;
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`));

function fillValid() {
  fireEvent.change(field(form.nameLabel), { target: { value: '  Amira Ben Salah ' } });
  fireEvent.change(field(form.emailLabel), { target: { value: 'amira@example.com' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'frontend' } });
  fireEvent.change(field(form.letterLabel), { target: { value: LETTER } });
  fireEvent.click(screen.getByRole('checkbox'));
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: new RegExp(form.submit) }));

describe('ApplicationForm', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    // Removes the AbortSignal.timeout stub one test installs, even if it failed.
    Reflect.deleteProperty(AbortSignal, 'timeout');
  });

  it.each(['en', 'fr', 'ar'] as const)('renders every label and message in %s', locale => {
    expect(() => renderIn(locale)).not.toThrow();
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
  });

  it('sends exactly the contract body: trimmed, with the locale, without empty optionals', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    // jsdom has no AbortSignal.timeout; browsers do, and the form uses it.
    const timeoutSignal = new AbortController().signal;
    const timeout = jest.fn(() => timeoutSignal);
    Object.defineProperty(AbortSignal, 'timeout', { value: timeout, configurable: true });
    renderIn('fr');
    const frForm = fr.careers.form;
    fireEvent.change(screen.getByLabelText(new RegExp(`^${frForm.nameLabel}`)), {
      target: { value: '  Amira Ben Salah ' },
    });
    fireEvent.change(screen.getByLabelText(new RegExp(`^${frForm.emailLabel}`)), {
      target: { value: 'amira@example.com' },
    });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'open' } });
    fireEvent.change(screen.getByLabelText(new RegExp(`^${frForm.letterLabel}`)), {
      target: { value: LETTER },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(frForm.submit) }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API_BASE_URL}/careers/applications`);
    expect(init.method).toBe('POST');
    // Bounded, so a stalled connection cannot leave the button disabled for good.
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(init.signal).toBe(timeoutSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      name: 'Amira Ben Salah',
      email: 'amira@example.com',
      position: 'open',
      letter: LETTER,
      consent: true,
      locale: 'fr',
    });
  });

  it('shows the confirmation and moves focus to it once the API accepts', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    renderIn();
    fillValid();
    submit();

    const heading = await screen.findByRole('heading', { name: form.successTitle });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('on an empty submit, explains every required field, sums up, and focuses the first', () => {
    renderIn();
    submit();

    expect(fetchMock).not.toHaveBeenCalled();
    for (const message of [
      form.errors.nameRequired,
      form.errors.emailRequired,
      form.errors.positionRequired,
      form.errors.letterRequired,
      form.errors.consentRequired,
    ]) {
      expect(screen.getByText(message)).toBeInTheDocument();
    }
    // More than three fields failed, so there is a summary at the top (§15.1).
    expect(screen.getByRole('alert')).toHaveTextContent(form.errors.summary);
    expect(field(form.nameLabel)).toHaveFocus();
    expect(field(form.nameLabel)).toHaveAttribute('aria-invalid', 'true');
  });

  it('validates on blur, and clears the error as soon as the value is fixed', () => {
    renderIn();
    const email = field(form.emailLabel);

    fireEvent.change(email, { target: { value: 'amira@' } });
    expect(screen.queryByText(form.errors.emailInvalid)).not.toBeInTheDocument();
    fireEvent.blur(email);
    expect(screen.getByText(form.errors.emailInvalid)).toBeInTheDocument();
    expect(email).toHaveAccessibleDescription(form.errors.emailInvalid);

    fireEvent.change(email, { target: { value: 'amira@example.com' } });
    expect(screen.queryByText(form.errors.emailInvalid)).not.toBeInTheDocument();
  });

  it.each([
    [form.profileLabel, 'http://linkedin.com/in/amira', form.errors.profileInvalid],
    [form.phoneLabel, '20 12 abc', form.errors.phoneInvalid],
    [form.letterLabel, 'Too short.', form.errors.letterShort],
  ])('rejects a bad %s on blur', (label, value, message) => {
    renderIn();
    const input = field(label);

    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);

    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('keeps every value, says to wait, and focuses the message when the API rate-limits', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    renderIn();
    fillValid();
    submit();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(form.errors.rateLimited);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(field(form.nameLabel)).toHaveValue('  Amira Ben Salah ');
    expect(field(form.letterLabel)).toHaveValue(LETTER);
  });

  it('shows a field the API rejected under that field, and focuses it', async () => {
    // What the API answers when its validator.js email check is stricter
    // than the client's (the readApiError envelope).
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: () =>
        Promise.resolve({
          status: 400,
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          errors: [{ field: 'email', code: 'VALIDATION_EMAIL', message: 'must be an email' }],
        }),
    });
    renderIn();
    fillValid();
    submit();

    const email = field(form.emailLabel);
    await waitFor(() => expect(email).toHaveFocus());
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(form.errors.emailInvalid);
    // The API's own wording never reaches the applicant.
    expect(screen.queryByText('must be an email')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(form.errors.invalid);
  });

  it('on a 400 that names no field it knows, explains in the alert and focuses it', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    });
    renderIn();
    fillValid();
    submit();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(form.errors.invalid);
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('never cuts a long letter: it keeps every character and says it is too long', () => {
    renderIn();
    const letter = field(form.letterLabel);
    const long = 'a'.repeat(4001);

    fireEvent.change(letter, { target: { value: long } });
    fireEvent.blur(letter);

    expect(letter).toHaveValue(long);
    expect(letter).not.toHaveAttribute('maxlength');
    expect(screen.getByText(form.errors.letterLong)).toBeInTheDocument();
    expect(screen.getByText('4001 / 4000')).toBeInTheDocument();
  });

  it('counts the letter as the API does, without the surrounding spaces', () => {
    renderIn();

    fireEvent.change(field(form.letterLabel), { target: { value: `   ${'a'.repeat(50)}   ` } });

    expect(screen.getByText('50 / 4000')).toBeInTheDocument();
  });

  it('counts an emoji as one character, as the API does, so 50 of them are enough', () => {
    renderIn();
    const letter = field(form.letterLabel);

    // 100 UTF-16 units: String.length would say 100, the API says 50.
    fireEvent.change(letter, { target: { value: '🍞'.repeat(50) } });
    fireEvent.blur(letter);

    expect(screen.getByText('50 / 4000')).toBeInTheDocument();
    expect(screen.queryByText(form.errors.letterShort)).not.toBeInTheDocument();
  });

  it('keeps text in angle brackets in the letter, counted and sent as typed', async () => {
    // The API keeps the letter as typed (GlobalSanitizationMiddleware
    // exempts it), so "<Suspense>" counts and arrives intact: 72 characters.
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    renderIn();
    const typed = 'I build React apps with <Suspense> and <ErrorBoundary> every single day.';
    fillValid();
    const letter = field(form.letterLabel);

    fireEvent.change(letter, { target: { value: typed } });
    fireEvent.blur(letter);

    expect(screen.getByText(`${apiLength(typed)} / 4000`)).toBeInTheDocument();
    expect(screen.queryByText(form.errors.letterShort)).not.toBeInTheDocument();
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ letter: typed });
  });

  it('measures the name after the sanitizer the API still runs on it', () => {
    // The API strips "<b>" from the name before checking its 2-120 length, so
    // eight characters typed are one character checked.
    renderIn();
    const name = field(form.nameLabel);

    fireEvent.change(name, { target: { value: '<b>A</b>' } });
    fireEvent.blur(name);

    expect(apiLength(apiText('<b>A</b>'))).toBe(1);
    expect(screen.getByText(form.errors.nameLength)).toBeInTheDocument();
  });

  it('shows a letter the API rejected as too short under the letter', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: () =>
        Promise.resolve({
          status: 400,
          code: 'VALIDATION_FAILED',
          errors: [{ field: 'letter', code: 'VALIDATION_LENGTH', message: 'too short' }],
        }),
    });
    renderIn();
    fillValid();
    submit();

    const letter = field(form.letterLabel);
    await waitFor(() => expect(letter).toHaveFocus());
    expect(letter).toHaveAccessibleDescription(
      expect.stringContaining(form.errors.letterShort) as unknown as string,
    );
  });

  it('takes the summary down once every field it pointed at is fixed', () => {
    renderIn();
    submit();
    expect(screen.getByText(form.errors.summary)).toBeInTheDocument();

    fillValid();

    expect(screen.queryByText(form.errors.summary)).not.toBeInTheDocument();
  });

  it('on a network failure, offers the email address to write to instead', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderIn();
    fillValid();
    submit();

    const alert = await screen.findByRole('alert');
    const mail = within(alert).getByRole('link', { name: 'contact@toofreshtowaste.com' });
    expect(mail).toHaveAttribute('href', 'mailto:contact@toofreshtowaste.com');
  });

  describe("the server's reason and its reference", () => {
    const answer = (status: number, body: unknown) =>
      fetchMock.mockResolvedValue({ ok: false, status, json: () => Promise.resolve(body) });

    it.each([
      ['a rate limit', 429],
      ['a server failure', 500],
      ['a refusal', 403],
    ])('%s: shows what the server said, and where it logged it', async (_case, status) => {
      answer(status, { code: 'X', message: 'Les candidatures sont fermées.', errorId: 'ERR-31' });
      renderIn();
      fillValid();
      submit();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Les candidatures sont fermées.');
      expect(alert).toHaveTextContent(en.common.errorReference.replace('{id}', 'ERR-31'));
      expect(alert).not.toHaveTextContent(form.errors.rateLimited);
      await waitFor(() => expect(alert).toHaveFocus());
    });

    it("a 400 that names fields keeps this form's line in the alert, with the reference", async () => {
      answer(400, {
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        errorId: 'ERR-32',
        errors: [{ field: 'email', code: 'VALIDATION_EMAIL', message: 'must be an email' }],
      });
      renderIn();
      fillValid();
      submit();

      await waitFor(() => expect(field(form.emailLabel)).toHaveFocus());
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(form.errors.invalid);
      expect(alert).not.toHaveTextContent('Validation failed');
      expect(alert).toHaveTextContent(en.common.errorReference.replace('{id}', 'ERR-32'));
    });

    it("no answer: no reference, only the form's own line", async () => {
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
      renderIn();
      fillValid();
      submit();

      const alert = await screen.findByRole('alert');
      expect(alert).not.toHaveTextContent(/ERR-/u);
      expect(alert).not.toHaveTextContent('Failed to fetch');
    });

    it("asks for the reason in the page's language", async () => {
      document.documentElement.lang = 'fr';
      fetchMock.mockResolvedValue({ ok: true, status: 201 });
      renderIn();
      fillValid();
      submit();

      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'Accept-Language': 'fr' });
      document.documentElement.lang = '';
    });
  });

  it('sends once, however many times the button is pressed while sending', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise(r => (resolve = r)));
    renderIn();
    fillValid();

    submit();
    submit();
    submit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: new RegExp(form.submit) })).toBeDisabled();
    await act(async () => resolve({ ok: true, status: 201 }));
  });

  it('keeps the honeypot away from people: hidden, untabbable, and unlabelled for assistive tech', () => {
    const { container } = renderIn();
    const honeypot = container.querySelector('input[name="hp_field"]');

    expect(honeypot).not.toBeNull();
    expect(honeypot).toHaveAttribute('tabindex', '-1');
    expect(honeypot?.closest('[aria-hidden="true"]')).not.toBeNull();
    // Not reachable as a form control by role, so a screen reader never offers it.
    expect(screen.queryByRole('textbox', { name: /leave blank/i })).not.toBeInTheDocument();
    // Autofill and password managers match these names; a filled honeypot
    // would silently drop a real applicant.
    expect(container.querySelector('input[name="website"], input[name="url"]')).toBeNull();
  });

  it('sends a filled honeypot as `website`, so the API can drop the bot', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    const { container } = renderIn();
    fillValid();
    fireEvent.change(container.querySelector('input[name="hp_field"]') as HTMLInputElement, {
      target: { value: 'http://spam.example' },
    });
    submit();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ website: 'http://spam.example' });
  });

  it('links the consent to the privacy policy', () => {
    renderIn();

    expect(screen.getByRole('link', { name: /privacy policy/i })).toHaveAttribute(
      'href',
      '/privacy-policy',
    );
  });
});
