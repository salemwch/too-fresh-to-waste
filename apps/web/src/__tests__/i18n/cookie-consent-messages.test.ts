/**
 * The consent UI's strings, in every locale, and the cookie policy section the
 * "Change my cookie choice" button is placed in (cookie-policy/page.tsx puts it
 * at the end of section 2).
 */
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

const LOCALES = { en, fr, ar };

describe.each(Object.entries(LOCALES))('%s', (_locale, messages) => {
  it.each([
    'message',
    'accept',
    'decline',
    'learnMore',
    'title',
    'statusAccepted',
    'statusDeclined',
    'keepChoice',
  ])('cookieConsent.%s is translated', key => {
    const value = (messages.cookieConsent as Record<string, string>)[key];
    expect(typeof value).toBe('string');
    expect(value?.trim()).not.toBe('');
  });

  it('the footer has its "Cookie settings" label', () => {
    expect(messages.footer.sections.legal.cookieSettings.trim()).not.toBe('');
  });

  it('the cookie policy has its settings button label', () => {
    expect(messages.legal.cookiePolicy.settingsButton.trim()).not.toBe('');
  });

  it('section 2 of the cookie policy is "How to Manage Cookies", where the button goes', () => {
    const sections = messages.legal.cookiePolicy.sections;
    const english = en.legal.cookiePolicy.sections;
    expect(sections).toHaveLength(english.length);
    expect(english[2]?.heading).toBe('How to Manage Cookies');
    // Same shape as the English section: browser settings + the GA opt-out.
    expect(sections[2]?.subsections).toHaveLength(english[2]?.subsections?.length ?? -1);
  });
});
