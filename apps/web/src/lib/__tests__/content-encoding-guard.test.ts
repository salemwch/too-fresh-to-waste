/**
 * @jest-environment node
 */
import { sendsBrotliBody } from '../content-encoding-guard';

const withEncoding = (value: string): Headers => new Headers({ 'content-encoding': value });

describe('sendsBrotliBody', () => {
  it.each(['br', 'BR', 'Br', ' br ', 'gzip, br', 'br,gzip', 'gzip,  BR'])('refuses "%s"', value => {
    expect(sendsBrotliBody(withEncoding(value))).toBe(true);
  });

  it.each(['gzip', 'deflate', 'identity', 'zstd', '', 'brotli', 'gzip, xbr', 'br-like'])(
    'lets "%s" through: no list member is exactly br',
    value => {
      expect(sendsBrotliBody(withEncoding(value))).toBe(false);
    },
  );

  it('lets a request with no Content-Encoding through', () => {
    expect(sendsBrotliBody(new Headers())).toBe(false);
  });
});
