import { swaggerEnabledFor } from '../swagger-exposure';

describe('swaggerEnabledFor', () => {
  it.each([
    ['development', true],
    ['test', true],
    [undefined, true], // NODE_ENV defaults to development
    ['staging', true],
    ['production', false],
  ])('NODE_ENV=%s: Swagger and its docs link %s', (nodeEnv, enabled) => {
    expect(swaggerEnabledFor(nodeEnv)).toBe(enabled);
  });
});
