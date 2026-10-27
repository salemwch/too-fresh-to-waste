import { SocialPlatform } from '../enums/social-post.enum';

/**
 * A pasted post link, checked and reduced to a key that names the post.
 *
 * Shared by the server (which stores the key under a unique index, so the
 * same post cannot be live twice) and the app (which refuses a link the
 * server would refuse before sending it).
 *
 * Parsed by hand rather than with `URL`: React Native's `URL` does not
 * implement `hostname` or `pathname`, so the app would throw on it.
 */
export interface SocialPostLink {
  /** The link as it will be stored and opened: trimmed, `https`, scheme and host in lower case. */
  url: string;
  /**
   * The post, platform-wide: the same post through another spelling (another
   * host alias, the author's handle, a photo inside it) has the same key.
   */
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

const SCHEME = 'https://';
const LINK_PATTERN = /^https:\/\/([^/?#\s]+)(\/[^?#\s]*)?(\?[^#\s]*)?(#\S*)?$/i;
const HOST_PREFIX = /^(?:www|m|mobile|web)\./;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;
const NUMERIC_ID = /^\d+$/;
/** The query parameters that name a Facebook post, in key order. */
const FACEBOOK_POST_PARAMS = ['fbid', 'id', 'story_fbid', 'v'] as const;
/** A Facebook page whose post is named only in the query (`permalink.php?story_fbid=…`). */
const FACEBOOK_QUERY_POST_PAGES: ReadonlySet<string> = new Set([
  'permalink.php',
  'story.php',
  'photo.php',
  'photo',
  'watch',
]);
/** Instagram's post paths: `/p/<code>`, `/reel/<code>`, `/reels/<code>`, `/tv/<code>`. */
const INSTAGRAM_POST_PATHS: ReadonlySet<string> = new Set(['p', 'reel', 'reels', 'tv']);
const TIKTOK_POST_PATHS: ReadonlySet<string> = new Set(['video', 'photo']);
const LINKEDIN_ACTIVITY = /activity[-:](\d+)/;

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
function youtubeId(host: string, parts: string[], query: string | undefined): string | undefined {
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
 * Instagram: `/p|reel|reels|tv/<code>`, also under the author
 * (`/<user>/p/<code>`). A post and its reel share the code. The code keeps
 * its case: Instagram shortcodes are case-sensitive.
 */
function instagramKey(parts: string[]): string | null {
  const at = INSTAGRAM_POST_PATHS.has(parts[0] ?? '') ? 0 : 1;
  const code = parts[at + 1];
  if (!INSTAGRAM_POST_PATHS.has(parts[at] ?? '') || code === undefined) return null;
  return `instagram/${code}`;
}

/**
 * X / Twitter: `/<user>/status/<id>[/photo/1]` and `/i/web/status/<id>`. The
 * id names the post whatever the handle (handles change) and whatever is
 * appended after it.
 */
function xKey(parts: string[]): string | null {
  // A handle may itself be `status`, so the position is checked, not searched for.
  const at = parts[1] === 'status' ? 1 : parts[0] === 'i' && parts[2] === 'status' ? 2 : -1;
  const id = parts[at + 1];
  if (at === -1 || id === undefined || !NUMERIC_ID.test(id)) return null;
  return `x/${id}`;
}

/**
 * TikTok: `/@<user>/video|photo/<id>` by id; a short link
 * (`vm.` / `vt.tiktok.com/<code>`, `tiktok.com/t/<code>`) by its code. A short
 * link and the long link it redirects to stay two keys: resolving one needs a
 * request to TikTok.
 */
function tiktokKey(host: string, parts: string[]): string | null {
  if (host !== 'tiktok.com') {
    return parts.length === 1 ? `tiktok-short/${parts[0]}` : null;
  }
  if (parts[0] === 't') {
    return parts.length === 2 ? `tiktok-short/${parts[1]}` : null;
  }
  const id = parts[2];
  if (!parts[0]?.startsWith('@') || !TIKTOK_POST_PATHS.has(parts[1] ?? '')) return null;
  return id !== undefined && NUMERIC_ID.test(id) ? `tiktok/${id}` : null;
}

/**
 * Facebook: the path, on one host for `facebook.com` and `fb.com`, plus the
 * query parameters that name a post (`permalink.php?story_fbid=…&id=…`);
 * every other parameter (share trackers like `mibextid`) is dropped. A single
 * path segment is a page, not a post, unless it is one of the pages that
 * name the post in the query and the query does, or the host is `fb.watch`.
 */
function facebookKey(host: string, parts: string[], query: string | undefined): string | null {
  if (host === 'fb.watch') {
    return parts.length === 1 ? `fb.watch/${parts[0]}` : null;
  }
  const params = FACEBOOK_POST_PARAMS.flatMap(name => {
    const value = queryParam(query, name);
    return value === undefined ? [] : [`${name}=${value}`];
  }).join('&');
  if (parts.length === 1 && (!FACEBOOK_QUERY_POST_PAGES.has(parts.join('/')) || !params)) {
    return null;
  }
  return `facebook.com/${parts.join('/')}${params ? `?${params}` : ''}`;
}

/**
 * LinkedIn: `/posts/<slug>` and `/feed/update/<urn>` only. Both name the
 * same activity id when they carry one (`…-activity-7123-AbCd`,
 * `urn:li:activity:7123`), so a post and its feed update share a key.
 */
function linkedinKey(parts: string[]): string | null {
  const isPost = parts[0] === 'posts' && parts.length === 2;
  const isUpdate = parts[0] === 'feed' && parts[1] === 'update' && parts.length === 3;
  if (!isPost && !isUpdate) return null;
  const activity = LINKEDIN_ACTIVITY.exec(parts.join('/'))?.[1];
  return activity !== undefined ? `linkedin/activity/${activity}` : `linkedin/${parts.join('/')}`;
}

/** The post key on `platform`, or null when the path is not a post there. */
function postKey(
  platform: SocialPlatform,
  host: string,
  parts: string[],
  query: string | undefined,
): string | null {
  switch (platform) {
    case SocialPlatform.YOUTUBE: {
      const id = youtubeId(host, parts, query);
      return id === undefined ? null : `youtube/${id}`;
    }
    case SocialPlatform.INSTAGRAM:
      return instagramKey(parts);
    case SocialPlatform.X:
      return xKey(parts);
    case SocialPlatform.TIKTOK:
      return tiktokKey(host, parts);
    case SocialPlatform.FACEBOOK:
      return facebookKey(host, parts, query);
    case SocialPlatform.LINKEDIN:
      return linkedinKey(parts);
  }
}

/**
 * The link, or null when it is not an `https` link to a post on one of our
 * platforms. A profile page, a page of posts or a home page is not a post.
 */
export function parseSocialPostLink(raw: string): SocialPostLink | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > SOCIAL_POST_LINK_MAX_LENGTH) return null;
  const match = LINK_PATTERN.exec(trimmed);
  if (!match) return null;
  // Group 1 is `+`: it always matches when the pattern does.
  /* istanbul ignore next */
  const typedHost = match[1] ?? '';
  const host = typedHost.toLowerCase().replace(HOST_PREFIX, '');
  const platform = PLATFORM_HOSTS[host];
  if (platform === undefined) return null;

  // Ids are case-sensitive (an Instagram shortcode is), so the path keeps its case.
  const parts = (match[2] ?? '').split('/').filter(Boolean);
  const key = postKey(platform, host, parts, match[3]);
  if (key === null) return null;
  // Scheme and host are case-insensitive: stored in lower case, so `HTTPS://…`
  // opens like any other link. Everything after the host is kept as typed.
  const url = `${SCHEME}${typedHost.toLowerCase()}${trimmed.slice(SCHEME.length + typedHost.length)}`;
  return { url, key, platform };
}
