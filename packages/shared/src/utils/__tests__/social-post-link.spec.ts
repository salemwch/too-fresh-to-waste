import { SocialPlatform } from '../../enums/social-post.enum';
import { parseSocialPostLink, SOCIAL_POST_LINK_MAX_LENGTH } from '../social-post-link';

describe('parseSocialPostLink', () => {
  describe.each<[string, string, SocialPlatform, string]>([
    [
      'an Instagram reel, share tracker dropped',
      'https://www.instagram.com/reel/C9xAbC12/?igsh=MTd2',
      SocialPlatform.INSTAGRAM,
      'instagram/C9xAbC12',
    ],
    [
      'an Instagram post',
      'https://instagram.com/p/DAbcEf/',
      SocialPlatform.INSTAGRAM,
      'instagram/DAbcEf',
    ],
    [
      'an Instagram post under its author',
      'https://www.instagram.com/amira.t/p/DAbcEf/',
      SocialPlatform.INSTAGRAM,
      'instagram/DAbcEf',
    ],
    [
      'an Instagram IGTV video',
      'https://www.instagram.com/tv/CTvAbc1',
      SocialPlatform.INSTAGRAM,
      'instagram/CTvAbc1',
    ],
    [
      'a TikTok video',
      'https://www.tiktok.com/@amira.t/video/7431234567890?is_from_webapp=1',
      SocialPlatform.TIKTOK,
      'tiktok/7431234567890',
    ],
    [
      'a TikTok photo post',
      'https://www.tiktok.com/@amira.t/photo/7431234567891',
      SocialPlatform.TIKTOK,
      'tiktok/7431234567891',
    ],
    [
      'a TikTok short link',
      'https://vm.tiktok.com/ZMabc123/',
      SocialPlatform.TIKTOK,
      'tiktok-short/ZMabc123',
    ],
    [
      'a TikTok web short link',
      'https://www.tiktok.com/t/ZTabc123/',
      SocialPlatform.TIKTOK,
      'tiktok-short/ZTabc123',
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
      'a Facebook story',
      'https://www.facebook.com/story.php?story_fbid=123&id=456',
      SocialPlatform.FACEBOOK,
      'facebook.com/story.php?id=456&story_fbid=123',
    ],
    [
      'a Facebook photo',
      'https://www.facebook.com/photo.php?fbid=789&set=a.1',
      SocialPlatform.FACEBOOK,
      'facebook.com/photo.php?fbid=789',
    ],
    [
      'a Facebook photo, new shape',
      'https://www.facebook.com/photo/?fbid=789&set=a.1',
      SocialPlatform.FACEBOOK,
      'facebook.com/photo?fbid=789',
    ],
    [
      'a Facebook video',
      'https://www.facebook.com/watch/?v=555',
      SocialPlatform.FACEBOOK,
      'facebook.com/watch?v=555',
    ],
    [
      'a Facebook reel',
      'https://www.facebook.com/reel/987654321',
      SocialPlatform.FACEBOOK,
      'facebook.com/reel/987654321',
    ],
    [
      'a Facebook page post',
      'https://web.facebook.com/boulangerie.ennasr/posts/pfbid02abc',
      SocialPlatform.FACEBOOK,
      'facebook.com/boulangerie.ennasr/posts/pfbid02abc',
    ],
    [
      'a Facebook watch short link',
      'https://fb.watch/aBc123/',
      SocialPlatform.FACEBOOK,
      'fb.watch/aBc123',
    ],
    ['an X post', 'https://x.com/someone/status/1844', SocialPlatform.X, 'x/1844'],
    [
      'an X post opened on its web route',
      'https://x.com/i/web/status/1844',
      SocialPlatform.X,
      'x/1844',
    ],
    [
      'a LinkedIn post',
      'https://www.linkedin.com/posts/someone_activity-7',
      SocialPlatform.LINKEDIN,
      'linkedin/activity/7',
    ],
    [
      'a LinkedIn post with no activity id in its slug',
      'https://www.linkedin.com/posts/someone_foodwaste',
      SocialPlatform.LINKEDIN,
      'linkedin/posts/someone_foodwaste',
    ],
    [
      'a LinkedIn feed update',
      'https://www.linkedin.com/feed/update/urn:li:activity:7/',
      SocialPlatform.LINKEDIN,
      'linkedin/activity/7',
    ],
    [
      'a LinkedIn feed update that is not an activity',
      'https://www.linkedin.com/feed/update/urn:li:share:9',
      SocialPlatform.LINKEDIN,
      'linkedin/feed/update/urn:li:share:9',
    ],
  ])('%s', (_label, raw, platform, key) => {
    it('is accepted, on its platform, under its post key', () => {
      expect(parseSocialPostLink(raw)).toEqual({ url: raw, key, platform });
    });
  });

  // One post, every spelling: the unique index on the key is what stops the
  // same post being paid twice, so each pair here must collide.
  describe.each<[string, string, string]>([
    [
      'YouTube watch and short link',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ],
    [
      'YouTube Short and watch link',
      'https://youtube.com/shorts/dQw4w9WgXcQ/',
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=3',
    ],
    [
      'X and Twitter',
      'https://x.com/someone/status/1844',
      'https://twitter.com/someone/status/1844',
    ],
    [
      'an X post and its photo',
      'https://x.com/someone/status/1844',
      'https://x.com/someone/status/1844/photo/1',
    ],
    [
      'an X post under another handle',
      'https://x.com/someone/status/1844',
      'https://mobile.twitter.com/renamed/status/1844?s=20',
    ],
    [
      'an X post and its web route',
      'https://x.com/someone/status/1844',
      'https://x.com/i/web/status/1844',
    ],
    [
      'an X post by a handle named status',
      'https://x.com/someone/status/1844',
      'https://x.com/status/status/1844',
    ],
    [
      'fb.com and facebook.com',
      'https://fb.com/reel/987654321',
      'https://www.facebook.com/reel/987654321',
    ],
    [
      'fb.com and m.facebook.com permalinks',
      'https://fb.com/permalink.php?id=456&story_fbid=123',
      'https://m.facebook.com/permalink.php?story_fbid=123&id=456&mibextid=x',
    ],
    [
      'an Instagram post and reel',
      'https://www.instagram.com/p/C9xAbC12/',
      'https://instagram.com/reel/C9xAbC12',
    ],
    [
      'an Instagram reel and reels',
      'https://www.instagram.com/reels/C9xAbC12/',
      'https://instagram.com/reel/C9xAbC12',
    ],
    [
      'an Instagram post and its author path',
      'https://www.instagram.com/amira.t/reel/C9xAbC12/',
      'https://instagram.com/p/C9xAbC12',
    ],
    [
      'a TikTok video under another handle',
      'https://www.tiktok.com/@amira.t/video/7431234567890',
      'https://m.tiktok.com/@renamed/video/7431234567890',
    ],
    [
      'TikTok vm and vt short links',
      'https://vm.tiktok.com/ZMabc123/',
      'https://vt.tiktok.com/ZMabc123',
    ],
    [
      'a LinkedIn post and its feed update',
      'https://www.linkedin.com/posts/someone_foodwaste-activity-7123-AbCd',
      'https://linkedin.com/feed/update/urn:li:activity:7123',
    ],
    [
      'upper-case scheme and host',
      'HTTPS://WWW.Instagram.com/p/AbC',
      'https://instagram.com/p/AbC',
    ],
  ])('%s', (_label, a, b) => {
    it('name the same post', () => {
      const first = parseSocialPostLink(a);
      expect(first).not.toBeNull();
      expect(parseSocialPostLink(b)?.key).toBe(first?.key);
    });
  });

  it('keeps the case of a post id, which is case-sensitive', () => {
    expect(parseSocialPostLink('https://instagram.com/p/AbC')?.key).toBe('instagram/AbC');
    expect(parseSocialPostLink('https://instagram.com/p/AbC')?.key).not.toBe(
      parseSocialPostLink('https://instagram.com/p/abc')?.key,
    );
  });

  it('stores the scheme and host in lower case and leaves the path as typed', () => {
    expect(parseSocialPostLink('HTTPS://WWW.Instagram.com/p/AbC?igsh=Xy')?.url).toBe(
      'https://www.instagram.com/p/AbC?igsh=Xy',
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
    ['credentials before the host', 'https://instagram.com@evil.tn/p/abc'],
    ['a home page', 'https://www.instagram.com/'],
    ['a home page with no slash', 'https://www.instagram.com'],
    ['an Instagram profile', 'https://www.instagram.com/toofreshtowaste'],
    ['an Instagram profile with a trailing slash', 'https://www.instagram.com/toofreshtowaste/'],
    ['an Instagram post with no code', 'https://www.instagram.com/p/'],
    ['an Instagram story', 'https://www.instagram.com/stories/amira.t/3123'],
    ['a TikTok profile', 'https://www.tiktok.com/@amira.t'],
    ['a TikTok video with no id', 'https://www.tiktok.com/@amira.t/video/'],
    ['a TikTok id that is not a number', 'https://www.tiktok.com/@amira.t/video/abc'],
    ['a TikTok video path not under a handle', 'https://www.tiktok.com/tag/video/7431234567890'],
    ['a TikTok short link with no code', 'https://vm.tiktok.com/'],
    ['a TikTok web short link with no code', 'https://www.tiktok.com/t/'],
    ['an X profile', 'https://x.com/toofreshtowaste'],
    ['a Twitter profile', 'https://twitter.com/toofreshtowaste/'],
    ['an X status with no id', 'https://x.com/someone/status/'],
    ['an X status id that is not a number', 'https://x.com/someone/status/abc'],
    ['an X list', 'https://x.com/i/lists/1844'],
    ['an X status nested under another page', 'https://x.com/someone/likes/status/1844'],
    ['a Facebook page', 'https://www.facebook.com/boulangerie.ennasr'],
    ['a Facebook page with a tracker', 'https://www.facebook.com/boulangerie.ennasr?mibextid=xyz'],
    ['a Facebook permalink with no post id', 'https://www.facebook.com/permalink.php?mibextid=xyz'],
    ['a Facebook watch page with no video', 'https://www.facebook.com/watch/'],
    ['a fb.watch home page', 'https://fb.watch/'],
    ['a LinkedIn profile', 'https://www.linkedin.com/in/someone'],
    ['a LinkedIn company page', 'https://www.linkedin.com/company/toofreshtowaste/'],
    ['a LinkedIn posts path with no post', 'https://www.linkedin.com/posts/'],
    ['a LinkedIn feed', 'https://www.linkedin.com/feed/'],
    ['a LinkedIn feed update with no id', 'https://www.linkedin.com/feed/update/'],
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
