import { mongo } from 'mongoose';

import {
  MFA_READER_MARKER,
  mfaSecretsAtRestFromEnv,
  mfaVaultFromEnv,
  storedCodeForm,
  storedSecretForm,
  type MfaSecretVault,
  type StoredForm,
} from '../../auth/utils/mfa-secret-vault';
import { armReader } from '../release-markers';

import type { ReleaseStep } from './release-step';

/** Users per bulk write (and per cursor batch). */
const BATCH_SIZE = 200;

/**
 * Server time any one scan of `users` may take: a scan that cannot finish
 * fails the release instead of holding it (the runner renews its lock while a
 * step runs). Far above what the collection needs today.
 */
const SCAN_MAX_TIME_MS = 10 * 60_000;

/**
 * A user holding any two-step value: a secret, a code list with an entry, or
 * a legacy method with either. Matches no user without two-step data.
 */
const HOLDS_TWO_STEP_VALUES = {
  $or: [
    { 'mfaSettings.totpSecret': { $type: 'string' } },
    { 'mfaSettings.pendingTotpSecret': { $type: 'string' } },
    { 'mfaSettings.methods.secret': { $type: 'string' } },
    { 'mfaSettings.methods.backupCodes.0': { $exists: true } },
    { 'mfaSettings.backupCodes.0': { $exists: true } },
  ],
};

/** Emergency tokens: stored by a route that is gone, accepted by nothing (E10). */
const HOLDS_EMERGENCY_TOKENS = { 'mfaSettings.emergencyTokens': { $exists: true } };

interface StoredMfa {
  totpSecret?: unknown;
  pendingTotpSecret?: unknown;
  methods?: unknown;
  backupCodes?: unknown;
}

const SECRET_FIELDS = ['totpSecret', 'pendingTotpSecret'] as const;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;

/**
 * How many stored values each key id holds, and how many are legacy or
 * unreadable; apart, the values of users whose `_id` is not an ObjectId (the
 * app cannot address them: never converted, never guarded). So what the
 * conversion can never change does not keep a key id's count above zero.
 */
interface Census {
  byKeyId: Map<string, number>;
  legacy: number;
  unreadable: number;
  apartUsers: number;
  apartValues: number;
}

function tally(census: Census, form: StoredForm): void {
  if (form.form === 'sealed') {
    census.byKeyId.set(form.keyId, (census.byKeyId.get(form.keyId) ?? 0) + 1);
  } else if (form.form === 'legacy') {
    census.legacy += 1;
  } else if (form.form === 'unreadable') {
    census.unreadable += 1;
  }
}

/**
 * A stored secret's form; with a vault, a sealed one under a configured key
 * that does not open for its account (sealed for another, altered) is
 * `unreadable`: the conversion leaves it, so it is not counted under its key.
 */
function secretForm(value: unknown, userId: string, vault: MfaSecretVault | null): StoredForm {
  const form = storedSecretForm(value);
  if (
    form.form === 'sealed' &&
    vault?.provides(form.keyId) === true &&
    !vault.openTotpSecret(value as string, userId).ok
  ) {
    return { form: 'unreadable' };
  }
  return form;
}

function formsOf(userId: string, mfa: StoredMfa, vault: MfaSecretVault | null): StoredForm[] {
  const forms: StoredForm[] = SECRET_FIELDS.map(field => secretForm(mfa[field], userId, vault));
  for (const method of asArray(mfa.methods)) {
    const object = asObject(method);
    forms.push(secretForm(object?.['secret'], userId, vault));
    for (const entry of asArray(object?.['backupCodes'])) {
      forms.push(storedCodeForm(entry));
    }
  }
  for (const entry of asArray(mfa.backupCodes)) {
    forms.push(storedCodeForm(entry));
  }
  return forms;
}

async function takeCensus(users: mongo.Collection, vault: MfaSecretVault | null): Promise<Census> {
  const census: Census = {
    byKeyId: new Map(),
    legacy: 0,
    unreadable: 0,
    apartUsers: 0,
    apartValues: 0,
  };
  const cursor = users
    .find(HOLDS_TWO_STEP_VALUES, { projection: { mfaSettings: 1 } })
    .batchSize(BATCH_SIZE)
    .maxTimeMS(SCAN_MAX_TIME_MS);
  for await (const user of cursor) {
    const mfa = (user['mfaSettings'] ?? {}) as StoredMfa;
    if (!(user._id instanceof mongo.ObjectId)) {
      census.apartUsers += 1;
      census.apartValues += formsOf('', mfa, null).filter(f => f.form !== 'none').length;
      continue;
    }
    for (const form of formsOf(user._id.toHexString(), mfa, vault)) {
      tally(census, form);
    }
  }
  return census;
}

