/**
 * Whether the API serves TLS itself, and with what.
 *
 * On Render (and behind any load balancer that terminates TLS) the container
 * must speak plain HTTP: TLS ends at the platform's edge, and an app that
 * started serving HTTPS on its port would break the proxy in front of it. So
 * in-app TLS is opt-in (`ENABLE_HTTPS=true`), never implied by production.
 *
 * It used to be tried in every production boot, then dropped with a security
 * warning when no certificate was found: the right outcome reached by the
 * wrong rule, logged as an incident on every start. When TLS IS requested and
 * the certificate cannot be read, the boot fails instead of quietly serving
 * HTTP to a client that was promised HTTPS.
 */
export interface HttpsSettings {
  enableHttps: boolean;
  keyPath: string;
  certPath: string;
}

export type HttpsOptions = { key: Buffer; cert: Buffer } | undefined;

export function resolveHttpsOptions(
  settings: HttpsSettings,
  readFile: (path: string) => Buffer,
): HttpsOptions {
  if (!settings.enableHttps) {
    return undefined;
  }
  try {
    return { key: readFile(settings.keyPath), cert: readFile(settings.certPath) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `ENABLE_HTTPS=true but the TLS key or certificate could not be read (${reason}). ` +
        'Provide SSL_KEY_PATH and SSL_CERT_PATH, or unset ENABLE_HTTPS when TLS ends at a proxy.',
    );
  }
}
