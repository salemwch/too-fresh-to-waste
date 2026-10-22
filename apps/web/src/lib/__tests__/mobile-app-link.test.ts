import { mobileAppLink } from '../mobile-app-link';

describe('mobileAppLink', () => {
  it('opens the app on its own scheme, which the mobile app registers', () => {
    // apps/mobile linking.test.ts fails if the app stops accepting this scheme.
    expect(mobileAppLink('verify-email?status=success')).toBe(
      'toofreshtowaste://verify-email?status=success',
    );
  });

  it('keeps the path and query exactly as given', () => {
    // Encoding is the caller's job (the referral page encodes the code), so a
    // second encoding here would turn %26 into %2526 and break the code.
    expect(mobileAppLink('register?referralCode=A%26B')).toBe(
      'toofreshtowaste://register?referralCode=A%26B',
    );
  });
});
