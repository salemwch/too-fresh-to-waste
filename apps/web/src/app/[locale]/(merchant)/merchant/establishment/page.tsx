'use client';

import React, { useState, useEffect, useRef, useCallback, KeyboardEvent } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { isEstablishmentType } from '@/components/dashboard/admin/establishment-type-label';
import {
  establishmentService,
  type LegalDocumentType,
  type UpdateEstablishmentData,
} from '@/services/establishment.service';
import type { MyEstablishment } from '@/types/dashboard';
import { ESTABLISHMENT_IMAGES_MAX, type ApiSchemas } from '@foodwaste/shared';
import { useAuthStore } from '@/lib/auth';
import { selectedShop, useStoreSavedEstablishment } from '@/hooks/use-merchant-dashboard';
import { Link } from '@/i18n/routing';
import { Input, Button, cn } from '@foodwaste/ui';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import { Switch } from '@/components/ui/switch';
import { responseStatus } from '@/lib/http-failure';
import {
  Store,
  Phone,
  Mail,
  Globe,
  Hash,
  MapPin,
  Clock,
  Camera,
  LoaderCircle,
  CircleAlert,
  CircleCheck,
  X,
  Star,
  ShoppingBag,
  CheckCheck,
  Eye,
  FileText,
  Upload,
  Clock3,
  Copy,
} from 'lucide-react';

// ─── Constants ────────────────────────────────────────────────────────────────

const ACCEPTED_IMAGE_TYPES = 'image/jpeg,image/png,image/webp';
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB

/** The shop's legal documents as `my-establishment` sends them (`MyEstablishmentLegalDocumentsDto`). */
type LegalDocuments = NonNullable<MyEstablishment['legalDocuments']>;
/** What the page shows of one document: when it was uploaded, whether it was verified. */
type DocumentMetadata = ApiSchemas['MyEstablishmentDocumentDto'];
type LegalDocumentKey<Suffix extends string> = Extract<keyof LegalDocuments, `${string}${Suffix}`>;

const LEGAL_DOCS: {
  type: LegalDocumentType;
  urlKey: LegalDocumentKey<'Url'>;
  metaKey: LegalDocumentKey<'Metadata'>;
  labelKey: string;
}[] = [
  {
    type: 'business_license',
    urlKey: 'businessLicenseUrl',
    metaKey: 'businessLicenseMetadata',
    labelKey: 'docBusinessLicense',
  },
  {
    type: 'food_safety_license',
    urlKey: 'foodSafetyLicenseUrl',
    metaKey: 'foodSafetyLicenseMetadata',
    labelKey: 'docFoodSafetyLicense',
  },
  {
    type: 'insurance_document',
    urlKey: 'insuranceDocumentUrl',
    metaKey: 'insuranceDocumentMetadata',
    labelKey: 'docInsurance',
  },
  {
    type: 'tax_certificate',
    urlKey: 'taxCertificateUrl',
    metaKey: 'taxCertificateMetadata',
    labelKey: 'docTaxCertificate',
  },
  {
    type: 'owner_id_document',
    urlKey: 'ownerIdDocumentUrl',
    metaKey: 'ownerIdDocumentMetadata',
    labelKey: 'docOwnerId',
  },
];

const ESTABLISHMENT_TYPES = [
  { value: 'restaurant', labelKey: 'typeRestaurant' },
  { value: 'bakery', labelKey: 'typeBakery' },
  { value: 'grocery_store', labelKey: 'typeGroceryStore' },
  { value: 'cafe', labelKey: 'typeCafe' },
  { value: 'fast_food', labelKey: 'typeFastFood' },
  { value: 'supermarket', labelKey: 'typeSupermarket' },
  { value: 'hotel', labelKey: 'typeHotel' },
  { value: 'other', labelKey: 'typeOther' },
] as const;

const DAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

type Day = (typeof DAYS)[number];

interface DayHours {
  open: string;
  close: string;
  closed: boolean;
}

const DEFAULT_DAY_HOURS: DayHours = { open: '09:00', close: '18:00', closed: false };

/** The longest description the form takes, and the limit its hint states. */
const DESCRIPTION_MAX_LENGTH = 280;

// ─── Status badge ─────────────────────────────────────────────────────────────

const STATUS_LABEL_KEYS: Record<string, string> = {
  active: 'statusActive',
  pending: 'statusPending',
  suspended: 'statusSuspended',
  rejected: 'statusRejected',
  inactive: 'statusInactive',
};

const HEADER_STATUS_STYLES: Record<string, string> = {
  active: 'bg-green-500/20 border border-green-400/30 text-green-300',
  pending: 'bg-amber-500/20 border border-amber-400/30 text-amber-300',
  suspended: 'bg-red-500/20 border border-red-400/30 text-red-300',
  rejected: 'bg-red-500/20 border border-red-400/30 text-red-300',
  inactive: 'bg-white/10 border border-white/20 text-white/75',
};

function computeProfileCompletion(est: MyEstablishment): number {
  let score = 0;
  if (est.name) score += 15;
  if (est.description) score += 10;
  if (est.type) score += 10;
  if (est.phoneNumber) score += 10;
  if (est.email) score += 10;
  if (est.website) score += 5;
  if ((est.images?.length ?? 0) > 0) score += 10;
  const docCount = LEGAL_DOCS.filter(d => !!est.legalDocuments?.[d.urlKey]).length;
  score += docCount * 6;
  return Math.min(score, 100);
}

// ─── DocRow sub-component ─────────────────────────────────────────────────────

interface DocRowProps {
  label: string;
  url: string | undefined;
  meta: DocumentMetadata | undefined;
  uploading: boolean;
  onUpload: (file: File) => void;
  tPdfOnly: string;
  tSizeError: string;
  tUploadDoc: string;
  tUploadingDoc: string;
  tReplaceDoc: string;
  tAwaitingUpload: string;
}

