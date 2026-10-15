/**
 * ClientIpMiddleware: the visitor's address from our Vercel proxy, trusted only
 * with the shared secret. Every other combination must leave `req.ip` exactly
 * as Express resolved it.
 */
import { Logger } from '@nestjs/common';
import { type Request } from 'express';

import { CLIENT_IP_HEADER, ClientIpMiddleware, PROXY_AUTH_HEADER } from '../client-ip.middleware';

const SECRET = 'a'.repeat(64);
const PROXY_ADDRESS = '76.76.21.21'; // what Express resolves: the Vercel egress

function request(headers: Record<string, string>): Request {
  // Express defines `ip` as a prototype getter; model that, so the test proves
  // the instance property shadows it rather than merely being set.
  const proto = {
    get ip() {
      return PROXY_ADDRESS;
    },
    get ips() {
      return [PROXY_ADDRESS];
    },
  };
  return Object.assign(Object.create(proto) as Request, { headers: { ...headers } });
}

function run(headers: Record<string, string>, secret: string | undefined): Request {
  const previous = process.env['TRUSTED_PROXY_SECRET'];
  if (secret === undefined) {
    delete process.env['TRUSTED_PROXY_SECRET'];
  } else {
    process.env['TRUSTED_PROXY_SECRET'] = secret;
  }
  try {
    const req = request(headers);
    const next = jest.fn();
    new ClientIpMiddleware().use(req, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    return req;
  } finally {
    if (previous === undefined) {
      delete process.env['TRUSTED_PROXY_SECRET'];
    } else {
      process.env['TRUSTED_PROXY_SECRET'] = previous;
    }
  }
}

describe('ClientIpMiddleware', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  it('pins the header names the web middleware sends (apps/web/src/lib/api-proxy-headers.ts)', () => {
    expect(CLIENT_IP_HEADER).toBe('x-tftw-client-ip');
    expect(PROXY_AUTH_HEADER).toBe('x-tftw-proxy-auth');
  });

  it.each([
    ['IPv4', '41.226.11.5'],
    ['IPv6', '2001:db8::7'],
  ])('trusts the forwarded %s address when the secret matches', (_kind, address) => {
    const req = run({ [CLIENT_IP_HEADER]: address, [PROXY_AUTH_HEADER]: SECRET }, SECRET);

    expect(req.ip).toBe(address);
    expect(req.ips).toEqual([address]);
  });

  it.each([
    [
      'a wrong secret',
      { [CLIENT_IP_HEADER]: '41.226.11.5', [PROXY_AUTH_HEADER]: 'b'.repeat(64) },
      SECRET,
    ],
    [
      'no secret header (a direct caller forging the address)',
      { [CLIENT_IP_HEADER]: '41.226.11.5' },
      SECRET,
    ],
    ['no address header', { [PROXY_AUTH_HEADER]: SECRET }, SECRET],
    [
      'an address that is not an IP',
      { [CLIENT_IP_HEADER]: 'localhost', [PROXY_AUTH_HEADER]: SECRET },
      SECRET,
    ],
    [
      'a list instead of one address',
      { [CLIENT_IP_HEADER]: '1.2.3.4, 5.6.7.8', [PROXY_AUTH_HEADER]: SECRET },
      SECRET,
    ],
    [
      'no secret configured on the backend',
      { [CLIENT_IP_HEADER]: '41.226.11.5', [PROXY_AUTH_HEADER]: SECRET },
      undefined,
    ],
    [
      'an empty configured secret matching an empty header',
      { [CLIENT_IP_HEADER]: '41.226.11.5', [PROXY_AUTH_HEADER]: '' },
      '',
    ],
  ])('leaves the resolved address alone with %s', (_case, headers, secret) => {
    const req = run(headers, secret);

    expect(req.ip).toBe(PROXY_ADDRESS);
  });

  it.each([
    [
      'when it trusts the address',
      { [CLIENT_IP_HEADER]: '41.226.11.5', [PROXY_AUTH_HEADER]: SECRET },
    ],
    ['when it rejects it', { [CLIENT_IP_HEADER]: '41.226.11.5', [PROXY_AUTH_HEADER]: 'wrong' }],
  ])('removes both headers %s, so the secret never reaches logs or handlers', (_case, headers) => {
    const req = run(headers, SECRET);

    expect(req.headers[CLIENT_IP_HEADER]).toBeUndefined();
    expect(req.headers[PROXY_AUTH_HEADER]).toBeUndefined();
  });
});
