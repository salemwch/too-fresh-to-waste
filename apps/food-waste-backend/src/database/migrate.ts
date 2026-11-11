/**
 * The release step: brings the database in line with this version's code
 * before the version starts (database/migration-runner.ts).
 *
 * Production runs it in the container's start command, once per instance and
 * before PM2 starts any worker (Dockerfile CMD): a non-zero exit stops the new
 * version from starting, and Render keeps the previous one serving. By hand:
 *
 *   pnpm --filter @foodwaste/backend db:migrate:status        # read-only
 *   pnpm --filter @foodwaste/backend db:migrate               # apply
 *   pnpm --filter @foodwaste/backend db:migrate --allow-large-index-builds
 *
 * Environment: DATABASE_URL (required); MIGRATE_AUTO_INDEX_MAX_DOCS (default
 * 100000); MIGRATE_ALLOW_LARGE_INDEX_BUILDS=true for the flag above;
 * MFA_SECRETS_AT_REST and MFA_ENCRYPTION_KEY(_PREVIOUS) for the two-step
 * release step (release-steps/mfa-secrets-at-rest.ts). `--status` reads them
 * from the shell that runs it, not from the deployed service, and its release
 * step counts are taken before the pending migrations; it says both.
 */
import mongoose from 'mongoose';

import { runMigrations, type RunResult } from './migration-runner';
import { MIGRATIONS } from './migrations';
import { RELEASE_STEPS } from './release-steps';
import { redactDatabaseUrl, registerAllModels, resolveDatabaseUrl } from './schema-registry';

const DEFAULT_MAX_DOCS = 100_000;

const log = (line: string): void => {
  process.stdout.write(`[release] ${line}\n`);
};

function maxDocsToBuild(): number {
  const raw = process.env['MIGRATE_AUTO_INDEX_MAX_DOCS'];
  const value = raw === undefined || raw === '' ? DEFAULT_MAX_DOCS : Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`MIGRATE_AUTO_INDEX_MAX_DOCS must be a number of documents, got "${raw}"`);
  }
  return value;
}

function report(result: RunResult, dryRun: boolean): void {
  const verb = dryRun ? 'would' : 'did';
  log(
    `Migrations ${verb} run: ${result.migrations.length ? result.migrations.join(', ') : 'none'}`,
  );
  if (dryRun && result.migrations.length > 0 && result.releaseSteps.length > 0) {
    log(
      `  The release step counts above are from before these ${result.migrations.length} pending migration(s): the deploy runs them first.`,
    );
  }
  log(
    `Release steps ${verb} run: ${result.releaseSteps.length ? result.releaseSteps.join(', ') : 'none'}`,
  );
  log(`Indexes ${verb} create: ${result.indexesCreated.length}`);
  for (const line of result.indexesCreated) {
    log(`  + ${line}`);
  }
  for (const line of result.indexesBlocked) {
    log(`  ! too large to build now: ${line}`);
  }
  for (const line of result.indexesMismatched) {
    log(`  ~ options differ from the schema (needs a migration): ${line}`);
  }
  for (const line of result.errors) {
    log(`ERROR ${line}`);
  }
}

async function main(): Promise<number> {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--status');
  const allowLargeIndexBuilds =
    args.has('--allow-large-index-builds') ||
    process.env['MIGRATE_ALLOW_LARGE_INDEX_BUILDS'] === 'true';
  const url = resolveDatabaseUrl();
  log(`${dryRun ? 'Status (read-only)' : 'Applying'} on ${redactDatabaseUrl(url)}`);
  if (dryRun) {
    log(
      'Release step settings (MFA_SECRETS_AT_REST, MFA_ENCRYPTION_KEY, MFA_ENCRYPTION_KEY_PREVIOUS) are read from this shell, not from the deployed service: set them as the service has them.',
    );
  }

  const connection = await mongoose
    .createConnection(url, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 30_000,
    })
    .asPromise();
  try {
    const result = await runMigrations({
      connection,
      models: registerAllModels(connection),
      migrations: MIGRATIONS,
      releaseSteps: RELEASE_STEPS,
      maxDocsToBuild: maxDocsToBuild(),
      allowLargeIndexBuilds,
      dryRun,
      log,
    });
    report(result, dryRun);
    log(result.ok ? 'Database ready for this version.' : 'Release step failed: not starting.');
    return result.ok ? 0 : 1;
  } finally {
    await connection.close();
  }
}

main().then(
  code => process.exit(code),
  (err: unknown) => {
    log(`ERROR ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
