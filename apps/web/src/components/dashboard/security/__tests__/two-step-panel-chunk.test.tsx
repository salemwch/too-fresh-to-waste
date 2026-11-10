/**
 * The two-step forms are a chunk of their own. When it cannot be fetched
 * (offline, or a deploy replaced it), the section says so where the form would
 * be, with Retry and Cancel, instead of the route's error page.
 *
 * A file of its own: a chunk that loaded once stays loaded for the module.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';

import { TwoStepSection } from '../two-step-section';

let mockChunkFails = true;

jest.mock('../two-step-panel', () => {
  if (mockChunkFails) throw new Error('ChunkLoadError: Loading chunk failed.');
  return jest.requireActual('../two-step-panel');
});
jest.mock('@/services/settings.service', () => ({
  settingsService: {
    getMfaStatus: () =>
      Promise.resolve({ data: { data: { isEnabled: false, backupCodesRemaining: 0 } } }),
    getProfile: () => Promise.resolve({ data: { data: { authProvider: 'local' } } }),
  },
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ logout: jest.fn() }) }));
jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

const tt = en.dashboard.twoStep;

function renderSection(locale: 'en' | 'ar' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
        <TwoStepSection />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};

it('a form chunk that fails says so in the section, and Cancel goes back to the status', async () => {
  renderSection();
  await screen.findByRole('button', { name: tt.turnOn });
  // Pointing at the button fetches the chunk ahead: its failure is not unhandled.
  fireEvent.pointerEnter(screen.getByRole('button', { name: tt.turnOn }));
  await click(tt.turnOn);

  expect(await screen.findByRole('alert')).toHaveTextContent(tt.panelError);
  expect(screen.getByRole('heading', { name: tt.title })).toBeInTheDocument();
  await click(tt.cancel);
  expect(screen.getByText(tt.offDescription)).toBeInTheDocument();
});

it('the failure is written in Arabic on an Arabic page', async () => {
  const ta = ar.dashboard.twoStep;
  renderSection('ar');
  await screen.findByRole('button', { name: ta.turnOn });
  await click(ta.turnOn);
  expect(await screen.findByRole('alert')).toHaveTextContent(ta.panelError);
  expect(screen.getByRole('button', { name: ta.retry })).toBeInTheDocument();
});

it('Retry fetches the chunk again and opens the form; the next open needs no retry', async () => {
  renderSection();
  await screen.findByRole('button', { name: tt.turnOn });
  await click(tt.turnOn);
  await screen.findByText(tt.panelError);

  mockChunkFails = false;
  await click(tt.retry);
  expect(await screen.findByLabelText(tt.passwordLabel)).toBeInTheDocument();
  expect(screen.queryByText(tt.panelError)).toBeNull();

  await click(tt.cancel);
  await click(tt.turnOn);
  expect(await screen.findByLabelText(tt.passwordLabel)).toBeInTheDocument();
  expect(screen.queryByText(tt.panelError)).toBeNull();
});
