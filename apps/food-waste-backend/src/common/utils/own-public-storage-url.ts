/**
 * Our own public Supabase storage: the project of `SUPABASE_URL` and the
 * bucket of `SUPABASE_STORAGE_BUCKET`.
 *
 * A link an admin stores and every app then loads (a prize image) must be a
 * public object of exactly that project and bucket. Any `*.supabase.co` would
 * not do: anyone can open a Supabase project and serve what they like from it,
 * which is what the old allow-list of image hosts existed to
 * refuse. `SupabaseStorageService` takes its bucket from the same
 * `publicStorageBucketName`, so the URL an upload answers is the URL this
 * check accepts.
 *
 * Public URL shape (storage-js `getPublicUrl`, under the client's
 * `${SUPABASE_URL}/storage/v1`):
 *   https://<project>.supabase.co/storage/v1/object/public/<bucket>/<path>
 */

export const DEFAULT_PUBLIC_STORAGE_BUCKET = 'uploads';

/** Where our public objects live: an exact origin and a path prefix ending in `/`. */
export interface PublicStorage {
  origin: string;
  prefix: string;
}

/** The public bucket's name: `SUPABASE_STORAGE_BUCKET`, or the default when unset or blank. */
export function publicStorageBucketName(value: string | undefined): string {
  return value || DEFAULT_PUBLIC_STORAGE_BUCKET;
}

/**
 * Our public storage as the environment names it, read when called (the
 * season checks call it per request). Null when `SUPABASE_URL` is unset,
 * not a URL, or not https: then no link is ours.
 *
 * Built exactly as supabase-js builds a public URL: the client trims
 * `SUPABASE_URL`, adds one trailing slash when there is none
 * (`validateSupabaseUrl`), resolves `storage/v1` against it, and
 * `getPublicUrl` appends `/object/public/<bucket>/<path>` and runs `encodeURI`
 * over the whole. So a URL with a path (`https://host/proxy`) keeps it, and
 * extra trailing slashes stay in the URL as they do in the client's.
 */
export function publicStorageFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PublicStorage | null {
  const raw = env['SUPABASE_URL']?.trim();
  if (!raw) {
    return null;
  }
  let storage: URL;
  try {
    storage = new URL('storage/v1', new URL(raw.endsWith('/') ? raw : `${raw}/`));
  } catch {
    return null;
  }
  if (storage.protocol !== 'https:') {
    return null;
  }
  const bucket = publicStorageBucketName(env['SUPABASE_STORAGE_BUCKET']);
  return {
    origin: storage.origin,
    prefix: encodeURI(`${storage.pathname}/object/public/${bucket}/`),
  };
}

/** The start every public URL of our storage has (origin and path), or null when none is ours. */
export function publicStorageUrlPrefix(
  storage: PublicStorage | null = publicStorageFromEnv(),
): string | null {
  return storage === null ? null : `${storage.origin}${storage.prefix}`;
}

/**
 * The object path inside our public bucket of a link that is ours
 * (`isOwnPublicStorageUrl`), as the storage API names it; null for any other
 * link. `prizes/phone_1_ab.webp` for `.../object/public/uploads/prizes/phone_1_ab.webp`.
 */
export function ownPublicObjectPath(
  value: unknown,
  storage: PublicStorage | null = publicStorageFromEnv(),
): string | null {
  if (storage === null || !isOwnPublicStorageUrl(value, storage)) {
    return null;
  }
  const encoded = new URL(value).pathname.slice(storage.prefix.length);
  try {
    return decodeURI(encoded);
  } catch {
    return null;
  }
}

/**
 * Whether `value` is a public object of our storage.
 *
 * The link must be written in its canonical form (`new URL(value).href`), so a
 * `..` segment, an encoded one, a backslash, a host in capitals or stray
 * spaces cannot make a link read as ours while pointing elsewhere: the parser
 * would rewrite it, and a rewritten link is refused. No credentials, query or
 * fragment; an object path after the bucket.
 */
export function isOwnPublicStorageUrl(
  value: unknown,
  storage: PublicStorage | null = publicStorageFromEnv(),
): value is string {
  if (storage === null || typeof value !== 'string') {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.href === value &&
    // The origin carries the scheme, and ours is always https.
    url.origin === storage.origin &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname.startsWith(storage.prefix) &&
    url.pathname.length > storage.prefix.length
  );
}
