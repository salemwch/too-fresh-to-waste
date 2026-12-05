import { fireEvent, render, screen } from '@testing-library/react';
import {
  NextIntlClientProvider,
  createTranslator,
  type AbstractIntlMessages,
  type IntlError,
} from 'next-intl';

import { ROOT_NAMESPACES } from '@/i18n/root-namespaces';
import { pickMessages } from '@/lib/pick-messages';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { ChunkErrorBoundary } from '../chunk-error-boundary';

/**
 * The page shown when the app itself fails to load (a stale bundle after a
 * deploy, or any other error above every route). It sits above the route
 * groups' message providers, under the root one, which carries only
 * `ROOT_NAMESPACES`: its words come from there, in the page's language. It
 * was English for everyone.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

function chunkError(): Error {
  const error = new Error('Loading chunk 42 failed.');
  error.name = 'ChunkLoadError';
  return error;
}

function Throws({ error }: { error: Error }): never {
  throw error;
}

let intlErrors: IntlError[] = [];
let consoleError: jest.SpyInstance;
beforeEach(() => {
  intlErrors = [];
  sessionStorage.clear();
  // React reports the caught error; the boundary logs non-chunk errors.
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  consoleError.mockRestore();
  expect(intlErrors).toEqual([]);
});

function renderFailing(locale: Locale, error: Error) {
  render(
    <NextIntlClientProvider
      locale={locale}
      // Safe: the same files the layout's getMessages() returns. Their inferred
      // JSON type (it includes string arrays) does not match next-intl's
      // declared shape, so it goes through unknown.
      messages={pickMessages(MESSAGES[locale] as unknown as AbstractIntlMessages, ROOT_NAMESPACES)}
      onError={failure => intlErrors.push(failure)}
    >
      <ChunkErrorBoundary>
        <Throws error={error} />
      </ChunkErrorBoundary>
    </NextIntlClientProvider>,
  );
  return createTranslator({ locale, messages: MESSAGES[locale], namespace: 'chunkError' });
}

describe.each(Object.keys(MESSAGES) as Locale[])('the failure page in %s', locale => {
  it('a stale bundle that a reload did not fix says a new version is there', () => {
    // The one automatic reload already happened on this path.
    sessionStorage.setItem(`chunk_reload_${window.location.pathname}`, '1');
    const t = renderFailing(locale, chunkError());

    expect(screen.getByRole('heading', { name: t('updateTitle') })).toBeInTheDocument();
    expect(screen.getByText(t('updateBody'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('refresh') })).toBeInTheDocument();
  });

  it('any other failure says something went wrong', () => {
    const t = renderFailing(locale, new Error('boom'));

    expect(screen.getByRole('heading', { name: t('errorTitle') })).toBeInTheDocument();
    expect(screen.getByText(t('errorBody'))).toBeInTheDocument();
    expect(screen.queryByText('boom')).toBeNull();
  });
});

it('the French page is not the English one', () => {
  renderFailing('fr', new Error('boom'));

  expect(screen.queryByText('Something went wrong')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh page' })).toBeNull();
});

it('Refresh clears the reload mark and reloads', () => {
  const reload = jest.fn();
  const original = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, reload, pathname: original.pathname },
  });
  try {
    sessionStorage.setItem(`chunk_reload_${original.pathname}`, '1');
    const t = renderFailing('en', chunkError());

    fireEvent.click(screen.getByRole('button', { name: t('refresh') }));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(`chunk_reload_${original.pathname}`)).toBeNull();
  } finally {
    Object.defineProperty(window, 'location', { configurable: true, value: original });
  }
});
