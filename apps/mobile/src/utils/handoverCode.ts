/**
 * The order's handover code, as a phone keyboard types it.
 *
 * One code per order proves the food reached the person who ordered it: the
 * consumer types the shop's code at the counter (pickup), the driver types the
 * consumer's code at the door (delivery). New orders get four digits; an order
 * placed before the change keeps its six until it is collected or expires. The
 * shape is the shared `PICKUP_CODE_PATTERN`, the one the backend checks, so the
 * app never sends a code the server refuses by shape.
 *
 * An Arabic keyboard types Arabic-Indic digits (U+0660..) or Eastern
 * Arabic-Indic ones (U+06F0..). The backend reads ASCII only, so a field that
 * kept them would never enable its button for an Arabic-speaking user.
 */

import { PICKUP_CODE_PATTERN } from '@foodwaste/shared';

/** The cap: the longest code still in use (an old order's six). */
const HANDOVER_CODE_MAX_LENGTH = 6;

/** Arabic-Indic and Eastern Arabic-Indic digits to ASCII; everything else kept. */
export function toAsciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/gu, ch => {
    const code = ch.charCodeAt(0);
    const zero = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - zero);
  });
}

/**
 * What a code field keeps of what was typed or pasted: ASCII digits only, at
 * most six. A space, a dash or a letter from a paste never reaches the server.
 *
 * This is the only cap: a field must not also set a native `maxLength`, which
 * cuts the raw text before this runs, so "١٢٣ ٤٥٦" (seven characters, six digits)
 * would lose its last digit.
 */
export function toHandoverCodeInput(text: string): string {
  return toAsciiDigits(text).replace(/\D/gu, '').slice(0, HANDOVER_CODE_MAX_LENGTH);
}

/** True for a code the server accepts by shape: four digits, or an old order's six. */
export function isCompleteHandoverCode(code: string): boolean {
  return PICKUP_CODE_PATTERN.test(code);
}
