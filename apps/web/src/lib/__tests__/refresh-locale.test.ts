/**
 * The token refresh carries the page's language.
 *
 * The backend stores the refresh's Accept-Language as the account's email
 * language. The refresh uses bare axios (not apiClient), so without its own
 * header it sent the browser's default and overwrote the language the user
 * chose on this site every ~13 minutes.
 */
import axios from 'axios';

describe('token refresh language', () => {
  afterEach(() => {
    document.documentElement.lang = '';
    jest.restoreAllMocks();
  });

  it.each(['ar', 'fr', 'en'])('sends the %s page locale', async locale => {
    document.documentElement.lang = locale;
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const { performRefreshOnce } = await import('../api-client');

    await performRefreshOnce();

    const config = post.mock.calls[0]?.[2] as { headers?: Record<string, string> } | undefined;
    expect(config?.headers?.['Accept-Language']).toBe(locale);
  });
});
