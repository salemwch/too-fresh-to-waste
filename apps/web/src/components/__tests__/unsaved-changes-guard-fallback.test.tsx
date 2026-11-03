import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { NextIntlClientProvider } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';
import ar from '@/messages/ar.json';

import { UnsavedChangesGuard } from '../unsaved-changes-guard';

/**
 * The dialog is a chunk of its own, and a chunk can fail to arrive (a deploy
 * replaced it, the network dropped). A held navigation must still get an
 * answer, and the page must not fall into its error boundary: the guard asks
 * with the browser's own `confirm`, in the page's language. A file of its own,
 * so the failing module does not leak into the other suites.
 */
jest.mock('../unsaved-changes-dialog', () => {
  throw new Error('ChunkLoadError: Loading chunk unsaved-changes-dialog failed.');
});

const copy = ar.common.unsavedChanges;
const QUESTION = `${copy.leaveTitle.replace('{what}', 'القواعد')}\n\n${copy.description}`;

const guard = (when: boolean) => (
  <NextIntlClientProvider locale='ar' messages={ar} timeZone='Africa/Tunis'>
    <UnsavedChangesGuard when={when} what='القواعد' />
  </NextIntlClientProvider>
);

let confirmSpy: jest.SpiedFunction<typeof window.confirm>;
beforeEach(() => {
  confirmSpy = jest.spyOn(window, 'confirm');
});
afterEach(() => {
  confirmSpy.mockRestore();
  unsavedChanges.cancel();
});

it.each([
  ['leave', true, 1],
  ['stay', false, 0],
])('the dialog failed to load: the browser asks, and "%s" is answered', async (_, answer, runs) => {
  confirmSpy.mockReturnValue(answer);
  const { unmount } = render(guard(true));
  const go = jest.fn();
  act(() => unsavedChanges.leave(go, '/ar/blog'));

  await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
  expect(confirmSpy).toHaveBeenCalledWith(QUESTION);
  expect(go).toHaveBeenCalledTimes(runs);
  expect(unsavedChanges.getSnapshot().pending).toBe(false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  unmount();
});

it('a navigation that waited for the chunk is asked about once, even under StrictMode', async () => {
  confirmSpy.mockReturnValue(false);
  const cold = coldModules();
  // StrictMode runs a new component's effects twice; the question must not be.
  const { unmount } = cold.render(
    <StrictMode>
      <cold.NextIntlClientProvider locale='ar' messages={ar} timeZone='Africa/Tunis'>
        <cold.UnsavedChangesGuard when what='القواعد' />
      </cold.NextIntlClientProvider>
    </StrictMode>,
  );
  cold.act(() => cold.unsavedChanges.leave(jest.fn(), '/ar/blog'));
  await cold.waitFor(() => expect(confirmSpy).toHaveBeenCalled());
  await cold.act(async () => {
    await Promise.resolve();
  });
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  unmount();
  cold.unsavedChanges.cancel();
});

it('two dirty forms, chunk not yet there: only the latest one asks, naming what it would lose', async () => {
  confirmSpy.mockReturnValue(false);
  const cold = coldModules();
  const { unmount } = cold.render(
    <cold.NextIntlClientProvider locale='ar' messages={ar} timeZone='Africa/Tunis'>
      <cold.UnsavedChangesGuard when what='القواعد' />
      <cold.UnsavedChangesGuard when what='الصياغة' />
    </cold.NextIntlClientProvider>,
  );
  cold.act(() => cold.unsavedChanges.leave(jest.fn(), '/ar/blog'));
  await cold.waitFor(() => expect(confirmSpy).toHaveBeenCalled());
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('الصياغة'));
  unmount();
  cold.unsavedChanges.cancel();
});

/**
 * A module registry where the dialog's chunk has not been requested yet, so
 * the navigation is held before the question mounts (the order the warm
 * registry of the other tests cannot reproduce). React, Testing Library and
 * next-intl come from the same registry as the guard, so they share one React.
 */
function coldModules() {
  jest.resetModules();
  /* eslint-disable @typescript-eslint/no-require-imports -- a fresh registry needs require */
  return {
    // pure: the auto-cleanup hooks cannot be registered inside a test; each test unmounts.
    ...(require('@testing-library/react/pure') as typeof import('@testing-library/react/pure')),
    NextIntlClientProvider: (require('next-intl') as typeof import('next-intl'))
      .NextIntlClientProvider,
    UnsavedChangesGuard: (
      require('../unsaved-changes-guard') as typeof import('../unsaved-changes-guard')
    ).UnsavedChangesGuard,
    unsavedChanges: (require('@/lib/unsaved-changes') as typeof import('@/lib/unsaved-changes'))
      .unsavedChanges,
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}

it('asks nothing until a navigation waits, and once per navigation', async () => {
  confirmSpy.mockReturnValue(false);
  const { unmount } = render(guard(true));
  await act(async () => {
    await Promise.resolve();
  });
  expect(confirmSpy).not.toHaveBeenCalled();

  act(() => unsavedChanges.leave(jest.fn(), '/ar/blog'));
  await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
  act(() => unsavedChanges.leave(jest.fn(), '/ar/faq'));
  await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(2));
  unmount();
});
