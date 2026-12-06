/**
 * The /companies inquiry form when sending fails: it shows the server's own
 * reason and the reference the API logged it under, and its own line only
 * when no answer came (offline, a proxy's page). It used to show its own
 * line for every failure, so a refusal's reason never reached the reader.
 * `fetch` is mocked at the network boundary; the rest is real.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { EnterpriseForm } from '../EnterpriseForm';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

/**
 * A field by its whole visible label, the required mark aside: in French
 * "Nom" (last name) must not also find "Nom de l'entreprise".
 */
const byLabel = (label: string) =>
  screen.getByLabelText((content: string) => content.replace(/\s*\*$/u, '').trim() === label);

function renderAndSend(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => {
        throw error;
      }}
    >
      <EnterpriseForm />
    </NextIntlClientProvider>,
  );
  const fields = MESSAGES[locale].companies.form.fields;
  const typed: [string, string][] = [
    [fields.businessName, 'Monoprix'],
    [fields.email, 'csr@monoprix.tn'],
    [fields.firstName, 'Amira'],
    [fields.lastName, 'Ben Salah'],
  ];
  for (const [label, value] of typed) {
    fireEvent.change(byLabel(label), { target: { value } });
  }
  fireEvent.submit(byLabel(fields.email).closest('form')!);
  return MESSAGES[locale];
}

describe.each(['en', 'fr', 'ar'] as const)('%s', locale => {
  it("a refusal shows the server's reason and its reference", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: () =>
        Promise.resolve({ code: 'DUPLICATE', message: 'Demande déjà reçue.', errorId: 'ERR-88' }),
    });
    const messages = renderAndSend(locale);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Demande déjà reçue.');
    expect(alert).toHaveTextContent(messages.common.errorReference.replace('{id}', 'ERR-88'));
    expect(alert).not.toHaveTextContent(messages.companies.form.error);
  });

  it('no answer: its own line, and no reference', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const messages = renderAndSend(locale);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(messages.companies.form.error);
    expect(alert).not.toHaveTextContent(/ERR-|Failed to fetch/u);
  });

  it('a body that is not JSON (a proxy page): its own line, and no reference', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    });
    const messages = renderAndSend(locale);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(messages.companies.form.error);
    expect(alert).not.toHaveTextContent(/ERR-/u);
  });
});
