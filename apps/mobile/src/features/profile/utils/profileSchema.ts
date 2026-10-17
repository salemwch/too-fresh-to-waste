/**
 * Edit Profile form schema. Its own module so the rules can be tested without
 * mounting the screen (navigation, native modules).
 */

import * as yup from 'yup';

import { nameRule, optionalNameRule } from '@/utils/validation/schemas';

import type { Translate } from '@/i18n/translate';
import type { InferType } from 'yup';

// Names share the register form's rule. This screen used to allow only
// [a-zA-Z], so "Hélène" or any name written in Arabic could not be saved.
/**
 * `storedLastName` is the last name the user already has. It is accepted as is
 * even when it would fail the rule (a one-letter Google family_name, an older
 * record): otherwise it would block saving the phone or address until the user
 * edited a field they never touched. Only a changed last name is checked.
 */
export const createProfileSchema = (t: Translate, storedLastName = '') => {
  const lastNameRule = optionalNameRule(t);
  return yup.object().shape({
    firstName: nameRule(t, 'validation.firstNameRequired'),

    // Optional: sign-up no longer asks for it, so a user may have none.
    lastName: yup
      .string()
      .default('')
      .test('valid-when-changed', function validWhenChanged(value) {
        const next = value ?? '';
        if (next === storedLastName) return true;
        try {
          lastNameRule.validateSync(next);
          return true;
        } catch (error) {
          return this.createError({ message: (error as yup.ValidationError).message });
        }
      }),

    phoneNumber: yup
      .string()
      .nullable()
      .matches(/^(\+\d{1,3}[- ]?)?\d{8,15}$/, t('validation.phoneInvalid', {})),

    // Address fields
    street: yup
      .string()
      .nullable()
      .max(100, t('validation.maxChars', { max: 100 })),

    city: yup
      .string()
      .nullable()
      .max(50, t('validation.maxChars', { max: 50 })),

    postalCode: yup
      .string()
      .nullable()
      .matches(/^[0-9]{4,10}$/, t('validation.postalCodeDigits', { min: 4, max: 10 })),

    country: yup
      .string()
      .nullable()
      .max(50, t('validation.maxChars', { max: 50 })),
  });
};

// Derive type from Yup schema for better type inference with yupResolver
export type ProfileFormData = InferType<ReturnType<typeof createProfileSchema>>;