function DocRow({
  label,
  url,
  meta,
  uploading,
  onUpload,
  tPdfOnly,
  tSizeError,
  tUploadDoc,
  tUploadingDoc,
  tReplaceDoc,
  tAwaitingUpload,
}: DocRowProps) {
  const fmt = useFormat();
  const inputRef = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState('');

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalError('');
    if (file.type !== 'application/pdf') {
      setLocalError(tPdfOnly);
      return;
    }
    if (file.size > MAX_DOC_BYTES) {
      setLocalError(tSizeError);
      return;
    }
    onUpload(file);
  }

  const isUploaded = !!url;
  const isVerified = isUploaded && !!meta?.verified;
  const uploadDate = meta?.uploadedAt ? (fmt.date(meta.uploadedAt) ?? MISSING_VALUE) : null;

  return (
    <div className='flex flex-col'>
      <div className='flex items-center gap-md px-xl py-2.5'>
        {/* Status icon */}
        <div
          className={`h-7 w-7 shrink-0 rounded-full flex items-center justify-center ${
            isUploaded ? (isVerified ? 'bg-green-100' : 'bg-amber-50') : 'bg-amber-50'
          }`}
        >
          {isUploaded ? (
            isVerified ? (
              <CircleCheck className='h-3.5 w-3.5 text-green-600' />
            ) : (
              <Clock3 className='h-3.5 w-3.5 text-amber-500' />
            )
          ) : (
            <Clock3 className='h-3.5 w-3.5 text-amber-400' />
          )}
        </div>

        {/* Label + date */}
        <div className='flex-1 min-w-0'>
          <p className='text-sm font-semibold text-slate-800'>{label}</p>
          <p className='text-xs text-slate-400 mt-xxs'>
            {isUploaded && uploadDate ? uploadDate : tAwaitingUpload}
          </p>
        </div>

        {/* Action button */}
        <div className='shrink-0'>
          <input
            ref={inputRef}
            type='file'
            accept='application/pdf'
            className='hidden'
            onChange={handleFileChange}
            aria-label={isUploaded ? tReplaceDoc : tUploadDoc}
          />
          {isUploaded ? (
            <button
              type='button'
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              className='rounded-full border border-slate-200 px-lg py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors'
            >
              {uploading ? tUploadingDoc : tReplaceDoc}
            </button>
          ) : (
            <button
              type='button'
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              className='flex items-center gap-1.5 rounded-full bg-primary px-lg py-1.5 text-xs font-medium text-white hover:bg-primary/90 disabled:opacity-50 transition-colors'
            >
              {uploading ? (
                <LoaderCircle className='h-3.5 w-3.5 animate-spin' />
              ) : (
                <Upload className='h-3.5 w-3.5' />
              )}
              {uploading ? tUploadingDoc : tUploadDoc}
            </button>
          )}
        </div>
      </div>

      {localError && <p className='px-xl pb-sm text-[10px] text-red-500'>{localError}</p>}
    </div>
  );
}

// ─── Page component ───────────────────────────────────────────────────────────

