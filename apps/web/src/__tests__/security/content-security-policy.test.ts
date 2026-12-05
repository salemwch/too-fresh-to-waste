/**
 * @jest-environment node
 *
 * Audit F-22: the production CSP carried `http://localhost:*` in img-src,
 * because development images come from the local backend. These cases pin the
 * policy per environment, and read the header the real next.config.js emits so
 * a later edit there cannot bypass the builder.
 */
import { buildContentSecurityPolicy, FIREBASE_SDK_CDN } from '../../../content-security-policy';

const directive = (policy: string, name: string): string[] =>
  (policy.split('; ').find(d => d.startsWith(`${name} `)) ?? '').split(' ').slice(1);

const PROD = {
  isDev: false,
  apiOrigin: 'https://api.toofreshtowaste.com',
  wsOrigin: 'wss://api.toofreshtowaste.com',
};

describe('buildContentSecurityPolicy', () => {
  it('allows no localhost source in production', () => {
    expect(buildContentSecurityPolicy(PROD)).not.toMatch(/localhost|127\.0\.0\.1/);
  });

  it('serves backend images through the backend origin, not a localhost wildcard', () => {
    const policy = buildContentSecurityPolicy(PROD);

    expect(directive(policy, 'img-src')).toContain('https://api.toofreshtowaste.com');
    expect(directive(policy, 'img-src')).not.toContain('wss://api.toofreshtowaste.com');
    expect(directive(policy, 'connect-src')).toEqual(
      expect.arrayContaining(['https://api.toofreshtowaste.com', 'wss://api.toofreshtowaste.com']),
    );
  });

  // Pictures live in our Supabase storage; nothing in the app loads from
  // Google or Firebase storage any more, and next/image serves through our origin.
  it('allows no Google or Firebase storage host for images', () => {
    const images = directive(buildContentSecurityPolicy(PROD), 'img-src');

    expect(images).toContain('https://*.supabase.co');
    expect(images).not.toContain('https://storage.googleapis.com');
    expect(images).not.toContain('https://firebasestorage.googleapis.com');
  });

  it('never adds a localhost wildcard in production, even for a local production build', () => {
    // `pnpm build && pnpm start` against a local API: its exact origin only.
    const policy = buildContentSecurityPolicy({
      isDev: false,
      apiOrigin: 'http://localhost:3000',
      wsOrigin: 'ws://localhost:3000',
    });

    expect(policy).not.toContain('localhost:*');
    expect(directive(policy, 'img-src')).toContain('http://localhost:3000');
  });

  it('keeps the local backend in development', () => {
    const policy = buildContentSecurityPolicy({
      isDev: true,
      apiOrigin: 'http://localhost:3000',
      wsOrigin: 'ws://localhost:3000',
    });

    expect(directive(policy, 'img-src')).toEqual(
      expect.arrayContaining(['http://localhost:3000', 'http://localhost:*']),
    );
    expect(directive(policy, 'connect-src')).toEqual(
      expect.arrayContaining(['http://localhost:3000', 'ws://localhost:3000']),
    );
  });

  it('allows Sign In With Google on exactly the paths Google lists, and no wider', () => {
    const policy = buildContentSecurityPolicy(PROD);

    expect(directive(policy, 'script-src')).toContain('https://accounts.google.com/gsi/client');
    expect(directive(policy, 'style-src')).toContain('https://accounts.google.com/gsi/style');
    expect(directive(policy, 'connect-src')).toContain('https://accounts.google.com/gsi/');
    expect(directive(policy, 'frame-src')).toEqual(['https://accounts.google.com/gsi/']);
    expect(policy).not.toMatch(/https:\/\/accounts\.google\.com(?!\/gsi\/)/);
  });

  // Browser alerts: the page registers through Firebase Installations and FCM
  // registrations; the worker imports Firebase's compat scripts from gstatic.
  it('lets the browser-alerts worker and SDK reach exactly the Firebase hosts they use', () => {
    const policy = buildContentSecurityPolicy(PROD);

    expect(directive(policy, 'connect-src')).toEqual(
      expect.arrayContaining([
        'https://firebaseinstallations.googleapis.com',
        'https://fcmregistrations.googleapis.com',
      ]),
    );
    expect(directive(policy, 'script-src')).toContain(FIREBASE_SDK_CDN);
    expect(FIREBASE_SDK_CDN).toBe('https://www.gstatic.com/firebasejs/13.4.0/');
    // The versioned SDK path only: never the whole of gstatic, never a wildcard.
    expect(directive(policy, 'script-src')).not.toContain('https://www.gstatic.com');
    expect(policy).not.toMatch(/\*\.googleapis\.com|\*\.gstatic\.com/);
    expect(directive(policy, 'worker-src')).toContain("'self'");
  });

  it('keeps the protections that do not depend on the environment', () => {
    const policy = buildContentSecurityPolicy(PROD);

    expect(directive(policy, 'frame-ancestors')).toEqual(["'none'"]);
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'self'"]);
    expect(directive(policy, 'default-src')).toEqual(["'self'"]);
  });
});

