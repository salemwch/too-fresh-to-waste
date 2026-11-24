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
 * validation pipe calls it per request). Null when `SUPABASE_URL` is unset,
 * not a URL, or not https: then no link is ours.
 */
export function publicStorageFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PublicStorage | null {
  const raw = env['SUPABASE_URL'];
  if (!raw) {
    return null;
  }
  let project: URL;
  try {
    project = new URL(raw);
  } catch {
    return null;
  }
  if (project.protocol !== 'https:') {
    return null;
  }
  const basePath = project.pathname.replace(/\/+$/, '');
  const bucket = publicStorageBucketName(env['SUPABASE_STORAGE_BUCKET']);
  return { origin: project.origin, prefix: `${basePath}/storage/v1/object/public/${bucket}/` };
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
