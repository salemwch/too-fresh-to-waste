/**
 * The two-step settings refusal codes and the copy that renders them are two
 * halves of one chain (.claude/rules/registration-chains.md): i18next does
 * not type-check keys, so a code without its translation would ship as a raw
 * key path. The codes come from `@foodwaste/shared`; that each is a backend
 * catalog code is checked by the backend (shared-error-codes.spec.ts).
 */

import { MFA_SETTINGS_ERROR_CODES } from '@foodwaste/shared';
import { AxiosError } from 'axios';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { toServiceError } from '@/utils/serviceError';

import {
  MFA_SETTINGS_ERROR_KEYS,
  MFA_SETTINGS_GENERIC_ERROR_KEY,
  mfaSettingsErrorCode,
  mfaSettingsErrorKey,
} from '../mfaSettingsErrors';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const LOCALES = { en, fr, ar } as const;

const lookup = (tree: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

const config = { url: '/auth/mfa/setup', headers: {} } as InternalAxiosRequestConfig;

/** An answer from the API, as apiClient rejects with it. */
function answered(status: number, code?: string): AxiosError {
  const response: AxiosResponse = {
    data: { status, ...(code !== undefined ? { code } : {}), message: 'Refused' },
    status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, response);
}

describe('every two-step settings error key is translated', () => {
  const keys = [
    ...new Set([MFA_SETTINGS_GENERIC_ERROR_KEY, ...Object.values(MFA_SETTINGS_ERROR_KEYS)]),
  ];

  describe.each(Object.entries(LOCALES))('%s', (_locale, tree) => {
    it.each(keys)('%s', key => {
      const text = lookup(tree, key);
      expect(typeof text).toBe('string');
      expect((text as string).trim()).not.toBe('');
    });
  });

  it('gives each code its own copy, none of them the generic one', () => {
    const values = Object.values(MFA_SETTINGS_ERROR_KEYS);
    expect(new Set(values).size).toBe(MFA_SETTINGS_ERROR_CODES.length);
    expect(values).not.toContain(MFA_SETTINGS_GENERIC_ERROR_KEY);
  });
});

describe('mfaSettingsErrorKey', () => {
  describe.each([
    ['as apiClient rejects it', (e: unknown) => e],
    ['wrapped by a service (toServiceError)', (e: unknown) => toServiceError(e)],
  ])('an answer %s', (_shape, wrap) => {
    it.each(MFA_SETTINGS_ERROR_CODES.map(code => [code]))('%s gets its own copy', code => {
      const error = wrap(answered(400, code));
      expect(mfaSettingsErrorCode(error)).toBe(code);
      expect(mfaSettingsErrorKey(error)).toBe(MFA_SETTINGS_ERROR_KEYS[code]);
    });
  });

  it.each([
    ['an unknown code', answered(400, 'SOMETHING_ELSE')],
    ['a body with no code', answered(500)],
    ['a code named like an Object property', answered(400, 'constructor')],
    ['no reply at all', new Error('Network Error')],
    ['not an error', undefined],
  ])('%s gets the generic copy', (_case, error) => {
    expect(mfaSettingsErrorCode(error)).toBeUndefined();
    expect(mfaSettingsErrorKey(error)).toBe(MFA_SETTINGS_GENERIC_ERROR_KEY);
  });
});