function report(census: Census, vault: MfaSecretVault, log: (line: string) => void): void {
  const ids = [...census.byKeyId.keys()].sort((a, b) =>
    a === vault.currentKeyId ? -1 : b === vault.currentKeyId ? 1 : a.localeCompare(b),
  );
  for (const id of ids) {
    const role =
      id === vault.currentKeyId ? 'current' : vault.provides(id) ? 'previous' : 'NOT CONFIGURED';
    log(`key ${id} (${role}): ${census.byKeyId.get(id) ?? 0} value(s)`);
  }
  log(`legacy (plaintext secrets, bare code hashes): ${census.legacy} value(s)`);
  if (census.unreadable > 0) {
    log(
      `unreadable (unknown format, or sealed for another account or altered; left as they are): ${census.unreadable} value(s)`,
    );
  }
  if (census.apartUsers > 0) {
    log(
      `${census.apartUsers} user(s) with an _id that is not an ObjectId: ${census.apartValues} value(s), counted apart and left as they are`,
    );
  }
}

/**
 * Key guard: a value under a key id that neither configured key provides
 * fails the release (the old version keeps serving), naming the key id,
 * never the key. Runs whatever the setting, whenever a sealed or peppered
 * value exists (E1): a key changed while the setting is off would otherwise
 * lock those accounts out.
 */
function guardKeys(census: Census, vault: MfaSecretVault): void {
  const unknown = [...census.byKeyId.entries()].filter(([id]) => !vault.provides(id));
  if (unknown.length > 0) {
    const named = unknown.map(([id, count]) => `${count} under key ${id}`).join(', ');
    throw new Error(
      `two-step values stored under a key neither MFA_ENCRYPTION_KEY nor MFA_ENCRYPTION_KEY_PREVIOUS provides (${named}): ` +
        'set the key that wrote them (as MFA_ENCRYPTION_KEY_PREVIOUS during a rotation). Nothing was converted.',
    );
  }
}

/**
 * The fields of one user that change, with the values they hold now (the
 * write is conditional on them) and the values they get. Empty when nothing
 * is left to do. Secrets: plaintext and previous-key ones sealed under the
 * current key. Codes: bare hashes wrapped (an HMAC under the previous key
 * stays: it cannot be re-keyed without the code). Legacy methods: their
 * secret converted, their unused `backupCodes` dropped.
 */
function conversionOf(
  userId: string,
  mfa: StoredMfa,
  vault: MfaSecretVault,
): { expected: Record<string, unknown>; set: Record<string, unknown> } {
  const expected: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const field of SECRET_FIELDS) {
    const value = mfa[field];
    const next = typeof value === 'string' ? vault.resealTotpSecret(value, userId) : null;
    if (next !== null) {
      expected[`mfaSettings.${field}`] = value;
      set[`mfaSettings.${field}`] = next;
    }
  }
  if (Array.isArray(mfa.methods)) {
    const methods = mfa.methods as unknown[];
    let changed = false;
    const next = methods.map(method => {
      const object = asObject(method);
      if (object === null) {
        return method;
      }
      const copy: Record<string, unknown> = { ...object };
      const secret = object['secret'];
      const sealed = typeof secret === 'string' ? vault.resealTotpSecret(secret, userId) : null;
      if (sealed !== null) {
        copy['secret'] = sealed;
        changed = true;
      }
      if (asArray(object['backupCodes']).length > 0) {
        delete copy['backupCodes'];
        changed = true;
      }
      return copy;
    });
    if (changed) {
      expected['mfaSettings.methods'] = methods;
      set['mfaSettings.methods'] = next;
    }
  }
  if (Array.isArray(mfa.backupCodes)) {
    const codes = mfa.backupCodes as unknown[];
    const next = codes.map(entry =>
      typeof entry === 'string' ? vault.upgradeCodeHash(entry) : entry,
    );
    if (next.some((entry, index) => entry !== codes[index])) {
      expected['mfaSettings.backupCodes'] = codes;
      set['mfaSettings.backupCodes'] = next;
    }
  }
  return { expected, set };
}

