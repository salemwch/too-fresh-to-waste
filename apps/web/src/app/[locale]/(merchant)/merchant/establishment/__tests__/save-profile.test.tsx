import { fireEvent, screen, waitFor } from '@testing-library/react';

import en from '@/messages/en.json';
import { establishmentService } from '@/services/establishment.service';
import { renderEstablishmentPage } from '@/test-support/establishment-page';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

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

const renderPage = () => renderEstablishmentPage();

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
      // No website on the form: null, which the API reads as none.
      website: null,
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

describe('clearing a field of the profile', () => {
  it('a cleared website is sent as null, so the API removes it', async () => {
    getMine.mockResolvedValue(envelope([{ ...SHOP, website: 'https://lac.tn' }]));
    renderPage();
    const website = await screen.findByDisplayValue('https://lac.tn');

    fireEvent.change(website, { target: { value: '   ' } });
    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toHaveProperty('website', null);
  });

  it('a cleared email is sent as null, so the API removes it', async () => {
    renderPage();
    const email = await screen.findByDisplayValue(SHOP.email ?? '');

    fireEvent.change(email, { target: { value: '  ' } });
    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toHaveProperty('email', null);
  });

  it('an email left as it was is sent as it is', async () => {
    renderPage();
    await screen.findByDisplayValue(SHOP.name);

    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toHaveProperty('email', 'lac@example.tn');
  });

  it('a website typed with spaces around it is sent trimmed', async () => {
    renderPage();
    await screen.findByDisplayValue(SHOP.name);

    fireEvent.change(screen.getByLabelText(en.dashboard.merchantEstablishment.website), {
      target: { value: '  https://lac.tn ' },
    });
    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toHaveProperty('website', 'https://lac.tn');
  });

  // The API keeps a shop's description and phone and refuses an empty one: an
  // emptied field stops the save on the field's own message, as the name does.
  it.each([
    ['description', SHOP.description ?? '', ''],
    ['description', SHOP.description ?? '', '   '],
    ['phone', SHOP.phoneNumber ?? '', ''],
    ['phone', SHOP.phoneNumber ?? '', '  '],
    ['name', SHOP.name, ' '],
  ])(
    'an emptied %s (%j to %j) stops the save before the request',
    async (_field, stored, typed) => {
      renderPage();
      const field = await screen.findByDisplayValue(stored);
      const invalid = jest.fn();
      field.addEventListener('invalid', invalid);

      fireEvent.change(field, { target: { value: typed } });
      clickSave();

      await waitFor(() => expect(invalid).toHaveBeenCalled());
      expect(field).toHaveValue('');
      expect(field).toBeRequired();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it('an emptied description stops a save started from the hours tab, on the profile tab', async () => {
    renderPage();
    const description = await screen.findByDisplayValue(SHOP.description ?? '');
    fireEvent.change(description, { target: { value: '' } });

    fireEvent.click(
      screen.getByRole('button', { name: en.dashboard.merchantEstablishment.tabHours }),
    );
    expect(
      screen.queryByLabelText(en.dashboard.merchantEstablishment.description_field),
    ).toBeNull();
    clickSave();

    const shown = await screen.findByLabelText(
      en.dashboard.merchantEstablishment.description_field,
    );
    await waitFor(() => expect(shown).toBeInvalid());
    expect(shown).toHaveValue('');
    expect(update).not.toHaveBeenCalled();
  });
});
