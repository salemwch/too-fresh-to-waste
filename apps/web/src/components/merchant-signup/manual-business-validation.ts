import { BusinessInfoSchema, type EstablishmentType } from '@foodwaste/shared';

import { TUNIS_CENTRE } from '@/lib/google-maps';

import {
  manualBusinessInfo,
  manualFieldOf,
  type ManualBusiness,
  type ManualBusinessField,
} from './manual-business';

/**
 * The fields of a manual business the shared `BusinessInfoSchema` refuses (its
 * superRefine holds the manual rules: type, street, a 2-100 character city, a
 * pin inside Tunisia). The page imports this module on demand, so zod is not
 * in the sign-up page's first load.
 *
 * `establishmentType: null` skips the type: it is chosen on the next step.
 */
export function invalidManualFields(
  business: ManualBusiness,
  establishmentType: EstablishmentType | null,
): ManualBusinessField[] {
  // No pin yet: the schema would get NaN, a type error that stops it before
  // its manual rules (city, type, Tunisia) run. The other fields are checked
  // with a stand-in pin inside Tunisia, and the pin is named as missing.
  const missingPin = business.pin === null;
  const checked = missingPin ? { ...business, pin: TUNIS_CENTRE } : business;
  const fields = new Set<ManualBusinessField>(missingPin ? ['pin'] : []);
  const result = BusinessInfoSchema.safeParse(manualBusinessInfo(checked, establishmentType));
  if (result.success) return [...fields];
  for (const issue of result.error.issues) {
    const field = manualFieldOf(issue.path.map(String).join('.'));
    if (field === 'type' && establishmentType === null) continue;
    if (field) fields.add(field);
  }
  return [...fields];
}
