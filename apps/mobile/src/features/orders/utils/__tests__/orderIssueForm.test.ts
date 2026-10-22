/**
 * The report form's own checks: the submit button is enabled only for a report
 * the API accepts. Each rule is driven across every reason, so a reason added
 * to the shared enum is checked by the same table.
 */

import {
  isOrderIssuePhotoRequired,
  ORDER_ISSUE_DESCRIPTION_MAX,
  ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
  ORDER_ISSUE_PHOTO_MAX_BYTES,
  OrderIssueReason,
} from '@foodwaste/shared';

import {
  isDescriptionRequired,
  normalizePhotoMimeType,
  orderIssueFormGap,
  toOrderIssuePhoto,
} from '../orderIssueForm';

const ALL_REASONS = Object.values(OrderIssueReason);
const enough = 'x'.repeat(ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER);

describe('orderIssueFormGap', () => {
  it('asks for a reason first', () => {
    expect(orderIssueFormGap({ reason: null, description: enough, hasPhoto: true })).toBe('reason');
  });

  it.each(ALL_REASONS)('%s: a photo is missing only when the shared rule requires it', reason => {
    const gap = orderIssueFormGap({ reason, description: enough, hasPhoto: false });
    expect(gap === 'photo').toBe(isOrderIssuePhotoRequired(reason));
  });

  it('requires a photo for exactly the two food reasons', () => {
    expect(ALL_REASONS.filter(isOrderIssuePhotoRequired).sort()).toEqual(
      [OrderIssueReason.FOOD_SAFETY, OrderIssueReason.NOT_AS_DESCRIBED].sort(),
    );
  });

  it.each(ALL_REASONS)('%s: text is required only for "other"', reason => {
    const gap = orderIssueFormGap({ reason, description: '', hasPhoto: true });
    expect(gap === 'description').toBe(reason === OrderIssueReason.OTHER);
    expect(isDescriptionRequired(reason)).toBe(reason === OrderIssueReason.OTHER);
  });

  it('"other" needs the minimum length, counted without surrounding spaces', () => {
    const short = 'x'.repeat(ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER - 1);
    const reason = OrderIssueReason.OTHER;
    expect(orderIssueFormGap({ reason, description: short, hasPhoto: false })).toBe('description');
    expect(orderIssueFormGap({ reason, description: `   ${short}   `, hasPhoto: false })).toBe(
      'description',
    );
    expect(orderIssueFormGap({ reason, description: enough, hasPhoto: false })).toBeNull();
  });

  it.each(ALL_REASONS)('%s: text over the maximum is refused', reason => {
    const tooLong = 'x'.repeat(ORDER_ISSUE_DESCRIPTION_MAX + 1);
    expect(orderIssueFormGap({ reason, description: tooLong, hasPhoto: true })).toBe('description');
    const atMax = 'x'.repeat(ORDER_ISSUE_DESCRIPTION_MAX);
    expect(orderIssueFormGap({ reason, description: atMax, hasPhoto: true })).toBeNull();
  });

  it('accepts a shop-closed report with nothing else', () => {
    expect(
      orderIssueFormGap({ reason: OrderIssueReason.SHOP_CLOSED, description: '', hasPhoto: false }),
    ).toBeNull();
  });
});

describe('toOrderIssuePhoto', () => {
  it('builds the upload part from a picked JPEG', () => {
    expect(
      toOrderIssuePhoto({
        uri: 'file:///cache/a.jpg',
        type: 'image/jpeg',
        fileName: 'a.jpg',
        fileSize: 1000,
      }),
    ).toEqual({
      ok: true,
      photo: { uri: 'file:///cache/a.jpg', type: 'image/jpeg', fileName: 'a.jpg' },
    });
  });

  it('labels a typeless photo as JPEG and names it from the URI', () => {
    expect(toOrderIssuePhoto({ uri: 'content://media/42/b.jpg' })).toEqual({
      ok: true,
      photo: { uri: 'content://media/42/b.jpg', type: 'image/jpeg', fileName: 'b.jpg' },
    });
  });

  it.each(['image/png', 'image/webp'])('accepts %s', type => {
    expect(toOrderIssuePhoto({ uri: 'file:///x', type }).ok).toBe(true);
  });

  it.each(['image/heic', 'image/gif', 'video/mp4'])('refuses %s as an unsupported type', type => {
    expect(toOrderIssuePhoto({ uri: 'file:///x', type })).toEqual({ ok: false, problem: 'type' });
  });

  it('accepts a file at the size limit and refuses one byte over', () => {
    expect(toOrderIssuePhoto({ uri: 'file:///x', fileSize: ORDER_ISSUE_PHOTO_MAX_BYTES }).ok).toBe(
      true,
    );
    expect(
      toOrderIssuePhoto({ uri: 'file:///x', fileSize: ORDER_ISSUE_PHOTO_MAX_BYTES + 1 }),
    ).toEqual({ ok: false, problem: 'size' });
  });

  it.each([
    ['no asset', undefined],
    ['an asset without a uri', { type: 'image/jpeg' }],
    ['an empty uri', { uri: '' }],
  ])('refuses %s', (_label, asset) => {
    expect(toOrderIssuePhoto(asset)).toEqual({ ok: false, problem: 'others' });
  });
});

describe('photo type labels from real pickers', () => {
  it.each([
    ['image/jpg', 'image/jpeg'],
    ['image/pjpeg', 'image/jpeg'],
    ['image/JPEG', 'image/jpeg'],
    [' image/png ', 'image/png'],
    ['image/webp', 'image/webp'],
  ])('reads %j as %s', (declared, expected) => {
    expect(normalizePhotoMimeType(declared)).toBe(expected);
  });

  it('accepts an Android "image/jpg" photo and sends it as image/jpeg', () => {
    expect(
      toOrderIssuePhoto({ uri: 'content://media/7', type: 'image/jpg', fileName: 'IMG_7.jpg' }),
    ).toEqual({
      ok: true,
      photo: { uri: 'content://media/7', type: 'image/jpeg', fileName: 'IMG_7.jpg' },
    });
  });

  it.each(['image/heic', 'image/heif', 'image/HEIC'])(
    'refuses a %s photo with the "use JPEG, PNG or WebP" problem, before upload',
    type => {
      expect(toOrderIssuePhoto({ uri: 'file:///x.heic', type })).toEqual({
        ok: false,
        problem: 'type',
      });
    },
  );

  it.each(['IMG_1.HEIC', 'shared.heif'])(
    'refuses a typeless %s rather than sending it labelled JPEG',
    fileName => {
      expect(toOrderIssuePhoto({ uri: 'file:///cache/x', fileName })).toEqual({
        ok: false,
        problem: 'type',
      });
    },
  );

  it('still labels a typeless non-HEIC file as JPEG', () => {
    expect(toOrderIssuePhoto({ uri: 'file:///cache/x', fileName: 'a.jpg', type: '' })).toEqual({
      ok: true,
      photo: { uri: 'file:///cache/x', type: 'image/jpeg', fileName: 'a.jpg' },
    });
  });
});
