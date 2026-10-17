/**
 * Edit Profile - the last name since sign-up stopped asking for it (2026-10-17).
 *
 * A user may have no last name, or a stored one the current rule would refuse
 * (a one-letter Google family_name, an older record). Neither may block saving
 * the rest of the profile. Only a last name the user is changing is checked.
 */

import i18next from 'i18next';

import en from '../../../../i18n/locales/en.json';
import { createProfileSchema } from '../profileSchema';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: { en: { translation: en } } });
const t = (key: string, options?: Record<string, string | number>) => i18n.t(key, options ?? {});

const base = { firstName: 'Salma', phoneNumber: null };

const lastNameError = async (storedLastName: string, lastName: string): Promise<string | null> => {
  try {
    await createProfileSchema(t, storedLastName).validateAt('lastName', { ...base, lastName });
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

describe('createProfileSchema - last name', () => {
  it('lets a user with no last name save', async () => {
    expect(await lastNameError('', '')).toBeNull();
  });

  it('keeps a stored last name the rule would refuse, untouched', async () => {
    // Google can hand us a one-letter family_name; the user never typed it.
    expect(await lastNameError('B', 'B')).toBeNull();
    expect(await lastNameError('O.Brien', 'O.Brien')).toBeNull();
  });

  it('lets the user clear a stored last name', async () => {
    expect(await lastNameError('Ben Ali', '')).toBeNull();
  });

  it.each([
    ['one letter', 'B'],
    ['digits', 'Ben2'],
    ['over 50 characters', 'B'.repeat(51)],
  ])('checks a last name the user changes: refuses %s', async (_label, typed) => {
    expect(await lastNameError('Ben Ali', typed)).toEqual(expect.any(String));
  });

  it('accepts a valid change', async () => {
    expect(await lastNameError('', 'Ben Ali')).toBeNull();
  });

  it('still requires a first name', async () => {
    await expect(
      createProfileSchema(t, '').validateAt('firstName', { ...base, firstName: '' }),
    ).rejects.toBeTruthy();
  });
});
