/**
 * Accepting an invitation: translated, and a failed submit keeps the form and
 * every value typed, with the error announced in place (DESIGN.md §15.1). It
 * used to swap the whole form for an error card.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { NextIntlClientProvider } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';

import en from '../../../../../../messages/en.json';
import fr from '../../../../../../messages/fr.json';
import AcceptInvitationPage from '../page';

const mockVerify = jest.fn();
const mockAccept = jest.fn();
jest.mock('@/services/organization.service', () => ({
  organizationService: {
    verifyInvitation: (...args: unknown[]) => mockVerify(...args),
    acceptInvitation: (...args: unknown[]) => mockAccept(...args),
  },
}));
let mockSearch = 'token=tok';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
}));
const mockReplace = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  usePathname: () => '/accept-invitation',
}));

const MESSAGES = { en, fr } as const;

const INVITATION = {
  data: { data: { organizationName: 'Boulangerie Lac', establishmentName: 'Lac 2' } },
};

beforeEach(() => {
  mockSearch = 'token=tok';
  mockVerify.mockReset().mockResolvedValue(INVITATION);
  mockAccept.mockReset();
  mockReplace.mockReset();
});

const page = (locale: keyof typeof MESSAGES = 'en') => (
  <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
    <AcceptInvitationPage />
  </NextIntlClientProvider>
);

function renderPage(locale: keyof typeof MESSAGES = 'en') {
  return render(page(locale));
}

async function fillAndSubmit(m: typeof en, password = 'Correct@Horse9Battery') {
  fireEvent.change(await screen.findByLabelText(m.auth.firstName), { target: { value: 'Amira' } });
  fireEvent.change(screen.getByLabelText(m.auth.lastName), { target: { value: 'Ben Salah' } });
  fireEvent.change(screen.getByLabelText(m.auth.password), { target: { value: password } });
  fireEvent.submit(screen.getByLabelText(m.auth.password).closest('form') as HTMLFormElement);
}

const answered = (status: number, data: unknown = {}) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data,
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

const held = () => unsavedChanges.getSnapshot().top !== null;

describe('accept-invitation', () => {
  it.each(['en', 'fr'] as const)('is translated (%s)', async locale => {
    renderPage(locale);
    const m = MESSAGES[locale];
    expect(
      await screen.findByRole('heading', {
        name: m.auth.acceptInvitation.joinTitle.replace('{organization}', 'Boulangerie Lac'),
      }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: m.auth.acceptInvitation.submit })).toBeTruthy();
  });

  it('a failed submit keeps the form and the values, and announces and focuses the error', async () => {
    mockAccept.mockRejectedValue(new Error('offline'));
    renderPage();

    await fillAndSubmit(en);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.auth.acceptInvitation.failed);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.getByLabelText(en.auth.firstName)).toHaveValue('Amira');
    expect(screen.getByLabelText(en.auth.lastName)).toHaveValue('Ben Salah');
    expect(screen.getByRole('button', { name: en.auth.acceptInvitation.submit })).toBeTruthy();
  });

  it("shows the server's own (translated) message when it sends one", async () => {
    mockAccept.mockRejectedValue({
      response: { status: 409, data: { message: 'Cette invitation a déjà été utilisée.' } },
    });
    renderPage();

    await fillAndSubmit(en);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cette invitation a déjà été utilisée.',
    );
  });

  it('without a token, says so in the page language', () => {
    mockSearch = '';
    renderPage('fr');
    expect(screen.getByText(fr.auth.acceptInvitation.missingToken)).toBeTruthy();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('puts the two name fields in one column below sm', async () => {
    renderPage();
    const grid = (await screen.findByLabelText(en.auth.firstName)).closest('.grid');
    expect(grid).toHaveClass('grid-cols-1', 'sm:grid-cols-2');
  });
});

describe('checking the invitation fails', () => {
  it.each([
    ['no answer (offline)', new AxiosError('Network Error', 'ERR_NETWORK')],
    ['the server failing (503)', answered(503)],
    ['the throttle (429)', answered(429)],
  ])('%s: a retry, not "invalid"', async (_, failure) => {
    mockVerify.mockReset().mockRejectedValueOnce(failure).mockResolvedValueOnce(INVITATION);
    renderPage();

    expect(
      await screen.findByRole('heading', { name: en.auth.acceptInvitation.unavailableTitle }),
    ).toBeTruthy();
    expect(screen.getByText(en.auth.acceptInvitation.unavailable)).toBeTruthy();
    expect(screen.queryByText(en.auth.acceptInvitation.invalid)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));

    expect(
      await screen.findByRole('heading', {
        name: en.auth.acceptInvitation.joinTitle.replace('{organization}', 'Boulangerie Lac'),
      }),
    ).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledTimes(2);
  });

  it('the server refusing the invitation (410) says it is invalid, with no retry', async () => {
    mockVerify.mockReset().mockRejectedValue(answered(410));
    renderPage();
    expect(await screen.findByText(en.auth.acceptInvitation.invalid)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
  });

  it("the server's own message when it refuses with one", async () => {
    mockVerify.mockReset().mockRejectedValue(answered(404, { message: 'Invitation introuvable.' }));
    renderPage();
    expect(await screen.findByText('Invitation introuvable.')).toBeTruthy();
  });
});

describe('the password field', () => {
  it('a password the policy refuses: announced, linked, marked invalid and focused; nothing sent', async () => {
    renderPage();
    await fillAndSubmit(en, 'abcdefghijkl');
    const password = screen.getByLabelText(en.auth.password);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.auth.passwordRequirements.replace('{min}', '12'));
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password.getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
    await waitFor(() => expect(password).toHaveFocus());
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it('before any attempt, the rule is a hint, not an alert', async () => {
    renderPage();
    const password = await screen.findByLabelText(en.auth.password);
    expect(password).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();
    const hint = document.getElementById(password.getAttribute('aria-describedby') ?? '');
    expect(hint).toHaveTextContent(en.auth.passwordRequirements.replace('{min}', '12'));
  });

  it('can be shown: a pressed toggle with a translated name', async () => {
    renderPage();
    const password = await screen.findByLabelText(en.auth.password);
    const toggle = screen.getByRole('button', { name: en.common.showPassword });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('aria-controls', password.id);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(password).toHaveAttribute('type', 'text');
  });
});

describe('unsaved changes', () => {
  it('holds the page while dirty and lets go when it goes away', async () => {
    const { unmount } = renderPage();
    const firstName = await screen.findByLabelText(en.auth.firstName);
    expect(held()).toBe(false);

    fireEvent.change(firstName, { target: { value: 'A' } });
    expect(held()).toBe(true);

    act(() => unmount());
    expect(held()).toBe(false);
  });

  it('lets go once the account is created', async () => {
    mockAccept.mockResolvedValue({ data: { data: undefined } });
    renderPage();
    await fillAndSubmit(en);

    expect(
      await screen.findByRole('heading', { name: en.auth.acceptInvitation.successTitle }),
    ).toBeTruthy();
    expect(held()).toBe(false);
  });

  it('lets go while the submit is on its way: nothing typed is lost by leaving', async () => {
    let settle: (value: unknown) => void = () => undefined;
    mockAccept.mockReturnValue(new Promise(resolve => (settle = resolve)));
    renderPage();
    await fillAndSubmit(en);

    await waitFor(() => expect(mockAccept).toHaveBeenCalledTimes(1));
    expect(held()).toBe(false);

    await act(async () => settle({ data: { data: undefined } }));
  });

  it('holds again after a failed submit, the values still typed', async () => {
    mockAccept.mockRejectedValue(new Error('offline'));
    const { unmount } = renderPage();
    await fillAndSubmit(en);
    await screen.findByRole('alert');
    expect(held()).toBe(true);
    act(() => unmount());
  });
});

describe('after the invitation is accepted', () => {
  it('the spent token leaves the URL, and the success stays on screen', async () => {
    mockAccept.mockResolvedValue({ data: { data: undefined } });
    const { rerender } = renderPage();
    await fillAndSubmit(en);
    await screen.findByRole('heading', { name: en.auth.acceptInvitation.successTitle });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/accept-invitation'));

    // What the router's replace does: the same page, rendered for the new URL.
    mockSearch = '';
    rerender(page());
    expect(
      screen.getByRole('heading', { name: en.auth.acceptInvitation.successTitle }),
    ).toBeTruthy();
    expect(screen.queryByText(en.auth.acceptInvitation.missingToken)).toBeNull();
  });
});
