import { SUPPORT_EMAIL } from '@foodwaste/shared';
import { DocumentBuilder, type OpenAPIObject } from '@nestjs/swagger';

import { PRODUCT_NAME, PRODUCT_WEBSITE_URL } from '../constants/product.constant';

/**
 * The Swagger document's description of the product: its name, contact,
 * terms and the hosts that serve the API. Built here, not in main.ts, so a
 * test can read it (main.ts bootstraps on import).
 *
 * Paths carry the URI version (`/api/v1/...`: VersioningType.URI with the
 * `api/v` prefix), so a server is a bare origin. Only hosts that exist are
 * listed: there is no staging API (the owner chose not to build one, 2026-12-07).
 */
/** The web app's terms page (the footer's "Terms" link). */
const PRODUCT_TERMS_URL = `${PRODUCT_WEBSITE_URL}/terms-and-conditions`;
export const PRODUCTION_API_URL = 'https://api.toofreshtowaste.com';
export const LOCAL_API_URL = 'http://localhost:3000';
export const SWAGGER_SITE_TITLE = `${PRODUCT_NAME} API Documentation`;

export function buildSwaggerConfig(apiBaseUrl: string): Omit<OpenAPIObject, 'paths'> {
  return new DocumentBuilder()
    .setTitle(`${PRODUCT_NAME} API`)
    .setDescription(
      `**The API of ${PRODUCT_NAME}, the food waste reduction marketplace**

This API provides comprehensive endpoints for:
- 🔐 **Authentication & Authorization**: JWT-based auth with MFA support
- 👥 **User Management**: Consumer and establishment profiles
- 🏪 **Establishments**: Restaurant and merchant management
- 🎁 **Offers**: Surplus food listings and reservations
- 📦 **Orders**: Order processing and fulfillment
- ⭐ **Reviews**: Rating and review system
- 📍 **Geolocation**: Location-based search and proximity matching
- 🔔 **Notifications**: Real-time alerts and messaging
- 💳 **Payments**: Payment processing and refunds
- 📊 **Analytics**: Business intelligence and reporting
- 🎯 **Loyalty**: Rewards and gamification

**Base URL**: \`${apiBaseUrl}\`

**Versioning**: All endpoints use URI versioning (\`/api/v1/...\`)

**Rate Limiting**:
- Authentication endpoints: 5 requests/5min
- Public endpoints: 50 requests/1min
- Authenticated endpoints: 200 requests/1min

**Support**: ${SUPPORT_EMAIL}
`,
    )
    .setVersion('1.0.0')
    .setContact(PRODUCT_NAME, PRODUCT_WEBSITE_URL, SUPPORT_EMAIL)
    .setLicense('Proprietary', PRODUCT_TERMS_URL)
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'JWT',
        description: 'Enter JWT access token',
        in: 'header',
      },
      'JWT-auth', // Security scheme ID
    )
    .addApiKey(
      {
        type: 'apiKey',
        name: 'X-API-Key',
        in: 'header',
        description: 'API Key for service-to-service authentication',
      },
      'API-Key',
    )
    .addServer(LOCAL_API_URL, 'Local Development')
    .addServer(PRODUCTION_API_URL, 'Production')
    .addTag('Authentication', 'User authentication and authorization endpoints')
    .addTag('👥 User Management', 'User profile and preferences management')
    .addTag('🏪 Establishments Management', 'Restaurant and merchant management')
    .addTag('Offers Management', 'Surplus food offers and listings')
    .addTag('Orders', 'Order creation and management')
    .addTag('Reviews', 'Review and rating system')
    .addTag('Favorites', 'User favorites and bookmarks')
    .addTag('Geolocation', 'Location-based services and search')
    .addTag('Notifications', 'Push notifications and alerts')
    .addTag('Payments', 'Payment processing')
    .addTag('Loyalty', 'Loyalty program and rewards')
    .addTag('Analytics', 'Business analytics and reporting')
    .addTag('Admin', 'Administrative operations (admin only)')
    .addTag('🔍 Advanced Search', 'Global search functionality')
    .addTag('Donations', 'Food donation features')
    .addTag('Inventory', 'Inventory management')
    .addTag('Moderation - Actions', 'Moderation actions')
    .addTag('Moderation - Logs', 'Moderation audit logs')
    .addTag('Moderation - Reports', 'Content reports and reviews')
    .build();
}
