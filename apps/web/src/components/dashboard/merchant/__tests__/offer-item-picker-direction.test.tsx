import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';

import { OfferItemPicker } from '../offer-item-picker';

/**
 * The "other item" name is typed by the merchant, often in French inside the
 * Arabic window. It takes the direction of what is typed (DESIGN.md §13.19,
 * "Typed text"), and an empty box keeps the window's own direction, so its
 * caret and placeholder stay on the Arabic side.
 */
describe('OfferItemPicker - the other item name follows what is typed', () => {
  const renderAr = () =>
    render(
      <NextIntlClientProvider locale='ar' messages={ar}>
        <div dir='rtl'>
          <OfferItemPicker value={[]} onChange={() => undefined} />
        </div>
      </NextIntlClientProvider>,
    );

  it('an empty box has no direction of its own', () => {
    renderAr();
    const box = screen.getByRole('textbox');

    expect(box).not.toHaveAttribute('dir');
  });

  it('a typed name takes its own direction, and loses it again when emptied', () => {
    renderAr();
    const box = screen.getByRole('textbox');

    fireEvent.change(box, { target: { value: 'Croissant au beurre' } });
    expect(box).toHaveAttribute('dir', 'auto');

    fireEvent.change(box, { target: { value: '' } });
    expect(box).not.toHaveAttribute('dir');
  });
});
