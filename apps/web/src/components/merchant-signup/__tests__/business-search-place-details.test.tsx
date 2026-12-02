import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { geolocationService } from '@/services/geolocation.service';

import { BusinessSearchAutocomplete } from '../business-search-autocomplete';

/**
 * Picking a business whose details fail to load (`GET /location/place/:id`):
 * the merchant is told why (the server's reason and reference, or the
 * field's own line when no answer came) and can pick again. It used to
 * reopen the list with no word, so the tap looked ignored.
 */

jest.mock('@/services/geolocation.service', () => ({
  geolocationService: {
    autocomplete: jest.fn(),
    getPlaceDetails: jest.fn(),
    checkPlaceAvailability: jest.fn(),
  },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const suggestion = {
  id: 's1',
  googlePlaceId: 'place-1',
  name: 'Boulangerie Lac',
  subtext: 'Les Berges du Lac, Tunis',
  types: ['bakery'],
};

let intlErrors: IntlError[] = [];
const onSelect = jest.fn();

// jsdom has crypto.getRandomValues but not randomUUID (the session token).
beforeAll(() => {
  if (typeof globalThis.crypto.randomUUID !== 'function') {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: () => '00000000-0000-4000-8000-000000000000',
      configurable: true,
    });
  }
});

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  jest
    .mocked(geolocationService.autocomplete)
    .mockResolvedValue({ data: { data: [suggestion] } } as never);
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

async function pickTheSuggestion(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <BusinessSearchAutocomplete onSelect={onSelect} onClear={jest.fn()} selectedBusiness={null} />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Boulangerie' } });
  fireEvent.click(await screen.findByRole('button', { name: /Boulangerie Lac/u }));
}

describe('a business whose details fail to load', () => {
  it("shows the server's reason and its reference, and selects nothing", async () => {
    jest.mocked(geolocationService.getPlaceDetails).mockRejectedValue({
      response: {
        data: { code: 'PLACES_UNAVAILABLE', message: 'Maps is not answering.', errorId: 'ERR-41' },
      },
    });

    await pickTheSuggestion('en');

    expect(await screen.findByText('Maps is not answering.')).toBeInTheDocument();
    expect(screen.getByText('Reference: ERR-41')).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'no answer: says it could not load it (%s)',
    async locale => {
      jest.mocked(geolocationService.getPlaceDetails).mockRejectedValue(new Error('Network Error'));

      await pickTheSuggestion(locale);

      expect(
        await screen.findByText(MESSAGES[locale].merchantSignup.placeDetailsFailed),
      ).toBeInTheDocument();
      // The list is offered again for another pick.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Boulangerie Lac/u })).toBeInTheDocument(),
      );
      expect(onSelect).not.toHaveBeenCalled();
    },
  );
});
