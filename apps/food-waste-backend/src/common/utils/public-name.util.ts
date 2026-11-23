/**
 * How a person's name is published on a public page: the hero wall and a
 * store's testimonials. A first name and an initial, never a full name, and
 * never a field that holds something else.
 */

/**
 * The first letter of a name, as a whole code point, after NFC so a decomposed
 * "é" is one character rather than "e" plus a lone accent. Leading punctuation,
 * digits or symbols are skipped ("-Ben Salah" -> "B"); no letter, no initial.
 * Arabic letters are single code points; vowel marks are not letters.
 */
const initialOf = (name: string): string => /\p{L}/u.exec(name.normalize('NFC'))?.[0] ?? '';

/**
 * "Yassine B." - or just "Yassine" when there is no last name. Only the first
 * word of the first-name field is published: someone who typed their whole
 * name there must not have it shown in full, because a public page promises a
 * first name and an initial, never a full name. A compound first name
 * ("Mohamed Amine") shows its first part.
 */
export const displayNameOf = (firstName: string, lastName: string): string => {
  const given = firstName.normalize('NFC').trim().split(/\s+/)[0] ?? '';
  const initial = initialOf(lastName);
  return initial === '' ? given : `${given} ${initial.toLocaleUpperCase()}.`;
};

/**
 * A first-name field holding an email or a phone number is not a name to
 * publish. Digits of any script: a number typed on an Arabic keyboard is
 * Arabic-Indic ("٢٢١٢٣٤٥٦"), which `\d` does not match.
 */
export const NOT_A_NAME = /[@\p{Nd}]/u;

/**
 * The published name, or null when the first-name field is empty or is not a
 * name (`NOT_A_NAME`). Anything that is not a string reads as empty.
 */
export function publicNameOf(firstName: unknown, lastName: unknown): string | null {
  const first = typeof firstName === 'string' ? firstName.trim() : '';
  if (first === '' || NOT_A_NAME.test(first)) {
    return null;
  }
  return displayNameOf(first, typeof lastName === 'string' ? lastName : '');
}
