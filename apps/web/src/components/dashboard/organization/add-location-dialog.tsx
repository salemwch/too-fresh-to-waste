'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  Utensils,
  UtensilsCrossed,
  Coffee,
  ShoppingBasket,
  ShoppingBag,
  Building2,
  Package,
  Zap,
  Cookie,
  Wheat,
  GlassWater,
  Scissors,
  Apple,
  PawPrint,
  Flower2,
  Fish,
  Store,
  ChevronDown,
  LoaderCircle,
  CircleAlert,
  MapPin,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { BusinessSearchAutocomplete } from '@/components/merchant-signup/business-search-autocomplete';
import { PhoneField } from '@/components/merchant-signup/phone-field';
import { isTunisianNationalNumber, toE164 } from '@/components/merchant-signup/signup-phone';
import { usePlacePhone } from '@/hooks/use-place-phone';
import { CreateEstablishmentSchema, EstablishmentType } from '@foodwaste/shared';
import { organizationService } from '@/services/organization.service';
import { useAuthStore } from '@/lib/auth';
import { organizationKeys } from '@/hooks/use-organization';
import { dashboardKeys } from '@/hooks/use-merchant-dashboard';
import type { PlaceDetails } from '@/types/geolocation';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { useEstablishmentTypeLabel } from '@/components/dashboard/admin/establishment-type-label';

// ─── Helpers (mirrored from merchant-signup page) ────────────────────────────

/** Pre-select the most likely EstablishmentType from Google Place types. */
function guessTypeFromGoogleTypes(googleTypes?: string[]): EstablishmentType {
  if (!googleTypes?.length) return EstablishmentType.OTHER;
  const map: Record<string, EstablishmentType> = {
    restaurant: EstablishmentType.RESTAURANT,
    bakery: EstablishmentType.BAKERY,
    pastry_shop: EstablishmentType.PASTRY_SHOP,
    cafe: EstablishmentType.CAFE,
    coffee_shop: EstablishmentType.CAFE,
    meal_takeaway: EstablishmentType.TAKEAWAY,
    takeout_restaurant: EstablishmentType.TAKEAWAY,
    meal_delivery: EstablishmentType.FAST_FOOD,
    fast_food_restaurant: EstablishmentType.FAST_FOOD,
    sushi_restaurant: EstablishmentType.SUSHI_RESTAURANT,
    grocery_or_supermarket: EstablishmentType.GROCERY_STORE,
    grocery_store: EstablishmentType.GROCERY_STORE,
    supermarket: EstablishmentType.SUPERMARKET,
    butcher_shop: EstablishmentType.BUTCHER_SHOP,
    liquor_store: EstablishmentType.BEVERAGE_SHOP,
    pet_store: EstablishmentType.PET_STORE,
    florist: EstablishmentType.FLOWER_PLANT,
    flower_shop: EstablishmentType.FLOWER_PLANT,
    lodging: EstablishmentType.HOTEL,
    hotel: EstablishmentType.HOTEL,
  };
  for (const t of googleTypes) {
    const mapped = map[t];
    if (mapped) return mapped;
  }
  return EstablishmentType.OTHER;
}

