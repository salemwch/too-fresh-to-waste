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
