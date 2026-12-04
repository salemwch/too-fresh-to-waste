import { screen } from '@testing-library/react';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { establishmentService } from '@/services/establishment.service';
import { apiResponse } from '@/test-support/api-response';
import { renderEstablishmentPage } from '@/test-support/establishment-page';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';

/**
 * Preview opens the shop's public page (`/m/{publicSlug}`) in a new tab, in the
 * merchant's language. The server sends `publicSlug` only while that page
 * shows, so a shop with no public page has no Preview: it was a button that
 * did nothing.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: { getMyEstablishment: jest.fn() },
}));

const getMine = jest.mocked(establishmentService.getMyEstablishment);
const MESSAGES = { en, fr, ar } as const;

const renderPage = (locale: keyof typeof MESSAGES) => renderEstablishmentPage({ locale });

describe.each(['en', 'fr', 'ar'] as const)('the shop page Preview in %s', locale => {
  const preview = MESSAGES[locale].dashboard.merchantEstablishment.preview;

  it('opens the public page in a new tab, in the page language', async () => {
    getMine.mockResolvedValue(
      apiResponse([
        myEstablishment({ name: 'Boulangerie du Lac', publicSlug: 'boulangerie-du-lac' }),
      ]),
    );
    renderPage(locale);

    const link = await screen.findByRole('link', { name: preview });
    expect(link).toHaveAttribute('href', `/${locale}/m/boulangerie-du-lac`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('is not offered when the shop has no public page', async () => {
    getMine.mockResolvedValue(apiResponse([myEstablishment({ name: 'Boulangerie du Lac' })]));
    renderPage(locale);

    await screen.findByDisplayValue('Boulangerie du Lac');
    expect(screen.queryByRole('link', { name: preview })).toBeNull();
    expect(screen.queryByRole('button', { name: preview })).toBeNull();
  });
});
