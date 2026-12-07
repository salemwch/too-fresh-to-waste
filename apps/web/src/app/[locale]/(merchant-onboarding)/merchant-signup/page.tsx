'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronLeft, Mail, Lock, LoaderCircle, CircleAlert } from 'lucide-react';
import { Button, Input, Label } from '@foodwaste/ui';
import { Link, useRouter } from '@/i18n/routing';
import { useLocale, useTranslations } from 'next-intl';
import Image from 'next/image';
import { useAuth } from '@/hooks/use-auth';
import {
  FEATURE_FLAGS_QUERY_KEY,
  useGoogleSignupOpen,
  useSignupsOpen,
} from '@/hooks/use-feature-flags';
import { usePlacePhone } from '@/hooks/use-place-phone';
import { isGoogleSignInConfigured } from '@/components/auth/google-sign-in-config';
import { LazyGoogleSignInButton } from '@/components/auth/lazy-google-sign-in-button';
import { AuthFormError } from '@/components/auth/auth-form-error';
import { BusinessSearchAutocomplete } from '@/components/merchant-signup/business-search-autocomplete';
import { ManualBusinessForm } from '@/components/merchant-signup/manual-business-form';
import {
  EMPTY_MANUAL_BUSINESS,
  MANUAL_BUSINESS_FIELDS,
  NO_MANUAL_ERRORS,
  manualBusinessInfo,
  type ManualBusiness,
  type ManualBusinessErrors,
  type ManualBusinessField,
} from '@/components/merchant-signup/manual-business';
import { CheckInbox } from '@/components/merchant-signup/check-inbox';
import { EstablishmentTypeSelect } from '@/components/merchant-signup/establishment-type-select';
import { guessTypeFromGoogleTypes } from '@/components/merchant-signup/establishment-types';
import { PhoneField } from '@/components/merchant-signup/phone-field';
import { SignupHero } from '@/components/merchant-signup/signup-hero';
import { SignupIdentityStep } from '@/components/merchant-signup/signup-identity-step';
import { SignupsPaused } from '@/components/merchant-signup/signups-paused';
import { signupFailure, type SignupFailure } from '@/components/merchant-signup/signup-failure';
import { isTunisianNationalNumber, toE164 } from '@/components/merchant-signup/signup-phone';
import { PasswordStrengthIndicator } from '@/components/auth/password-strength-indicator';
import { PasswordVisibilityToggle } from '@/components/auth/password-visibility-toggle';
import { meetsPasswordPolicy } from '@/lib/password-policy';
import { signedInDestination } from '@/lib/login-callback';
import { mfaChallengeOf } from '@/lib/mfa-challenge';
import { announceSession } from '@/lib/session-channel';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { authService } from '@/services/auth.service';
import type { PlaceDetails } from '@/types/geolocation';
import type { RegisterRequest } from '@foodwaste/shared';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  SUPPORT_EMAIL,
  UserRole,
  isInsideTunisia,
  type EstablishmentLocationErrorCode,
  type EstablishmentType,
} from '@foodwaste/shared';
import './merchant-signup.css';

/**
 * Two ways in, one business:
 * - Google: business -> type (+ the phone, shown from the Google listing or
 *   asked for when it has none) -> signed in. No password, no email to confirm.
 * - Email: business -> type -> email -> password + phone -> "check your inbox".
 * The choice is offered only while the Google switches are on and a client id
 * is configured; otherwise the page opens on the email path, as before.
 */
type SignupPath = 'google' | 'email';

const STEPS: Readonly<Record<SignupPath, number>> = { google: 2, email: 4 };

/** Strip HTML tag delimiters from user text input (defense-in-depth; backend also sanitizes) */
function sanitizeInput(value: string): string {
  return value.replace(/[<>]/g, '');
}

/** Field constraints — mirrored from backend RegisterDto */
const FIELD_LIMITS = {
  EMAIL_MIN: 5,
  EMAIL_MAX: 255,
} as const;

const ACCOUNT_ERROR_ID = 'signup-account-error';
const SUBMIT_ERROR_ID = 'signup-submit-error';
const BUSINESS_ERROR_ID = 'signup-business-error';
const TYPE_ERROR_ID = 'signup-type-error';

/**
 * How the business is given: picked in Google Places, or typed by hand when
 * Google Maps does not list it (`locationSource: 'manual'`).
 */
