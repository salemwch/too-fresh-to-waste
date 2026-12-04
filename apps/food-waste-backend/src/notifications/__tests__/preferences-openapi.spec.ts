/**
 * A user who never saved preferences reads the defaults with null timestamps:
 * `GET /notifications/preferences` stopped creating the row (owner,
 * 2026-11-14). This holds the DTO the controller documents to it, so a
 * timestamp that lost `nullable` fails here. That openapi.json carries what
 * the controller builds is `test/contract/openapi-document-sync.spec.ts`, for
 * every route and schema: the checks below hold the build to the backend's
 * own rules and enums.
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

  beforeAll(async () => {
    built = await buildOpenApiDocument([NotificationsController]);
  });

  it.each(['createdAt', 'updatedAt'])('%s is nullable', field => {
    expect(property(built, field)).toMatchObject({ type: 'string', nullable: true });
  });
});

/**
 * Every channel (`NotificationChannel`) is in the documented enum, which the
 * web admin's channel labels are typed over.
 */
describe('openapi.json lists every notification channel', () => {
  it('the notification channel enum is the backend enum', async () => {
    const built = await buildOpenApiDocument([NotificationsController]);
    const channelEnum = (document: OpenAPIObject): unknown =>
      (
        document.components?.schemas?.['NotificationResponseDto'] as
          { properties?: Record<string, { enum?: unknown }> } | undefined
      )?.properties?.['channel']?.enum;

    expect(channelEnum(built)).toEqual(Object.values(NotificationChannel));
  });

  it('the trigger route documents its 400 for an unknown trigger', () => {
    const route = committedOpenApiDocument().paths['/api/v1/notifications/trigger/{trigger}'];
    expect(route?.post?.responses?.['400']).toEqual({ description: 'Unknown trigger' });
  });
});

/**
 * Every trigger (`NotificationTrigger`) is in each place the document lists
 * them: the trigger route's parameter, the send DTOs and the stored
 * notification, so the generated client types never miss one the API sends.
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

  it('each trigger list is the backend enum', async () => {
    const built = triggerEnums(await buildOpenApiDocument([NotificationsController]));
    const all = Object.values(NotificationTrigger);

    expect(built.length).toBeGreaterThan(0);
    for (const values of built) {
      expect(values).toEqual(all);
    }
  });
});
