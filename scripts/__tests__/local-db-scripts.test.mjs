// The scripts that read the local MongoDB credentials (test-db-local.sh,
// mutate-changed.sh), run for real against a fixture env file and stand-in
// commands. Each test executes the shell, so a mask dropped from the set, a
// credential put back on a command line, or a listing that skips a renamed
// file fails here rather than in a terminal or an agent transcript.
// Before anything spawns git: see git-isolation.mjs.
import './git-isolation.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { survivorLines } from '../mutation-survivors.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * Forward slashes: the paths are spliced into bash source.
 * @param {string} path
 */
const posix = path => path.replaceAll('\\', '/');
const LIB = posix(join(SCRIPTS, 'local-db-env.sh'));
const LISTING = posix(join(SCRIPTS, 'changed-backend-files.sh'));

/** Characters encodeURIComponent changes, so raw and encoded differ. */
const USER = 'us er+1';
const USER_ENCODED = 'us%20er%2B1';
const PASSWORD = 'p@ss:w/rd.*';
const PASSWORD_ENCODED = 'p%40ss%3Aw%2Frd.*';
/** The docker-compose Redis password, from the same root .env. */
const REDIS_PW = 'r3d!s pw';

const dirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'local-db-scripts-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

/**
 * An env file as the root .env holds the credentials (quoted, CRLF). `redis`
 * null leaves out REDIS_PASSWORD.
 */
function envFile(user, password, redis = REDIS_PW) {
  const file = join(tempDir(), '.env');
  const redisLine = redis === null ? '' : `REDIS_PASSWORD="${redis}"\r\n`;
  writeFileSync(
    file,
    `OTHER=1\r\nMONGO_ROOT_USERNAME="${user}"\r\nMONGO_ROOT_PASSWORD=${password}\r\n${redisLine}`,
  );
  return posix(file);
}

/** A directory of stand-in commands, each a bash script, to put first on PATH. */
function shims(commands) {
  const dir = tempDir();
  for (const [name, body] of Object.entries(commands)) {
    const file = join(dir, name);
    writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(file, 0o755);
  }
  return dir;
}

/**
 * A stand-in Redis in a process of its own (spawnSync blocks this one's event
 * loop, so a server here would never answer): it gives `replies` in order,
 * one per command received. Resolves to its port.
 */
