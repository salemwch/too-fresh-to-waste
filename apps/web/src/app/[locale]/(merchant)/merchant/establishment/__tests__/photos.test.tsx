import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ESTABLISHMENT_IMAGES_MAX } from '@foodwaste/shared';
import { createTranslator, type IntlError } from 'next-intl';

import { dashboardKeys } from '@/hooks/use-merchant-dashboard';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { establishmentService } from '@/services/establishment.service';
import { renderEstablishmentPage } from '@/test-support/establishment-page';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

/**
 * The shop's photos on its profile page. The limit is the API's own
 * (`ESTABLISHMENT_IMAGES_MAX`, shared), not a copy the page keeps; each photo
 * has its own remove button (`DELETE /establishments/:id/images?url=`), whose
 * answer is the shop, written where the dashboard reads it. A refusal says
 * the server's own words for its code, the 409 of a full shop included.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: {
    getMyEstablishment: jest.fn(),
    updateEstablishment: jest.fn(),
    uploadImages: jest.fn(),
    removeImage: jest.fn(),
  },
}));

const service = jest.mocked(establishmentService);
const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } }) as never;
const refusal = (status: number, code: string, message: string) =>
  Object.assign(new Error(message), {
    isAxiosError: true,
    response: { status, data: { status, code, message, errorId: 'ERR-42' } },
  });

const PHOTO = (n: number) =>
  `https://abc.supabase.co/storage/v1/object/public/uploads/shop/${n}.jpg`;
const photos = (count: number) => Array.from({ length: count }, (_, n) => PHOTO(n + 1));

const SHOP: MyEstablishment = myEstablishment({
  _id: '507f1f77bcf86cd799439011',
  name: 'Boulangerie du Lac',
  description: 'Pain et viennoiseries du jour.',
  phoneNumber: '+21620123456',
  images: photos(2),
});

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  jest.clearAllMocks();
  intlErrors = [];
  service.getMyEstablishment.mockResolvedValue(envelope([SHOP]));
});
afterEach(() => {
  expect(intlErrors.map(error => error.message)).toEqual([]);
});

function renderPage(locale: Locale = 'en') {
  // The dashboard already holds the shop list, as after any dashboard visit.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(dashboardKeys.myEstablishments(), [SHOP]);
  const view = renderEstablishmentPage({
    locale,
    client,
    onError: error => intlErrors.push(error),
  });
  const t = createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.merchantEstablishment',
  });
  return { ...view, t };
}

const pick = (files: File[]) => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
  if (!input) throw new Error('no photo input');
  fireEvent.change(input, { target: { files } });
};
const jpeg = (name: string) => new File(['x'], name, { type: 'image/jpeg' });

describe.each(Object.keys(MESSAGES) as Locale[])('the shop photos in %s', locale => {
  it('count against the API limit and say it in the language', async () => {
    const { t } = renderPage(locale);

    expect(await screen.findByText(`(2/${ESTABLISHMENT_IMAGES_MAX})`)).toBeInTheDocument();
    expect(
      screen.getByText(t('photosHint', { max: ESTABLISHMENT_IMAGES_MAX })),
    ).toBeInTheDocument();
  });

  it('each photo has a remove button named in the language', async () => {
    const { t } = renderPage(locale);

    const buttons = await screen.findAllByRole('button', { name: t('photoRemove') });
    expect(buttons).toHaveLength(2);
  });
});

describe('removing a photo', () => {
  it('sends its URL, shows the shop the API answers and writes it for the dashboard', async () => {
    const rest = { ...SHOP, images: [PHOTO(2)] };
    service.removeImage.mockResolvedValue(envelope(rest));
    const { t, client } = renderPage();

    const [first] = await screen.findAllByRole('button', { name: t('photoRemove') });
    fireEvent.click(first as HTMLElement);

    await waitFor(() => expect(service.removeImage).toHaveBeenCalledWith(SHOP._id, PHOTO(1)));
    expect(await screen.findByText(`(1/${ESTABLISHMENT_IMAGES_MAX})`)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: t('photoRemove') })).toHaveLength(1);
    expect(client.getQueryData<MyEstablishment[]>(dashboardKeys.myEstablishments())).toEqual([
      rest,
    ]);
  });

  it('a refusal keeps every photo and says the server words with its reference', async () => {
    service.removeImage.mockRejectedValue(
      refusal(404, 'NOT_FOUND', 'Cette photo est introuvable.'),
    );
    const { t } = renderPage();

    const [first] = await screen.findAllByRole('button', { name: t('photoRemove') });
    fireEvent.click(first as HTMLElement);

    expect(await screen.findByText('Cette photo est introuvable.')).toBeInTheDocument();
    expect(screen.getByText(/ERR-42/u)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: t('photoRemove') })).toHaveLength(2);
    expect(screen.getByText(`(2/${ESTABLISHMENT_IMAGES_MAX})`)).toBeInTheDocument();
  });

  it('a second tap while one removal runs sends nothing more', async () => {
    service.removeImage.mockReturnValue(new Promise(() => undefined) as never);
    const { t } = renderPage();

    const [first, second] = await screen.findAllByRole('button', { name: t('photoRemove') });
    fireEvent.click(first as HTMLElement);
    fireEvent.click(first as HTMLElement);
    fireEvent.click(second as HTMLElement);

    expect(service.removeImage).toHaveBeenCalledTimes(1);
  });
});

describe('adding photos', () => {
  it('past the API limit says so with the limit and sends nothing', async () => {
    service.getMyEstablishment.mockResolvedValue(
      envelope([{ ...SHOP, images: photos(ESTABLISHMENT_IMAGES_MAX - 1) }]),
    );
    const { t } = renderPage();
    await screen.findByText(`(${ESTABLISHMENT_IMAGES_MAX - 1}/${ESTABLISHMENT_IMAGES_MAX})`);

    pick([jpeg('a.jpg'), jpeg('b.jpg')]);

    expect(
      await screen.findByText(t('photosLimitError', { max: ESTABLISHMENT_IMAGES_MAX })),
    ).toBeInTheDocument();
    expect(service.uploadImages).not.toHaveBeenCalled();
  });

  it('a full shop cannot open the picker', async () => {
    service.getMyEstablishment.mockResolvedValue(
      envelope([{ ...SHOP, images: photos(ESTABLISHMENT_IMAGES_MAX) }]),
    );
    const { t } = renderPage();

    expect(await screen.findByRole('button', { name: t('uploadPhotos') })).toBeDisabled();
  });

  it("the API's 409 for a full shop shows that code's copy", async () => {
    service.uploadImages.mockRejectedValue(
      refusal(409, 'ESTABLISHMENT_PHOTOS_LIMIT_REACHED', 'Ce commerce a déjà 8 photos.'),
    );
    renderPage();
    await screen.findByText(`(2/${ESTABLISHMENT_IMAGES_MAX})`);

    pick([jpeg('a.jpg')]);

    const alert = await screen.findByText('Ce commerce a déjà 8 photos.');
    expect(
      within(alert.closest('div') as HTMLElement).queryByText(
        en.dashboard.merchantEstablishment.photosError,
      ),
    ).toBeNull();
    expect(
      screen.getAllByRole('button', { name: en.dashboard.merchantEstablishment.photoRemove }),
    ).toHaveLength(2);
  });
});
