/**
 * The prize picture rule of a season write (`assertPrizeImageLinks`): a new
 * or changed link must be a public object of our own project and bucket; one
 * the season already holds is accepted as resent. Also which links an edit
 * drops and which of them are ours to delete. Every HTTP path is proven in
 * `voting/__tests__/prize-image-upload.integration.spec.ts`.
 */
import { BadRequestException } from '@nestjs/common';

import { ownStorageUrl, TEST_SUPABASE_URL } from '../../../../test/helpers/own-storage';
import { publicStorageFromEnv } from '../../../common/utils/own-public-storage-url';
import {
  assertPrizeImageLinks,
  droppedPrizeImages,
  prizeImageLinks,
  prizeImageObjectPath,
} from '../prize-image-links.util';

const STORAGE = publicStorageFromEnv({ SUPABASE_URL: TEST_SUPABASE_URL });
const OWN = ownStorageUrl('prizes/phone_1_ab.webp');
const LEGACY = 'https://res.cloudinary.com/tftw/image/upload/v1/prizes/phone.jpg';

/** The field errors `assertPrizeImageLinks` refuses with, or [] when it accepts. */
function refusals(...args: Parameters<typeof assertPrizeImageLinks>): unknown[] {
  try {
    assertPrizeImageLinks(...args);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const body = (error as BadRequestException).getResponse() as Record<string, unknown>;
    expect(body['code']).toBe('VALIDATION_FAILED');
    return body['errors'] as unknown[];
  }
}

describe('assertPrizeImageLinks', () => {
  it('accepts our own links and prizes without a picture', () => {
    expect(
      refusals([{ imageUrl: OWN }, { imageUrl: '' }, { imageUrl: null }, {}], [], STORAGE),
    ).toEqual([]);
  });

  it.each([
    ['a Cloudinary link', LEGACY],
    ['a Google Storage link', 'https://storage.googleapis.com/my-bucket/photo.jpg'],
    [
      'another Supabase project',
      'https://otherproject.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    ['a look-alike host', OWN.replace('.supabase.co/', '.supabase.co.evil.example/')],
    ['plain http', OWN.replace('https://', 'http://')],
    ['a path outside the bucket', OWN.replace('/public/uploads/', '/public/private-uploads/')],
    ['the unregistered misspelt domain', 'https://cdn.toofreshtoowaste.com/prizes/phone.jpg'],
  ])('refuses %s new to the season, naming the prize', (_label, link) => {
    expect(refusals([{ imageUrl: OWN }, { imageUrl: link }], [], STORAGE)).toEqual([
      { field: 'prizes.1.imageUrl', code: 'VALIDATION_FORMAT' },
    ]);
  });

  it('accepts a legacy link the season already holds, on any prize', () => {
    expect(
      refusals([{ imageUrl: OWN }, { imageUrl: LEGACY }], [{ imageUrl: LEGACY }], STORAGE),
    ).toEqual([]);
  });

  it('refuses a changed legacy link, and names each refused prize', () => {
    expect(
      refusals(
        [{ imageUrl: `${LEGACY}?v=2` }, { imageUrl: LEGACY }, { imageUrl: 'https://x.example/a' }],
        [{ imageUrl: LEGACY }],
        STORAGE,
      ),
    ).toEqual([
      { field: 'prizes.0.imageUrl', code: 'VALIDATION_FORMAT' },
      { field: 'prizes.2.imageUrl', code: 'VALIDATION_FORMAT' },
    ]);
  });

  it('refuses every new link while our storage is not configured', () => {
    expect(refusals([{ imageUrl: OWN }], [], null)).toEqual([
      { field: 'prizes.0.imageUrl', code: 'VALIDATION_FORMAT' },
    ]);
  });
});

describe('droppedPrizeImages', () => {
  it('lists each link the edit no longer holds, once', () => {
    const other = ownStorageUrl('prizes/tv_2_cd.webp');
    expect(
      droppedPrizeImages(
        [{ imageUrl: OWN }, { imageUrl: OWN }, { imageUrl: other }, { imageUrl: LEGACY }],
        [{ imageUrl: other }, { imageUrl: '' }],
      ),
    ).toEqual([OWN, LEGACY]);
  });

  it('drops nothing when the pictures only moved between prizes, or there were none', () => {
    expect(droppedPrizeImages([{ imageUrl: OWN }, {}], [{}, { imageUrl: OWN }])).toEqual([]);
    expect(droppedPrizeImages(undefined, [{ imageUrl: OWN }])).toEqual([]);
    expect(prizeImageLinks(null)).toEqual([]);
  });
});

describe('prizeImageObjectPath', () => {
  it('is the object path of our picture under prizes/', () => {
    expect(prizeImageObjectPath(OWN, STORAGE)).toBe('prizes/phone_1_ab.webp');
  });

  it.each([
    ['a legacy link', LEGACY],
    ['our object outside prizes/', ownStorageUrl('establishments/shop.webp')],
    ['an object whose folder only starts like prizes', ownStorageUrl('prizes-old/a.webp')],
  ])('is null for %s: never ours to delete', (_label, link) => {
    expect(prizeImageObjectPath(link, STORAGE)).toBeNull();
  });
});