/** The types offered, in this order; each label is `dashboard.adminShared.establishmentTypes`. */
const ESTABLISHMENT_TYPE_OPTIONS: readonly {
  value: EstablishmentType;
  Icon: React.FC<{ className?: string }>;
}[] = [
  { value: EstablishmentType.RESTAURANT, Icon: Utensils },
  { value: EstablishmentType.BAKERY, Icon: Wheat },
  { value: EstablishmentType.PASTRY_SHOP, Icon: Cookie },
  { value: EstablishmentType.CAFE, Icon: Coffee },
  { value: EstablishmentType.FAST_FOOD, Icon: Zap },
  { value: EstablishmentType.BUFFET_RESTAURANT, Icon: UtensilsCrossed },
  { value: EstablishmentType.SUSHI_RESTAURANT, Icon: Fish },
  { value: EstablishmentType.TAKEAWAY, Icon: ShoppingBag },
  { value: EstablishmentType.GROCERY_STORE, Icon: ShoppingBasket },
  { value: EstablishmentType.SUPERMARKET, Icon: Store },
  { value: EstablishmentType.FRUIT_VEGETABLES, Icon: Apple },
  { value: EstablishmentType.BUTCHER_SHOP, Icon: Scissors },
  { value: EstablishmentType.BEVERAGE_SHOP, Icon: GlassWater },
  { value: EstablishmentType.PET_STORE, Icon: PawPrint },
  { value: EstablishmentType.FLOWER_PLANT, Icon: Flower2 },
  { value: EstablishmentType.HOTEL, Icon: Building2 },
  { value: EstablishmentType.OTHER, Icon: Package },
];

/**
 * The business search returns Tunisian places only (`includedRegionCodes:
 * ['tn']` in the API's google-places.service.ts), so a listing that leaves its
 * country out is still in Tunisia.
 */
const SEARCH_COUNTRY = 'Tunisia';

/** What the merchant can be asked to correct, each with its own sentence. */
type Field = 'name' | 'description' | 'street' | 'city' | 'postalCode' | 'email' | 'phone';
type FieldErrors = Partial<Record<Field, boolean>>;
const NO_FIELD_ERRORS: FieldErrors = Object.freeze({});

/** The shared schema's paths, as the fields that show them. */
const FIELD_BY_PATH: Readonly<Record<string, Field>> = {
  name: 'name',
  description: 'description',
  'address.street': 'street',
  'address.city': 'city',
  'address.postalCode': 'postalCode',
  email: 'email',
};

// ─── Types ────────────────────────────────────────────────────────────────────

type DialogStep = 'search' | 'confirm-type';

interface Props {
  orgId: string;
  trigger: React.ReactNode;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function AddLocationDialog({ orgId, trigger }: Props) {
  const t = useTranslations('dashboard.organization.addLocation');
  const typeLabel = useEstablishmentTypeLabel();
  const queryClient = useQueryClient();
  const user = useAuthStore(s => s.user);
  const failureCopy = useFailureCopy();

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<DialogStep>('search');
  const [selectedBusiness, setSelectedBusiness] = useState<PlaceDetails | null>(null);
  const [selectedType, setSelectedType] = useState<EstablishmentType>(EstablishmentType.OTHER);
  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<FailureCopy | null>(null);
  // What the location record needs and the listing may not give: asked here,
  // never filled in with a stand-in value.
  const [description, setDescription] = useState('');
  const [street, setStreet] = useState('');
  const [city, setCity] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [email, setEmail] = useState('');
  const [typedPhone, setTypedPhone] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_FIELD_ERRORS);

  const placePhone = usePlacePhone(selectedBusiness?.googlePlaceId ?? '');
  const phone = typedPhone ?? (placePhone.loading ? '' : (placePhone.digits ?? ''));

  const typeDropdownRef = useRef<HTMLDivElement>(null);

