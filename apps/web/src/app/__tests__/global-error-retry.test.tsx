/**
 * global-error's retry button calls the `reset` Next.js hands it. Rendered and
 * clicked, not read off static markup: a button with the right label and a
 * lost or swapped handler would still pass the markup test next door.
 *
 * The page renders its own `<html>` and `<body>`, so it is rendered into the
 * document itself.
 */
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({ usePathname: () => '/fr/login' }));
const mockCapture = jest.fn();
jest.mock('@sentry/nextjs', () => ({
  captureException: (...args: unknown[]) => mockCapture(...args),
}));

import GlobalError from '../global-error';

it('the retry button calls reset, once per click, and the error is reported', () => {
  const reset = jest.fn();
  const error = new Error('boom');
  render(<GlobalError error={error} reset={reset} />, { container: document });

  expect(reset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
  expect(reset).toHaveBeenCalledTimes(1);
  expect(mockCapture).toHaveBeenCalledWith(error);
});
