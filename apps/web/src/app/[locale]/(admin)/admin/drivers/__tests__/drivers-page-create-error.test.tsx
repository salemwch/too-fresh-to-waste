import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';

import DriversPage from '../page';

/**
 * What the admin reads when "Create Driver" fails. A taken email used to show
 * the generic "could not be created", with nothing pointing at the email.
 * The API answers in the page's language with a code; the email case goes on
 * the email field, the rest above the button, and an uncoded failure falls back
 * to the page's own sentence.
 */

const createDriver = jest.fn();

jest.mock('@/hooks/use-drivers', () => ({
  useDrivers: () => ({ data: [], isLoading: false, isError: false }),
  useCreateDriver: () => ({ mutateAsync: createDriver, isPending: false }),
  useDriverDetail: () => ({ data: undefined, isLoading: false, isError: false }),
  useDriverOrders: () => ({ data: undefined, isLoading: false, isError: false }),
}));

const c = en.adminDrivers.create;

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <DriversPage />
    </NextIntlClientProvider>,
  );

const fill = (overrides: Partial<Record<string, string>> = {}) => {
  const values = {
    firstName: 'Mehdi',
    lastName: 'Trabelsi',
    email: 'salem@example.tn',
    phoneNumber: '+21622123456',
    idCardNumber: '12806319',
    address: 'Sousse',
    ...overrides,
  };
  for (const [name, value] of Object.entries(values)) {
    fireEvent.change(document.getElementById(name) as HTMLInputElement, { target: { value } });
  }
};

const submit = () => fireEvent.click(screen.getByRole('button', { name: c.submit }));

const rejectWith = (data: unknown) =>
  createDriver.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data } });

beforeEach(() => createDriver.mockReset());

describe('Create Driver failures', () => {
  it('puts a taken email on the email field, in the words the API sent', async () => {
    const taken = 'Un compte existe déjà avec cet e-mail.';
    rejectWith({ status: 409, code: 'EMAIL_ALREADY_REGISTERED', message: taken });
    renderPage();

    fill();
    submit();

    const email = document.getElementById('email') as HTMLInputElement;
    await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));
    expect(document.getElementById(email.getAttribute('aria-describedby') ?? '')).toHaveTextContent(
      taken,
    );
    expect(screen.queryByText(c.error)).not.toBeInTheDocument();
  });

  it('clears the email error as soon as the admin edits the email', async () => {
    rejectWith({ status: 409, code: 'EMAIL_ALREADY_REGISTERED', message: 'taken' });
    renderPage();
    fill();
    submit();
    const email = document.getElementById('email') as HTMLInputElement;
    await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));

    fireEvent.change(email, { target: { value: 'other@example.tn' } });

    expect(email).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText('taken')).not.toBeInTheDocument();
  });

  it('shows any other coded failure above the button, not on a field', async () => {
    rejectWith({ status: 400, code: 'VALIDATION_FAILED', message: 'Check the form.' });
    renderPage();

    fill();
    submit();

    expect(await screen.findByText('Check the form.')).toBeInTheDocument();
    expect(document.getElementById('email')).toHaveAttribute('aria-invalid', 'false');
  });

  it('puts per-field validation errors on their fields, with no summary above the button', async () => {
    rejectWith({
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Check the form.',
      errors: [{ field: 'email', message: 'Enter a valid email address.' }],
    });
    renderPage();

    fill();
    submit();

    const email = document.getElementById('email') as HTMLInputElement;
    await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();
    expect(screen.queryByText('Check the form.')).not.toBeInTheDocument();
  });

  it('never shows a server error’s own text, even with a code', async () => {
    // Outside production a 5xx message is the raw exception.
    createDriver.mockRejectedValueOnce({
      response: {
        status: 500,
        data: { code: 'INTERNAL_ERROR', message: 'E11000 duplicate key error collection' },
      },
    });
    renderPage();

    fill();
    submit();

    expect(await screen.findByText(c.error)).toBeInTheDocument();
    expect(screen.queryByText(/E11000/)).not.toBeInTheDocument();
  });

  it('never shows a message that came without a code (a proxy or gateway page)', async () => {
    createDriver.mockRejectedValueOnce({
      response: { status: 409, data: { message: 'upstream connect error' } },
    });
    renderPage();

    fill();
    submit();

    expect(await screen.findByText(c.error)).toBeInTheDocument();
    expect(screen.queryByText('upstream connect error')).not.toBeInTheDocument();
  });

  it('still says something when a taken email arrives without a message', async () => {
    rejectWith({ status: 409, code: 'EMAIL_ALREADY_REGISTERED' });
    renderPage();

    fill();
    submit();

    expect(await screen.findByText(c.error)).toBeInTheDocument();
  });

  it('falls back to its own sentence when the failure carries no code', async () => {
    createDriver.mockRejectedValueOnce(new Error('Network Error'));
    renderPage();

    fill();
    submit();

    expect(await screen.findByText(c.error)).toBeInTheDocument();
  });

  it('still shows client validation in the page language before calling the API', () => {
    renderPage();

    fill({ email: 'not-an-email' });
    submit();

    expect(screen.getByText(en.adminDrivers.validation.invalidEmail)).toBeInTheDocument();
    expect(createDriver).not.toHaveBeenCalled();
  });
});
