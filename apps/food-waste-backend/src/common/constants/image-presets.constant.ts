import type { ImageProcessingOptions } from '../services/supabase-storage.service';

/**
 * How each kind of uploaded photo is stored: the box it is resized into and the
 * encoding. One place, so the controllers that upload the same kind of photo
 * cannot drift apart.
 *
 * WebP since 2026-10-29: about 25-34% smaller than JPEG at the same SSIM
 * (https://developers.google.com/speed/webp/docs/webp_study), so less to
 * download on the phone and less to store. Every client decodes it: Android
 * natively, iOS 14+ through ImageIO (the app's minimum is 15.1), every current
 * browser on the web. Photos stored before then stay JPEG.
 */
export const IMAGE_PRESETS = {
  offer: { maxWidth: 800, maxHeight: 600, quality: 80, format: 'webp' },
  establishment: { maxWidth: 1000, maxHeight: 750, quality: 85, format: 'webp' },
  profile: { maxWidth: 400, maxHeight: 400, quality: 85, format: 'webp' },
  /**
   * A prize picture: a 56 dp thumbnail in the app's vote sheet (168 px on a 3x
   * screen) and the admin form's preview. 400 px covers both with room to
   * spare, and the apps load it as stored.
   */
  prize: { maxWidth: 400, maxHeight: 400, quality: 80, format: 'webp' },
} as const satisfies Record<string, ImageProcessingOptions>;
