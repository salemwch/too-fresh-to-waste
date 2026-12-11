/**
 * A marketing page that fails to render is replaced by the group's error
 * boundary, not by global-error: it says so in the reader's language, with only
 * the messages the layout sends it, offers a retry that fetches the page again
 * and a way home, and reports the failure.
 */
import * as Sentry from '@sentry/nextjs';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';

import { MARKETING_ERROR_NAMESPACES } from '@/i18n/marketing-namespaces';
import { pickMessages } from '@/lib/pick-messages';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import MarketingError from '../error';

import type { ComponentProps } from 'react';

jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('%s', (locale, messages) => {
  const copy = messages.marketingError;

  it('says what happened, retries by fetching again, and leads home', () => {
    const onError = jest.fn();
    const retry = jest.fn();
    render(
      <NextIntlClientProvider
        locale={locale}
        // The JSON's arrays do not fit AbstractIntlMessages' index type; pickMessages
        // only selects top-level namespaces, as marketing-messages.test.tsx does.
        messages={pickMessages(
          messages as unknown as AbstractIntlMessages,
          MARKETING_ERROR_NAMESPACES,
        )}
        onError={onError}
      >
        <MarketingError error={new Error('render failed')} retry={retry} />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(copy.title);
    expect(screen.getByText(copy.body)).toBeInTheDocument();
    // The technical message never reaches the visitor.
    expect(screen.queryByText('render failed')).toBeNull();
    // Every string came from the provider the layout sends: nothing missing.
    expect(onError).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: copy.retry }));
    expect(retry).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('link', { name: copy.home })).toHaveAttribute('href', '/');
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'render failed' }),
    );
  });
});
