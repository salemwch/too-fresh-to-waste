import { act, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';
import en from '@/messages/en.json';

import { UnsavedChangesGuard } from '../unsaved-changes-guard';

/**
 * The dialog is its own chunk (Radix Dialog + the shared Button, ~54 KB), so a
 * public form page does not ship it to visitors who never type. A file of its
 * own: the module registry is fresh, so the first load is observable here.
 */

/** How many times the dialog module was loaded: the chunk download, in the browser. */
let mockDialogLoads = 0;
jest.mock('../unsaved-changes-dialog', () => {
  mockDialogLoads += 1;
  return jest.requireActual('../unsaved-changes-dialog');
});

afterEach(() => unsavedChanges.cancel());

const guard = (when: boolean) => (
  <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
    <UnsavedChangesGuard when={when} what='the inquiry' />
  </NextIntlClientProvider>
);

it('a clean form loads no dialog code; turning dirty loads it, and an early navigation waits for it', async () => {
  const { rerender, unmount } = render(guard(false));
  // Let any eager import settle: a regression would load here.
  await act(async () => {
    await Promise.resolve();
  });
  expect(mockDialogLoads).toBe(0);

  const go = jest.fn();
  rerender(guard(true));
  // Leaving at once, before the chunk can have arrived: the page stays held.
  act(() => unsavedChanges.leave(go, '/en/blog'));
  expect(go).not.toHaveBeenCalled();

  expect(await screen.findByRole('dialog')).toHaveTextContent(
    en.common.unsavedChanges.leaveTitle.replace('{what}', 'the inquiry'),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: en.common.unsavedChanges.stay })).toHaveFocus(),
  );
  expect(mockDialogLoads).toBe(1);
  expect(go).not.toHaveBeenCalled();
  unmount();
});
