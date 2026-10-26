import { SocialPostKind } from '../../enums/social-post.enum';
import { approvableKinds } from '../social-post-kind';

describe('approvableKinds', () => {
  it.each<[SocialPostKind, readonly SocialPostKind[]]>([
    // A "video" that turns out to be a photo is paid as a photo, not refused.
    [SocialPostKind.VIDEO, [SocialPostKind.VIDEO, SocialPostKind.PHOTO]],
    // Never the other way: a photo is not paid the video's points.
    [SocialPostKind.PHOTO, [SocialPostKind.PHOTO]],
  ])('a %s claim can be approved as %j', (claimed, kinds) => {
    expect(approvableKinds(claimed)).toEqual(kinds);
  });

  it('covers every kind', () => {
    for (const kind of Object.values(SocialPostKind)) {
      expect(approvableKinds(kind)).toContain(kind);
    }
  });
});