const servers = [];
async function fakeRedis(replies) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const replies = JSON.parse(process.env.REPLIES);
       require('net').createServer(c => c.on('data', d => {
         const n = (d.toString().match(/^\\*\\d+\\r$/gm) ?? []).length;
         for (let i = 0; i < n; i++) c.write((replies.shift() ?? '-ERR none left') + '\\r\\n');
       })).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`,
    ],
    { env: { ...process.env, REPLIES: JSON.stringify(replies) } },
  );
  servers.push(child);
  let stderr = '';
  child.stderr.on('data', d => (stderr += d));
  const port = await new Promise((resolve, reject) => {
    child.stdout.once('data', d => resolve(String(d).trim()));
    child.once('exit', code => reject(new Error(`fake Redis exited (${code}): ${stderr}`)));
  });
  return port;
}
after(() => servers.forEach(child => child.kill()));

/** A port nothing listens on. */
async function closedPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return String(port);
}

const REDIS_OK = ['+OK', '+PONG'];
/** What the password-less Valkey on 6379 answered on 2026-11-01. */
const REDIS_NO_PASSWORD = [
  '-ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?',
  '+PONG',
];

function bash(source, env = {}) {
  const result = spawnSync('bash', ['-c', source], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/**
 * A Windows path as Git Bash reads it in PATH, where `C:` would split on the colon.
 * @param {string} path
 */
const bashPath = path =>
  posix(path).replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);

/**
 * Puts the stand-ins first on PATH, and stops unless each name now resolves
 * to its stand-in: the real pnpm or npx must never run from here.
 * @param {string} dir
 * @param {string[]} names
 */
const withPath = (dir, names) => {
  const checks = names
    .map(
      name =>
        `[ "$(command -v ${name})" = "${bashPath(dir)}/${name}" ] || { echo "no stand-in for ${name}"; exit 99; }; `,
    )
    .join('');
  return `export PATH="${bashPath(dir)}:$PATH"; ${checks}`;
};

/** What a stand-in prints: every form of both credentials, the way a driver error could. */
const LEAKS =
  'echo "uri=$MONGO_TEST_URI"; echo "raw $FIXTURE_USER: $FIXTURE_PASSWORD"; echo "redis $REDIS_PASSWORD"';
const FIXTURE = { FIXTURE_USER: USER, FIXTURE_PASSWORD: PASSWORD };

/** @param {string} output */
function assertMasked(output) {
  for (const secret of [PASSWORD, PASSWORD_ENCODED, `${USER}:`, `${USER_ENCODED}:`, REDIS_PW]) {
    assert.ok(!output.includes(secret), `"${secret}" reached the output:\n${output}`);
  }
}

describe('local-db-env.sh', () => {
  it('masks the password raw and encoded, and the username raw and encoded in a URI', () => {
    const { status, output } = bash(`. "${LIB}"; local_db_masks "$U" "$P" "$UE" "$PE"`, {
      U: USER,
      P: PASSWORD,
      UE: USER_ENCODED,
      PE: PASSWORD_ENCODED,
    });

    assert.equal(status, 0, output);
    assert.deepEqual(
      output.split('\n').filter(Boolean).sort(),
      [PASSWORD_ENCODED, PASSWORD, `${USER_ENCODED}:`, `${USER}:`].sort(),
    );
  });

  it('gives no mask for an empty value, so never one that is only a colon', () => {
    const { status, output } = bash(`. "${LIB}"; local_db_masks "" "pw" "" "pw"`);

    assert.equal(status, 0, output);
    assert.deepEqual(output.split('\n').filter(Boolean), ['pw', 'pw']);
  });

  it('builds the test URI from the encoded credentials', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env && echo "$MONGO_TEST_URI"`, {
      ENV_FILE: envFile(USER, PASSWORD),
    });

    assert.equal(status, 0, output);
    assert.equal(
      output.trim(),
      `mongodb://${USER_ENCODED}:${PASSWORD_ENCODED}@localhost:27017/admin?replicaSet=rs0&directConnection=true`,
    );
  });

  // F-10: `encode` used to pass the raw password as an argument of node.
  it('never puts a credential on the command line of a process it starts', () => {
    const log = join(tempDir(), 'argv.log');
    const realNode = posix(process.execPath);
    const dir = shims({
      node: `printf '%s\\n' "$@" >> "${posix(log)}"\nexec "${realNode}" "$@"`,
    });

    const { status, output } = bash(`${withPath(dir, ['node'])}. "${LIB}"; load_local_db_env`, {
      ENV_FILE: envFile(USER, PASSWORD),
    });

    assert.equal(status, 0, output);
    const argv = readFileSync(log, 'utf8');
    assert.ok(argv.length > 0, 'the stand-in node was not called');
    for (const secret of [USER, PASSWORD, USER_ENCODED, PASSWORD_ENCODED]) {
      assert.ok(!argv.includes(secret), `"${secret}" was on a command line`);
    }
  });

  it('takes the Redis password from the same env file', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env && echo "$REDIS_PASSWORD"`, {
      ENV_FILE: envFile(USER, PASSWORD),
      REDIS_TEST_PASSWORD: '',
    });

    assert.equal(status, 0, output);
    assert.equal(output.trim(), REDIS_PW);
  });

  it('lets REDIS_TEST_PASSWORD point the suites at another Redis', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env && echo "$REDIS_PASSWORD"`, {
      ENV_FILE: envFile(USER, PASSWORD),
      REDIS_TEST_PASSWORD: 'other',
    });

    assert.equal(status, 0, output);
    assert.equal(output.trim(), 'other');
  });

  it('refuses an env file with no Redis password, naming it', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env`, {
      ENV_FILE: envFile(USER, PASSWORD, null),
      REDIS_TEST_PASSWORD: '',
    });

    assert.equal(status, 2);
    assert.match(output, /REDIS_PASSWORD missing in/);
  });

  it('masks the Redis password too', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env && printf '%s\n' "$MASKS"`, {
      ENV_FILE: envFile(USER, PASSWORD),
      REDIS_TEST_PASSWORD: '',
    });

    assert.equal(status, 0, output);
    assert.ok(output.split('\n').includes(REDIS_PW), output);
  });

  it('refuses an env file with no username, rather than masking every colon', () => {
    const { status, output } = bash(`. "${LIB}"; load_local_db_env`, {
      ENV_FILE: envFile('', PASSWORD),
    });

    assert.equal(status, 2);
    assert.match(output, /MONGO_ROOT_USERNAME/);
  });
});

