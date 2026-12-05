import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  render(<Toaster duration={TOASTER_DEFAULT_MS} closeButton />);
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

  // sonner keeps a toast the user closed in its store through the exit
  // animation and merges a toast sent with the same id into it. Mutation: a
  // close by the user is not treated like `clear()`, the next failure reuses
  // the closed toast's id and is taken down with it.
  it('a failure right after the user closed the last one is shown and stays', async () => {
    const error = freshToast();

    act(() => error.show('closed refusal'));
    await screen.findByText('closed refusal');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /close toast/i }));
      error.show('new refusal');
    });
    await settle(PAST_EXIT_MS);

    expect(screen.getByText('new refusal')).toBeInTheDocument();
    expect(screen.queryByText('closed refusal')).not.toBeInTheDocument();
  });

  it('a clear after the user closed it does not take down the next failure', async () => {
    const error = freshToast();

    act(() => error.show('closed refusal'));
    await screen.findByText('closed refusal');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /close toast/i }));
    });
    act(() => {
      error.clear();
      error.show('later refusal');
    });
    await settle(PAST_EXIT_MS);

    expect(screen.getByText('later refusal')).toBeInTheDocument();
  });

  // A second close of the toast on its way out must not retire the next one.
  // Mutation: the close handler drops its check on the toast it belongs to,
  // and the next success leaves the new error up.
  it('a toast closed twice on its way out does not stop clear from taking down the next', async () => {
    const error = freshToast();

    act(() => error.show('closed refusal'));
    await screen.findByText('closed refusal');
    const close = screen.getByRole('button', { name: /close toast/i });
    act(() => {
      fireEvent.click(close);
      error.show('new refusal');
      fireEvent.click(close);
    });
    await settle(PAST_EXIT_MS);
    expect(screen.getByText('new refusal')).toBeInTheDocument();
    act(() => error.clear());

    await waitFor(() => expect(screen.queryByText('new refusal')).not.toBeInTheDocument());
  });

  it('clear with nothing shown leaves the next failure to show normally', async () => {
    const error = freshToast();

    act(() => error.clear());
    act(() => error.show('refused after all'));
    await settle(PAST_EXIT_MS);

    expect(screen.getByText('refused after all')).toBeInTheDocument();
  });

  it("shows the server's reference under the reason", async () => {
    const error = freshToast();

    act(() => error.show('Your shop is paused.', 'Reference: ERR-1-ABCD1234'));

    expect(await screen.findByText('Your shop is paused.')).toBeInTheDocument();
    expect(screen.getByText('Reference: ERR-1-ABCD1234')).toBeInTheDocument();
  });

  // The replacing toast merges into the one on screen (same id). Mutation:
  // the description is left out when no reference came, and the previous
  // failure's reference stays under the new reason.
  it("a failure with no reference does not keep the last one's", async () => {
    const error = freshToast();

    act(() => error.show('first refusal', 'Reference: ERR-1-FIRST'));
    await screen.findByText('Reference: ERR-1-FIRST');
    act(() => error.show('offline'));

    expect(await screen.findByText('offline')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Reference: ERR-1-FIRST')).not.toBeInTheDocument(),
    );
  });
});
