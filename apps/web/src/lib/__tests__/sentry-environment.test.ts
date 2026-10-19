import { sentryBrowserEnvironment, sentryEnvironment } from '../sentry-environment';

describe('sentryEnvironment', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  const withEnv = (
    vercelEnv: string | undefined,
    nodeEnv: NodeJS.ProcessEnv['NODE_ENV'],
  ): string | undefined => {
    process.env = { ...original, NODE_ENV: nodeEnv };
    if (vercelEnv === undefined) {
      delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    } else {
      process.env.NEXT_PUBLIC_VERCEL_ENV = vercelEnv;
    }
    return sentryEnvironment();
  };

  it('files a preview deployment under preview, although NODE_ENV says production', () => {
    expect(withEnv('preview', 'production')).toBe('preview');
  });

  it('files the production deployment under production', () => {
    expect(withEnv('production', 'production')).toBe('production');
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
  ])('falls back to NODE_ENV when the Vercel environment is %s', (_label, vercelEnv) => {
    expect(withEnv(vercelEnv, 'development')).toBe('development');
  });
});

describe('sentryBrowserEnvironment', () => {
  const original = { ...process.env };

  beforeEach(() => {
    // The case that leaked: a production build with no Vercel environment.
    process.env = { ...original, NODE_ENV: 'production' };
    delete process.env.NEXT_PUBLIC_VERCEL_ENV;
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it.each(['localhost', '127.0.0.1', '[::1]', 'web.localhost'])(
    'files a production build served from %s under local',
    host => {
      expect(sentryBrowserEnvironment(host)).toBe('local');
    },
  );

  it.each(['toofreshtowaste.com', 'www.toofreshtowaste.com', 'wfa-git-x.vercel.app'])(
    'leaves %s to the deployment environment',
    host => {
      expect(sentryBrowserEnvironment(host)).toBe('production');
    },
  );

  it('keeps a Vercel preview a preview', () => {
    process.env.NEXT_PUBLIC_VERCEL_ENV = 'preview';
    expect(sentryBrowserEnvironment('wfa-git-x.vercel.app')).toBe('preview');
  });

  it('does not take a host that only contains "localhost" for a local one', () => {
    expect(sentryBrowserEnvironment('localhost.example.com')).toBe('production');
  });
});
