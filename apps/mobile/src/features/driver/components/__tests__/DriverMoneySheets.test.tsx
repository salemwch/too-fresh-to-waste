/**
 * The sheet that sends money-bearing input to the backend.
 *
 * ReportProblemSheet decides `deliveryFailure`. Each case is a real way a
 * driver can fill it in, asserted on what reaches `onSubmit` - the value that
 * becomes a ledger row. (The cash sheet is gone: a driver always collects the
 * full amount, and the customer's code alone marks the order delivered.)
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

/** English copy, so a missing key fails here instead of rendering its path. */
const d = en.driver;

import { ReportProblemSheet } from '../ReportProblemSheet';

describe('ReportProblemSheet', () => {
  const renderSheet = () => {
    const onSubmit = jest.fn();
    render(
      <ThemeProvider>
        <ReportProblemSheet visible isSubmitting={false} onClose={jest.fn()} onSubmit={onSubmit} />
      </ThemeProvider>,
    );
    return { onSubmit };
  };
  const send = () => screen.getByText(d.sendReport);

  it('sends nothing until a reason is chosen', () => {
    const { onSubmit } = renderSheet();

    fireEvent.press(send());

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('defaults a customer-fault failure to "not decided yet" - no loss booked', () => {
    const { onSubmit } = renderSheet();

    fireEvent.press(screen.getByText(d.reasonCUSTOMER_REFUSED));
    fireEvent.press(send());

    expect(onSubmit).toHaveBeenCalledWith({
      reason: 'CUSTOMER_REFUSED',
      recovery: 'RECOVERABLE_PENDING',
    });
  });

  it('records the chosen outcome and trimmed notes', () => {
    const { onSubmit } = renderSheet();

    fireEvent.press(screen.getByText(d.reasonDRIVER_FAULT));
    fireEvent.press(screen.getByText(d.recoveryUNRECOVERABLE));
    // The Input atom labels its wrapper and its field; type into the field.
    const notesField = screen
      .getAllByLabelText(d.problemNotesLabel)
      .find(el => typeof el.props['onChangeText'] === 'function');
    if (!notesField) throw new Error('notes field not found');
    fireEvent.changeText(notesField, '  flat tyre  ');
    fireEvent.press(send());

    expect(onSubmit).toHaveBeenCalledWith({
      reason: 'DRIVER_FAULT',
      recovery: 'UNRECOVERABLE',
      notes: 'flat tyre',
    });
  });

  it('offers a merchant-fault failure only the outcome the backend accepts', () => {
    const { onSubmit } = renderSheet();

    fireEvent.press(screen.getByText(d.reasonCUSTOMER_REFUSED));
    fireEvent.press(screen.getByText(d.recoveryUNRECOVERABLE));
    fireEvent.press(screen.getByText(d.reasonMERCHANT_FAULT));

    expect(screen.queryByText(d.recoveryUNRECOVERABLE)).toBeNull();
    fireEvent.press(send());
    expect(onSubmit).toHaveBeenCalledWith({
      reason: 'MERCHANT_FAULT',
      recovery: 'RETURNED_TO_MERCHANT',
    });
  });
});
