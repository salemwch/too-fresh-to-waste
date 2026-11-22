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
import { NotificationChannel } from '../types/notification.types';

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
