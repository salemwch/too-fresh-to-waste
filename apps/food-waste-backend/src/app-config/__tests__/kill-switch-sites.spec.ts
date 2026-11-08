import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Where the kill switches are enforced, read from the source.
 *
 * Accounts are created in several places, and only the public ones must obey
 * FEATURE_NEW_SIGNUPS / FEATURE_GOOGLE_SIGNUP. A new creation call fails here
 * until it is listed below as public (with its gate) or as a server-side
 * workflow that sign-up switches must never block (admin, invitation, seed).
 * The real HTTP behaviour of each public path is
 * `kill-switches.integration.spec.ts`.
 */

const SRC = join(__dirname, '..', '..');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'test' ? [] : sourceFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });

const FILES = sourceFiles(SRC).map(path => ({
  file: relative(SRC, path).split(sep).join('/'),
  text: readFileSync(path, 'utf8'),
}));

/** A call that writes a new user document. */
const CREATION_CALL =
  /\b(?:usersService\.create|userModel\.create|new this\.userModel|usersService\.createGoogleUser|usersService\.linkGoogleToSquattedAccount|usersService\.createGoogleMerchant|usersService\.takeOverPendingMerchant|usersService\.createLocationManager|authService\.register)\(/g;

/** The first statement of AuthService.register, before the email lookup. */
const REGISTER_GATE =
  /async register\([^)]*\)[^{]*\{\s*(?:\/\/[^\n]*\s*)*assertSignupOpen\(this\.configService, 'email'\)/;

/** `gateIn`: the file holding the gate, when it is not the calling file. */
type Site = { kind: 'public'; gate: RegExp; gateIn?: string } | { kind: 'internal'; why: string };

const SITES: Record<string, Site> = {
  'auth/auth.controller.ts authService.register(': {
    kind: 'public',
    gate: REGISTER_GATE,
    gateIn: 'auth/auth.service.ts',
  },
  'auth/auth.service.ts usersService.create(': { kind: 'public', gate: REGISTER_GATE },
  'users/user.controller.ts usersService.create(': {
    kind: 'public',
    gate: /@UseGuards\(SignupOpenGuard\)/,
  },
  'auth/services/google-auth.service.ts usersService.createGoogleUser(': {
    kind: 'public',
    gate: /assertSignupOpen\(this\.configService, 'google'\)/,
  },
  'auth/services/google-auth.service.ts usersService.linkGoogleToSquattedAccount(': {
    kind: 'public',
    gate: /assertSignupOpen\(this\.configService, 'google'\)/,
  },
  // POST /auth/google/merchant-signup: a new merchant, or the take-over of a
  // never-verified one (a sign-up too, as for the consumer case above).
  'auth/services/google-auth.service.ts usersService.createGoogleMerchant(': {
    kind: 'public',
    gate: /assertSignupOpen\(this\.configService, 'google'\)/,
  },
  'auth/services/google-auth.service.ts usersService.takeOverPendingMerchant(': {
    kind: 'public',
    gate: /assertSignupOpen\(this\.configService, 'google'\)/,
  },
  'admin/services/driver-management.service.ts userModel.create(': {
    kind: 'internal',
    why: 'an administrator onboards a driver',
  },
  'admin/services/team-management.service.ts userModel.create(': {
    kind: 'internal',
    why: 'an administrator adds a team member',
  },
  'organizations/organizations-invitation.service.ts usersService.createLocationManager(': {
    kind: 'internal',
    why: 'an invited location manager accepts an invitation',
  },
  'seeds/seed-admin.ts usersService.create(': {
    kind: 'internal',
    why: 'the first administrator, created by hand',
  },
  'users/user.service.ts new this.userModel(': {
    kind: 'internal',
    why: 'inside UsersService.create / saveGoogleUser / createLocationManager, gated by their callers',
  },
};

const found = FILES.flatMap(({ file, text }) =>
  [...text.matchAll(CREATION_CALL)].map(match => `${file} ${match[0]}`),
);

describe('user creation sites and the sign-up switches', () => {
  it('finds the creation calls it is meant to read (an empty scan passes vacuously)', () => {
    expect(found.length).toBeGreaterThanOrEqual(Object.keys(SITES).length);
  });

  it('lists every place a user is created as public or internal', () => {
    const unlisted = [...new Set(found)].filter(site => !(site in SITES));
    expect(unlisted).toEqual([]);
  });

  it('every listed site still exists (a stale entry hides nothing)', () => {
    const stale = Object.keys(SITES).filter(site => !found.includes(site));
    expect(stale).toEqual([]);
  });

  it.each(Object.entries(SITES).filter(([, site]) => site.kind === 'public'))(
    '%s obeys the sign-up switches',
    (key, site) => {
      const file = site.kind === 'public' && site.gateIn ? site.gateIn : key.split(' ')[0];
      const text = FILES.find(f => f.file === file)?.text ?? '';
      expect(site.kind === 'public' && site.gate.test(text)).toBe(true);
    },
  );

  it.each(Object.entries(SITES).filter(([, site]) => site.kind === 'internal'))(
    '%s never reads a sign-up switch (an incident must not stop it)',
    key => {
      const file = key.split(' ')[0];
      const text = FILES.find(f => f.file === file)?.text ?? '';
      expect(text).not.toMatch(/assertSignupOpen|signupRefusal|SignupOpenGuard/);
    },
  );
});

describe('the delivery switch stops creation only', () => {
  const readers = FILES.filter(({ text }) => text.includes('KillSwitch.DELIVERY_ORDERS')).map(
    ({ file }) => file,
  );

  it('is read by order creation and the features endpoint, nowhere else', () => {
    // Tracking, cancel, driver steps, support, refunds and payment retry of an
    // order already placed must never read it.
    expect(readers.sort()).toEqual([
      'app-config/app-config.controller.ts',
      'orders/order.service.ts',
    ]);
  });

  it('is read once in OrdersService, inside create()', () => {
    const text = FILES.find(f => f.file === 'orders/order.service.ts')?.text ?? '';
    const uses = text.split('KillSwitch.DELIVERY_ORDERS').length - 1;
    expect(uses).toBe(1);

    const at = text.indexOf('KillSwitch.DELIVERY_ORDERS');
    const enclosing = [...text.slice(0, at).matchAll(/\n {2}(?:async )?(\w+)\(/g)].pop()?.[1];
    expect(enclosing).toBe('create');
  });
});
