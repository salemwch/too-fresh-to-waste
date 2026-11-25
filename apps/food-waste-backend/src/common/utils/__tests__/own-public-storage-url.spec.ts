/**
 * Which links count as a public object of our own Supabase storage: the exact
 * project host of `SUPABASE_URL` and our bucket, never any `*.supabase.co`.
 * The prize image check (`assertPrizeImageLinks`) and the upload's bucket both
 * read this module, so what the upload returns is what the check accepts.
 */
import { createClient } from '@supabase/supabase-js';

import {
  DEFAULT_PUBLIC_STORAGE_BUCKET,
  isOwnPublicStorageUrl,
  ownPublicObjectPath,
  publicStorageBucketName,
  publicStorageFromEnv,
  publicStorageUrlPrefix,
} from '../own-public-storage-url';

const STORAGE = {
  origin: 'https://tftwtest.supabase.co',
  prefix: '/storage/v1/object/public/uploads/',
};
const OWN =
  'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone_1_ab12.webp';

describe('isOwnPublicStorageUrl', () => {
  it('accepts a public object of our project and bucket', () => {
    expect(isOwnPublicStorageUrl(OWN, STORAGE)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a Cloudinary link', 'https://res.cloudinary.com/tftw/image/upload/v1/prizes/phone.jpg'],
    ['a Google Storage link', 'https://storage.googleapis.com/bucket/prizes/phone.jpg'],
    [
      'another Supabase project',
      'https://otherproject.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'a look-alike host',
      'https://tftwtest.supabase.co.evil.example/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'a subdomain of our host',
      'https://cdn.tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'plain http',
      'http://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'another port',
      'https://tftwtest.supabase.co:8443/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'a user name in the link',
      'https://user@tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'a password in the link',
      'https://:pw@tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'credentials in the link',
      'https://user:pw@tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/phone.webp',
    ],
    [
      'another bucket',
      'https://tftwtest.supabase.co/storage/v1/object/public/private-uploads/prizes/phone.webp',
    ],
    [
      'a bucket whose name starts like ours',
      'https://tftwtest.supabase.co/storage/v1/object/public/uploads-old/prizes/phone.webp',
    ],
    [
      'a path that climbs out of the bucket',
      'https://tftwtest.supabase.co/storage/v1/object/public/uploads/../private-uploads/a.webp',
    ],
    [
      'an encoded climb out of the bucket',
      'https://tftwtest.supabase.co/storage/v1/object/public/uploads/%2e%2e/private-uploads/a.webp',
    ],
    [
      'the bucket itself, no object',
      'https://tftwtest.supabase.co/storage/v1/object/public/uploads/',
    ],
    [
      'a signed (private) object link',
      'https://tftwtest.supabase.co/storage/v1/object/sign/uploads/prizes/phone.webp?token=x',
    ],
    [
      'a render (transform) link',
      'https://tftwtest.supabase.co/storage/v1/render/image/public/uploads/prizes/phone.webp',
    ],
    ['a query string', `${OWN}?download=1`],
    ['a fragment', `${OWN}#x`],
    ['a backslash path', OWN.replace('/prizes/', '\\prizes\\')],
    ['surrounding spaces', ` ${OWN} `],
    ['a host in capitals', OWN.replace('tftwtest', 'TFTWTEST')],
    ['a relative path', '/storage/v1/object/public/uploads/prizes/phone.webp'],
    ['not a link', 'phone.webp'],
    ['an empty string', ''],
    ['a number', 42],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s', (_label, value) => {
    expect(isOwnPublicStorageUrl(value, STORAGE)).toBe(false);
  });

  it('refuses everything when our storage is not configured', () => {
    expect(isOwnPublicStorageUrl(OWN, null)).toBe(false);
  });
});

describe('publicStorageFromEnv', () => {
  it('reads the project origin and the bucket', () => {
    expect(
      publicStorageFromEnv({
        SUPABASE_URL: 'https://tftwtest.supabase.co',
        SUPABASE_STORAGE_BUCKET: 'media',
      }),
    ).toEqual({
      origin: 'https://tftwtest.supabase.co',
      prefix: '/storage/v1/object/public/media/',
    });
  });

  it('uses the default bucket when none is set, or it is blank', () => {
    const expected = {
      origin: 'https://tftwtest.supabase.co',
      prefix: `/storage/v1/object/public/${DEFAULT_PUBLIC_STORAGE_BUCKET}/`,
    };
    expect(publicStorageFromEnv({ SUPABASE_URL: 'https://tftwtest.supabase.co' })).toEqual(
      expected,
    );
    expect(
      publicStorageFromEnv({
        SUPABASE_URL: 'https://tftwtest.supabase.co/',
        SUPABASE_STORAGE_BUCKET: '',
      }),
    ).toEqual(expected);
  });

  /**
   * The prefix is the one supabase-js itself builds: what `getPublicUrl`
   * answers for an upload (the URL the prize route hands back) must be ours,
   * whatever form `SUPABASE_URL` is written in.
   */
  it.each([
    'https://tftwtest.supabase.co',
    'https://tftwtest.supabase.co/',
    'https://tftwtest.supabase.co//',
    ' https://tftwtest.supabase.co ',
    'https://proxy.example.tn/supabase',
    'https://proxy.example.tn/supabase/',
    'https://proxy.example.tn/supabase//',
    'https://proxy.example.tn/a/b',
  ])('matches the public URL supabase-js builds for SUPABASE_URL %p', url => {
    const storage = publicStorageFromEnv({ SUPABASE_URL: url, SUPABASE_STORAGE_BUCKET: 'media' });
    const client = createClient(url, 'test-key', {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { publicUrl } = client.storage
      .from('media')
      .getPublicUrl('prizes/phone_1_ab12.webp').data;

    expect(publicStorageUrlPrefix(storage)).toBe(
      publicUrl.slice(0, -'prizes/phone_1_ab12.webp'.length),
    );
    expect(isOwnPublicStorageUrl(publicUrl, storage)).toBe(true);
    expect(ownPublicObjectPath(publicUrl, storage)).toBe('prizes/phone_1_ab12.webp');
  });

  it('has no prefix and no object path when our storage is not configured', () => {
    expect(publicStorageUrlPrefix(null)).toBeNull();
    expect(ownPublicObjectPath(OWN, null)).toBeNull();
    expect(ownPublicObjectPath('https://evil.example/a.webp', STORAGE)).toBeNull();
  });

  it.each<[string, string | undefined]>([
    ['unset', undefined],
    ['blank', ''],
    ['not a URL', 'tftwtest.supabase.co'],
    ['plain http', 'http://127.0.0.1:54321'],
  ])('is null when SUPABASE_URL is %s', (_label, url) => {
    expect(publicStorageFromEnv(url === undefined ? {} : { SUPABASE_URL: url })).toBeNull();
  });

  it('reads process.env by default', () => {
    const saved = {
      url: process.env['SUPABASE_URL'],
      bucket: process.env['SUPABASE_STORAGE_BUCKET'],
    };
    process.env['SUPABASE_URL'] = 'https://fromenv.supabase.co';
    delete process.env['SUPABASE_STORAGE_BUCKET'];
    try {
      expect(publicStorageFromEnv()?.origin).toBe('https://fromenv.supabase.co');
      expect(
        isOwnPublicStorageUrl(
          'https://fromenv.supabase.co/storage/v1/object/public/uploads/a.webp',
        ),
      ).toBe(true);
    } finally {
      if (saved.url === undefined) {
        delete process.env['SUPABASE_URL'];
      } else {
        process.env['SUPABASE_URL'] = saved.url;
      }
      if (saved.bucket !== undefined) {
        process.env['SUPABASE_STORAGE_BUCKET'] = saved.bucket;
      }
    }
  });
});

describe('publicStorageBucketName', () => {
  it.each<[string | undefined, string]>([
    [undefined, 'uploads'],
    ['', 'uploads'],
    ['media', 'media'],
  ])('%p -> %p', (value, expected) => {
    expect(publicStorageBucketName(value)).toBe(expected);
  });
});
