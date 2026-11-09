/**
 * Google's button loads after the page; until then its place is held at the
 * button's height, so the form does not jump when it arrives.
 */
import { render, screen } from '@testing-library/react';

import { GOOGLE_BUTTON_SLOT_CLASS } from '../google-sign-in-config';
import { LazyGoogleSignInButton } from '../lazy-google-sign-in-button';

jest.mock('../google-sign-in-button', () => ({
  GoogleSignInButton: ({ onCredential }: { onCredential: (idToken: string) => void }) => (
    <button type='button' onClick={() => onCredential('t')}>
      Continue with Google
    </button>
  ),
}));

it('holds the button height, hidden from screen readers, then shows the button', async () => {
  const { container } = render(<LazyGoogleSignInButton onCredential={jest.fn()} />);

  const placeholder = container.firstElementChild;
  expect(placeholder).toHaveAttribute('aria-hidden', 'true');
  expect(placeholder).toHaveClass(...GOOGLE_BUTTON_SLOT_CLASS.split(' '));
  expect(screen.queryByRole('button')).toBeNull();

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
});
