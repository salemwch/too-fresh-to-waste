import type { EstablishmentType } from '@foodwaste/shared';

/**
 * A business Google Maps does not list, as the merchant types it on the find
 * step: the name, the street line, the city and a map pin. The type is chosen
 * on the next step, as for a Google business.
 */
export interface LatLng {
  lat: number;
  lng: number;
}

export interface ManualBusiness {
  name: string;
  street: string;
  city: string;
  /** `null` until the merchant places it (map click, drag, or their location). */
  pin: LatLng | null;
}

export const EMPTY_MANUAL_BUSINESS: ManualBusiness = Object.freeze({
  name: '',
  street: '',
  city: '',
  pin: null,
});

/** The fields an error can be shown on: the find step's four, and the type step. */
export const MANUAL_BUSINESS_FIELDS = Object.freeze([
  'name',
  'street',
  'city',
  'pin',
  'type',
] as const);

export type ManualBusinessField = (typeof MANUAL_BUSINESS_FIELDS)[number];

export type ManualBusinessErrors = Partial<Record<ManualBusinessField, string>>;

export const NO_MANUAL_ERRORS: ManualBusinessErrors = Object.freeze({});

/**
 * `businessInfo` for a manual business, as both sign-up routes take it: no
 * `googlePlaceId` and no `types` (the API refuses both for `manual`). The pin
 * is required before this is built; `null` sends a point the API refuses.
 */
export function manualBusinessInfo(
  business: ManualBusiness,
  establishmentType: EstablishmentType | null,
) {
  return {
    locationSource: 'manual' as const,
    name: business.name.trim(),
    latitude: business.pin?.lat ?? Number.NaN,
    longitude: business.pin?.lng ?? Number.NaN,
    formattedAddress: business.street.trim(),
    addressComponents: { city: business.city.trim() },
    ...(establishmentType ? { establishmentType } : {}),
  };
}

/**
 * The API's field path (`businessInfo.<path>`) -> the field it is shown on.
 * A path not listed here (the phone, the email) is not a business field.
 */
const FIELD_OF_PATH: Readonly<Record<string, ManualBusinessField>> = {
  name: 'name',
  formattedAddress: 'street',
  'addressComponents.city': 'city',
  addressComponents: 'city',
  latitude: 'pin',
  longitude: 'pin',
  establishmentType: 'type',
};

/** The field a business-info path names, or `null` when it is not one shown on the form. */
export function manualFieldOf(path: string): ManualBusinessField | null {
  return FIELD_OF_PATH[path] ?? null;
}
