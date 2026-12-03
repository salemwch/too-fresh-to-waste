import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import { establishmentService } from '@/services/establishment.service';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

import MerchantEstablishmentPage from '../page';

/**
 * Saving the profile (`PATCH /establishments/:id`). The API refuses any field
 * its `UpdateEstablishmentDto` does not list, so the page sends the form's
 * fields only, each in the shape the API validates: the type as one of the
 * shared enum's values and the opening hours as the whole week.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: { getMyEstablishment: jest.fn(), updateEstablishment: jest.fn() },
}));

const getMine = jest.mocked(establishmentService.getMyEstablishment);
const update = jest.mocked(establishmentService.updateEstablishment);
const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } }) as never;

const DAY = { open: '08:00', close: '19:00', closed: false };
const WEEK = {
  monday: DAY,
  tuesday: DAY,
  wednesday: DAY,
  thursday: DAY,
  friday: DAY,
  saturday: DAY,
  sunday: { open: '09:00', close: '18:00', closed: true },
};

const SHOP: MyEstablishment = myEstablishment({
  _id: '507f1f77bcf86cd799439011',
  name: 'Boulangerie du Lac',
  description: 'Pain et viennoiseries du jour.',
  type: 'bakery',
  phoneNumber: '+21620123456',
  email: 'lac@example.tn',
  cuisineTypes: ['pastry'],
  acceptsReservations: true,
  businessHours: WEEK,
});

beforeEach(() => {
  jest.clearAllMocks();
  getMine.mockResolvedValue(envelope([SHOP]));
  update.mockResolvedValue(envelope(SHOP));
});

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <MerchantEstablishmentPage />
    </NextIntlClientProvider>,
  );

// The header and the form each carry a Save button; both run the same save.
const clickSave = () => {
  const [save] = screen.getAllByRole('button', {
    name: en.dashboard.merchantEstablishment.saveChanges,
  });
  if (!save) throw new Error('no Save button');
  fireEvent.click(save);
};

describe('saving the establishment profile', () => {
  it('sends the form fields only, the type as the enum value and the whole week', async () => {
    renderPage();
    await screen.findByDisplayValue(SHOP.name);

    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(SHOP._id, {
      name: 'Boulangerie du Lac',
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      phoneNumber: '+21620123456',
      email: 'lac@example.tn',
      website: undefined,
      cuisineTypes: ['pastry'],
      acceptsReservations: true,
      businessHours: WEEK,
    });
  });

  it('a type the API does not accept is left out rather than refused', async () => {
    // The cast stands for a stored value older than the shared enum: the
    // generated type cannot hold it, and the API would refuse the whole save.
    getMine.mockResolvedValue(envelope([{ ...SHOP, type: 'pizzeria' as MyEstablishment['type'] }]));
    renderPage();
    await screen.findByDisplayValue(SHOP.name);

    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toHaveProperty('type', undefined);
  });
});