describe('the header next.config.js emits in production', () => {
  const env = process.env;

  afterEach(() => {
    process.env = env;
    jest.resetModules();
  });

  it('is the builder output, with no localhost source', async () => {
    process.env = {
      ...env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_API_URL: '/api/v1',
      NEXT_PUBLIC_WS_URL: 'https://api.toofreshtowaste.com',
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const config = require('../../../next.config.js') as {
      headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
    };

    const rules = await config.headers();
    const csp = rules
      .flatMap(rule => rule.headers)
      .find(header => header.key === 'Content-Security-Policy')?.value;

    expect(csp).toBe(buildContentSecurityPolicy(PROD));
    expect(csp).not.toMatch(/localhost/);
  });

  const headerFor = async (env: Record<string, string>): Promise<string | undefined> => {
    process.env = { ...env } as NodeJS.ProcessEnv;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const config = require('../../../next.config.js') as {
      headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
    };
    const rules = await config.headers();
    return rules.flatMap(rule => rule.headers).find(h => h.key === 'Content-Security-Policy')
      ?.value;
  };

  it('in development, keeps the local backend and the localhost image wildcard', async () => {
    const csp = await headerFor({
      ...env,
      NODE_ENV: 'development',
      NEXT_PUBLIC_API_URL: 'http://localhost:3000/api/v1',
    });

    expect(directive(csp ?? '', 'img-src')).toEqual(
      expect.arrayContaining(['http://localhost:3000', 'http://localhost:*']),
    );
  });

  it('turns a wss:// backend URL into its https origin for images and its wss origin for sockets', async () => {
    const csp = await headerFor({
      ...env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_API_URL: '/api/v1',
      NEXT_PUBLIC_WS_URL: 'wss://api.toofreshtowaste.com',
    });

    expect(csp).toBe(buildContentSecurityPolicy(PROD));
  });

  it('lets the Google sign-in pop-up keep its opener, and keeps FedCM blocked', async () => {
    process.env = { ...env, NODE_ENV: 'production', NEXT_PUBLIC_API_URL: '/api/v1' };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const config = require('../../../next.config.js') as {
      headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
    };
    const headers = (await config.headers()).flatMap(rule => rule.headers);
    const value = (key: string) => headers.find(h => h.key === key)?.value;

    // Plain same-origin severs the pop-up the Google button opens.
    expect(value('Cross-Origin-Opener-Policy')).toBe('same-origin-allow-popups');
    // The button runs in its default, non-FedCM mode; FedCM stays off so the
    // passive Chrome Android prompt (6f04aa14) cannot come back.
    expect(value('Permissions-Policy')).toContain('identity-credentials-get=()');
  });
});
