/**
 * Whether the API's `@IsEmail()` accepts an address: a port of validator.js
 * `isEmail` (13.15) with the default options class-validator passes it, so a
 * form can say "not a valid email" before sending instead of after a 400.
 *
 * Defaults, as validator.js sets them: no display name ("Name <a@b.tn>"), a
 * top-level domain required, UTF-8 local parts allowed, no IP domains, no
 * underscores in the domain, at most 254 characters, 64 bytes before the `@`
 * and 254 after. The table in `__tests__/api-email.test.ts` was checked against
 * the backend's own `isEmail`; if the backend's options change, change both.
 *
 * Ported rather than imported: `validator` is not a web dependency, and the
 * part used here is these few rules.
 */

const LOCAL_PART = /^[a-z\d!#$%&'*+\-/=?^_`{|}~\u00A1-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]+$/i;
const QUOTED_LOCAL_PART =
  /^([\s\x01-\x08\x0b\x0c\x0e-\x1f\x7f\x21\x23-\x5b\x5d-\x7e\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]|(\[\x01-\x09\x0b\x0c\x0d-\x7f\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]))*$/i;
const TLD = /^([a-z\u00A1-\u00A8\u00AA-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]{2,}|xn[a-z0-9-]{2,})$/i;
const LABEL = /^[a-z_\u00a1-\uffff0-9-]+$/i;
const FULL_WIDTH = /[\uff01-\uff5e]/;

const MAX_ADDRESS = 254;
const MAX_LOCAL_BYTES = 64;
const MAX_DOMAIN_BYTES = 254;
const MAX_LABEL = 63;

/** UTF-8 byte length, counted the way validator.js `isByteLength` does. */
const byteLength = (text: string): number => encodeURI(text).split(/%..|./).length - 1;

/** validator.js `isFQDN` with the options `isEmail` passes it. */
function isDomain(domain: string): boolean {
  const labels = domain.split('.');
  const tld = labels[labels.length - 1] ?? '';
  if (labels.length < 2 || !TLD.test(tld) || /\s/.test(tld) || /^\d+$/.test(tld)) return false;
  return labels.every(
    label =>
      label.length <= MAX_LABEL &&
      LABEL.test(label) &&
      !FULL_WIDTH.test(label) &&
      !/^-|-$/.test(label) &&
      !label.includes('_'),
  );
}

export function isApiEmail(address: string): boolean {
  if (address.length > MAX_ADDRESS) return false;
  const parts = address.split('@');
  const domain = parts.pop() ?? '';
  let local = parts.join('@');
  if (byteLength(local) > MAX_LOCAL_BYTES || byteLength(domain) > MAX_DOMAIN_BYTES) return false;
  if (!isDomain(domain)) return false;
  if (local.startsWith('"') && local.endsWith('"')) {
    local = local.slice(1, -1);
    return QUOTED_LOCAL_PART.test(local);
  }
  return local.split('.').every(part => LOCAL_PART.test(part));
}