describe('test-db-local.sh', () => {
  it('masks every form of the credentials in what the suites print', async () => {
    const dir = shims({ pnpm: LEAKS });

    const { status, output } = bash(
      `${withPath(dir, ['pnpm'])}bash "${posix(join(SCRIPTS, 'test-db-local.sh'))}"`,
      {
        ...FIXTURE,
        LOCAL_DB_ENV_FILE: envFile(USER, PASSWORD),
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: await fakeRedis(REDIS_OK),
      },
    );

    assert.equal(status, 0, output);
    assert.match(output, /uri=mongodb:\/\/\*\*\*\*\*\*@localhost/);
    assertMasked(output);
  });
});

describe('test-db-local.sh without credentials', () => {
  it('stops with exit 2 before running the suites', () => {
    const dir = shims({ pnpm: 'echo "suites ran"' });

    const { status, output } = bash(
      `${withPath(dir, ['pnpm'])}bash "${posix(join(SCRIPTS, 'test-db-local.sh'))}"`,
      { LOCAL_DB_ENV_FILE: envFile('', PASSWORD) },
    );

    assert.equal(status, 2, output);
    assert.ok(!output.includes('suites ran'), output);
  });
});

describe('test-db-local.sh against the wrong Redis', () => {
  const run = (port, docker) =>
    bash(
      `${withPath(shims({ pnpm: 'echo "suites ran"', docker }), ['pnpm', 'docker'])}bash "${posix(join(SCRIPTS, 'test-db-local.sh'))}"`,
      {
        LOCAL_DB_ENV_FILE: envFile(USER, PASSWORD),
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: port,
      },
    );

  it('stops with exit 2 before the suites, naming the container that holds the port', async () => {
    const { status, output } = run(
      await fakeRedis(REDIS_NO_PASSWORD),
      '[ "$1" = ps ] && echo dp-valkey; exit 0',
    );

    assert.equal(status, 2, output);
    assert.ok(!output.includes('suites ran'), output);
    assert.match(output, /refused the password: ERR AUTH <password> called without any password/);
    assert.match(output, /docker stop dp-valkey && docker start foodwaste-redis/);
  });

  it('says the passwords differ when the project Redis itself refuses it', async () => {
    const { status, output } = run(
      await fakeRedis(['-WRONGPASS invalid username-password pair', '-NOAUTH']),
      '[ "$1" = ps ] && echo foodwaste-redis; exit 1',
    );

    assert.equal(status, 2, output);
    assert.ok(!output.includes('suites ran'), output);
    assert.match(output, /WRONGPASS/);
    assert.match(
      output,
      /foodwaste-redis is running on \d+: its --requirepass and REDIS_PASSWORD differ/,
    );
    assert.ok(!output.includes('docker stop foodwaste-redis'), output);
  });

  it('stops with exit 2 on a REDIS_PORT that is not a port', () => {
    const { status, output } = run('63 79', 'exit 1');

    assert.equal(status, 2, output);
    assert.ok(!output.includes('suites ran'), output);
    assert.match(output, /REDIS_PORT is not a port: 63 79/);
  });

  it('stops with exit 2 when nothing listens, and says how to start it', async () => {
    const { status, output } = run(await closedPort(), 'exit 1');

    assert.equal(status, 2, output);
    assert.ok(!output.includes('suites ran'), output);
    assert.match(output, /unreachable \(ECONNREFUSED\)/);
    assert.match(output, /docker compose up -d redis/);
  });

  it('never puts the Redis password on a command line', async () => {
    const log = join(tempDir(), 'argv.log');
    const realNode = posix(process.execPath);
    const dir = shims({
      node: `printf '%s\n' "$@" >> "${posix(log)}"
exec "${realNode}" "$@"`,
      pnpm: 'echo "suites ran"',
    });

    const { status, output } = bash(
      `${withPath(dir, ['node', 'pnpm'])}bash "${posix(join(SCRIPTS, 'test-db-local.sh'))}"`,
      {
        LOCAL_DB_ENV_FILE: envFile(USER, PASSWORD),
        REDIS_TEST_PASSWORD: PASSWORD,
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: await fakeRedis(REDIS_OK),
      },
    );

    assert.equal(status, 0, output);
    assert.match(output, /suites ran/);
    assert.ok(
      !readFileSync(log, 'utf8').includes(PASSWORD),
      'the Redis password was on a command line',
    );
  });
});

