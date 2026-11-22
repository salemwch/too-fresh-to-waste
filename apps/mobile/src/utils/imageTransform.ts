export interface ImageTransformOptions {
  width?: number;
  height?: number;
  quality?: number;
  format?: 'webp' | 'avif' | 'origin';
  resize?: 'cover' | 'contain' | 'fill';
}

const SUPABASE_PUBLIC_PATH = '/storage/v1/object/public/';
const SUPABASE_RENDER_PATH = '/storage/v1/render/image/public/';

/**
 * Supabase Image Transformations are a paid-plan feature, and the project is on
 * the Free plan (confirmed 2026-10-05). On Free every `/render/image/` request
 * fails, which cost twice: OfferCard made the failing request and then
 * re-downloaded the original, and Avatar fell back to initials with no retry,
 * so profile photos never showed.
 *
 * Nothing is lost by serving the stored file: the backend already resizes on
 * upload (offers 800x600, profile images 400x400) and Glide downsamples to the
 * view size before decoding.
 *
 * Flip to `true` only after Image Transformations is enabled on the project.
 */
export const SUPABASE_IMAGE_TRANSFORMS_ENABLED = false;

/**
 * Rewrites a Supabase public object URL to its on-the-fly transform URL.
 * Pure: it does not consult `SUPABASE_IMAGE_TRANSFORMS_ENABLED`.
 */
export function buildSupabaseRenderUrl(
  url: string | null | undefined,
  options: ImageTransformOptions,
): string | undefined {
  if (!url) return undefined;
  if (!url.includes(SUPABASE_PUBLIC_PATH)) return url;

  const transformed = url.replace(SUPABASE_PUBLIC_PATH, SUPABASE_RENDER_PATH);
  const params = new URLSearchParams();
  if (options.width) params.set('width', String(options.width));
  if (options.height) params.set('height', String(options.height));
  if (options.quality) params.set('quality', String(options.quality));
  if (options.format) params.set('format', options.format);
  if (options.resize) params.set('resize', options.resize);

  const qs = params.toString();
  return qs ? `${transformed}?${qs}` : transformed;
}

/**
 * The URL to load for an image. Returns the stored URL unchanged while
 * transforms are unavailable; see `SUPABASE_IMAGE_TRANSFORMS_ENABLED`.
 */
export function getOptimizedImageUrl(
  url: string | null | undefined,
  options: ImageTransformOptions,
): string | undefined {
  if (!url) return undefined;
  if (!SUPABASE_IMAGE_TRANSFORMS_ENABLED) return url;
  return buildSupabaseRenderUrl(url, options);
}

export const IMAGE_PRESETS = {
  thumbnail: { width: 150, height: 150, quality: 75, format: 'webp' as const },
  listCard: { width: 400, height: 300, quality: 80, format: 'webp' as const },
  avatar: { width: 100, height: 100, quality: 80, format: 'webp' as const },
  avatarLarge: { width: 200, height: 200, quality: 85, format: 'webp' as const },
  fullWidth: { width: 800, height: 600, quality: 85, format: 'webp' as const },
} as const;

/**
 * Widths are rounded up to this step: each distinct URL is a derived image
 * Cloudinary creates and stores, so phones of every density share a few.
 * Cloudinary's own responsive widths use the same idea (`w_auto:100`):
 * https://cloudinary.com/documentation/responsive_server_side_client_hints
 */
export const CLOUDINARY_WIDTH_STEP_PX = 100;
/** No image in the app is shown wider than this, on any screen. */
export const CLOUDINARY_MAX_WIDTH_PX = 2000;

/**
 * Cloudinary's own delivery host, public uploads of images only: the one URL
 * shape whose transformations anyone may change. Groups: the URL up to and
 * including `upload/`, the rest of the path, the query or fragment.
 */
const CLOUDINARY_PUBLIC_IMAGE =
  /^(https:\/\/res\.cloudinary\.com\/[^/?#]+\/image\/upload\/)([^?#]+)(.*)$/u;
/**
 * A path component Cloudinary reads as a transformation (`w_500`,
 * `c_fill,h_300`, `t_thumb`, a `$variable`) or a signature (`s--abc--`).
 * A public id that happens to start like one (`tv_big.jpg`) is left as given:
 * a missed resize, never a broken image.
 */
const TRANSFORMATION_OR_SIGNATURE = /^(?:s--[^/]*--|\$|[a-z]{1,3}_)/u;

/**
 * A Cloudinary image link asked for at `widthPx` physical pixels: resized down
 * only (`c_limit`, never up), as WebP (`f_webp`), at automatic quality
 * (`q_auto`), each its own component as Cloudinary advises
 * (https://cloudinary.com/documentation/transformation_reference). WebP rather
 * than `f_auto`: `f_auto` chooses from the browser's `Accept` header, which a
 * native image loader does not send, and Cloudinary recommends `f_webp` for
 * native Android apps (https://cloudinary.com/documentation/native_mobile_development);
 * Glide decodes it from API 18 (minSdk is 24) and FastImage's iOS pod ships
 * SDWebImageWebPCoder.
 *
 * Returned unchanged when changing it could break the image or does nothing:
 * not Cloudinary, not a public upload (`authenticated`, `private`, `fetch`),
 * signed (a changed URL fails its signature with 401), or already carrying a
 * transformation (ours would run before the admin's). An account with strict
 * transformations also refuses a sized URL, so the caller falls back to the
 * link as given when it fails to load.
 */
export function cloudinarySizedUrl(url: string, widthPx: number): string {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return url;
  const match = CLOUDINARY_PUBLIC_IMAGE.exec(url);
  if (!match) return url;
  // Every group takes part in any match; the defaults only satisfy the type.
  const [, prefix = '', path = '', rest = ''] = match;
  if (TRANSFORMATION_OR_SIGNATURE.test(path)) return url;
  const width = Math.min(
    Math.ceil(widthPx / CLOUDINARY_WIDTH_STEP_PX) * CLOUDINARY_WIDTH_STEP_PX,
    CLOUDINARY_MAX_WIDTH_PX,
  );
  return `${prefix}c_limit,w_${width}/f_webp/q_auto/${path}${rest}`;
}