/** Unsets the retired emergency tokens on every account that has the field, and says how many. */
async function removeEmergencyTokens(
  users: mongo.Collection,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<void> {
  if (dryRun) {
    const count = await users.countDocuments(HOLDS_EMERGENCY_TOKENS, {
      maxTimeMS: SCAN_MAX_TIME_MS,
    });
    log(`would remove emergency tokens from ${count} account(s)`);
    return;
  }
  const result = await users.updateMany(
    HOLDS_EMERGENCY_TOKENS,
    { $unset: { 'mfaSettings.emergencyTokens': '' } },
    { maxTimeMS: SCAN_MAX_TIME_MS },
  );
  log(`emergency tokens (accepted nowhere) removed from ${result.modifiedCount} account(s)`);
}

/** The conversion itself: every addressable user, batched, compare-and-set on what was read. */
async function convert(
  users: mongo.Collection,
  vault: MfaSecretVault,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<void> {
  let toConvert = 0;
  let converted = 0;
  let changedMeanwhile = 0;
  let writes: mongo.AnyBulkWriteOperation[] = [];
  const flush = async (): Promise<void> => {
    if (writes.length === 0) {
      return;
    }
    const result = await users.bulkWrite(writes, { ordered: false });
    converted += result.modifiedCount;
    changedMeanwhile += writes.length - result.matchedCount;
    writes = [];
  };

  const cursor = users
    .find(HOLDS_TWO_STEP_VALUES, { projection: { mfaSettings: 1 } })
    .sort({ _id: 1 })
    .batchSize(BATCH_SIZE)
    .maxTimeMS(SCAN_MAX_TIME_MS);
  for await (const user of cursor) {
    // Counted apart by the census; the app cannot address it.
    if (!(user._id instanceof mongo.ObjectId)) {
      continue;
    }
    const { expected, set } = conversionOf(
      user._id.toHexString(),
      (user['mfaSettings'] ?? {}) as StoredMfa,
      vault,
    );
    if (Object.keys(set).length === 0) {
      continue;
    }
    toConvert += 1;
    if (!dryRun) {
      writes.push({
        updateOne: { filter: { _id: user._id, ...expected }, update: { $set: set } },
      });
      if (writes.length >= BATCH_SIZE) {
        await flush();
      }
    }
  }
  if (dryRun) {
    log(`would convert ${toConvert} account(s) under key ${vault.currentKeyId}`);
    return;
  }
  await flush();
  log(
    `${converted} account(s) converted under key ${vault.currentKeyId}, ${changedMeanwhile} changed meanwhile (the next deploy converts them)`,
  );
  log('remaining:');
  report(await takeCensus(users, vault), vault, log);
}

/**
 * Two-step secrets at rest, converged on every deploy
 * (`.claude/work/merchant-signup-followups.md`, "R1 deploy, reversed" and the
 * second-round findings E1, E2, E5, E10).
 *
 * Reader first (E2): conversion runs only with `MFA_SECRETS_AT_REST` on AND
 * the reader marker found `booted` or `armed` (database/release-markers.ts):
 * a version that reads both forms has booted before this release, so it, not
 * the version before, is what serves while this runs. A `booted` marker is
 * armed here (whatever the setting; not in a dry run), and the app writes
 * sealed values from its next boot. The first deploy of this code therefore
 * converts nothing and the app writes the legacy form, even with the setting
 * on.
 *
 * Every deploy, in order:
 * 1. Key guard (`guardKeys`): with the setting on, always (and a missing key
 *    or the public development key fails it); off, whenever anything sealed
 *    or peppered is stored. Before anything is written.
 * 2. Emergency tokens unset on every account, whatever the setting (E10).
 * 3. With sealing allowed: converts, batched, each user written only while
 *    the fields it changes still hold what was read (the serving version
 *    keeps writing): plaintext and previous-key secrets sealed under the
 *    current key, bare code hashes wrapped, legacy `methods[].backupCodes`
 *    dropped. A user changed meanwhile is left for the next deploy.
 * 4. Logs what each key id still holds: `MFA_ENCRYPTION_KEY_PREVIOUS` can go
 *    once its count is zero (backup codes under it keep it until replaced).
 *
 * Idempotent: a converted value no longer converts. Driver writes:
 * `updatedAt` stays. A dry run (`db:migrate:status`) runs the guard, arms
 * nothing and says what it would do.
 */
export const mfaSecretsAtRest: ReleaseStep = {
  name: 'mfa-secrets-at-rest',
  description:
    'Two-step secrets sealed and backup codes peppered under the current key (MFA_SECRETS_AT_REST)',
  async run({ db, log, dryRun }) {
    const env = (name: string): string | undefined => process.env[name];
    const setting = mfaSecretsAtRestFromEnv(env);
    const users = db.collection('users');
    const reader = await armReader(db, MFA_READER_MARKER, dryRun);
    if (reader === 'booted') {
      log(
        dryRun
          ? 'would record that a version that reads sealed values has served'
          : 'a version that reads sealed values has served: sealed writes start with this deploy',
      );
    }

    if (!setting || reader === 'absent') {
      log(
        setting
          ? 'MFA_SECRETS_AT_REST is on, but no version that reads sealed values has served yet (the first deploy of this code): nothing converted, the next deploy converts'
          : 'MFA_SECRETS_AT_REST is off: nothing converted',
      );
      // On, the key must be there all the same: fail now, not on the next deploy.
      const vault = setting ? mfaVaultFromEnv(env, { allowDevelopmentKey: false }) : null;
      const census = await takeCensus(users, null);
      if (census.byKeyId.size > 0) {
        // Throws, naming the variable, without a usable key; never the development key.
        const guard = vault ?? mfaVaultFromEnv(env, { allowDevelopmentKey: false });
        report(census, guard, log);
        guardKeys(census, guard);
      }
      await removeEmergencyTokens(users, dryRun, log);
      return;
    }

    const vault = mfaVaultFromEnv(env, { allowDevelopmentKey: false });
    const before = await takeCensus(users, vault);
    report(before, vault, log);
    guardKeys(before, vault);
    await removeEmergencyTokens(users, dryRun, log);
    await convert(users, vault, dryRun, log);
  },
};
