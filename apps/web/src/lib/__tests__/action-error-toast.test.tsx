import { act, render, screen, waitFor } from '@testing-library/react';
import { Toaster } from 'sonner';

import { actionErrorToast } from '../action-error-toast';

/**
 * One action's error toast, through the real toaster: a new failure replaces
 * the last, the next success takes it down, and a failure right after that
 * success is shown and stays.
 */

/** Longer than sonner's exit animation (200 ms), after which a dismissed toast unmounts. */
const PAST_EXIT_MS = 400;

const settle = (ms: number) =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });

let n = 0;
/** A fresh toast name per test, so no test inherits another's toast. */
const freshToast = () => actionErrorToast(`test-action-error-${(n += 1)}`);

/** The toaster's own default, short, so a toast that is not held open is gone within the test. */
const TOASTER_DEFAULT_MS = 100;

beforeEach(() => {
  render(<Toaster duration={TOASTER_DEFAULT_MS} />);
});

describe('actionErrorToast', () => {
  it('a new failure replaces the last instead of stacking', async () => {
    const error = freshToast();

    act(() => error.show('first refusal'));
    await screen.findByText('first refusal');
    act(() => error.show('second refusal'));

    expect(await screen.findByText('second refusal')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('first refusal')).not.toBeInTheDocument());
  });

  it('stays until something takes it down', async () => {
    const error = freshToast();

    act(() => error.show('still refused'));
    await screen.findByText('still refused');
    await settle(TOASTER_DEFAULT_MS + PAST_EXIT_MS);

    expect(screen.getByText('still refused')).toBeInTheDocument();
  });

  it('clear takes it down', async () => {
    const error = freshToast();

    act(() => error.show('refused'));
    await screen.findByText('refused');
    act(() => error.clear());

    await waitFor(() => expect(screen.queryByText('refused')).not.toBeInTheDocument());
  });

  it('a failure right after a clear is shown and stays', async () => {
    const error = freshToast();

    act(() => error.show('old refusal'));
    await screen.findByText('old refusal');
    act(() => {
      error.clear();
      error.show('new refusal');
    });
    await settle(PAST_EXIT_MS);

    expect(screen.getByText('new refusal')).toBeInTheDocument();
    expect(screen.queryByText('old refusal')).not.toBeInTheDocument();
  });

  it('clear with nothing shown leaves the next failure to show normally', async () => {
    const error = freshToast();

    act(() => error.clear());
    act(() => error.show('refused after all'));
    await settle(PAST_EXIT_MS);

    expect(screen.getByText('refused after all')).toBeInTheDocument();
  });
});
