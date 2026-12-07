/**
 * `KonnectService` says at boot whether its API key is configured, never any
 * part of it. It used to log the first eight and the last four characters:
 * a boot log is kept by the host, read by anyone with log access, and a
 * fragment of a key outlives a rotation in every log kept since.
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { KonnectService } from '../konnect.service';

const KEY = 'kx7Q2-SECRETPART-9fZ1';

function bootLog(apiKey: string | undefined): string {
  const settings: Record<string, string | undefined> = {
    KONNECT_API_KEY: apiKey,
    KONNECT_WALLET_ID: 'wallet-1',
    KONNECT_API_URL: 'https://konnect.test/api/v2',
  };
  const config = {
    get: (key: string, fallback?: string) => settings[key] ?? fallback,
  } as unknown as ConfigService;
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  new KonnectService(config).onModuleInit();
  const lines = log.mock.calls.map(call => String(call[0]));
  log.mockRestore();
  return lines.join('\n');
}

describe('KonnectService boot log', () => {
  it('says the key is set, and carries none of it', () => {
    const line = bootLog(KEY);

    expect(line).toContain('apiKey: set');
    for (let i = 0; i + 4 <= KEY.length; i++) {
      expect(line).not.toContain(KEY.slice(i, i + 4));
    }
  });

  it('says when the key is missing', () => {
    expect(bootLog(undefined)).toContain('apiKey: (empty)');
  });
});