type BusinessMode = 'search' | 'manual';

/** The page's own copy for each code a hand-placed location is refused with. */
const LOCATION_ERROR_COPY = {
  LOCATION_OUTSIDE_TUNISIA: 'manualPinOutsideTunisia',
} as const satisfies Record<EstablishmentLocationErrorCode, string>;

/** The first field of the business form with an error, in the order the form shows them. */
const firstManualError = (errors: ManualBusinessErrors): ManualBusinessField | undefined =>
  MANUAL_BUSINESS_FIELDS.find(field => errors[field] !== undefined);

/** Where focus goes for each field's error. */
const MANUAL_FIELD_ID: Readonly<Record<ManualBusinessField, string>> = {
  name: 'manual-business-name',
  street: 'manual-business-street',
  city: 'manual-business-city',
  pin: 'manual-business-locate',
  type: TYPE_ERROR_ID,
};

interface FormData {
  // Business
  businessName: string;
  googlePlaceId: string;
  latitude: number;
  longitude: number;
  formattedAddress: string;
  addressComponents: PlaceDetails['addressComponents'] | null;
  types: string[];
  // Type
  establishmentType: EstablishmentType | null;
  // Email path
  email: string;
  password: string;
}

const INITIAL_FORM_DATA: FormData = {
  businessName: '',
  googlePlaceId: '',
  latitude: 0,
  longitude: 0,
  formattedAddress: '',
  addressComponents: null,
  types: [],
  establishmentType: null,
  email: '',
  password: '',
};

/**
 * The business, in the shape both sign-up routes take. Left to inference: the
 * hand-written `RegisterRequest` and the generated `BusinessInfoDto` spell the
 * type as an enum and as a string union, and this one value fits both. A
 * business typed by hand sends no `googlePlaceId` and no `types`.
 */
function businessInfoOf(formData: FormData, mode: BusinessMode, manual: ManualBusiness) {
  if (mode === 'manual') return manualBusinessInfo(manual, formData.establishmentType);
  return {
    locationSource: 'google_places' as const,
    name: formData.businessName,
    googlePlaceId: formData.googlePlaceId,
    latitude: formData.latitude,
    longitude: formData.longitude,
    formattedAddress: formData.formattedAddress,
    ...(formData.addressComponents ? { addressComponents: formData.addressComponents } : {}),
    ...(formData.types.length > 0 ? { types: formData.types } : {}),
    ...(formData.establishmentType ? { establishmentType: formData.establishmentType } : {}),
  };
}

/** A form-level message the page wrote itself, with the server's reference when it answered. */
const said = (message: string, reference: string | null = null): FailureCopy => ({
  message,
  reference,
});

/**
 * The referral code of a shared link (`?ref=`), read when the form is sent:
 * it is needed only then. Reading it while rendering (`useSearchParams`) made
 * this prerendered page wait for its Suspense boundary, so the server HTML
 * was a spinner and the hero image, the LCP element, was requested only after
 * hydration (web-performance finding 20).
 */
function referralCodeFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get('ref');
}

