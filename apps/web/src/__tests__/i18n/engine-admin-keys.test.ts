import {
  ENGINE_NUMERIC_SETTINGS,
  ENGINE_SEND_REASONS,
  FAVORITE_BACK_COPY_SLOTS,
  NOTIFICATION_COPY_ERROR_CODES,
  NOTIFICATION_RENDER_RULES,
} from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

/**
 * The notification engine admin builds these keys at runtime from shared lists
 * (`t(\`reasons.${reason}\`)`, `t(\`slots.${slot}.label\`)`), which the used-keys
 * scan counts and moves on from. A value added to a shared list must arrive
 * with its label in all three languages, or it renders as a raw key path.
 */

const MESSAGES = { en, fr, ar } as const;

const lookup = (messages: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      messages,
    );

const KEYS: readonly string[] = [
  ...ENGINE_SEND_REASONS.map(r => `adminNotifications.engine.reasons.${r}`),
  'adminNotifications.engine.reasons.other',
  ...NOTIFICATION_COPY_ERROR_CODES.map(c => `adminNotifications.engine.wording.violations.${c}`),
  ...NOTIFICATION_RENDER_RULES.map(r => `adminNotifications.engine.wording.preview.failures.${r}`),
  'adminNotifications.engine.wording.preview.failures.other',
  ...FAVORITE_BACK_COPY_SLOTS.flatMap(s => [
    `adminNotifications.engine.wording.slots.${s}.label`,
    `adminNotifications.engine.wording.slots.${s}.hint`,
  ]),
  ...ENGINE_NUMERIC_SETTINGS.flatMap(f => [
    `adminNotifications.engine.rules.fields.${f}.label`,
    `adminNotifications.engine.rules.fields.${f}.hint`,
  ]),
];

describe.each(Object.entries(MESSAGES))('engine admin keys (%s)', (_locale, messages) => {
  it.each(KEYS)('%s is a non-empty string', key => {
    const value = lookup(messages, key);
    expect(typeof value).toBe('string');
    expect(String(value).trim()).not.toBe('');
  });
});
