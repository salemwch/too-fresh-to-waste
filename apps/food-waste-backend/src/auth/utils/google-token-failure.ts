/**
 * Why google-auth-library refused an ID token, as a fixed word safe to log.
 *
 * The library's error messages carry the whole JWT ("Invalid token signature:
 * <jwt>") or JSON.stringify(payload), with the email and the nonce ("Token
 * used too late, ...: {...}"), in google-auth-library 10.7.0
 * (`OAuth2Client.verifySignedJwtWithCertsAsync`). Only the start of a message
 * is read here, and only the reason ever leaves this function.
 */
export type GoogleTokenFailure =
  | 'malformed'
  | 'signature'
  | 'expired'
  | 'not-yet-valid'
  | 'issuer'
  | 'audience'
  | 'lifetime'
  | 'unknown';

const REASONS: ReadonlyArray<readonly [prefix: string, reason: GoogleTokenFailure]> = [
  ['Wrong number of segments', 'malformed'],
  ["Can't parse token", 'malformed'],
  ['Invalid token signature', 'signature'],
  ['No pem found', 'signature'],
  ['Token used too late', 'expired'],
  ['Token used too early', 'not-yet-valid'],
  ['Invalid issuer', 'issuer'],
  ['Wrong recipient', 'audience'],
  ['No issue time', 'lifetime'],
  ['No expiration time', 'lifetime'],
  ['Expiration time too far', 'lifetime'],
  ['iat field', 'lifetime'],
  ['exp field', 'lifetime'],
];

export function googleTokenFailure(error: unknown): GoogleTokenFailure {
  const message = error instanceof Error ? error.message : '';
  return REASONS.find(([prefix]) => message.startsWith(prefix))?.[1] ?? 'unknown';
}
