/**
 * Our own public Supabase storage, as the specs configure it.
 *
 * A prize image is accepted only when it is a public object of our project
 * and bucket (`isOwnPublicStorageUrl`), which reads `SUPABASE_URL` and
 * `SUPABASE_STORAGE_BUCKET` when a request is validated. `useOwnStorageEnv()`
 * sets both for one suite and puts the previous values back after it, so a
 * developer's own `.env` never decides what a spec accepts.
 */
export const TEST_SUPABASE_URL = 'https://tftwtest.supabase.co';
export const TEST_STORAGE_BUCKET = 'uploads';

/** A public object of our bucket, as `getPublicUrl` builds it. */
export function ownStorageUrl(path = 'prizes/scooter_1767945302733_b1cac63c.webp'): string {
  return `${TEST_SUPABASE_URL}/storage/v1/object/public/${TEST_STORAGE_BUCKET}/${path}`;
}

const KEYS = ['SUPABASE_URL', 'SUPABASE_STORAGE_BUCKET'] as const;

function restore(saved: Partial<Record<(typeof KEYS)[number], string>>): void {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

/** Sets our storage for the enclosing suite (`beforeAll` / `afterAll`). */
export function useOwnStorageEnv(): void {
  const saved: Partial<Record<(typeof KEYS)[number], string>> = {};
  beforeAll(() => {
    for (const key of KEYS) {
      const value = process.env[key];
      if (value !== undefined) {
        saved[key] = value;
      }
    }
    process.env['SUPABASE_URL'] = TEST_SUPABASE_URL;
    process.env['SUPABASE_STORAGE_BUCKET'] = TEST_STORAGE_BUCKET;
  });
  afterAll(() => restore(saved));
}
