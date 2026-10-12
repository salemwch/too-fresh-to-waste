import { formatReleaseIdentity, getReleaseIdentity, sentryReleaseName } from './release-identity';

const SHA = '9a123b06c2f1e0d4b5a6978877665544332211ff';

const RENDER_ENV: NodeJS.ProcessEnv = {
  RENDER_GIT_COMMIT: SHA,
  RENDER_GIT_REPO_SLUG: 'too-fresh-to-waste-group/too-fresh-to-waste',
  RENDER_GIT_BRANCH: 'master',
  RENDER_SERVICE_NAME: 'foodwaste-worker',
  RENDER_INSTANCE_ID: 'srv-abc123-hibernate-7f9c',
  PROCESS_ROLE: 'worker',
};

describe('getReleaseIdentity', () => {
  it('reports every identifier Render provides', () => {
    expect(getReleaseIdentity(RENDER_ENV)).toEqual({
      commit: SHA,
      repo: 'too-fresh-to-waste-group/too-fresh-to-waste',
      branch: 'master',
      service: 'foodwaste-worker',
      instance: 'srv-abc123-hibernate-7f9c',
      processRole: 'worker',
    });
  });

  it('reports unknown for every field outside Render (local run, tests)', () => {
    expect(getReleaseIdentity({})).toEqual({
      commit: 'unknown',
      repo: 'unknown',
      branch: 'unknown',
      service: 'unknown',
      instance: 'unknown',
      processRole: 'unknown',
    });
  });

  it('treats whitespace-only values as absent', () => {
    const identity = getReleaseIdentity({ RENDER_GIT_COMMIT: '   ', RENDER_SERVICE_NAME: ' \t ' });
    expect(identity.commit).toBe('unknown');
    expect(identity.service).toBe('unknown');
  });

  it.each([
    ['a short SHA', SHA.slice(0, 8)],
    ['a 39-character value', SHA.slice(0, 39)],
    ['a 41-character value', `${SHA}0`],
    ['a non-hex value', `${SHA.slice(0, 39)}z`],
    ['a branch name', 'master'],
  ])('refuses %s as a commit, so a wrong value can never pass as a release', (_label, value) => {
    expect(getReleaseIdentity({ RENDER_GIT_COMMIT: value }).commit).toBe('unknown');
  });

  it('normalises an upper-case or padded SHA to the canonical lower-case form', () => {
    expect(getReleaseIdentity({ RENDER_GIT_COMMIT: `  ${SHA.toUpperCase()}\n` }).commit).toBe(SHA);
  });

  it('cannot forge a second log line through an identifier containing a newline', () => {
    const identity = getReleaseIdentity({
      RENDER_SERVICE_NAME: 'foodwaste-api\nrelease commit=forged',
    });
    expect(identity.service).not.toMatch(/[\r\n]/);
    expect(formatReleaseIdentity(identity, 1)).not.toMatch(/[\r\n]/);
  });

  it('caps an oversized identifier', () => {
    expect(getReleaseIdentity({ RENDER_INSTANCE_ID: 'x'.repeat(500) }).instance).toHaveLength(120);
  });

  it('reads nothing but the release identifiers, so a secret can never reach the log', () => {
    const secret = 'jwt-secret-value-that-must-never-be-logged';
    const line = formatReleaseIdentity(
      getReleaseIdentity({ ...RENDER_ENV, JWT_SECRET: secret, DATABASE_URL: secret }),
      42,
    );
    expect(line).not.toContain(secret);
  });
});

describe('formatReleaseIdentity', () => {
  it('produces one line naming the commit, service, instance, role and pid', () => {
    expect(formatReleaseIdentity(getReleaseIdentity(RENDER_ENV), 4242)).toBe(
      `release commit=${SHA} repo=too-fresh-to-waste-group/too-fresh-to-waste branch=master ` +
        'service=foodwaste-worker instance=srv-abc123-hibernate-7f9c role=worker pid=4242',
    );
  });
});

describe('sentryReleaseName', () => {
  it('names the release after the commit on Render, so an error traces to the code', () => {
    expect(sentryReleaseName({ ...RENDER_ENV, npm_package_version: '1.0.0' })).toBe(
      `foodwaste-backend@${SHA}`,
    );
  });

  it('lets an explicit SENTRY_RELEASE win', () => {
    expect(sentryReleaseName({ ...RENDER_ENV, SENTRY_RELEASE: ' v2026.10.12-1 ' })).toBe(
      'v2026.10.12-1',
    );
  });

  it('treats an empty SENTRY_RELEASE, as .env.example ships it, as unset', () => {
    expect(sentryReleaseName({ ...RENDER_ENV, SENTRY_RELEASE: '' })).toBe(
      `foodwaste-backend@${SHA}`,
    );
  });

  it.each([
    ['a forward slash', 'feature/x'],
    ['a backslash', 'a\\b'],
    ['a newline', 'v1\nv2'],
    ['a tab', 'v1\tv2'],
    ['a lone period', '.'],
    ['a double period', '..'],
    ['a lone space', ' '],
    ['more than 200 characters', 'x'.repeat(201)],
  ])('ignores a SENTRY_RELEASE with %s, which Sentry would reject', (_label, value) => {
    expect(sentryReleaseName({ ...RENDER_ENV, SENTRY_RELEASE: value })).toBe(
      `foodwaste-backend@${SHA}`,
    );
  });

  it('accepts a SENTRY_RELEASE of exactly 200 characters', () => {
    const name = 'x'.repeat(200);
    expect(sentryReleaseName({ ...RENDER_ENV, SENTRY_RELEASE: name })).toBe(name);
  });

  it('falls back to the package version outside Render, then to 1.0.0', () => {
    expect(sentryReleaseName({ npm_package_version: '1.2.3' })).toBe('foodwaste-backend@1.2.3');
    expect(sentryReleaseName({})).toBe('foodwaste-backend@1.0.0');
  });

  it('never names a release after a malformed commit', () => {
    expect(sentryReleaseName({ RENDER_GIT_COMMIT: 'master' })).toBe('foodwaste-backend@1.0.0');
  });
});