export default function MerchantEstablishmentPage() {
  const t = useTranslations('dashboard.merchantEstablishment');
  const tCommon = useTranslations('common');
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const activeEstablishmentId = useAuthStore(s => s.activeEstablishmentId);

  // ── Tab state ────────────────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<'profile' | 'hours' | 'documents'>('profile');

  // ── Remote state ────────────────────────────────────────────────────────────
  const [establishment, setEstablishment] = useState<MyEstablishment | null>(null);
  const [isLoadingPage, setIsLoadingPage] = useState(true);
  const [loadError, setLoadError] = useState('');
  /** The failed load's error, read into words where the page says it failed. */
  const [loadFailure, setLoadFailure] = useState<unknown>(null);
  /** Bumped by Retry to load again after a failed load. */
  const [loadAttempt, setLoadAttempt] = useState(0);
  const retryLoad = useCallback(() => setLoadAttempt(n => n + 1), []);

  // ── Form state ──────────────────────────────────────────────────────────────
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState('');
  const [website, setWebsite] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [acceptsReservations, setAcceptsReservations] = useState(false);
  const [cuisineTypes, setCuisineTypes] = useState<string[]>([]);
  const [cuisineInput, setCuisineInput] = useState('');
  const [businessHours, setBusinessHours] = useState<Record<Day, DayHours>>(
    () => Object.fromEntries(DAYS.map(d => [d, { ...DEFAULT_DAY_HOURS }])) as Record<Day, DayHours>,
  );

  // ── Save state ───────────────────────────────────────────────────────────────
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<FailureCopy | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const storeSavedEstablishment = useStoreSavedEstablishment();
  const profileFormRef = useRef<HTMLFormElement>(null);
  /** Bumped by a save stopped on a required field: the profile form then says which. */
  const [profileCheck, setProfileCheck] = useState(0);

  // ── Photo state ──────────────────────────────────────────────────────────────
  /** Photos whose file did not load, by URL (an index moves when one is removed). */
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(new Set());
  const [isUploadingPhotos, setIsUploadingPhotos] = useState(false);
  /** The photo being removed; every remove button waits for it. */
  const [removingPhoto, setRemovingPhoto] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<FailureCopy | null>(null);
  const [photoSuccess, setPhotoSuccess] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // ── Legal documents state ─────────────────────────────────────────────────────
  const [docUploading, setDocUploading] = useState<Partial<Record<LegalDocumentType, boolean>>>({});
  const [docFeedback, setDocFeedback] = useState<{
    type: 'success' | 'error';
    msg: string;
    reference: string | null;
  } | null>(null);

  // ── Load establishment (re-fetches when dropdown selection changes) ──────────
  /*
   * Declared above the effect that calls it. It is a hoisted function
   * declaration so the old bottom placement ran, but the compiler is right
   * that reading a binding before its declaration means the earlier reference
   * cannot track later changes to it.
   */
  function populateForm(est: MyEstablishment) {
    setName(est.name ?? '');
    setDescription(est.description ?? '');
    setType(est.type ?? '');
    setWebsite(est.website ?? '');
    setPhoneNumber(est.phoneNumber ?? '');
    setEmail(est.email ?? '');
    setAcceptsReservations(est.acceptsReservations ?? false);
    setCuisineTypes(est.cuisineTypes ?? []);

    if (est.businessHours) {
      const merged = {
        ...Object.fromEntries(DAYS.map(d => [d, { ...DEFAULT_DAY_HOURS }])),
      } as Record<Day, DayHours>;
      for (const day of DAYS) {
        const raw = est.businessHours[day];
        if (raw)
          merged[day] = {
            open: raw.open ?? '09:00',
            close: raw.close ?? '18:00',
            closed: raw.closed ?? false,
          };
      }
      setBusinessHours(merged);
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setIsLoadingPage(true);
      setLoadError('');
      setLoadFailure(null);
      try {
        const res = await establishmentService.getMyEstablishment();
        if (cancelled) return;
        const list = res.data.data;
        if (!Array.isArray(list) || list.length === 0) {
          setLoadError('notFound');
          return;
        }
        // The shop the owner picked, by the rule every dashboard reader uses.
        const est = selectedShop(list, activeEstablishmentId);
        if (!est) {
          setLoadError('notFound');
          return;
        }
        setEstablishment(est);
        populateForm(est);
      } catch (err) {
        if (!cancelled) {
          setLoadFailure(err);
          // Only the API saying there is no such establishment is "not found";
          // any other failure is a failed load, with its reason and Retry.
          setLoadError(responseStatus(err) === 404 ? 'notFound' : 'error');
        }
      } finally {
        if (!cancelled) setIsLoadingPage(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [activeEstablishmentId, loadAttempt]);

  // A save stopped on the profile: once the profile form shows (a save from the
  // hours tab switches to it), the browser points at the field and says why.
  useEffect(() => {
    if (profileCheck > 0) profileFormRef.current?.reportValidity();
  }, [profileCheck]);

  // ── Save handler ──────────────────────────────────────────────────────────────
  async function doSave() {
    if (!establishment) return;

    // The name, description and phone are required: the API keeps a shop's
    // own and refuses an empty one. A blank one (spaces only included) stops
    // the save before the request, on the field's own message, from either
    // tab; so does anything else the profile form refuses (the name or
    // description too short, an email that is not one).
    const blank = [name, description, phoneNumber].some(value => value.trim() === '');
    if (blank || profileFormRef.current?.checkValidity() === false) {
      if (name.trim() === '') setName('');
      if (description.trim() === '') setDescription('');
      if (phoneNumber.trim() === '') setPhoneNumber('');
      setActiveTab('profile');
      setProfileCheck(n => n + 1);
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaveSuccess(false);

    // NOTE: address is intentionally omitted - it was set from Google Maps at signup
    // and requires coordinates; updating it needs a dedicated geocoding flow.
    const payload: UpdateEstablishmentData = {
      name: name.trim(),
      description: description.trim(),
      type: isEstablishmentType(type) ? type : undefined,
      phoneNumber: phoneNumber.trim(),
      // An emptied email or website is removed (null); the API keeps one left out.
      email: email.trim() || null,
      website: website.trim() || null,
      cuisineTypes: cuisineTypes.length > 0 ? cuisineTypes : undefined,
      acceptsReservations,
      businessHours,
    };

    try {
      const res = await establishmentService.updateEstablishment(establishment._id, payload);
      setEstablishment(res.data.data);
      storeSavedEstablishment(res.data.data);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 4000);
    } catch (err) {
      setSaveError(failureCopy(err, t('error')));
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    await doSave();
  }

  // ── Photo upload handler ──────────────────────────────────────────────────────
  async function handlePhotosSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length || !establishment) return;

    setPhotoError(null);
    setPhotoSuccess(false);

    const currentCount = establishment.images?.length ?? 0;
    if (currentCount + files.length > ESTABLISHMENT_IMAGES_MAX) {
      setPhotoError({
        message: t('photosLimitError', { max: ESTABLISHMENT_IMAGES_MAX }),
        reference: null,
      });
      return;
    }

    for (const file of files) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        setPhotoError({ message: t('photosTypeError'), reference: null });
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setPhotoError({ message: t('photosSizeError'), reference: null });
        return;
      }
    }

    setIsUploadingPhotos(true);
    try {
      const res = await establishmentService.uploadImages(establishment._id, files);
      setEstablishment(res.data.data);
      storeSavedEstablishment(res.data.data);
      setPhotoSuccess(true);
      setTimeout(() => setPhotoSuccess(false), 4000);
    } catch (err) {
      setPhotoError(failureCopy(err, t('photosError')));
    } finally {
      setIsUploadingPhotos(false);
    }
  }

  // ── Photo removal ─────────────────────────────────────────────────────────────
  async function handlePhotoRemove(url: string) {
    if (!establishment || removingPhoto !== null) return;
    setRemovingPhoto(url);
    setPhotoError(null);
    setPhotoSuccess(false);
    try {
      const res = await establishmentService.removeImage(establishment._id, url);
      setEstablishment(res.data.data);
      storeSavedEstablishment(res.data.data);
    } catch (err) {
      setPhotoError(failureCopy(err, t('photoRemoveError')));
    } finally {
      setRemovingPhoto(null);
    }
  }

  // ── Legal document handlers ───────────────────────────────────────────────────
  async function handleDocUpload(docType: LegalDocumentType, file: File) {
    if (!establishment) return;
    setDocUploading(p => ({ ...p, [docType]: true }));
    setDocFeedback(null);
    const uploadedId = establishment._id;
    try {
      await establishmentService.uploadDocument(uploadedId, docType, file);
    } catch (err) {
      const { message, reference } = failureCopy(err, t('docUploadError'));
      setDocFeedback({ type: 'error', msg: message, reference });
      setDocUploading(p => ({ ...p, [docType]: false }));
      return;
    }
    setDocFeedback({ type: 'success', msg: t('docUploadSuccess'), reference: null });
    setTimeout(() => setDocFeedback(null), 4000);
    // The upload answers the stored document, not the establishment: read it
    // again the way the page loads it. The form is left as typed.
    try {
      const res = await establishmentService.getMyEstablishment();
      const fresh = Array.isArray(res.data.data)
        ? res.data.data.find(e => e._id === uploadedId)
        : undefined;
      // Only while the page still shows the establishment the file went to.
      if (fresh) setEstablishment(cur => (cur?._id === uploadedId ? fresh : cur));
    } catch {
      // Saved: the row shows it on the next load.
    } finally {
      setDocUploading(p => ({ ...p, [docType]: false }));
    }
  }

  // ── Cuisine tag helpers ────────────────────────────────────────────────────────
  function addCuisineTag() {
    const tag = cuisineInput.trim();
    if (tag && !cuisineTypes.includes(tag)) {
      setCuisineTypes([...cuisineTypes, tag]);
    }
    setCuisineInput('');
  }

  function handleCuisineKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addCuisineTag();
    }
  }

  function removeCuisineTag(tag: string) {
    setCuisineTypes(cuisineTypes.filter(t => t !== tag));
  }

  // ── Business hours helpers ─────────────────────────────────────────────────────
  function updateHour(day: Day, field: keyof DayHours, value: string | boolean) {
    setBusinessHours(prev => ({
      ...prev,
      [day]: { ...prev[day], [field]: value },
    }));
  }

  function applyToAll(fromDay: Day) {
    const source = businessHours[fromDay];
    setBusinessHours(
      Object.fromEntries(DAYS.map(d => [d, { ...source }])) as Record<Day, DayHours>,
    );
  }

  // ── Loading / error states ────────────────────────────────────────────────────
  if (isLoadingPage) {
    return (
      <div className='space-y-lg animate-pulse'>
        {/* Header row */}
        <div className='flex items-start justify-between gap-md'>
          <div className='space-y-1.5'>
            <div className='h-4 w-48 rounded bg-slate-200' />
            <div className='h-3 w-64 rounded bg-slate-100' />
          </div>
          <div className='flex items-center gap-sm shrink-0'>
            <div className='h-5 w-16 rounded-full bg-slate-200' />
            <div className='h-5 w-20 rounded-full bg-slate-200' />
          </div>
        </div>

        {/* Stats row */}
        <div className='flex flex-wrap items-center gap-lg rounded-xl border bg-white px-lg py-md shadow-sm'>
          <div className='h-3 w-24 rounded bg-slate-200' />
          <div className='h-3 w-20 rounded bg-slate-200' />
          <div className='h-3 w-28 rounded bg-slate-200' />
        </div>

        {/* Tab nav */}
        <div className='flex gap-xs rounded-xl bg-slate-100 p-xs'>
          {[0, 1, 2].map(i => (
            <div key={i} className='flex-1 h-8 rounded-lg bg-slate-200' />
          ))}
        </div>

        {/* Photos section */}
        <div className='rounded-xl border bg-white p-md sm:p-lg shadow-sm space-y-md'>
          <div className='flex items-center justify-between'>
            <div className='space-y-xs'>
              <div className='h-3 w-20 rounded bg-slate-200' />
              <div className='h-2.5 w-52 rounded bg-slate-100' />
            </div>
            <div className='h-7 w-24 rounded-lg bg-slate-200' />
          </div>
          <div className='grid grid-cols-4 sm:grid-cols-5 gap-sm'>
            {[0, 1, 2, 3, 4].map(i => (
              <div key={i} className='aspect-square rounded-lg bg-slate-200' />
            ))}
          </div>
        </div>

        {/* 2-col grid */}
        <div className='grid grid-cols-1 md:grid-cols-2 gap-lg'>
          {/* Basic Info */}
          <div className='rounded-xl border bg-white p-md sm:p-lg shadow-sm space-y-md'>
            <div className='h-3 w-24 rounded bg-slate-200' />
            {[60, 72, 48, 96].map((w, i) => (
              <div key={i} className='space-y-1.5'>
                <div className='h-2.5 rounded bg-slate-100' style={{ width: `${w}px` }} />
                <div className='h-8 rounded-md bg-slate-200' />
              </div>
            ))}
          </div>

          {/* Right column: Contact + Address + Options */}
          <div className='space-y-lg'>
            <div className='rounded-xl border bg-white p-md sm:p-lg shadow-sm space-y-md'>
              <div className='h-3 w-20 rounded bg-slate-200' />
              {[56, 48].map((w, i) => (
                <div key={i} className='space-y-1.5'>
                  <div className='h-2.5 rounded bg-slate-100' style={{ width: `${w}px` }} />
                  <div className='h-8 rounded-md bg-slate-200' />
                </div>
              ))}
            </div>
            <div className='rounded-xl border bg-white p-md sm:p-lg shadow-sm space-y-sm'>
              <div className='h-3 w-20 rounded bg-slate-200' />
              <div className='rounded-lg bg-slate-50 px-md py-sm space-y-1.5'>
                <div className='h-2.5 w-40 rounded bg-slate-200' />
                <div className='h-2.5 w-32 rounded bg-slate-200' />
                <div className='h-2.5 w-24 rounded bg-slate-200' />
              </div>
            </div>
            <div className='rounded-xl border bg-white p-md sm:p-lg shadow-sm space-y-md'>
              <div className='h-3 w-20 rounded bg-slate-200' />
              <div className='space-y-1.5'>
                <div className='h-2.5 w-24 rounded bg-slate-100' />
                <div className='h-8 rounded-md bg-slate-200' />
              </div>
            </div>
          </div>
        </div>

        {/* Save bar */}
        <div className='flex justify-end pt-sm border-t border-slate-100'>
          <div className='h-7 w-24 rounded-lg bg-slate-200' />
        </div>
      </div>
    );
  }

  if (loadError === 'error') {
    // A failed load is not a missing establishment: its reason, its reference, and Retry.
    const failure = failureCopy(loadFailure, t('loadFailedBody'));
    return (
      <div className='flex h-64 flex-col items-center justify-center gap-sm text-center'>
        <CircleAlert className='h-8 w-8 text-red-400' />
        <p className='font-medium text-slate-700'>{t('loadFailed')}</p>
        <p className='text-sm text-slate-500'>{failure.message}</p>
        <FailureReference reference={failure.reference} />
        <Button variant='outline' size='sm' className='mt-sm' onClick={retryLoad}>
          {tCommon('retry')}
        </Button>
      </div>
    );
  }

  if (loadError || !establishment) {
    // The API answered: there is no establishment (none on the account, or a 404).
    const failure =
      loadFailure === null ? null : failureCopy(loadFailure, t('notFoundDescription'));
    return (
      <div className='flex h-64 flex-col items-center justify-center gap-sm text-center'>
        <CircleAlert className='h-8 w-8 text-red-400' />
        <p className='font-medium text-slate-700'>{t('notFound')}</p>
        <p className='text-sm text-slate-500'>{failure?.message ?? t('notFoundDescription')}</p>
        <FailureReference reference={failure?.reference ?? null} />
      </div>
    );
  }

  const statusKey = STATUS_LABEL_KEYS[establishment.status ?? ''] ?? 'statusInactive';
  const headerStatusStyle =
    HEADER_STATUS_STYLES[establishment.status ?? ''] ?? HEADER_STATUS_STYLES['inactive'];
  const images = establishment.images ?? [];
  const profileCompletion = computeProfileCompletion(establishment);
  const pendingDocs = LEGAL_DOCS.filter(d => !establishment.legalDocuments?.[d.urlKey]).length;

  // ── Save button (shared between Profile and Hours tabs) ───────────────────
  /*
   * A render helper, not a component.
   *
   * Declared inside the page and rendered as a JSX element, React saw a fresh
   * component type on every render of the page and remounted the save bar in
   * both tabs - discarding button focus mid-save. It holds no state and calls
   * no hooks, so calling it inlines the same JSX with none of that.
   */
  const renderSaveBar = () => (
    <div className='flex items-center justify-between pt-sm border-t border-slate-100 mt-lg'>
      <div className='flex-1'>
        {saveError && (
          <>
            <div className='flex items-center gap-1.5 text-xs text-red-600'>
              <CircleAlert className='h-3.5 w-3.5 shrink-0' />
              {saveError.message}
            </div>
            <FailureReference reference={saveError.reference} />
          </>
        )}
        {saveSuccess && (
          <div className='flex items-center gap-1.5 text-xs text-green-600'>
            <CircleCheck className='h-3.5 w-3.5 shrink-0' />
            {t('success')}
          </div>
        )}
      </div>
      <Button type='submit' size='sm' className='text-xs px-md' disabled={isSaving}>
        {isSaving ? (
          <>
            <LoaderCircle className='me-xs h-3 w-3 animate-spin' />
            {t('saving')}
          </>
        ) : (
          t('saveChanges')
        )}
      </Button>
    </div>
  );

  return (
    <div className='space-y-lg'>
      {/* ── Header Card ──────────────────────────────────────────────────── */}
      <div className='relative rounded-2xl bg-primary overflow-hidden'>
        <div className='absolute inset-0 bg-gradient-to-br from-white/5 to-transparent pointer-events-none' />
        <div className='relative p-xl sm:p-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-lg'>
          {/* Left: avatar + info */}
          <div className='flex items-center gap-lg'>
            <div className='h-14 w-14 rounded-2xl bg-accent flex items-center justify-center shrink-0'>
              <span className='text-xl font-bold text-white'>
                {establishment.name.charAt(0).toUpperCase()}
              </span>
            </div>
            <div className='space-y-1.5 min-w-0'>
              <div className='flex flex-wrap items-center gap-1.5'>
                <span
                  className={`flex items-center gap-xs rounded-full px-2.5 py-xxs text-xs font-medium ${headerStatusStyle}`}
                >
                  {establishment.status === 'active' && (
                    <span className='h-1.5 w-1.5 rounded-full bg-green-400' />
                  )}
                  {t(statusKey)}
                </span>
                {establishment.isVerified && (
                  <span className='flex items-center gap-xs rounded-full bg-accent/20 border border-accent/30 px-2.5 py-xxs text-xs font-medium text-white/90'>
                    <CheckCheck className='h-3 w-3' />
                    {t('verified')}
                  </span>
                )}
              </div>
              <h1 className='text-xl sm:text-2xl font-display font-bold text-white leading-tight truncate'>
                {establishment.name}
              </h1>
              <p className='text-xs text-white/75'>{t('description')}</p>
            </div>
          </div>
          {/* Right: action buttons */}
          <div className='flex items-center gap-sm shrink-0'>
            {/* The shop's public page, in the merchant's language. The server
                sends its address only while that page shows. */}
            {establishment.publicSlug && (
              <Link
                href={`/m/${encodeURIComponent(establishment.publicSlug)}`}
                target='_blank'
                rel='noopener noreferrer'
                className='flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-white/20 px-md py-1.5 text-xs font-medium text-white transition-colors'
              >
                <Eye className='h-3.5 w-3.5' aria-hidden='true' />
                {t('preview')}
              </Link>
            )}
            <button
              type='button'
              onClick={doSave}
              disabled={isSaving || activeTab === 'documents'}
              className='flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent/90 disabled:opacity-50 px-md py-1.5 text-xs font-medium text-accent-foreground transition-colors'
            >
              {isSaving ? (
                <LoaderCircle className='h-3.5 w-3.5 animate-spin' />
              ) : (
                <CircleCheck className='h-3.5 w-3.5' />
              )}
              {isSaving ? t('saving') : t('saveChanges')}
            </button>
          </div>
        </div>
      </div>

      {/* ── Stat Cards ───────────────────────────────────────────────────── */}
      <div className='grid grid-cols-2 lg:grid-cols-4 gap-md'>
        {/* Rating */}
        <div className='rounded-xl border bg-white p-lg shadow-sm'>
          <div className='flex items-start justify-between mb-sm'>
            <p className='text-[10px] font-semibold uppercase tracking-wider text-slate-400'>
              {t('statRating')}
            </p>
            <div className='flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10 shrink-0'>
              <Star className='h-3.5 w-3.5 text-accent' />
            </div>
          </div>
          <p className='text-2xl font-bold text-slate-800 leading-tight'>
            {fmt.decimal(establishment.averageRating, 1)}
          </p>
          <p className='text-xs text-primary mt-xs'>
            {establishment.totalReviews > 0
              ? t('reviews', { count: establishment.totalReviews })
              : t('noReviewsYet')}
          </p>
        </div>

        {/* Orders */}
        <div className='rounded-xl border bg-white p-lg shadow-sm'>
          <div className='flex items-start justify-between mb-sm'>
            <p className='text-[10px] font-semibold uppercase tracking-wider text-slate-400'>
              {t('statOrders')}
            </p>
            <div className='flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 shrink-0'>
              <ShoppingBag className='h-3.5 w-3.5 text-slate-500' />
            </div>
          </div>
          <p className='text-2xl font-bold text-slate-800 leading-tight'>
            {establishment.completedOrders ?? 0}
          </p>
          <p className='text-xs text-primary mt-xs'>{t('ordersAllTime')}</p>
        </div>

        {/* Location */}
        <div className='rounded-xl border bg-white p-lg shadow-sm'>
          <div className='flex items-start justify-between mb-sm'>
            <p className='text-[10px] font-semibold uppercase tracking-wider text-slate-400'>
              {t('statLocation')}
            </p>
            <div className='flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 shrink-0'>
              <MapPin className='h-3.5 w-3.5 text-blue-500' />
            </div>
          </div>
          <p className='text-xl font-bold text-slate-800 leading-tight truncate'>
            {establishment.address?.city ?? MISSING_VALUE}
          </p>
          <p className='text-xs text-primary mt-xs truncate'>
            {establishment.address?.street ?? ''}
          </p>
        </div>

        {/* Profile Completion */}
        <div className='rounded-xl border bg-white p-lg shadow-sm'>
          <div className='flex items-start justify-between mb-sm'>
            <p className='text-[10px] font-semibold uppercase tracking-wider text-slate-400 leading-tight'>
              {t('statProfileCompletion')}
            </p>
            <div className='flex h-7 w-7 items-center justify-center rounded-lg bg-green-50 shrink-0'>
              <CircleCheck className='h-3.5 w-3.5 text-green-600' />
            </div>
          </div>
          <p className='text-2xl font-bold text-slate-800 leading-tight'>{profileCompletion}%</p>
          <p className='text-xs text-primary mt-xs'>
            {pendingDocs > 0 ? t('documentsPending', { count: pendingDocs }) : t('profileComplete')}
          </p>
        </div>
      </div>

      {/* ── Rejection reason (full-width alert) ──────────────────────────── */}
      {establishment.rejectionReason && (
        <div className='flex items-start gap-1.5 rounded-xl bg-red-50 border border-red-100 px-lg py-md text-xs text-red-700'>
          <CircleAlert className='mt-xxs h-3.5 w-3.5 shrink-0' />
          <span>
            <strong>{t('rejectionReason')}:</strong> {establishment.rejectionReason}
          </span>
        </div>
      )}

      {/* ── Tab navigation ────────────────────────────────────────────────── */}
      <div className='inline-flex gap-xs rounded-full border border-slate-200 bg-white p-xs'>
        {(
          [
            { id: 'profile', labelKey: 'tabProfile' },
            { id: 'hours', labelKey: 'tabHours' },
            { id: 'documents', labelKey: 'tabDocuments' },
          ] as const
        ).map(({ id, labelKey }) => (
          <button
            key={id}
            type='button'
            onClick={() => setActiveTab(id)}
            className={`rounded-full px-lg py-1.5 text-sm font-medium transition-all ${
              activeTab === id
                ? 'bg-primary text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* TAB: PROFILE                                                      */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      {activeTab === 'profile' && (
        <form ref={profileFormRef} onSubmit={handleSave} className='space-y-lg'>
          {/* Photos */}
          <section className='rounded-xl border bg-white p-md sm:p-lg shadow-sm'>
            <div className='flex items-center justify-between mb-md'>
              <div>
                <h2 className='text-xs font-medium text-slate-700 flex items-center gap-1.5'>
                  <Camera className='h-3.5 w-3.5 text-primary-500' />
                  {t('photos')}
                  <span className='text-slate-400'>
                    ({images.length}/{ESTABLISHMENT_IMAGES_MAX})
                  </span>
                </h2>
                <p className='mt-xxs text-xs text-slate-400'>
                  {t('photosHint', { max: ESTABLISHMENT_IMAGES_MAX })}
                </p>
              </div>
              <input
                ref={photoInputRef}
                type='file'
                accept={ACCEPTED_IMAGE_TYPES}
                multiple
                className='hidden'
                onChange={handlePhotosSelect}
              />
              <Button
                type='button'
                variant='outline'
                size='sm'
                className='text-xs px-2.5'
                disabled={isUploadingPhotos || images.length >= ESTABLISHMENT_IMAGES_MAX}
                onClick={() => photoInputRef.current?.click()}
              >
                {isUploadingPhotos ? (
                  <>
                    <LoaderCircle className='me-xs h-3 w-3 animate-spin' />
                    {t('uploading')}
                  </>
                ) : (
                  <>
                    <Camera className='me-xs h-3 w-3' />
                    {t('uploadPhotos')}
                  </>
                )}
              </Button>
            </div>
            {photoError && (
              <div className='mb-md rounded-lg bg-red-50 px-md py-sm text-xs text-red-600'>
                <div className='flex items-center gap-1.5'>
                  <CircleAlert className='h-3.5 w-3.5 shrink-0' />
                  {photoError.message}
                </div>
                <FailureReference reference={photoError.reference} />
              </div>
            )}
            {photoSuccess && (
              <div className='mb-md flex items-center gap-1.5 rounded-lg bg-green-50 px-md py-sm text-xs text-green-600'>
                <CircleCheck className='h-3.5 w-3.5 shrink-0' />
                {t('photosSuccess')}
              </div>
            )}
            {images.length > 0 ? (
              <div className='grid grid-cols-4 sm:grid-cols-5 gap-sm'>
                {images.map(url => (
                  <div
                    key={url}
                    className={cn(
                      'relative aspect-square rounded-lg overflow-hidden border bg-slate-50',
                      removingPhoto === url && 'opacity-50',
                    )}
                  >
                    {failedImages.has(url) ? (
                      <div className='w-full h-full flex items-center justify-center bg-primary/10'>
                        <span className='text-lg font-bold text-primary'>
                          {establishment.name.charAt(0).toUpperCase()}
                        </span>
                      </div>
                    ) : (
                      <Image
                        src={url}
                        alt=''
                        fill
                        sizes='20vw'
                        className='object-cover'
                        onError={() => setFailedImages(prev => new Set(prev).add(url))}
                      />
                    )}
                    {/* 44px to tap; the visible mark is the small circle inside. */}
                    <button
                      type='button'
                      onClick={() => void handlePhotoRemove(url)}
                      disabled={removingPhoto !== null}
                      aria-label={t('photoRemove')}
                      className='absolute top-0 end-0 size-11 grid place-items-center disabled:cursor-not-allowed'
                    >
                      <span className='size-6 grid place-items-center rounded-full bg-black/60 text-white'>
                        <X className='size-3.5' aria-hidden='true' />
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className='flex h-20 items-center justify-center rounded-lg border-2 border-dashed border-slate-200 text-slate-400 text-xs gap-sm'>
                <Camera className='h-4 w-4' />
                {t('uploadPhotos')}
              </div>
            )}
          </section>

          {/* Basic Info + Contact & Location side by side */}
          <div className='grid grid-cols-1 lg:grid-cols-2 gap-lg'>
            {/* ── Basic Information ─────────────────────────────────────── */}
            <section className='rounded-2xl border bg-white p-lg sm:p-xl shadow-sm space-y-lg'>
              <div className='flex items-center gap-md'>
                <div className='h-11 w-11 rounded-2xl bg-slate-100 flex items-center justify-center shrink-0'>
                  <Store className='h-5 w-5 text-primary' />
                </div>
                <div>
                  <h2 className='text-sm font-semibold text-slate-800'>{t('basicInfo')}</h2>
                  <p className='text-xs text-slate-400'>{t('basicInfoHint')}</p>
                </div>
              </div>

              <div className='space-y-1.5'>
                <label
                  htmlFor='est-name'
                  className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                >
                  {t('name')}
                </label>
                <Input
                  id='est-name'
                  value={name}
                  onChange={e => setName(e.target.value)}
                  minLength={2}
                  maxLength={100}
                  required
                  className='h-7 rounded-lg text-xs'
                />
              </div>

              <div className='grid grid-cols-2 gap-md'>
                <div className='space-y-1.5'>
                  <label
                    htmlFor='est-type'
                    className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                  >
                    {t('type')}
                  </label>
                  <select
                    id='est-type'
                    value={type}
                    onChange={e => setType(e.target.value)}
                    className='w-full h-7 rounded-lg border border-slate-200 px-md text-xs focus:outline-none focus:ring-2 focus:ring-primary/30 bg-white'
                  >
                    <option value='' disabled />
                    {ESTABLISHMENT_TYPES.map(({ value, labelKey }) => (
                      <option key={value} value={value}>
                        {t(labelKey)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className='space-y-1.5'>
                  <label
                    htmlFor='est-cuisine'
                    className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                  >
                    Cuisine / Category
                  </label>
                  <div className='flex flex-wrap items-center gap-xs min-h-[28px] rounded-lg border border-slate-200 px-2.5 py-xs focus-within:ring-2 focus-within:ring-primary/30 bg-white cursor-text'>
                    {cuisineTypes.map(tag => (
                      <span
                        key={tag}
                        className='flex items-center gap-xs rounded-full bg-primary/10 px-sm py-xxs text-xs font-medium text-primary'
                      >
                        {tag}
                        <button
                          type='button'
                          onClick={() => removeCuisineTag(tag)}
                          className='text-primary/50 hover:text-primary'
                          aria-label={t('removeCuisineTag', { tag })}
                        >
                          <X className='h-3 w-3' />
                        </button>
                      </span>
                    ))}
                    <input
                      id='est-cuisine'
                      value={cuisineInput}
                      onChange={e => setCuisineInput(e.target.value)}
                      onKeyDown={handleCuisineKeyDown}
                      onBlur={addCuisineTag}
                      placeholder={cuisineTypes.length === 0 ? t('cuisinePlaceholder') : ''}
                      className='flex-1 min-w-[60px] text-sm bg-transparent outline-none placeholder:text-slate-400'
                    />
                  </div>
                </div>
              </div>

              <div className='space-y-1.5'>
                <label
                  htmlFor='est-description'
                  className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                >
                  {t('description_field')}
                </label>
                <textarea
                  id='est-description'
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  required
                  minLength={10}
                  maxLength={DESCRIPTION_MAX_LENGTH}
                  rows={4}
                  className='w-full rounded-lg border border-slate-200 px-md py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none'
                />
                <p className='text-[10px] text-slate-400'>
                  {t('descriptionLimit', { max: DESCRIPTION_MAX_LENGTH })}
                </p>
              </div>
            </section>

            {/* ── Contact & Location ────────────────────────────────────── */}
            <section className='rounded-2xl border bg-white p-lg sm:p-xl shadow-sm space-y-lg'>
              <div className='flex items-center gap-md'>
                <div className='h-11 w-11 rounded-2xl bg-accent/10 flex items-center justify-center shrink-0'>
                  <Phone className='h-5 w-5 text-accent' />
                </div>
                <div>
                  <h2 className='text-sm font-semibold text-slate-800'>{t('contactLocation')}</h2>
                  <p className='text-xs text-slate-400'>{t('contactHint')}</p>
                </div>
              </div>

              <div className='grid grid-cols-2 gap-md'>
                <div className='space-y-1.5'>
                  <label
                    htmlFor='est-phone'
                    className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                  >
                    {t('phoneNumber')}
                  </label>
                  <div className='relative'>
                    <Phone className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                    <Input
                      id='est-phone'
                      type='tel'
                      value={phoneNumber}
                      onChange={e => setPhoneNumber(e.target.value)}
                      required
                      placeholder='+216 XX XXX XXX'
                      className='h-7 rounded-lg ps-4xl text-xs'
                    />
                  </div>
                </div>
                <div className='space-y-1.5'>
                  <label
                    htmlFor='est-website'
                    className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                  >
                    {t('website')}
                  </label>
                  <div className='relative'>
                    <Globe className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                    <Input
                      id='est-website'
                      type='url'
                      value={website}
                      onChange={e => setWebsite(e.target.value)}
                      placeholder={t('websitePlaceholder')}
                      className='h-7 rounded-lg ps-4xl text-xs'
                    />
                  </div>
                </div>
              </div>

              <div className='space-y-1.5'>
                <label
                  htmlFor='est-email'
                  className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'
                >
                  {t('email')}
                </label>
                <div className='relative'>
                  <Mail className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                  <Input
                    id='est-email'
                    type='email'
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    className='h-7 rounded-lg ps-4xl text-xs'
                  />
                </div>
              </div>

              {establishment.address && (
                <>
                  <div className='space-y-1.5'>
                    {/* Caption, not a label - the value below is read-only text,
                        not a form control, so <label> would announce a control
                        that does not exist. */}
                    <span className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'>
                      {t('address')}
                    </span>
                    <div className='relative'>
                      <MapPin className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                      <div className='h-7 rounded-lg border border-slate-200 bg-slate-50 ps-4xl pe-md flex items-center text-xs text-slate-600 truncate'>
                        {establishment.address.street ?? MISSING_VALUE}
                      </div>
                    </div>
                  </div>
                  <div className='grid grid-cols-2 gap-md'>
                    <div className='space-y-1.5'>
                      <span className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'>
                        {t('city')}
                      </span>
                      <div className='relative'>
                        <MapPin className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                        <div className='h-7 rounded-lg border border-slate-200 bg-slate-50 ps-4xl pe-md flex items-center text-xs text-slate-600'>
                          {establishment.address.city ?? MISSING_VALUE}
                        </div>
                      </div>
                    </div>
                    <div className='space-y-1.5'>
                      <span className='block text-[10px] font-semibold uppercase tracking-wider text-slate-500'>
                        {t('postalCode')}
                      </span>
                      <div className='relative'>
                        <Hash className='absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400' />
                        <div className='h-7 rounded-lg border border-slate-200 bg-slate-50 ps-4xl pe-md flex items-center text-xs text-slate-600'>
                          {establishment.address.postalCode ?? MISSING_VALUE}
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>

          {renderSaveBar()}
        </form>
      )}

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* TAB: HOURS                                                        */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      {activeTab === 'hours' && (
        <form onSubmit={handleSave}>
          <section className='rounded-2xl border bg-white shadow-sm overflow-hidden'>
            {/* Header */}
            <div className='flex items-center gap-md p-lg sm:p-xl border-b border-slate-100'>
              <div className='h-11 w-11 rounded-2xl bg-slate-100 flex items-center justify-center shrink-0'>
                <Clock className='h-5 w-5 text-primary' />
              </div>
              <div>
                <h2 className='text-sm font-semibold text-slate-800'>{t('openingHours')}</h2>
                <p className='text-xs text-slate-400 mt-xxs'>{t('openingHoursHint')}</p>
              </div>
            </div>

            {/* Day rows */}
            <div className='divide-y divide-slate-100'>
              {DAYS.map(day => {
                const hours = businessHours[day];
                const isOpen = !hours.closed;
                return (
                  <div key={day} className='flex items-center gap-lg px-lg sm:px-2xl py-3.5'>
                    {/* Open or closed: the shared Switch (DESIGN.md §13.17), named by the day */}
                    <Switch
                      checked={isOpen}
                      onCheckedChange={open => updateHour(day, 'closed', !open)}
                      aria-labelledby={`${day}-name`}
                    />

                    {/* Day name */}
                    <span
                      id={`${day}-name`}
                      className='w-24 shrink-0 text-sm font-semibold text-slate-800'
                    >
                      {t(day)}
                    </span>

                    {/* Time controls - always visible, disabled when closed */}
                    <span className='text-[10px] font-semibold uppercase tracking-wider text-slate-400 shrink-0'>
                      {t('open')}
                    </span>
                    <div
                      className={`flex items-center gap-md transition-opacity ${isOpen ? 'opacity-100' : 'opacity-40'}`}
                    >
                      <label
                        htmlFor={`${day}-open`}
                        className={`flex items-center gap-sm rounded-xl border border-slate-200 bg-white px-md py-1.5 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ${isOpen ? 'cursor-text' : 'cursor-not-allowed'}`}
                      >
                        <input
                          id={`${day}-open`}
                          type='time'
                          value={hours.open}
                          disabled={!isOpen}
                          onChange={e => updateHour(day, 'open', e.target.value)}
                          className='w-[68px] bg-transparent text-sm font-medium text-slate-700 outline-none disabled:cursor-not-allowed'
                        />
                        <Clock className='h-3.5 w-3.5 shrink-0 text-slate-400' />
                      </label>
                      <span className='text-slate-400 font-medium select-none'>-</span>
                      <label
                        htmlFor={`${day}-close`}
                        className={`flex items-center gap-sm rounded-xl border border-slate-200 bg-white px-md py-1.5 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ${isOpen ? 'cursor-text' : 'cursor-not-allowed'}`}
                      >
                        <input
                          id={`${day}-close`}
                          type='time'
                          value={hours.close}
                          disabled={!isOpen}
                          onChange={e => updateHour(day, 'close', e.target.value)}
                          className='w-[68px] bg-transparent text-sm font-medium text-slate-700 outline-none disabled:cursor-not-allowed'
                        />
                        <Clock className='h-3.5 w-3.5 shrink-0 text-slate-400' />
                      </label>
                    </div>

                    {/* Apply to all */}
                    <button
                      type='button'
                      onClick={() => applyToAll(day)}
                      className='ms-auto shrink-0 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-slate-500 transition-colors hover:bg-primary/5 hover:text-primary'
                    >
                      <Copy className='h-3.5 w-3.5' />
                      {t('applyToAll')}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
          {renderSaveBar()}
        </form>
      )}

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* TAB: DOCUMENTS                                                    */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      {activeTab === 'documents' && (
        <section className='rounded-2xl border bg-white shadow-sm overflow-hidden'>
          {/* Header */}
          <div className='flex items-center gap-md p-lg sm:p-xl border-b border-slate-100'>
            <div className='h-11 w-11 rounded-full bg-slate-100 flex items-center justify-center shrink-0'>
              <FileText className='h-5 w-5 text-primary' />
            </div>
            <div>
              <h2 className='text-sm font-semibold text-slate-800'>{t('documentsTitle')}</h2>
              <p className='text-xs text-slate-400 mt-xxs'>{t('documentsHint')}</p>
            </div>
          </div>

          {/* Feedback banner */}
          {docFeedback && (
            <div
              className={`flex items-center gap-1.5 mx-xl mt-lg rounded-xl px-md py-sm text-xs ${
                docFeedback.type === 'success'
                  ? 'bg-green-50 text-green-600'
                  : 'bg-red-50 text-red-600'
              }`}
            >
              {docFeedback.type === 'success' ? (
                <CircleCheck className='h-3.5 w-3.5 shrink-0' />
              ) : (
                <CircleAlert className='h-3.5 w-3.5 shrink-0' />
              )}
              <div>
                <p>{docFeedback.msg}</p>
                <FailureReference reference={docFeedback.reference} />
              </div>
            </div>
          )}

          {/* Document rows */}
          <div className='divide-y divide-slate-100'>
            {LEGAL_DOCS.map(({ type, urlKey, metaKey, labelKey }) => (
              <DocRow
                key={type}
                label={t(labelKey)}
                url={establishment.legalDocuments?.[urlKey]}
                meta={establishment.legalDocuments?.[metaKey]}
                uploading={!!docUploading[type]}
                onUpload={file => handleDocUpload(type, file)}
                tPdfOnly={t('docPdfOnly')}
                tSizeError={t('docSizeError')}
                tUploadDoc={t('uploadDoc')}
                tUploadingDoc={t('uploadingDoc')}
                tReplaceDoc={t('replaceDoc')}
                tAwaitingUpload={t('awaitingUpload')}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
