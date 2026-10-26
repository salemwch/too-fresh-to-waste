import { SocialPlatform } from '../../enums/social-post.enum';
import { parseSocialPostLink, SOCIAL_POST_LINK_MAX_LENGTH } from '../social-post-link';

describe('parseSocialPostLink', () => {
  describe.each<[string, string, SocialPlatform, string]>([
    [
      'an Instagram reel, share tracker dropped',
      'https://www.instagram.com/reel/C9xAbC12/?igsh=MTd2',
      SocialPlatform.INSTAGRAM,
      'instagram.com/reel/C9xAbC12',
    ],
    [
      'an Instagram post',
      'https://instagram.com/p/DAbcEf/',
      SocialPlatform.INSTAGRAM,
      'instagram.com/p/DAbcEf',
    ],
    [
      'a TikTok video',
      'https://www.tiktok.com/@amira.t/video/7431234567890?is_from_webapp=1',
      SocialPlatform.TIKTOK,
      'tiktok.com/@amira.t/video/7431234567890',
    ],
    [
      'a TikTok short link',
      'https://vm.tiktok.com/ZMabc123/',
      SocialPlatform.TIKTOK,
      'vm.tiktok.com/ZMabc123',
    ],
    [
      'a YouTube watch link',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s',
      SocialPlatform.YOUTUBE,
      'youtube/dQw4w9WgXcQ',
    ],
    [
      'a YouTube short link',
      'https://youtu.be/dQw4w9WgXcQ',
      SocialPlatform.YOUTUBE,
      'youtube/dQw4w9WgXcQ',
    ],
    [
      'a YouTube Short',
      'https://m.youtube.com/shorts/dQw4w9WgXcQ',
      SocialPlatform.YOUTUBE,
      'youtube/dQw4w9WgXcQ',
    ],
    [
      'a Facebook permalink, post named in the query, tracker dropped',
      'https://m.facebook.com/permalink.php?story_fbid=123&id=456&mibextid=xyz',
      SocialPlatform.FACEBOOK,
      'facebook.com/permalink.php?id=456&story_fbid=123',
    ],
    [
      'a Facebook reel',
      'https://www.facebook.com/reel/987654321',
      SocialPlatform.FACEBOOK,
      'facebook.com/reel/987654321',
    ],
    [
      'an X post',
      'https://x.com/someone/status/1844',
      SocialPlatform.X,
      'x.com/someone/status/1844',
    ],
    [
      'a LinkedIn post',
      'https://www.linkedin.com/posts/someone_activity-7',
      SocialPlatform.LINKEDIN,
      'linkedin.com/posts/someone_activity-7',
    ],
  ])('%s', (_label, raw, platform, key) => {
    it('is accepted, on its platform, under its post key', () => {
      expect(parseSocialPostLink(raw)).toEqual({ url: raw, key, platform });
    });
  });

  it('gives the same post the same key however it was spelled', () => {
    const keys = [
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtube.com/shorts/dQw4w9WgXcQ/',
    ].map(raw => parseSocialPostLink(raw)?.key);

    expect(new Set(keys)).toEqual(new Set(['youtube/dQw4w9WgXcQ']));
  });

  it('keeps the case of a post id, which is case-sensitive', () => {
    expect(parseSocialPostLink('https://instagram.com/p/AbC')?.key).not.toBe(
      parseSocialPostLink('https://instagram.com/p/abc')?.key,
    );
  });

  it('trims the pasted link and stores it trimmed', () => {
    expect(parseSocialPostLink('  https://instagram.com/p/DAbcEf  \n')?.url).toBe(
      'https://instagram.com/p/DAbcEf',
    );
  });

  it.each([
    ['an empty paste', ''],
    ['spaces only', '   '],
    ['plain http', 'http://instagram.com/p/DAbcEf'],
    ['no scheme', 'instagram.com/p/DAbcEf'],
    ['a platform we are not on', 'https://snapchat.com/t/abc'],
    ['a look-alike host', 'https://instagram.com.evil.tn/p/abc'],
    ['a host ending like ours', 'https://notinstagram.com/p/abc'],
    ['a home page', 'https://www.instagram.com/'],
    ['a YouTube page that is not a video', 'https://www.youtube.com/@toofreshtowaste'],
    ['a YouTube watch link with no id', 'https://youtube.com/watch?list=abc'],
    ['two links pasted together', 'https://instagram.com/p/a https://instagram.com/p/b'],
    ['a javascript url', 'javascript:alert(1)'],
  ])('refuses %s', (_label, raw) => {
    expect(parseSocialPostLink(raw)).toBeNull();
  });

  it('refuses a link one character over the limit, and accepts one at it', () => {
    const at = `https://instagram.com/p/${'a'.repeat(SOCIAL_POST_LINK_MAX_LENGTH - 24)}`;
    expect(at).toHaveLength(SOCIAL_POST_LINK_MAX_LENGTH);
    expect(parseSocialPostLink(at)).not.toBeNull();
    expect(parseSocialPostLink(`${at}b`)).toBeNull();
  });
});
