import { resolveHttpsOptions } from '../https-options';

/*
 * Production on Render must serve plain HTTP behind the platform's TLS edge.
 * It used to try in-app TLS on every production boot and log a security
 * warning when the certificate was missing.
 */
describe('resolveHttpsOptions', () => {
  const settings = { keyPath: '/certs/server.key', certPath: '/certs/server.cert' };

  it('serves HTTP unless TLS is asked for, and reads no certificate', () => {
    const readFile = jest.fn();

    expect(resolveHttpsOptions({ ...settings, enableHttps: false }, readFile)).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it('serves TLS with the configured key and certificate when asked', () => {
    const files: Record<string, Buffer> = {
      '/certs/server.key': Buffer.from('key'),
      '/certs/server.cert': Buffer.from('cert'),
    };

    const options = resolveHttpsOptions({ ...settings, enableHttps: true }, path => {
      const file = files[path];
      if (file === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return file;
    });

    expect(options).toEqual({ key: files['/certs/server.key'], cert: files['/certs/server.cert'] });
  });

  it('refuses to start, rather than serve HTTP, when TLS is asked for without a certificate', () => {
    const missing = (path: string): Buffer => {
      throw new Error(`ENOENT: no such file or directory, open '${path}'`);
    };

    expect(() => resolveHttpsOptions({ ...settings, enableHttps: true }, missing)).toThrow(
      /ENABLE_HTTPS=true but the TLS key or certificate could not be read \(ENOENT/,
    );
  });
});
