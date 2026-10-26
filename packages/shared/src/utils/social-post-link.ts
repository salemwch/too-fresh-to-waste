import { SocialPlatform } from '../enums/social-post.enum';

/**
 * A pasted post link, checked and reduced to a key that names the post.
 *
 * Shared by the server (which stores the key under a unique index, so the
 * same post cannot be sent twice) and the app (which refuses a link the
 * server would refuse before sending it).
 *
 * Parsed by hand rather than with `URL`: React Native's `URL` does not
 * implement `hostname` or `pathname`, so the app would throw on it.
 */
export interface SocialPostLink {
  /** The link as it will be stored and opened: trimmed, `https`. */
  url: string;
  /** The post, platform-wide: the same post through another spelling has the same key. */
  key: string;
  platform: SocialPlatform;
}

/** Longer than any real post link; refuses pasted paragraphs. */
export const SOCIAL_POST_LINK_MAX_LENGTH = 500;

/** Host (lower case, `www.` / `m.` / `mobile.` / `web.` removed) to platform. */
const PLATFORM_HOSTS: Readonly<Record<string, SocialPlatform>> = Object.freeze({
  'instagram.com': SocialPlatform.INSTAGRAM,
  'facebook.com': SocialPlatform.FACEBOOK,
  'fb.com': SocialPlatform.FACEBOOK,
  'fb.watch': SocialPlatform.FACEBOOK,
  'tiktok.com': SocialPlatform.TIKTOK,
  'vm.tiktok.com': SocialPlatform.TIKTOK,
  'vt.tiktok.com': SocialPlatform.TIKTOK,
  'youtube.com': SocialPlatform.YOUTUBE,
  'youtu.be': SocialPlatform.YOUTUBE,
  'x.com': SocialPlatform.X,
  'twitter.com': SocialPlatform.X,
  'linkedin.com': SocialPlatform.LINKEDIN,
});

const LINK_PATTERN = /^https:\/\/([^/?#\s]+)(\/[^?#\s]*)?(\?[^#\s]*)?(#\S*)?$/i;
const HOST_PREFIX = /^(?:www|m|mobile|web)\./;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;
/** The query parameters that name a Facebook post, in key order. */
const FACEBOOK_POST_PARAMS = ['fbid', 'id', 'story_fbid', 'v'] as const;

/** One parameter from a query string (`?a=1&b=2`), or undefined. */
function queryParam(query: string | undefined, name: string): string | undefined {
  if (!query) return undefined;
  for (const pair of query.slice(1).split('&')) {
    const [k, v] = pair.split('=');
    if (k === name && v) return v;
  }
  return undefined;
}

/** A YouTube video id from any of its link shapes, or undefined. */
function youtubeId(host: string, path: string, query: string | undefined): string | undefined {
  const parts = path.split('/').filter(Boolean);
  const id =
    host === 'youtu.be'
      ? parts[0]
      : parts[0] === 'watch'
        ? queryParam(query, 'v')
        : parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed'
          ? parts[1]
          : undefined;
  return id !== undefined && YOUTUBE_ID.test(id) ? id : undefined;
}

/**
 * The link, or null when it is not an `https` link to a post on one of our
 * platforms. A profile page or a home page (no path) is not a post.
 */
export function parseSocialPostLink(raw: string): SocialPostLink | null {
  const url = raw.trim();
  if (url.length === 0 || url.length > SOCIAL_POST_LINK_MAX_LENGTH) return null;
  const match = LINK_PATTERN.exec(url);
  if (!match) return null;
  const host = (match[1] ?? '').toLowerCase().replace(HOST_PREFIX, '');
  const platform = PLATFORM_HOSTS[host];
  if (platform === undefined) return null;

  // Ids are case-sensitive (an Instagram shortcode is), so the path keeps its case.
  const path = (match[2] ?? '').replace(/\/+$/, '');
  if (platform === SocialPlatform.YOUTUBE) {
    const id = youtubeId(host, path, match[3]);
    return id === undefined ? null : { url, key: `youtube/${id}`, platform };
  }
  if (path.split('/').filter(Boolean).length === 0) return null;
  // Facebook names some posts in the query (`permalink.php?story_fbid=…&id=…`);
  // every other parameter (share trackers like `mibextid`) is dropped.
  const query =
    platform === SocialPlatform.FACEBOOK
      ? FACEBOOK_POST_PARAMS.flatMap(name => {
          const value = queryParam(match[3], name);
          return value === undefined ? [] : [`${name}=${value}`];
        }).join('&')
      : '';
  return { url, key: `${host}${path}${query ? `?${query}` : ''}`, platform };
}