describe('mutate-changed.sh', () => {
  const SCRIPT = posix(join(SCRIPTS, 'mutate-changed.sh'));
  /*
   * A db run stops early, exit 0, when no integration spec relates to the files
   * or was changed by the branch. A made-up file let these tests pass only on a
   * branch that changed a backend spec, and fail on master: a real file with a
   * spec of its own keeps them off the branch's state. Migrations are never
   * removed, so this one stays.
   */
  const DB_RELATED_FILE = 'src/database/migrations/20261122-03-open-votes-close-at-season-end.ts';

  it('masks every form of the credentials in what Stryker prints (STRYKER_SUITE=db)', async () => {
    const dir = shims({ npx: `${LEAKS}; exit 1` });

    const { status, output } = bash(
      `${withPath(dir, ['npx'])}bash "${SCRIPT}" ${DB_RELATED_FILE}`,
      {
        ...FIXTURE,
        STRYKER_SUITE: 'db',
        MUTATE_WHOLE_FILE: '1',
        // Its own base: CI checks out two commits, with no origin/master to diff against.
        MUTATE_BASE: 'HEAD',
        LOCAL_DB_ENV_FILE: envFile(USER, PASSWORD),
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: await fakeRedis(REDIS_OK),
      },
    );

    assert.equal(status, 1, output);
    assert.match(output, /Stryker failed/);
    assert.match(output, /uri=mongodb:\/\/\*\*\*\*\*\*@localhost/);
    assertMasked(output);
  });

  // BV-2: it used to mask `:` alone for an empty username, every colon of the output.
  it('stops with exit 2 before Stryker when a credential is missing (STRYKER_SUITE=db)', () => {
    const dir = shims({ npx: 'echo "stryker ran"' });

    const { status, output } = bash(
      `${withPath(dir, ['npx'])}bash "${SCRIPT}" ${DB_RELATED_FILE}`,
      {
        STRYKER_SUITE: 'db',
        MUTATE_WHOLE_FILE: '1',
        // Its own base: CI checks out two commits, with no origin/master to diff against.
        MUTATE_BASE: 'HEAD',
        LOCAL_DB_ENV_FILE: envFile('', PASSWORD),
      },
    );

    assert.equal(status, 2, output);
    assert.ok(!output.includes('stryker ran'), output);
  });

  it('hands Stryker the changed ranges, not the files (a new file is changed throughout)', () => {
    const dir = shims({ npx: 'echo "npx $*"; exit 1' });

    const { output } = bash(
      `${withPath(dir, ['npx'])}bash "${SCRIPT}" src/no-such-file-for-this-test.ts`,
      {
        MUTATE_BASE: 'HEAD',
      },
    );

    assert.match(output, /1 changed range\(s\)/);
    assert.match(output, /npx stryker run --mutate src\/no-such-file-for-this-test\.ts( |$)/m);
  });

  /** A report as Stryker's incremental mode writes it: this run's file and an older run's. */
  const mutant = (status, line, mutatorName = 'BooleanLiteral') => ({
    status,
    mutatorName,
    replacement: 'false',
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  });
  const REPORT = {
    files: {
      'src/no-such-file-for-this-test.ts': {
        mutants: [mutant('Survived', 3), mutant('NoCoverage', 9), mutant('Killed', 4)],
      },
      'src/older-run-store-page-revalidation.ts': { mutants: [mutant('Survived', 7)] },
    },
  };

  it('lists the survivors of the files this run mutated, not those an older run left in the report', () => {
    const fixture = join(tempDir(), 'report.json');
    writeFileSync(fixture, JSON.stringify(REPORT));
    const dir = shims({
      npx: 'mkdir -p "$(dirname "$STRYKER_REPORT")"; cp "$REPORT_FIXTURE" "$STRYKER_REPORT"; echo "wrote $STRYKER_REPORT"',
    });

    const { status, output } = bash(
      `${withPath(dir, ['npx'])}bash "${SCRIPT}" src/no-such-file-for-this-test.ts`,
      { MUTATE_BASE: 'HEAD', REPORT_FIXTURE: posix(fixture) },
    );
    const written = /wrote (\S+)/.exec(output)?.[1];
    if (written) rmSync(join(SCRIPTS, '..', 'apps/food-waste-backend', written), { force: true });

    assert.equal(status, 0, output);
    assert.match(output, /^Survived src\/no-such-file-for-this-test\.ts:3 BooleanLiteral: false$/m);
    assert.match(output, /^NoCoverage src\/no-such-file-for-this-test\.ts:9 /m);
    assert.ok(!output.includes('older-run-store-page-revalidation'), output);
    assert.ok(!output.includes(':4 '), output);
  });

  it('keeps only the survivors inside the changed lines of a file mutated by range', () => {
    const lines = survivorLines(REPORT, [
      'src/no-such-file-for-this-test.ts:1-3',
      'src\\no-such-file-for-this-test.ts:20-30',
    ]);

    assert.deepEqual(lines, ['Survived src/no-such-file-for-this-test.ts:3 BooleanLiteral: false']);
  });

  // Several mutants share a line: "65 ConditionalExpression: true" named the
  // whole condition or the comparison inside its callback, and a hand check
  // of the wrong one read as Stryker being wrong (2026-12-05).
  it('names the exact code a survivor replaced when the report holds the source', () => {
    const source = ['const a = 1;', 'if (list.some(x => x.key === key)) {', ''].join('\n');
    const lines = survivorLines(
      {
        files: {
          'src/with-source.ts': {
            source,
            mutants: [
              {
                status: 'Survived',
                mutatorName: 'ConditionalExpression',
                replacement: 'true',
                location: { start: { line: 2, column: 20 }, end: { line: 2, column: 33 } },
              },
              {
                status: 'NoCoverage',
                mutatorName: 'BlockStatement',
                replacement: '{}',
                location: { start: { line: 1, column: 1 }, end: { line: 2, column: 4 } },
              },
            ],
          },
        },
      },
      ['src/with-source.ts'],
    );

    assert.deepEqual(lines, [
      'Survived src/with-source.ts:2:20 ConditionalExpression: x.key === key -> true',
      'NoCoverage src/with-source.ts:1:1 BlockStatement: const a = 1; if -> {}',
    ]);
  });

  it('says so when no mutant of the mutated files survived, and fails on a missing report', () => {
    const { status, output } = bash(
      `node "${posix(join(SCRIPTS, 'mutation-survivors.mjs'))}" "$F" src/older-run-x.ts`,
      { F: posix(join(tempDir(), 'r.json')) },
    );
    assert.notEqual(status, 0, output);

    const fixture = join(tempDir(), 'report.json');
    writeFileSync(fixture, JSON.stringify(REPORT));
    const empty = bash(
      `node "${posix(join(SCRIPTS, 'mutation-survivors.mjs'))}" "${posix(fixture)}" src/not-in-report.ts`,
    );
    assert.equal(empty.status, 0, empty.output);
    assert.equal(empty.output.trim(), 'No surviving mutants.');
  });

  // RG-6: without a merge base only the working tree would be compared.
  it('stops with exit 2 when there is no merge base', () => {
    const { status, output } = bash(`bash "${SCRIPT}"`, {
      MUTATE_BASE: 'refs/heads/no-such-branch-for-this-test',
    });

    assert.equal(status, 2, output);
    assert.match(output, /no merge base with refs\/heads\/no-such-branch-for-this-test/);
  });
});