export default function MerchantSignupPage() {
  const t = useTranslations('merchantSignup');
  const failureCopy = useFailureCopy();
  const locale = useLocale();
  const { register } = useAuth();
  // FEATURE_NEW_SIGNUPS: the API refuses a closed sign-up either way; this
  // only stops asking for details that cannot be used.
  const signupsOpen = useSignupsOpen();
  const googleSignupOpen = useGoogleSignupOpen();
  const googleOffered = googleSignupOpen && isGoogleSignInConfigured();
  const queryClient = useQueryClient();
  const router = useRouter();

  /** `null` until the merchant chooses; the choice follows the switches until then. */
  const [chosenPath, setChosenPath] = useState<SignupPath | null>(null);
  const path: SignupPath | null = chosenPath ?? (googleOffered ? null : 'email');
  const [step, setStep] = useState(1);
  const [formData, setFormData] = useState<FormData>(INITIAL_FORM_DATA);
  const [selectedBusiness, setSelectedBusiness] = useState<PlaceDetails | null>(null);
  const [businessMode, setBusinessMode] = useState<BusinessMode>('search');
  const [manualBusiness, setManualBusiness] = useState<ManualBusiness>(EMPTY_MANUAL_BUSINESS);
  const [manualErrors, setManualErrors] = useState<ManualBusinessErrors>(NO_MANUAL_ERRORS);
  /** While the business form is checked against the shared schema (loaded on demand). */
  const [isCheckingBusiness, setIsCheckingBusiness] = useState(false);
  /** The eight national digits the merchant typed; `null` until they type, while the listing's number is used. */
  const [typedPhone, setTypedPhone] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [submitError, setSubmitError] = useState<FailureCopy | null>(null);
  const [accountError, setAccountError] = useState<FailureCopy | null>(null);
  const [businessError, setBusinessError] = useState<FailureCopy | null>(null);
  const [emailError, setEmailError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  /** Google cannot finish this sign-up; the email path, with the same business, can. */
  const [offerEmailPath, setOfferEmailPath] = useState(false);
  /**
   * The Google ID token, held only until it is sent: never stored. A fresh
   * one is asked for when the API says this one is spent or expired.
   */
  const idTokenRef = useRef<string | null>(null);
  const [needsGoogleAgain, setNeedsGoogleAgain] = useState(false);

  // A business typed by hand has no listing to read a phone from: switching
  // to it clears the Google pick, so the place id is empty.
  const placePhone = usePlacePhone(formData.googlePlaceId);

  // The listing's number until the merchant types their own; another
  // business replaces it, and it is empty while that listing is read.
  const phone = typedPhone ?? (placePhone.loading ? '' : (placePhone.digits ?? ''));

  /*
   * A Google success keeps the form submitting until the page unloads. If Back
   * then restores this page from the back/forward cache, it starts idle again.
   */
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setIsSubmitting(false);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  // ── Field updater ──
  const updateField = useCallback(<K extends keyof FormData>(key: K, value: FormData[K]) => {
    setFormData(prev => ({ ...prev, [key]: value }));
  }, []);

  const handlePhoneChange = useCallback((digits: string) => {
    setPhoneError('');
    setTypedPhone(digits);
  }, []);

  const handleTypeChange = useCallback(
    (value: EstablishmentType) => {
      updateField('establishmentType', value);
      // A type refused by the API is answered by choosing one.
      setManualErrors(prev => {
        if (prev.type === undefined) return prev;
        const { type: _refused, ...rest } = prev;
        return rest;
      });
    },
    [updateField],
  );

  // ── Business selection ──
  const handleBusinessSelect = useCallback((details: PlaceDetails) => {
    setSelectedBusiness(details);
    setBusinessError(null);
    const googleTypes = details.types ?? [];
    setFormData(prev => ({
      ...prev,
      businessName: details.name,
      googlePlaceId: details.googlePlaceId,
      latitude: details.coords.lat,
      longitude: details.coords.lng,
      formattedAddress: details.formattedAddress,
      addressComponents: details.addressComponents ?? null,
      types: googleTypes,
      // Pre-select likely type from Google's data so user just confirms or adjusts
      establishmentType: guessTypeFromGoogleTypes(googleTypes),
    }));
  }, []);

  const handleBusinessClear = useCallback(() => {
    setSelectedBusiness(null);
    setBusinessError(null);
    setFormData(prev => ({
      ...prev,
      businessName: '',
      googlePlaceId: '',
      latitude: 0,
      longitude: 0,
      formattedAddress: '',
      addressComponents: null,
      types: [],
      establishmentType: null,
    }));
  }, []);

  // ── Business typed by hand ──
  const outsideTunisiaCopy = t(LOCATION_ERROR_COPY.LOCATION_OUTSIDE_TUNISIA);

  const handleManualChange = useCallback(
    (patch: Partial<ManualBusiness>) => {
      setManualBusiness(prev => ({ ...prev, ...patch }));
      setBusinessError(null);
      setManualErrors(prev => {
        const next: ManualBusinessErrors = { ...prev };
        for (const key of Object.keys(patch) as (keyof ManualBusiness)[]) delete next[key];
        // Refused here, before anything is sent: the API would refuse it too.
        if (patch.pin && !isInsideTunisia(patch.pin.lat, patch.pin.lng)) {
          next.pin = outsideTunisiaCopy;
        }
        return next;
      });
    },
    [outsideTunisiaCopy],
  );

  const showManualErrors = useCallback((errors: ManualBusinessErrors) => {
    setManualErrors(errors);
    const first = firstManualError(errors);
    if (first) {
      requestAnimationFrame(() => document.getElementById(MANUAL_FIELD_ID[first])?.focus());
    }
  }, []);

  const switchToManual = useCallback(() => {
    // The Google pick (and its guessed type and listing phone) does not carry over.
    handleBusinessClear();
    setBusinessMode('manual');
  }, [handleBusinessClear]);

  const switchToSearch = useCallback(() => {
    setBusinessMode('search');
    setManualErrors(NO_MANUAL_ERRORS);
    setBusinessError(null);
  }, []);

  // ── Validation ──
  const isEmailValid =
    formData.email.length >= FIELD_LIMITS.EMAIL_MIN &&
    formData.email.length <= FIELD_LIMITS.EMAIL_MAX &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email);
  const isPhoneValid = isTunisianNationalNumber(phone);
  const isBusinessValid =
    businessMode === 'manual'
      ? manualBusiness.name.trim() !== '' &&
        manualBusiness.street.trim() !== '' &&
        manualBusiness.city.trim() !== '' &&
        manualBusiness.pin !== null &&
        manualErrors.pin === undefined
      : !!formData.googlePlaceId;
  const isTypeValid = !!formData.establishmentType;
  // The full server rule (length and character classes), not length alone:
  // a 12-letter password passed here and was rejected on submit.
  const isCredentialsValid = meetsPasswordPolicy(formData.password) && isPhoneValid;
  const isGoogleFinishValid = isTypeValid && isPhoneValid && !placePhone.loading;

  // ── Navigation ──
  const clearErrors = useCallback(() => {
    setSubmitError(null);
    setAccountError(null);
    setEmailError('');
    setPhoneError('');
    setOfferEmailPath(false);
  }, []);

  const handleNext = useCallback(() => {
    clearErrors();
    setStep(s => s + 1);
  }, [clearErrors]);

  const handleBack = useCallback(() => {
    clearErrors();
    if (step > 1) {
      setStep(s => s - 1);
    } else if (chosenPath !== null && googleOffered) {
      // Back to the choice: a later Google sign-in asks for a new credential.
      idTokenRef.current = null;
      setNeedsGoogleAgain(false);
      setChosenPath(null);
    } else {
      router.back();
    }
  }, [chosenPath, clearErrors, googleOffered, router, step]);

  /** Continue from the find step; a business typed by hand is checked against the shared schema first. */
  const handleFindNext = useCallback(async () => {
    if (businessMode === 'search') {
      handleNext();
      return;
    }
    setIsCheckingBusiness(true);
    try {
      const { invalidManualFields } =
        await import('@/components/merchant-signup/manual-business-validation');
      const invalid = invalidManualFields(manualBusiness, null);
      if (invalid.length === 0) {
        handleNext();
        return;
      }
      const copy: Record<ManualBusinessField, string> = {
        name: t('manualNameError'),
        street: t('manualStreetError'),
        city: t('manualCityError'),
        pin: manualBusiness.pin === null ? t('manualPinMissing') : outsideTunisiaCopy,
        type: t('manualTypeError'),
      };
      showManualErrors(Object.fromEntries(invalid.map(field => [field, copy[field]])));
    } catch {
      // The check's code could not be loaded (offline): say so, keep everything typed.
      setBusinessError(said(t('errorGeneric')));
    } finally {
      setIsCheckingBusiness(false);
    }
  }, [businessMode, handleNext, manualBusiness, outsideTunisiaCopy, showManualErrors, t]);

  const choosePath = useCallback((next: SignupPath) => {
    setChosenPath(next);
    setStep(1);
  }, []);

  const handleGoogleIdentity = useCallback(
    (idToken: string) => {
      idTokenRef.current = idToken;
      choosePath('google');
    },
    [choosePath],
  );

  const handleUseEmail = useCallback(() => choosePath('email'), [choosePath]);

  /** From a Google refusal to the email path, keeping the business, type and phone. */
  const switchToEmailPath = useCallback(() => {
    idTokenRef.current = null;
    clearErrors();
    setNeedsGoogleAgain(false);
    setChosenPath('email');
    setStep(3);
  }, [clearErrors]);

  // ── Refusals ──
  /**
   * `reference` is the server's reference for the refusal; it goes with the
   * form-level messages (a field shows only its own reason).
   */
  const showFailure = useCallback(
    (failure: SignupFailure, via: SignupPath, reference: string | null) => {
      const fallback = t('errorGeneric');
      switch (failure.kind) {
        case 'phone':
          setPhoneError(failure.message ?? fallback);
          return;
        case 'business':
          setBusinessError(said(failure.message ?? t('placeAlreadyRegistered'), reference));
          setStep(1);
          return;
        case 'reauth':
          idTokenRef.current = null;
          setNeedsGoogleAgain(true);
          setSubmitError(said(t('googleExpired'), reference));
          return;
        case 'account':
          if (via === 'email') {
            setEmailError(t('emailAlreadyInUse'));
            setStep(3);
          } else {
            // Refused after the token was checked, so its nonce is spent: the
            // way on is to log in, or to try again with another Google account.
            idTokenRef.current = null;
            setNeedsGoogleAgain(true);
            setAccountError(said(failure.message ?? fallback, reference));
          }
          return;
        case 'use-email':
          if (failure.switchesChanged) {
            void queryClient.invalidateQueries({ queryKey: FEATURE_FLAGS_QUERY_KEY });
          }
          setSubmitError(said(failure.message ?? fallback, reference));
          setOfferEmailPath(true);
          return;
        case 'location':
          // Only a business typed by hand has a pin the API checks.
          setBusinessMode('manual');
          showManualErrors({ pin: t(LOCATION_ERROR_COPY[failure.code]) });
          setStep(1);
          return;
        case 'business-fields': {
          const { type, ...business } = failure.fields;
          const first = Object.values(business)[0];
          if (first === undefined) {
            setManualErrors({ type: type ?? fallback });
            setStep(2);
          } else if (businessMode === 'manual') {
            showManualErrors(business);
            setStep(1);
          } else {
            setBusinessError(said(first, reference));
            setStep(1);
          }
          return;
        }
        case 'paused':
          // Switched off since the page loaded: read the switch again, and the
          // paused message replaces the form.
          void queryClient.invalidateQueries({ queryKey: FEATURE_FLAGS_QUERY_KEY });
          setSubmitError(said(failure.message ?? fallback, reference));
          return;
        case 'other':
          // Nothing says whether the nonce was spent before the failure, so
          // Google is asked again rather than resending a credential that may
          // be refused.
          if (via === 'google') {
            idTokenRef.current = null;
            setNeedsGoogleAgain(true);
          }
          setSubmitError(said(failure.message ?? fallback, reference));
          return;
      }
    },
    [businessMode, queryClient, showManualErrors, t],
  );

  // ── Submit: email ──
  const handleEmailSubmit = useCallback(async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    clearErrors();

    try {
      const referralCode = referralCodeFromUrl();
      const payload: RegisterRequest = {
        email: formData.email.trim().toLowerCase(),
        password: formData.password,
        phoneNumber: toE164(phone),
        ...(referralCode ? { referralCode } : {}),
        role: UserRole.MERCHANT,
        businessInfo: businessInfoOf(formData, businessMode, manualBusiness),
      };

      await register(payload);
      setRegisteredEmail(payload.email);
    } catch (error: unknown) {
      showFailure(signupFailure(error), 'email', failureCopy(error, '').reference);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    businessMode,
    clearErrors,
    failureCopy,
    formData,
    isSubmitting,
    manualBusiness,
    phone,
    register,
    showFailure,
  ]);

  // ── Submit: Google ──
  const submitGoogle = useCallback(
    async (idToken: string) => {
      if (isSubmitting) return;
      setIsSubmitting(true);
      clearErrors();
      try {
        const referralCode = referralCodeFromUrl();
        const response = await authService.googleMerchantSignup({
          idToken,
          phoneNumber: toE164(phone),
          businessInfo: businessInfoOf(formData, businessMode, manualBusiness),
          ...(referralCode ? { referralCode } : {}),
        });
        idTokenRef.current = null;
        // A new or never-signed-in account cannot have two-step verification on,
        // so a challenge here is not expected; it is still no session, and
        // fails as an unknown error instead of navigating.
        if (mfaChallengeOf(response.data.data) !== null) {
          throw new Error('Two-step challenge on a new account');
        }
        // Other tabs share the new cookies: they check the session again.
        announceSession({ type: 'started' });
        // Hard navigation: the session cookies are committed before the next
        // request reaches the middleware. Still submitting until the page
        // unloads, so a second click cannot send it again.
        window.location.href = signedInDestination(response.data.data.user.role, locale);
      } catch (error: unknown) {
        setIsSubmitting(false);
        showFailure(signupFailure(error), 'google', failureCopy(error, '').reference);
      }
    },
    [
      businessMode,
      clearErrors,
      failureCopy,
      formData,
      isSubmitting,
      locale,
      manualBusiness,
      phone,
      showFailure,
    ],
  );

  const handleGoogleSubmit = useCallback(() => {
    const idToken = idTokenRef.current;
    if (idToken) void submitGoogle(idToken);
  }, [submitGoogle]);

  /** A fresh credential after the first one was spent or expired: send the form with it. */
  const handleGoogleAgain = useCallback(
    (idToken: string) => {
      idTokenRef.current = idToken;
      setNeedsGoogleAgain(false);
      void submitGoogle(idToken);
    },
    [submitGoogle],
  );

  // ── Pieces ──
  const errorBox = (id: string, error: FailureCopy) => (
    <AuthFormError id={id} message={error.message} reference={error.reference}>
      {offerEmailPath && (
        <button
          type='button'
          onClick={switchToEmailPath}
          className='font-medium underline underline-offset-2 hover:opacity-80'
        >
          {t('useEmailInstead')}
        </button>
      )}
    </AuthFormError>
  );

  const backAndNext = (onNext: () => void, disabled: boolean) => (
    <div className='flex gap-md'>
      <Button
        variant='outline'
        className='h-11 flex-1 rounded-xl text-sm font-semibold sm:h-12'
        onClick={handleBack}
      >
        <ArrowLeft className='me-sm h-4 w-4 rtl:rotate-180' aria-hidden='true' />
        {t('back')}
      </Button>
      <Button
        className='h-11 flex-[2] rounded-xl text-sm font-semibold sm:h-12'
        disabled={disabled}
        onClick={onNext}
      >
        {t('next')}
      </Button>
    </div>
  );

  const stepTitle = (title: string, description: string) => (
    <div>
      <h2
        className='text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
        style={{ fontFamily: 'var(--font-serif)' }}
      >
        {title}
      </h2>
      <p className='mt-xs text-sm text-muted-foreground sm:text-base'>{description}</p>
    </div>
  );

  const renderStepIndicator = (total: number) => (
    <div className='flex items-center gap-sm' aria-hidden='true'>
      {Array.from({ length: total }).map((_, i) => (
        <div
          key={i}
          className={`h-1.5 flex-1 rounded-full transition-colors ${
            i < step ? 'bg-primary' : 'bg-muted'
          }`}
        />
      ))}
    </div>
  );

  const renderBusinessStep = () => (
    <div className='space-y-lg sm:space-y-xl'>
      <div>
        <h2
          className='flex items-center gap-sm text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          {t('step1Title')}
          <Image
            src='/icons/Blue Bold Modern How to Get Verified Instagram Post.svg'
            alt=''
            width={22}
            height={22}
            className='h-3 w-3 shrink-0 sm:h-4 sm:w-4'
          />
        </h2>
        <p className='mt-xs text-sm text-muted-foreground sm:text-base'>
          {businessMode === 'manual' ? t('manualDescription') : t('step1Description')}
        </p>
      </div>

      {businessMode === 'manual' ? (
        <ManualBusinessForm
          value={manualBusiness}
          errors={manualErrors}
          onChange={handleManualChange}
          onBackToSearch={switchToSearch}
        />
      ) : (
        <div className='space-y-sm'>
          <BusinessSearchAutocomplete
            onSelect={handleBusinessSelect}
            onClear={handleBusinessClear}
            selectedBusiness={selectedBusiness}
            onNotListed={switchToManual}
          />
          {!selectedBusiness && (
            <button
              type='button'
              onClick={switchToManual}
              className='flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-2 hover:text-primary/80'
            >
              {t('notOnGoogleMaps')}
            </button>
          )}
        </div>
      )}

      {businessError && (
        <AuthFormError
          id={BUSINESS_ERROR_ID}
          message={businessError.message}
          reference={businessError.reference}
        />
      )}

      <a
        href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(t('emailUsSubject'))}`}
        className='flex min-h-11 w-fit items-center gap-xs text-sm font-medium text-primary underline underline-offset-2 hover:text-primary/80'
      >
        <Mail className='size-4 shrink-0' aria-hidden='true' />
        {t('emailUs')}
      </a>

      {/* Terms */}
      <p className='text-xs leading-relaxed text-muted-foreground sm:text-sm'>
        {t('termsPrefix')}{' '}
        <Link
          href='/privacy'
          className='text-primary underline underline-offset-2 hover:text-primary/80'
        >
          {t('privacyPolicy')}
        </Link>{' '}
        {t('termsAnd')}{' '}
        <Link
          href='/terms'
          className='text-primary underline underline-offset-2 hover:text-primary/80'
        >
          {t('termsConditions')}
        </Link>
        .
      </p>

      <Button
        className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
        disabled={!isBusinessValid || businessError !== null || isCheckingBusiness}
        onClick={() => void handleFindNext()}
      >
        {t('next')}
      </Button>
    </div>
  );

  const renderTypeStep = (finishWithGoogle: boolean) => (
    <div className='space-y-xl sm:space-y-2xl'>
      {stepTitle(t('step2TypeTitle'), t('step2TypeDescription'))}

      <div className='space-y-lg'>
        <p className='text-sm font-semibold text-foreground'>{t('businessDetailsLabel')}</p>
        <EstablishmentTypeSelect value={formData.establishmentType} onChange={handleTypeChange} />
        {manualErrors.type && (
          <p
            id={TYPE_ERROR_ID}
            tabIndex={-1}
            className='flex items-start gap-xs text-sm text-error outline-none'
          >
            <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
            <span>{manualErrors.type}</span>
          </p>
        )}
        {finishWithGoogle && (
          <PhoneField
            value={phone}
            onChange={handlePhoneChange}
            listingDigits={placePhone.digits}
            loading={placePhone.loading}
            error={phoneError}
          />
        )}
      </div>

      {!finishWithGoogle ? (
        backAndNext(handleNext, !isTypeValid)
      ) : (
        <>
          {accountError && (
            <AuthFormError
              id={ACCOUNT_ERROR_ID}
              message={accountError.message}
              reference={accountError.reference}
            >
              <Link href='/login' className='font-medium underline underline-offset-2'>
                {t('loginLink')}
              </Link>
            </AuthFormError>
          )}
          {submitError && errorBox(SUBMIT_ERROR_ID, submitError)}

          {needsGoogleAgain ? (
            // Mounted only while a credential is needed, so each time asks for a new nonce.
            <LazyGoogleSignInButton onCredential={handleGoogleAgain} />
          ) : (
            <div className='flex gap-md'>
              <Button
                variant='outline'
                className='h-11 flex-1 rounded-xl text-sm font-semibold sm:h-12'
                onClick={handleBack}
                disabled={isSubmitting}
              >
                <ArrowLeft className='me-sm h-4 w-4 rtl:rotate-180' aria-hidden='true' />
                {t('back')}
              </Button>
              <Button
                className='h-11 flex-[2] rounded-xl text-sm font-semibold sm:h-12'
                disabled={!isGoogleFinishValid || isSubmitting || accountError !== null}
                onClick={handleGoogleSubmit}
              >
                {isSubmitting && (
                  <LoaderCircle className='me-sm h-4 w-4 animate-spin' aria-hidden='true' />
                )}
                {isSubmitting ? t('submitting') : t('createAccount')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );

  const renderEmailStep = () => (
    <div className='space-y-lg sm:space-y-xl'>
      {stepTitle(t('step2Title'), t('step2Description'))}

      <div className='space-y-sm'>
        <Label htmlFor='email'>{t('emailLabel')}</Label>
        <div className='relative'>
          <Mail className='pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground' />
          <Input
            id='email'
            type='email'
            placeholder={t('emailPlaceholder')}
            className={`h-11 rounded-xl border-input bg-secondary/50 ps-3xl text-sm sm:h-12 ${emailError ? 'border-destructive' : ''}`}
            value={formData.email}
            onChange={e => {
              setEmailError('');
              updateField('email', sanitizeInput(e.target.value));
            }}
            maxLength={FIELD_LIMITS.EMAIL_MAX}
            autoComplete='email'
          />
        </div>
        {emailError && (
          <div className='flex items-center gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-2.5 text-sm text-destructive'>
            <CircleAlert className='h-4 w-4 shrink-0' />
            <span>{emailError}</span>
          </div>
        )}
      </div>

      {backAndNext(handleNext, !isEmailValid)}
    </div>
  );

  const renderCredentialsStep = () => (
    <div className='space-y-lg sm:space-y-xl'>
      {stepTitle(t('step3Title'), t('step3Description'))}

      <PhoneField
        value={phone}
        onChange={handlePhoneChange}
        listingDigits={placePhone.digits}
        loading={placePhone.loading}
        error={phoneError}
      />

      <div className='space-y-sm'>
        <Label htmlFor='password'>{t('passwordLabel')}</Label>
        <div className='relative'>
          <Lock className='absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none' />
          <Input
            id='password'
            type={showPassword ? 'text' : 'password'}
            placeholder={t('passwordPlaceholder', { min: PASSWORD_MIN_LENGTH })}
            className='h-11 rounded-xl border-input bg-secondary/50 ps-3xl pe-6xl text-sm sm:h-12'
            value={formData.password}
            onChange={e => updateField('password', e.target.value)}
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete='new-password'
          />
          <PasswordVisibilityToggle
            shown={showPassword}
            onToggle={() => setShowPassword(v => !v)}
            controls='password'
          />
        </div>
        <PasswordStrengthIndicator password={formData.password} />
      </div>

      {submitError && errorBox(SUBMIT_ERROR_ID, submitError)}

      <div className='flex gap-md'>
        <Button
          variant='outline'
          className='h-11 flex-1 rounded-xl text-sm font-semibold sm:h-12'
          onClick={handleBack}
        >
          <ArrowLeft className='me-sm h-4 w-4 rtl:rotate-180' aria-hidden='true' />
          {t('back')}
        </Button>
        <Button
          className='h-11 flex-[2] rounded-xl text-sm font-semibold sm:h-12'
          disabled={!isCredentialsValid || isSubmitting}
          onClick={handleEmailSubmit}
        >
          {isSubmitting ? t('submitting') : t('createAccount')}
        </Button>
      </div>
    </div>
  );

  const renderStep = (current: SignupPath) => {
    if (step === 1) return renderBusinessStep();
    if (step === 2) return renderTypeStep(current === 'google');
    if (step === 3) return renderEmailStep();
    return renderCredentialsStep();
  };

  const renderForm = () => (
    <>
      {/* Back chevron: the previous page from the choice, the choice (or the
          previous page) from the first step, else the previous step */}
      <button
        type='button'
        onClick={handleBack}
        className='flex items-center gap-xs text-muted-foreground transition-colors hover:text-foreground'
        aria-label={t('back')}
      >
        <ChevronLeft className='h-5 w-5 rtl:rotate-180' aria-hidden='true' />
      </button>
      {path === null ? (
        <SignupIdentityStep onGoogleCredential={handleGoogleIdentity} onUseEmail={handleUseEmail} />
      ) : (
        <>
          {renderStepIndicator(STEPS[path])}
          {renderStep(path)}
        </>
      )}
    </>
  );

  return (
    <div className='merchant-signup-theme flex h-[100dvh] flex-col overflow-hidden lg:flex-row'>
      <SignupHero />

      {/* ================================================================
          RIGHT FORM SECTION — Multi-step
          ================================================================ */}
      {/* The page is one screen high, so this column scrolls on its own: the
          manual business form with its map is taller than a laptop screen.
          `my-auto` centres a short form; unlike `justify-center`, it never
          pushes a tall one above the top, where nothing can reach it. */}
      <div className='flex min-h-0 flex-1 flex-col items-center overflow-y-auto overscroll-contain bg-background px-xl py-2xl sm:p-4xl lg:p-4xl'>
        <div className='my-auto w-full max-w-md space-y-lg sm:space-y-2xl lg:space-y-4xl'>
          {registeredEmail ? (
            <CheckInbox email={registeredEmail} />
          ) : !signupsOpen ? (
            <SignupsPaused />
          ) : (
            <>
              {renderForm()}
              <p className='text-center text-sm text-muted-foreground sm:text-base'>
                {t('hasAccount')}{' '}
                <Link href='/login' className='font-medium text-primary hover:text-primary/80'>
                  {t('loginLink')}
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
