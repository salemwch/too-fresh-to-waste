import { sentryEnvironment } from '../sentry-environment';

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
