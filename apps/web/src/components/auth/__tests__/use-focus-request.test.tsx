/**
 * `useFocusRequest` focuses an element after the render that draws it, and
 * again on every request - a second failed submit with the same message id
 * must move focus back to the message (DESIGN.md §15.1), though the id did
 * not change.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

import { useFocusRequest } from '../use-focus-request';

function Form() {
  const focusRequest = useFocusRequest();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <input aria-label='Email' />
      <button
        type='button'
        onClick={() => {
          setFailed(true);
          focusRequest('form-error');
        }}
      >
        Submit
      </button>
      {failed && (
        <p id='form-error' tabIndex={-1}>
          It failed
        </p>
      )}
    </>
  );
}

it('focuses the message drawn in the same update, and again after a second failure', () => {
  render(<Form />);
  const email = screen.getByLabelText('Email');
  const submit = screen.getByRole('button', { name: 'Submit' });

  email.focus();
  fireEvent.click(submit);
  const message = screen.getByText('It failed');
  expect(message).toHaveFocus();

  // The user goes back to the field and tries again: the same id fails again.
  email.focus();
  expect(email).toHaveFocus();
  fireEvent.click(submit);
  expect(message).toHaveFocus();
});

it('does nothing for an id that is not on the page', () => {
  function Missing() {
    const focusRequest = useFocusRequest();
    return (
      <button type='button' onClick={() => focusRequest('nowhere')}>
        Go
      </button>
    );
  }
  render(<Missing />);
  const button = screen.getByRole('button', { name: 'Go' });
  button.focus();
  fireEvent.click(button);
  expect(button).toHaveFocus();
});
