/**
 * A number typed on an Arabic or Persian keyboard, read as ASCII: Arabic-Indic
 * (٠-٩) and extended Arabic-Indic (۰-۹) digits become 0-9, and the decimal
 * mark (`,` or the Arabic `٫`) becomes `.`. Nothing else is changed, so the
 * caller's own pattern still decides what is a valid number.
 */
export function toAsciiNumber(text: string): string {
  return text
    .replace(/[٠-٩۰-۹]/gu, ch => {
      const code = ch.charCodeAt(0);
      const zero = code >= 0x06f0 ? 0x06f0 : 0x0660;
      return String(code - zero);
    })
    .replace(/[,٫]/gu, '.');
}
