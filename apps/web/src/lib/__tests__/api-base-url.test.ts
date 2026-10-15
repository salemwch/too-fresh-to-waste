/**
 * The one API base URL that the axios client and the public fetch forms
 * (careers application, enterprise inquiry) share.
 */
describe('API_BASE_URL', () => {
  const original = process.env['NEXT_PUBLIC_API_URL'];

  afterEach(() => {
    if (original === undefined) delete process.env['NEXT_PUBLIC_API_URL'];
    else process.env['NEXT_PUBLIC_API_URL'] = original;
  });

  const load = (value: string | undefined): string => {
    if (value === undefined) delete process.env['NEXT_PUBLIC_API_URL'];
    else process.env['NEXT_PUBLIC_API_URL'] = value;
    let base = '';
    jest.isolateModules(() => {
      // Read at module load, as Next inlines it at build time.
      ({ API_BASE_URL: base } =
        jest.requireActual<typeof import('../api-base-url')>('../api-base-url'));
    });
    return base;
  };

  it.each([
    ['unset: the local backend', undefined, 'http://localhost:3000/api/v1'],
    [
      'direct mode',
      'https://api.toofreshtowaste.com/api/v1',
      'https://api.toofreshtowaste.com/api/v1',
    ],
    ['proxy mode', '/api/v1', '/api/v1'],
    [
      'a trailing slash, dropped',
      'https://api.toofreshtowaste.com/api/v1/',
      'https://api.toofreshtowaste.com/api/v1',
    ],
    ['several trailing slashes, dropped', '/api/v1//', '/api/v1'],
  ])('%s', (_case, value, expected) => {
    expect(load(value)).toBe(expected);
  });
});