  // Close type dropdown on outside click
  useEffect(() => {
    if (!typeDropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (typeDropdownRef.current && !typeDropdownRef.current.contains(e.target as Node)) {
        setTypeDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [typeDropdownOpen]);

  // Reset all state when dialog opens / closes
  const handleOpenChange = useCallback((value: boolean) => {
    setOpen(value);
    if (!value) {
      setStep('search');
      setSelectedBusiness(null);
      setSelectedType(EstablishmentType.OTHER);
      setTypeDropdownOpen(false);
      setIsSubmitting(false);
      setError(null);
      setFieldErrors(NO_FIELD_ERRORS);
    }
  }, []);

  // Step 1 → Step 2: business selected. The listing prefills what it knows;
  // the contact email starts as the account's own, and every field can be changed.
  const handleBusinessSelect = useCallback(
    (details: PlaceDetails) => {
      const ac = details.addressComponents;
      setSelectedBusiness(details);
      setSelectedType(guessTypeFromGoogleTypes(details.types));
      setDescription('');
      setStreet(ac?.street ?? details.formattedAddress);
      setCity(ac?.city ?? '');
      setPostalCode(ac?.postalCode?.replace(/\D/g, '') ?? '');
      setEmail(user?.email ?? '');
      setTypedPhone(null);
      setFieldErrors(NO_FIELD_ERRORS);
      setStep('confirm-type');
    },
    [user],
  );

  const handlePhoneChange = useCallback((digits: string) => {
    setTypedPhone(digits);
    setFieldErrors(current => (current.phone ? { ...current, phone: false } : current));
  }, []);

  const handleBusinessClear = useCallback(() => {
    setSelectedBusiness(null);
  }, []);

  const handleBack = useCallback(() => {
    setStep('search');
    setSelectedBusiness(null);
    setSelectedType(EstablishmentType.OTHER);
    setError(null);
    setFieldErrors(NO_FIELD_ERRORS);
  }, []);

  // Step 2 → Submit
  const handleSubmit = useCallback(async () => {
    if (!selectedBusiness || isSubmitting) return;
    setError(null);

    // Only what the listing and the merchant gave: nothing is invented to get
    // past the API's validation. The shared schema is the API's own rules.
    const payload = {
      name: selectedBusiness.name.trim(),
      description: description.trim(),
      type: selectedType,
      address: {
        street: street.trim(),
        city: city.trim(),
        postalCode,
        country: selectedBusiness.addressComponents?.country ?? SEARCH_COUNTRY,
        coordinates: {
          type: 'Point' as const,
          coordinates: [selectedBusiness.coords.lng, selectedBusiness.coords.lat] as [
            number,
            number,
          ],
        },
      },
      phoneNumber: toE164(phone),
      email: email.trim(),
      ...(selectedBusiness.googlePlaceId ? { googlePlaceId: selectedBusiness.googlePlaceId } : {}),
    };
    const refused: FieldErrors = {};
    const checked = CreateEstablishmentSchema.safeParse(payload);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const field = FIELD_BY_PATH[issue.path.join('.')];
        if (field) refused[field] = true;
      }
    }
    if (!isTunisianNationalNumber(phone)) refused.phone = true;
    if (Object.keys(refused).length > 0) {
      setFieldErrors(refused);
      return;
    }

    setFieldErrors(NO_FIELD_ERRORS);
    setIsSubmitting(true);
    try {
      // 1. Create the establishment
      const createRes = await organizationService.createEstablishment(payload);
      const newEstablishmentId = createRes.data.data.id;

      // 2. Link it to the organization
      await organizationService.addEstablishment(orgId, newEstablishmentId);

      // 3. Invalidate affected caches
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: organizationKeys.mine() }),
        queryClient.invalidateQueries({ queryKey: dashboardKeys.myEstablishment() }),
      ]);

