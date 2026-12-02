/**
 * A user who never saved preferences reads the defaults with null timestamps:
 * `GET /notifications/preferences` stopped creating the row (owner,
 * 2026-11-14). This holds the DTO the controller documents to the committed
 * `openapi.json`, so a timestamp that lost `nullable` fails here instead of at
 * the next `pnpm generate`.
 */
import {
  buildOpenApiDocument,
  committedOpenApiDocument,
} from '../../../test/helpers/openapi-document';
import { NotificationsController } from '../controllers/notifications.controller';
import { NotificationChannel, NotificationTrigger } from '../types/notification.types';

import type { OpenAPIObject } from '@nestjs/swagger';

const property = (document: OpenAPIObject, field: string): unknown =>
  (
    document.components?.schemas?.['NotificationPreferencesResponseDto'] as
      { properties?: Record<string, unknown> } | undefined
  )?.properties?.[field];

describe('openapi.json documents the null preference timestamps', () => {
  let built: OpenAPIObject;
  const committed = committedOpenApiDocument();

  beforeAll(async () => {
    built = await buildOpenApiDocument([NotificationsController]);
  });

  it.each(['createdAt', 'updatedAt'])('%s is nullable, in the DTO and openapi.json', field => {
    expect(property(built, field)).toMatchObject({ type: 'string', nullable: true });
    expect(property(committed, field)).toEqual(property(built, field));
  });
});

/**
 * Every channel (`NotificationChannel`) is in the committed document, which the
 * web admin's channel labels are typed over: a channel added without
 * `pnpm generate` fails here.
 */
describe('openapi.json lists every notification channel', () => {
  it('the notification channel enum is the backend enum, in the DTO and openapi.json', async () => {
    const built = await buildOpenApiDocument([NotificationsController]);
    const channelEnum = (document: OpenAPIObject): unknown =>
      (
        document.components?.schemas?.['NotificationResponseDto'] as
          { properties?: Record<string, { enum?: unknown }> } | undefined
      )?.properties?.['channel']?.enum;

    expect(channelEnum(built)).toEqual(Object.values(NotificationChannel));
    expect(channelEnum(committedOpenApiDocument())).toEqual(Object.values(NotificationChannel));
  });

  it('the trigger route documents its 400 for an unknown trigger', () => {
    const route = committedOpenApiDocument().paths['/api/v1/notifications/trigger/{trigger}'];
    expect(route?.post?.responses?.['400']).toEqual({ description: 'Unknown trigger' });
  });
});

/**
 * Every trigger (`NotificationTrigger`) is in each place the committed document
 * lists them: the trigger route's parameter, the send DTOs and the stored
 * notification. A trigger added without `pnpm generate` fails here, so the
 * generated client types never miss one the API sends.
 */
describe('openapi.json lists every notification trigger', () => {
  /** Every enum in the document that lists triggers (a known one is in it). */
  const triggerEnums = (document: OpenAPIObject): unknown[][] => {
    const found: unknown[][] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node === null || typeof node !== 'object') {
        return;
      }
      const values = (node as { enum?: unknown }).enum;
      if (Array.isArray(values) && values.includes(NotificationTrigger.SECURITY_ALERT)) {
        found.push(values);
      }
      Object.values(node).forEach(walk);
    };
    walk(document);
    return found;
  };

  it('each trigger list is the backend enum, in the controller and in openapi.json', async () => {
    const built = triggerEnums(await buildOpenApiDocument([NotificationsController]));
    const committed = triggerEnums(committedOpenApiDocument());
    const all = Object.values(NotificationTrigger);

    expect(built.length).toBeGreaterThan(0);
    expect(committed).toHaveLength(built.length);
    for (const values of [...built, ...committed]) {
      expect(values).toEqual(all);
    }
  });
});
