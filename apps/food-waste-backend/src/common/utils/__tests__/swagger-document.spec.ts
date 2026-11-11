/**
 * The Swagger document names the real product: Too Fresh To Waste, its
 * support address (SUPPORT_EMAIL), its website and the API hosts that exist.
 * It used to say "Food Waste" and point at foodwaste.app, a domain the
 * product does not own, and at a staging host that does not resolve.
 */
import { SUPPORT_EMAIL } from '@foodwaste/shared';

import {
  buildSwaggerConfig,
  LOCAL_API_URL,
  PRODUCTION_API_URL,
  SWAGGER_SITE_TITLE,
} from '../swagger-document';

describe('buildSwaggerConfig', () => {
  const config = buildSwaggerConfig('https://api.example.test');

  it('is titled after the product', () => {
    expect(config.info.title).toBe('Too Fresh To Waste API');
    expect(SWAGGER_SITE_TITLE).toBe('Too Fresh To Waste API Documentation');
  });

  it('gives the product support address as the contact and in the description', () => {
    expect(SUPPORT_EMAIL).toBe('support@toofreshtowaste.com');
    expect(config.info.contact).toEqual({
      name: 'Too Fresh To Waste',
      url: 'https://toofreshtowaste.com',
      email: SUPPORT_EMAIL,
    });
    expect(config.info.description).toContain(`**Support**: ${SUPPORT_EMAIL}`);
  });

  it('links the licence to the terms page of the website', () => {
    expect(config.info.license).toEqual({
      name: 'Proprietary',
      url: 'https://toofreshtowaste.com/terms-and-conditions',
    });
  });

  it('lists only hosts that exist, as bare origins: the paths carry /api/v1', () => {
    expect(config.servers).toEqual([
      { url: 'http://localhost:3000', description: 'Local Development' },
      { url: 'https://api.toofreshtowaste.com', description: 'Production' },
    ]);
    expect(LOCAL_API_URL).toBe('http://localhost:3000');
    expect(PRODUCTION_API_URL).toBe('https://api.toofreshtowaste.com');
  });

  it('states the base URL it was given and the /api/v1 versioning', () => {
    expect(config.info.description).toContain('**Base URL**: `https://api.example.test`');
    expect(config.info.description).toContain('`/api/v1/...`');
  });

  it('keeps the version and the security schemes routes refer to by name', () => {
    expect(config.info.version).toBe('1.0.0');
    expect(config.components?.securitySchemes).toEqual({
      'JWT-auth': {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'JWT',
        description: 'Enter JWT access token',
        in: 'header',
      },
      'API-Key': {
        type: 'apiKey',
        name: 'X-API-Key',
        in: 'header',
        description: 'API Key for service-to-service authentication',
      },
    });
  });

  it('never names the old product or domain', () => {
    const text = JSON.stringify(config);

    expect(text).not.toMatch(/foodwaste\.app|Food Waste API|Food Waste Platform/);
  });
});
