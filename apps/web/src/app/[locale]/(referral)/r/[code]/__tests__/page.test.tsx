/**
 * The referral landing page: translated, and the consumer path has a way
 * forward where the app link goes nowhere. That link is a custom scheme, so on
 * a computer or a phone without the app it does nothing at all; the store
 * links under it come from the one store-link module (`app-store-links`).
 */
import { render, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';

import ar from '../../../../../../messages/ar.json';
import en from '../../../../../../messages/en.json';
import { getPrimaryStoreUrl } from '@/lib/app-store-links';
import ReferralPage, { generateMetadata } from '../page';

type PageLocale = 'en' | 'ar';

/** No App Store listing yet (the real state); a test sets one to see both buttons. */
let mockIosUrl: string | null = null;
jest.mock('@/lib/app-store-links', () => {
  const actual = jest.requireActual('@/lib/app-store-links');
  return {
    ...actual,
    getStoreUrl: (platform: 'ios' | 'android') =>
      platform === 'ios' ? mockIosUrl : actual.getStoreUrl(platform),
  };
});
beforeEach(() => {
  mockIosUrl = null;
});

jest.mock('next-intl/server', () => ({
  setRequestLocale: () => undefined,
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'ar'; namespace: string }) => {
    const messages =
      locale === 'ar'
        ? await import('../../../../../../messages/ar.json')
        : await import('../../../../../../messages/en.json');
    return createTranslator({
      locale,
      messages: messages.default,
      namespace: namespace as 'referral',
    });
  },
}));

async function renderPage(locale: PageLocale, code = 'AMIRA-42') {
  const ui = await ReferralPage({ params: Promise.resolve({ code, locale }) });
  render(ui);
}

describe('the referral page', () => {
  it('offers the store when the app link does nothing', async () => {
    await renderPage('en');

    const store = screen.getByRole('link', { name: en.referral.getOnGooglePlay });
    expect(store).toHaveAttribute('href', getPrimaryStoreUrl());
    expect(store.getAttribute('href')).toMatch(/^https:\/\/play\.google\.com\//);
    expect(store).toHaveAttribute('rel', 'noopener noreferrer');
    // The app link itself is still there, first, for phones that have the app.
    expect(
      screen.getByRole('link', { name: new RegExp(en.referral.consumerTitle) }),
    ).toHaveAttribute(
      'href',
      expect.stringMatching(/^[a-z]+:\/\/register\?referralCode=AMIRA-42$/),
    );
  });

  it('is translated, page and metadata', async () => {
    await renderPage('ar');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(ar.referral.invited);
    expect(screen.getByText(ar.referral.codeLabel)).toBeTruthy();

    const metadata = await generateMetadata({
      params: Promise.resolve({ code: 'X', locale: 'ar' }),
    });
    expect(metadata.title).toBe(ar.referral.metaTitle);
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('encodes the code into the business link, so it cannot add query parameters', async () => {
    await renderPage('en', 'A&admin=1');
    expect(
      screen.getByRole('link', { name: new RegExp(en.referral.businessTitle) }),
    ).toHaveAttribute('href', '/en/merchant-signup?ref=A%26admin%3D1');
  });
});

describe('on an iPhone, with no App Store listing yet', () => {
  it('says the iPhone app is coming, rather than leaving only a Google Play button', async () => {
    await renderPage('en');
    expect(screen.getByText(en.referral.iosComingSoon)).toBeTruthy();
    expect(screen.queryByRole('link', { name: en.referral.getOnAppStore })).toBeNull();
  });

  it('is translated', async () => {
    await renderPage('ar');
    expect(screen.getByText(ar.referral.iosComingSoon)).toBeTruthy();
  });

  it('once the App Store link exists, shows it instead of the note', async () => {
    mockIosUrl = 'https://apps.apple.com/tn/app/too-fresh-to-waste/id123';
    await renderPage('en');
    expect(screen.getByRole('link', { name: en.referral.getOnAppStore })).toHaveAttribute(
      'href',
      mockIosUrl,
    );
    expect(screen.queryByText(en.referral.iosComingSoon)).toBeNull();
  });
});

it('the code wraps anywhere, so a long one cannot push the page sideways at 360px', async () => {
  await renderPage('en', 'A-VERY-LONG-REFERRAL-CODE-WITHOUT-ANY-SPACE-1234567890');
  expect(screen.getByText('A-VERY-LONG-REFERRAL-CODE-WITHOUT-ANY-SPACE-1234567890')).toHaveClass(
    '[overflow-wrap:anywhere]',
  );
});
