import {
  storedCodeForm,
  storedSecretForm,
  type MfaSecretVault,
  type StoredForm,
} from '../../auth/utils/mfa-secret-vault';

/**
 * The pure part of the two-step release step (mfa-secrets-at-rest.ts): what
 * one user's stored values are, how they are counted and reported, the key
 * guard, and the conversion of one user. No database access here.
 */

export interface StoredMfa {
  totpSecret?: unknown;
  pendingTotpSecret?: unknown;
  methods?: unknown;
  backupCodes?: unknown;
}

export const SECRET_FIELDS = ['totpSecret', 'pendingTotpSecret'] as const;

export const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? (value as unknown[]) : [];
const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;

/**
 * How many stored values each key id holds, and how many are legacy or
 * unreadable; apart, the values of users whose `_id` is not an ObjectId (the
 * app cannot address them: never converted, never guarded). So what the
 * conversion can never change does not keep a key id's count above zero.
 */
export interface Census {
  byKeyId: Map<string, number>;
  legacy: number;
  unreadable: number;
  apartUsers: number;
  apartValues: number;
}

/** An empty census: nothing counted yet. */
export function newCensus(): Census {
  return {
    byKeyId: new Map(),
    legacy: 0,
    unreadable: 0,
    apartUsers: 0,
    apartValues: 0,
  };
}

export function tally(census: Census, form: StoredForm): void {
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
export function secretForm(
  value: unknown,
  userId: string,
  vault: MfaSecretVault | null,
): StoredForm {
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

export function formsOf(
  userId: string,
  mfa: StoredMfa,
  vault: MfaSecretVault | null,
): StoredForm[] {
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

export function report(census: Census, vault: MfaSecretVault, log: (line: string) => void): void {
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
export function guardKeys(census: Census, vault: MfaSecretVault): void {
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
export function conversionOf(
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
