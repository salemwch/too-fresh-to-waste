import { MongoClient } from 'mongodb';

import {
  authorizeRun,
  describeTarget,
  main,
  parseCliArgs,
  RemoteExecutionRefused,
  type CliOptions,
  type Target,
} from '../../scripts/migrations/fix-wrongly-expired-orders';

const ATLAS = 'mongodb+srv://svc:s3cret-pw@cluster0.abc12.mongodb.net/toofreshtowaste'; // gitleaks:allow - fabricated remote URI that proves remote execution is refused
const ATLAS_TARGET = 'cluster0.abc12.mongodb.net/toofreshtowaste';

const target = (uri: string): Target => describeTarget(new MongoClient(uri));
const options = (overrides: Partial<CliOptions> = {}): CliOptions => ({
  execute: false,
  allowRemote: false,
  confirmTarget: undefined,
  ...overrides,
});

describe('fix-wrongly-expired-orders CLI', () => {
  describe('parseCliArgs', () => {
    it('defaults to a dry run with no remote authorisation', () => {
      expect(parseCliArgs([])).toEqual(options());
    });

    it('reads each flag, and ignores the pnpm `--` separator', () => {
      expect(
        parseCliArgs(['--', '--execute', '--allow-remote', `--confirm-target=${ATLAS_TARGET}`]),
      ).toEqual(options({ execute: true, allowRemote: true, confirmTarget: ATLAS_TARGET }));
    });

    it.each([['--excute'], ['--allow_remote'], ['--confirm=x'], ['execute'], ['--dry-run=false']])(
      'rejects %s rather than silently ignoring it',
      arg => {
        expect(() => parseCliArgs(['--execute', arg])).toThrow(`Unknown argument "${arg}".`);
      },
    );
  });

  describe('describeTarget', () => {
    it.each([
      ['mongodb://u:p@localhost:27017/admin?replicaSet=rs0', 'localhost/admin'],
      ['mongodb://127.0.0.1:27017/foodwaste', '127.0.0.1/foodwaste'],
      ['mongodb://[::1]:27017/foodwaste', '::1/foodwaste'],
      ['mongodb://127.0.0.1:27017,localhost:27018/foodwaste', '127.0.0.1,localhost/foodwaste'],
    ])('treats %s as local', (uri, label) => {
      expect(target(uri)).toEqual({ label, isLocal: true });
    });

    it.each([
      [ATLAS, ATLAS_TARGET],
      ['mongodb://db.example.com:27017/foodwaste', 'db.example.com/foodwaste'],
      // A Docker service name resolves to another host: not this machine.
      ['mongodb://mongodb:27017/foodwaste', 'mongodb/foodwaste'],
      // One remote member makes the whole replica set remote.
      ['mongodb://localhost:27017,10.0.0.5:27017/foodwaste', 'localhost,10.0.0.5/foodwaste'],
      // SRV resolves through DNS to any host, whatever name it is given.
      ['mongodb+srv://localhost/foodwaste', 'localhost/foodwaste'],
      ['mongodb+srv://127.0.0.1/foodwaste', '127.0.0.1/foodwaste'],
    ])('treats %s as remote', (uri, label) => {
      expect(target(uri)).toEqual({ label, isLocal: false });
    });

    it('never carries credentials into the label', () => {
      expect(target(ATLAS).label).not.toMatch(/svc|s3cret/);
    });
  });

  describe('authorizeRun', () => {
    const remote = target(ATLAS);
    const local = target('mongodb://localhost:27017/foodwaste');
    const refused = new RemoteExecutionRefused(
      `Refusing to write to remote target ${ATLAS_TARGET}. ` +
        `Re-run with --allow-remote --confirm-target=${ATLAS_TARGET} only if this is intended.`,
    );

    it('allows a dry run anywhere, because it only reads', () => {
      expect(() => authorizeRun(remote, options())).not.toThrow();
    });

    it('allows execution on this machine without extra flags', () => {
      expect(() => authorizeRun(local, options({ execute: true }))).not.toThrow();
    });

    it.each<[string, Partial<CliOptions>]>([
      ['no authorisation at all', {}],
      ['--allow-remote alone', { allowRemote: true }],
      ['--confirm-target alone', { confirmTarget: ATLAS_TARGET }],
      [
        'the wrong database',
        { allowRemote: true, confirmTarget: 'cluster0.abc12.mongodb.net/test' },
      ],
      [
        'the wrong host',
        { allowRemote: true, confirmTarget: 'cluster9.abc12.mongodb.net/toofreshtowaste' },
      ],
      ['a different case', { allowRemote: true, confirmTarget: ATLAS_TARGET.toUpperCase() }],
      ['an empty confirmation', { allowRemote: true, confirmTarget: '' }],
      ['the database name only', { allowRemote: true, confirmTarget: 'toofreshtowaste' }],
    ])('refuses remote execution with %s', (_label, overrides) => {
      expect(() => authorizeRun(remote, options({ execute: true, ...overrides }))).toThrow(refused);
    });

    it('allows remote execution only with both flags and the exact target', () => {
      expect(() =>
        authorizeRun(
          remote,
          options({ execute: true, allowRemote: true, confirmTarget: ATLAS_TARGET }),
        ),
      ).not.toThrow();
    });
  });

  describe('main', () => {
    let connect: jest.SpyInstance;
    const log = { log: jest.fn(), error: jest.fn() };

    beforeEach(() => {
      connect = jest
        .spyOn(MongoClient.prototype, 'connect')
        .mockRejectedValue(new Error('connect must not be reached in this suite'));
      log.log.mockClear();
      log.error.mockClear();
    });

    afterEach(() => {
      connect.mockRestore();
    });

    const output = (): string => [...log.log.mock.calls, ...log.error.mock.calls].flat().join('\n');

    it('refuses remote execution before opening any connection', async () => {
      await expect(main(['--execute'], { DATABASE_URL: ATLAS }, log)).resolves.toBe(1);

      expect(connect).not.toHaveBeenCalled();
      expect(output()).toContain(`Refusing to write to remote target ${ATLAS_TARGET}`);
      expect(output()).not.toMatch(/svc|s3cret/);
    });

    it('refuses a misspelt flag before opening any connection', async () => {
      await expect(
        main(['--execute', '--allow-remote', '--confirm-targett=x'], { DATABASE_URL: ATLAS }, log),
      ).resolves.toBe(1);
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses to run without DATABASE_URL', async () => {
      await expect(main([], {}, log)).resolves.toBe(1);
      expect(connect).not.toHaveBeenCalled();
    });

    it('lets a dry run through to the connection, on any target', async () => {
      await expect(main([], { DATABASE_URL: ATLAS }, log)).rejects.toThrow(
        'connect must not be reached in this suite',
      );
      expect(connect).toHaveBeenCalledTimes(1);
    });
  });
});