      handleOpenChange(false);
    } catch (err: unknown) {
      setError(failureCopy(err, t('failed')));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    selectedBusiness,
    selectedType,
    description,
    street,
    city,
    postalCode,
    email,
    phone,
    orgId,
    isSubmitting,
    queryClient,
    handleOpenChange,
    failureCopy,
    t,
  ]);

  const selectedTypeOption = ESTABLISHMENT_TYPE_OPTIONS.find(o => o.value === selectedType);

  return (
    <>
      {/*
        Trigger — rendered outside the Dialog so it's always in the DOM.

        This span is a click-delegation wrapper with `display: contents`; it
        renders no box of its own and `trigger` is always a real <Button>.
        Enter and Space on that button fire a native click, which bubbles here,
        so the dialog already opens from the keyboard.

        Deliberately NOT given role='button' and tabIndex={0}: that would make
        the wrapper focusable around an already-focusable button, producing two
        tab stops for one action — worse for keyboard users than the warning it
        would silence.
      */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <span onClick={() => handleOpenChange(true)} className='contents'>
        {trigger}
      </span>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className='sm:max-w-md max-h-[90vh] overflow-y-auto'>
          <DialogHeader>
            <DialogTitle>{step === 'search' ? t('searchTitle') : t('confirmTitle')}</DialogTitle>
            <DialogDescription>
              {step === 'search' ? t('searchDescription') : t('confirmDescription')}
            </DialogDescription>
          </DialogHeader>

          {/* Step indicator */}
          <div className='flex gap-1.5 mb-xs'>
            {(['search', 'confirm-type'] as const).map((s, i) => (
              <div
                key={s}
                className={`h-1 flex-1 rounded-full transition-colors ${
                  i === 0 && step === 'search'
                    ? 'bg-primary'
                    : i === 1 && step === 'confirm-type'
                      ? 'bg-primary'
                      : i === 0 && step === 'confirm-type'
                        ? 'bg-primary'
                        : 'bg-muted'
                }`}
              />
            ))}
          </div>

          {step === 'search' && (
            <div className='space-y-lg pt-xs'>
              <BusinessSearchAutocomplete
                onSelect={handleBusinessSelect}
                onClear={handleBusinessClear}
                selectedBusiness={selectedBusiness}
              />
              <p className='text-xs text-muted-foreground'>{t('searchHint')}</p>
            </div>
          )}

          {step === 'confirm-type' && selectedBusiness && (
            <div className='space-y-xl pt-xs'>
              {/* Selected business summary */}
              <div className='rounded-lg border bg-muted/40 px-lg py-md space-y-xs'>
                <p className='text-sm font-semibold text-foreground'>{selectedBusiness.name}</p>
                <div className='flex items-start gap-1.5 text-xs text-muted-foreground'>
                  <MapPin className='size-3.5 mt-xxs shrink-0' />
                  <span>{selectedBusiness.formattedAddress}</span>
                </div>
              </div>

              {/* Type picker */}
              <div className='space-y-sm'>
                <p className='text-sm font-medium text-foreground'>{t('typeLabel')}</p>
                <div className='relative' ref={typeDropdownRef}>
                  <button
                    type='button'
                    onClick={() => setTypeDropdownOpen(v => !v)}
                    className={`flex h-11 w-full items-center justify-between rounded-lg border bg-background px-md text-sm transition-colors hover:bg-muted/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                      typeDropdownOpen ? 'border-primary ring-2 ring-primary/20' : 'border-input'
                    }`}
                  >
                    {selectedTypeOption ? (
                      <span className='flex items-center gap-2.5 text-foreground'>
                        <selectedTypeOption.Icon className='size-4 shrink-0 text-muted-foreground' />
                        {typeLabel(selectedTypeOption.value)}
                      </span>
                    ) : (
                      <span className='text-muted-foreground'>{t('selectType')}</span>
                    )}
                    <ChevronDown
                      className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
                        typeDropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {typeDropdownOpen && (
                    <div className='absolute z-50 mt-1.5 max-h-56 w-full overflow-y-auto rounded-lg border border-border bg-background shadow-lg'>
                      {ESTABLISHMENT_TYPE_OPTIONS.map(({ value, Icon }) => {
                        const isSelected = selectedType === value;
                        return (
                          <button
                            key={value}
                            type='button'
                            onClick={() => {
                              setSelectedType(value);
                              setTypeDropdownOpen(false);
                            }}
                            className={`flex w-full items-center gap-md px-md py-2.5 text-sm transition-colors hover:bg-muted/50 ${
                              isSelected
                                ? 'bg-primary/5 font-medium text-primary'
                                : 'text-foreground'
                            }`}
                          >
                            <Icon className='size-4 shrink-0 text-muted-foreground' />
                            <span>{typeLabel(value)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {fieldErrors.name && (
                <FieldError id='location-name-error'>{t('errors.name')}</FieldError>
              )}

              <div className='space-y-sm'>
                <Label htmlFor='location-description'>{t('descriptionLabel')}</Label>
                <Textarea
                  id='location-description'
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  maxLength={500}
                  rows={3}
                  aria-describedby={
                    fieldErrors.description
                      ? 'location-description-hint location-description-error'
                      : 'location-description-hint'
                  }
                  {...(fieldErrors.description ? { 'aria-invalid': true } : {})}
                />
                <p id='location-description-hint' className='text-xs text-muted-foreground'>
                  {t('descriptionHint')}
                </p>
                {fieldErrors.description && (
                  <FieldError id='location-description-error'>{t('errors.description')}</FieldError>
                )}
              </div>

              <TextField
                id='location-street'
                label={t('streetLabel')}
                value={street}
                onChange={setStreet}
                error={fieldErrors.street ? t('errors.street') : null}
                autoComplete='street-address'
                maxLength={200}
              />
              <div className='grid grid-cols-2 gap-md'>
                <TextField
                  id='location-city'
                  label={t('cityLabel')}
                  value={city}
                  onChange={setCity}
                  error={fieldErrors.city ? t('errors.city') : null}
                  autoComplete='address-level2'
                  maxLength={50}
                />
                <TextField
                  id='location-postal-code'
                  label={t('postalCodeLabel')}
                  value={postalCode}
                  onChange={value => setPostalCode(value.replace(/\D/g, ''))}
                  error={fieldErrors.postalCode ? t('errors.postalCode') : null}
                  autoComplete='postal-code'
                  inputMode='numeric'
                  maxLength={5}
                />
              </div>

              <PhoneField
                value={phone}
                onChange={handlePhoneChange}
                listingDigits={placePhone.digits}
                loading={placePhone.loading}
                error={fieldErrors.phone ? t('errors.phone') : ''}
              />

              <TextField
                id='location-email'
                label={t('emailLabel')}
                value={email}
                onChange={setEmail}
                error={fieldErrors.email ? t('errors.email') : null}
                type='email'
                autoComplete='email'
                maxLength={254}
              />

              {/* Error */}
              {error && (
                <div
                  role='alert'
                  className='flex items-center gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-2.5 text-sm text-destructive'
                >
                  <CircleAlert className='size-4 shrink-0' />
                  <div>
                    <span>{error.message}</span>
                    <FailureReference reference={error.reference} />
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className='flex gap-md pt-xs'>
                <Button
                  variant='outline'
                  className='flex-1'
                  onClick={handleBack}
                  disabled={isSubmitting}
                >
                  {t('back')}
                </Button>
                <Button className='flex-[2]' onClick={handleSubmit} disabled={isSubmitting}>
                  {isSubmitting && <LoaderCircle className='size-4 me-sm animate-spin' />}
                  {isSubmitting ? t('creating') : t('submit')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// ─── Fields ───────────────────────────────────────────────────────────────────

function FieldError({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p id={id} role='alert' className='flex items-center gap-xs text-sm text-destructive'>
      <CircleAlert className='size-4 shrink-0' aria-hidden='true' />
      <span>{children}</span>
    </p>
  );
}

/** One labelled input; its error is announced and tied to it. */
function TextField({
  id,
  label,
  value,
  onChange,
  error,
  type = 'text',
  autoComplete,
  inputMode,
  maxLength,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  type?: 'text' | 'email';
  autoComplete: string;
  inputMode?: 'numeric';
  maxLength: number;
}) {
  const errorId = `${id}-error`;
  return (
    <div className='space-y-sm'>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        autoComplete={autoComplete}
        maxLength={maxLength}
        {...(inputMode ? { inputMode } : {})}
        {...(error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {})}
      />
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