describe('changed_backend_files', () => {
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (root, path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const SRC = 'apps/food-waste-backend/src';

  /** A repository whose `main` holds one service, and a branch off it. */
  function repo() {
    const root = tempDir();
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'config', 'commit.gpgsign', 'false');
    write(root, `${SRC}/old/name.service.ts`, 'export const a = 1;\n'.repeat(20));
    write(root, `${SRC}/kept.service.ts`, 'export const k = 1;\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'checkout', '-q', '-b', 'branch');
    return root;
  }

  const list = (root, base = 'main') =>
    bash(`. "${LISTING}"; changed_backend_files "${posix(root)}" "${base}"`);

  it('lists a file renamed and edited on the branch under its new name', () => {
    const root = repo();
    mkdirSync(join(root, SRC, 'new'), { recursive: true });
    git(root, 'mv', `${SRC}/old/name.service.ts`, `${SRC}/new/name.service.ts`);
    write(
      root,
      `${SRC}/new/name.service.ts`,
      `${'export const a = 1;\n'.repeat(20)}export const b = 2;\n`,
    );
    git(root, 'commit', '-q', '-am', 'rename and edit');

    const { status, output } = list(root);

    assert.equal(status, 0, output);
    assert.deepEqual(output.split('\n').filter(Boolean), ['src/new/name.service.ts']);
  });

  it('lists committed, unstaged and untracked sources, and leaves specs and modules out', () => {
    const root = repo();
    write(root, `${SRC}/committed.service.ts`, 'export const c = 1;\n');
    write(root, `${SRC}/committed.service.spec.ts`, 'test;\n');
    write(root, `${SRC}/thing.module.ts`, 'export class M {}\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'add');
    write(root, `${SRC}/kept.service.ts`, 'export const k = 2;\n');
    write(root, `${SRC}/untracked.util.ts`, 'export const u = 1;\n');

    const { status, output } = list(root);

    assert.equal(status, 0, output);
    assert.deepEqual(output.split('\n').filter(Boolean), [
      'src/committed.service.ts',
      'src/kept.service.ts',
      'src/untracked.util.ts',
    ]);
  });

  const ranges = (root, files, base = 'main') =>
    bash(`. "${LISTING}"; changed_line_ranges "${posix(root)}" "${base}" ${files.join(' ')}`);
  const lines = (count, value) =>
    Array.from({ length: count }, (_, i) => `export const v${i} = ${value};\n`).join('');

  it('gives only the changed lines of a tracked file, committed and unstaged alike', () => {
    const root = repo();
    const file = `${SRC}/old/name.service.ts`;
    const base = 'export const a = 1;\n'.repeat(20).split('\n');
    base[2] = 'export const a = 3;';
    write(root, file, base.join('\n'));
    git(root, 'commit', '-q', '-am', 'edit line 3');
    base[14] = 'export const a = 15;';
    base[15] = 'export const a = 16;';
    write(root, file, base.join('\n'));

    const { status, output } = ranges(root, ['src/old/name.service.ts']);

    assert.equal(status, 0, output);
    assert.deepEqual(output.split('\n').filter(Boolean), [
      'src/old/name.service.ts:3-3',
      'src/old/name.service.ts:15-16',
    ]);
  });

  it('gives an untracked file whole, and nothing for a deletion or an unchanged file', () => {
    const root = repo();
    write(root, `${SRC}/old/name.service.ts`, 'export const a = 1;\n'.repeat(18));
    write(root, `${SRC}/fresh.util.ts`, lines(3, 1));

    const { status, output } = ranges(root, [
      'src/old/name.service.ts',
      'src/kept.service.ts',
      'src/fresh.util.ts',
    ]);

    assert.equal(status, 0, output);
    assert.deepEqual(output.split('\n').filter(Boolean), ['src/fresh.util.ts']);
  });

  it('returns 2 for the ranges when the base has no merge base with HEAD', () => {
    const { status, output } = ranges(repo(), ['src/kept.service.ts'], 'no-such-base');

    assert.equal(status, 2);
    assert.match(output, /no merge base with no-such-base/);
  });

  it('returns 2 when the base has no merge base with HEAD', () => {
    const { status, output } = list(repo(), 'no-such-base');

    assert.equal(status, 2);
    assert.match(output, /no merge base with no-such-base/);
  });
});
