import { dirname } from 'node:path';

/**
 * GHSA-qmhq-mh7j-xr7c (critical, 2026-12): before MongoDB Node.js driver
 * 7.8.0, a `mongodb+srv://` connection string follows a crafted SRV record to a
 * host outside the cluster's domain, and TLS does not stop it (the certificate
 * is checked against the host it was redirected to). A `mongodb://` string
 * listing the hosts makes no SRV lookup and is not affected.
 *
 * Mongoose 8 pins driver 6.x, so until the backend moves to Mongoose 9 (driver
 * 7.x) the advisory's own workaround is enforced here: every connection the app
 * and the release step make refuses `mongodb+srv://`. The refusal lifts by
 * itself once the driver Mongoose loads is 7.8.0 or later.
 * `docs/decisions/dependency-history.md`, 2026-12-09.
 */
export const SRV_SAFE_DRIVER_VERSION = '7.8.0';

const SRV_SCHEME = /^\s*mongodb\+srv:\/\//i;

/** The version of the driver Mongoose loads (not the backend's own copy). */
export function mongooseDriverVersion(): string {
  // Resolved from Mongoose's own directory: the copy it imports is the one
  // that opens the app's connections.
  const driverManifest = require.resolve('mongodb/package.json', {
    paths: [dirname(require.resolve('mongoose'))],
  });
  const { version } = require(driverManifest) as { version: string };
  return version;
}

/**
 * Whether `version` (x.y.z) is at least `minimum` (x.y.z). A prerelease of the
 * minimum (`7.8.0-rc.1`) is below it, as semver orders them: it is not the
 * release that carries the fix.
 */
export function isAtLeast(version: string, minimum: string): boolean {
  const [core = '', prerelease] = version.trim().split('-', 2);
  const parts = (v: string): number[] => v.split('.').map(part => Number.parseInt(part, 10) || 0);
  const have = parts(core);
  const need = parts(minimum);
  for (let i = 0; i < need.length; i += 1) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) {
      return a > b;
    }
  }
  return prerelease === undefined;
}

/**
 * Why this connection string is refused, or null when it may be used. Never
 * echoes the string: it carries the database password.
 */
export function srvConnectionRefusal(
  url: string,
  driverVersion: string = mongooseDriverVersion(),
): string | null {
  if (!SRV_SCHEME.test(url) || isAtLeast(driverVersion, SRV_SAFE_DRIVER_VERSION)) {
    return null;
  }
  return (
    `DATABASE_URL is a mongodb+srv:// string, which MongoDB driver ${driverVersion} resolves ` +
    `unsafely (GHSA-qmhq-mh7j-xr7c, fixed in ${SRV_SAFE_DRIVER_VERSION}). Use the standard ` +
    'mongodb:// connection string that lists the hosts (Atlas: Connect > Drivers > the ' +
    'standard connection string); see docs/decisions/dependency-history.md, 2026-12-09.'
  );
}

/** Returns the connection string, or throws when `srvConnectionRefusal` refuses it. */
export function assertSafeDatabaseUrl(url: string): string {
  const refusal = srvConnectionRefusal(url);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  return url;
}
