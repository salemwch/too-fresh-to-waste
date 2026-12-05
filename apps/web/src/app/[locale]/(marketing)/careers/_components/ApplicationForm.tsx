'use client';

import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertCircle, ArrowRight, CheckCircle2, ChevronDown, Loader2 } from 'lucide-react';
import { z } from 'zod';
import { readApiError } from '@foodwaste/shared';

import { Link } from '@/i18n/routing';
import { FailureReference } from '@/components/failure-reference';
import { API_BASE_URL } from '@/lib/api-base-url';
import { ApiRefusal, plainJsonHeaders, readRefusalBody } from '@/lib/plain-fetch-refusal';
import { useServerFailure, type ServerFailure } from '@/lib/use-failure-copy';

/** The roles the backend accepts (.claude/work/careers-applications.md). */
const CAREER_POSITIONS = ['backend', 'growth', 'brand', 'frontend', 'open'] as const;
export type CareerPosition = (typeof CAREER_POSITIONS)[number];

export interface PositionOption {
  value: CareerPosition;
  label: string;
}

const LETTER_MIN = 50;
const LETTER_MAX = 4000;
const CONTACT_EMAIL = 'contact@toofreshtowaste.com';
/** The same budget as apiClient's timeout; past it, the applicant can retry or email. */
const SUBMIT_TIMEOUT_MS = 15_000;

/** The fields in the order they appear, which is the order focus moves to an error. */
const FIELDS = ['name', 'email', 'phone', 'position', 'profileUrl', 'letter', 'consent'] as const;
type Field = (typeof FIELDS)[number];

const isHttpsUrl = (value: string) => {
  if (!value.startsWith('https://')) return false;
  try {
    return Boolean(new URL(value).hostname.includes('.'));
  } catch {
    return false;
  }
};

/** The entities the API's sanitizer decodes, in its order (sanitization.util.ts). */
const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&#39;/g, "'");

/**
 * The text the API validates. Its global sanitization middleware runs before
 * validation: it decodes entities, strips every tag (sanitize-html), decodes
 * again and trims. The tag pattern approximates sanitize-html's parser: a
 * `<` followed by a letter, `/` or `!` opens a tag, so "<React>" is removed
 * while "a < b" and "<3" stay.
 */
export const apiText = (text: string) =>
  decodeEntities(decodeEntities(text).replace(/<[A-Za-z/!][^>]*>/g, '')).trim();

/**
 * Length as validator.js `isLength` (class-validator `@Length`) counts it: a
 * surrogate pair (most emoji) is one character, and a variation selector is
 * none. `String.length` counts an emoji as two.
 */
export const apiLength = (text: string) =>
  [...text].length - (text.match(/[\uFE0E\uFE0F]/g) ?? []).length;

/**
 * The API's rules, checked here so most mistakes are caught before sending.
 * Lengths are counted with `apiLength`, as the API counts them. The name is
 * measured on `apiText`, since the API sanitizes it first; the letter is
 * exempt from that (GlobalSanitizationMiddleware keeps it as typed, so "<React>"
 * survives) and is only trimmed. Email and URL syntax are close to, not identical with,
 * the API's validator.js checks, so a field the API still rejects comes back
 * as a 400 and is shown under that field (`serverFieldErrors`). Each message
 * is a key under `careers.form.errors`.
 */
const schema = z.object({
  name: z.string().superRefine((value, ctx) => {
    // The DTO also folds every whitespace run into one space.
    const length = apiLength(apiText(value).replace(/\s+/g, ' '));
    if (value.trim() === '') ctx.addIssue({ code: 'custom', message: 'nameRequired' });
    else if (length < 2 || length > 120) ctx.addIssue({ code: 'custom', message: 'nameLength' });
  }),
  email: z.string().trim().min(1, 'emailRequired').max(254, 'emailInvalid').email('emailInvalid'),
  phone: z
    .string()
    .trim()
    .max(30, 'phoneInvalid')
    .regex(/^[\d\s+()-]*$/, 'phoneInvalid'),
  position: z.enum(CAREER_POSITIONS, { error: 'positionRequired' }),
  profileUrl: z
    .string()
    .trim()
    .max(300, 'profileInvalid')
    .refine(value => value === '' || isHttpsUrl(value), 'profileInvalid'),
  letter: z.string().superRefine((value, ctx) => {
    const length = apiLength(value.trim());
    if (value.trim() === '') ctx.addIssue({ code: 'custom', message: 'letterRequired' });
    else if (length < LETTER_MIN) ctx.addIssue({ code: 'custom', message: 'letterShort' });
    else if (length > LETTER_MAX) ctx.addIssue({ code: 'custom', message: 'letterLong' });
  }),
  consent: z.literal(true, { error: 'consentRequired' }),
});

interface Values {
  name: string;
  email: string;
  phone: string;
  position: CareerPosition | '';
  profileUrl: string;
  letter: string;
  consent: boolean;
}

const INITIAL: Values = {
  name: '',
  email: '',
  phone: '',
  position: '',
  profileUrl: '',
  letter: '',
  consent: false,
};

type Errors = Partial<Record<Field, string>>;
type SubmitErrorKind = 'rateLimited' | 'invalid' | 'generic';
/**
 * Why the application was not sent: the server's reason and reference when
 * it answered (shown as is), and the kind, whose own line is shown when no
 * answer came (offline, a timeout, a proxy's page).
 */
interface SubmitError {
  kind: SubmitErrorKind;
  said: ServerFailure;
}
const NO_ANSWER: ServerFailure = Object.freeze({ message: null, reference: null });

function validate(values: Values): Errors {
  const result = schema.safeParse(values);
  if (result.success) return {};
  const errors: Errors = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] as Field;
    // The first failing rule per field is the one worth saying.
    if (!errors[field]) errors[field] = issue.message;
  }
  return errors;
}

const isField = (name: string): name is Field => (FIELDS as readonly string[]).includes(name);

/** The message for a field the API rejected; `letter` depends on which end it missed. */
const SERVER_FIELD_MESSAGE: Record<Exclude<Field, 'letter'>, string> = {
  name: 'nameLength',
  email: 'emailInvalid',
  phone: 'phoneInvalid',
  position: 'positionRequired',
  profileUrl: 'profileInvalid',
  consent: 'consentRequired',
};

/**
 * The fields a 400 names, each with this form's own message for it. The API's
 * text is not used: it is generic ("must be a valid URL"), and only these keys
 * say what to do in all three languages.
 */
function serverFieldErrors(body: unknown, values: Values): Errors {
  const errors: Errors = {};
  for (const field of Object.keys(readApiError(body).fieldErrors)) {
    if (!isField(field)) continue;
    errors[field] =
      field === 'letter'
        ? apiLength(values.letter.trim()) > LETTER_MAX
          ? 'letterLong'
          : 'letterShort'
        : SERVER_FIELD_MESSAGE[field];
  }
  return errors;
}

interface FormState {
  values: Values;
  errors: Errors;
}

type FormAction =
  | { type: 'change'; field: Field; value: Values[Field] }
  | { type: 'blur'; field: Field }
  | { type: 'errors'; errors: Errors };

/** Values and errors move together, so a re-validation always sees the latest value. */
function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case 'change': {
      const values = { ...state.values, [action.field]: action.value };
      // Re-validate as they type only once this field has shown an error.
      if (!state.errors[action.field]) return { ...state, values };
      return {
        values,
        errors: { ...state.errors, [action.field]: validate(values)[action.field] },
      };
    }
    case 'blur':
      // An untouched empty field is not an error yet; leaving it is.
      return {
        ...state,
        errors: { ...state.errors, [action.field]: validate(state.values)[action.field] },
      };
    case 'errors':
      return { ...state, errors: action.errors };
  }
}

/**
 * A job application, sent to POST /careers/applications.
 *
 * DESIGN.md §15.1: one column, required fields marked, validation on blur and
 * again on change once a field has errored, an actionable message under the
 * field on a reserved line, and on submit the label kept with a spinner beside
 * it, every value kept on failure and focus on the first error.
 */
export function ApplicationForm({ positions }: { positions: readonly PositionOption[] }) {
  const t = useTranslations('careers.form');
  const locale = useLocale();
  const formId = useId();
  const id = (field: string) => `${formId}-${field}`;

  const [{ values, errors }, dispatch] = useReducer(formReducer, {
    values: INITIAL,
    errors: {},
  });
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success'>('idle');
  const [submitError, setSubmitError] = useState<SubmitError | null>(null);
  const serverFailure = useServerFailure();
  const [showSummary, setShowSummary] = useState(false);

  const fieldRefs = useRef<Partial<Record<Field, HTMLElement | null>>>({});
  const honeypotRef = useRef<HTMLInputElement>(null);
  const successRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  // Where focus goes once the render that shows an error has committed, so
  // the field's error text (or the alert) exists when focus lands on it.
  const pendingFocus = useRef<Field | 'alert' | null>(null);

  useEffect(() => {
    if (status === 'success') successRef.current?.focus();
  }, [status]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    (target === 'alert' ? alertRef.current : fieldRefs.current[target])?.focus();
    // status is here because every failed send moves it back to idle, even
    // when the error is the same as last time and nothing else changes.
  }, [errors, submitError, status]);

  const setValue = <K extends Field>(field: K, value: Values[K]) =>
    dispatch({ type: 'change', field, value });

  const onBlur = (field: Field) => dispatch({ type: 'blur', field });

  /** Shows the errors and sends focus to the first; returns whether there were any. */
  const reportErrors = (found: Errors): boolean => {
    dispatch({ type: 'errors', errors: found });
    const invalid = FIELDS.filter(field => found[field]);
    setShowSummary(invalid.length > 3);
    pendingFocus.current = invalid[0] ?? null;
    return invalid.length > 0;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (status === 'submitting') return;
    setSubmitError(null);

    if (reportErrors(validate(values))) return;

    const website = honeypotRef.current?.value ?? '';
    const body = {
      name: values.name.trim(),
      email: values.email.trim(),
      position: values.position,
      letter: values.letter.trim(),
      consent: true,
      locale,
      ...(values.phone.trim() ? { phone: values.phone.trim() } : {}),
      ...(values.profileUrl.trim() ? { profileUrl: values.profileUrl.trim() } : {}),
      ...(website ? { website } : {}),
    };

    setStatus('submitting');
    let failure: SubmitErrorKind = 'generic';
    let said = NO_ANSWER;
    try {
      const response = await fetch(`${API_BASE_URL}/careers/applications`, {
        method: 'POST',
        headers: plainJsonHeaders(),
        body: JSON.stringify(body),
        // A stalled connection would otherwise leave the button disabled with
        // no way forward. Older browsers without AbortSignal.timeout wait.
        ...(typeof AbortSignal.timeout === 'function'
          ? { signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS) }
          : {}),
      });
      if (response.ok) {
        setStatus('success');
        return;
      }
      // A proxy's HTML error page is not JSON: no reason, no reference, no field.
      const payload = await readRefusalBody(response);
      said = serverFailure(new ApiRefusal(response.status, payload));
      if (response.status === 429) {
        failure = 'rateLimited';
      } else if (response.status === 400) {
        failure = 'invalid';
        if (reportErrors(serverFieldErrors(payload, values))) {
          // The fields say what to fix and the first one has focus; the
          // alert still announces that the application was not sent, in this
          // form's words (the API's "Validation failed" adds nothing to the
          // fields'), with the reference.
          setSubmitError({ kind: failure, said: { message: null, reference: said.reference } });
          setStatus('idle');
          return;
        }
      }
    } catch {
      // Network failure or timeout: the generic message, which offers the
      // email address.
    }
    setSubmitError({ kind: failure, said });
    setStatus('idle');
    // Announced through role="alert"; focus moves there too so keyboard and
    // screen-reader users land on what to do next.
    pendingFocus.current = 'alert';
  };

  if (status === 'success') {
    return (
      <div className='flex flex-col items-center justify-center py-4xl gap-xl text-center'>
        <div className='size-20 rounded-full bg-primary-500/10 flex items-center justify-center'>
          <CheckCircle2 className='size-10 text-primary-500' aria-hidden='true' />
        </div>
        <h3
          ref={successRef}
          tabIndex={-1}
          className='font-heading text-3xl font-bold text-primary-500 outline-none'
        >
          {t('successTitle')}
        </h3>
        <p className='text-primary-500/75 text-base max-w-md leading-relaxed'>{t('successBody')}</p>
        <p className='text-brand-green font-bold text-sm'>{t('successSignature')}</p>
      </div>
    );
  }

  const describedBy = (field: Field, extra?: string) =>
    [errors[field] ? id(`${field}-error`) : null, extra].filter(Boolean).join(' ') || undefined;

  const control = (field: Field) =>
    `w-full bg-cream border rounded-xl px-lg py-md text-md md:text-base text-primary-500 placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors ${
      errors[field] ? 'border-error' : 'border-input'
    }`;

  const errorLine = (field: Field) => (
    // Reserved even when empty, so an error appearing never shifts the form.
    <p id={id(`${field}-error`)} className='min-h-5 flex items-center gap-xs text-sm text-error'>
      {errors[field] ? (
        <>
          <AlertCircle className='size-4 shrink-0' aria-hidden='true' />
          {t(`errors.${errors[field]}`)}
        </>
      ) : null}
    </p>
  );

  const label = (field: Field, text: string, required: boolean) => (
    <label htmlFor={id(field)} className='text-sm font-semibold text-primary-500'>
      {text}
      {required ? (
        <span className='text-error ms-xxs' aria-hidden='true'>
          *
        </span>
      ) : null}
    </label>
  );

  const letterLength = apiLength(values.letter.trim());
  const submitting = status === 'submitting';
  // Set on submit, and gone once every field it pointed at is fixed.
  const summaryVisible = showSummary && FIELDS.some(field => errors[field]);

  return (
    <form onSubmit={onSubmit} noValidate aria-busy={submitting} className='space-y-xl'>
      <p className='text-sm text-primary-500/75'>{t('requiredNote')}</p>

      {summaryVisible ? (
        <div role='alert' className='rounded-xl border border-error bg-error/10 px-lg py-md'>
          <p className='flex items-center gap-sm text-sm font-semibold text-error'>
            <AlertCircle className='size-4 shrink-0' aria-hidden='true' />
            {t('errors.summary')}
          </p>
        </div>
      ) : null}

      {/* Who they are */}
      <div className='space-y-md'>
        <div className='flex flex-col gap-xs'>
          {label('name', t('nameLabel'), true)}
          <input
            ref={el => {
              fieldRefs.current.name = el;
            }}
            id={id('name')}
            name='name'
            type='text'
            autoComplete='name'
            required
            aria-required='true'
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy('name')}
            value={values.name}
            onChange={e => setValue('name', e.target.value)}
            onBlur={() => onBlur('name')}
            placeholder={t('namePlaceholder')}
            className={control('name')}
          />
          {errorLine('name')}
        </div>

        <div className='flex flex-col gap-xs'>
          {label('email', t('emailLabel'), true)}
          <input
            ref={el => {
              fieldRefs.current.email = el;
            }}
            id={id('email')}
            name='email'
            type='email'
            inputMode='email'
            autoComplete='email'
            dir='ltr'
            required
            aria-required='true'
            aria-invalid={Boolean(errors.email)}
            aria-describedby={describedBy('email')}
            value={values.email}
            onChange={e => setValue('email', e.target.value)}
            onBlur={() => onBlur('email')}
            placeholder={t('emailPlaceholder')}
            className={`${control('email')} text-start`}
          />
          {errorLine('email')}
        </div>

        <div className='flex flex-col gap-xs'>
          {label('phone', t('phoneLabel'), false)}
          <input
            ref={el => {
              fieldRefs.current.phone = el;
            }}
            id={id('phone')}
            name='phone'
            type='tel'
            inputMode='tel'
            autoComplete='tel'
            dir='ltr'
            aria-invalid={Boolean(errors.phone)}
            aria-describedby={describedBy('phone')}
            value={values.phone}
            onChange={e => setValue('phone', e.target.value)}
            onBlur={() => onBlur('phone')}
            placeholder={t('phonePlaceholder')}
            className={`${control('phone')} text-start`}
          />
          {errorLine('phone')}
        </div>
      </div>

      {/* The role */}
      <div className='space-y-md'>
        <div className='flex flex-col gap-xs'>
          {label('position', t('positionLabel'), true)}
          <div className='relative'>
            <select
              ref={el => {
                fieldRefs.current.position = el;
              }}
              id={id('position')}
              name='position'
              required
              aria-required='true'
              aria-invalid={Boolean(errors.position)}
              aria-describedby={describedBy('position')}
              value={values.position}
              onChange={e => setValue('position', e.target.value as CareerPosition)}
              onBlur={() => onBlur('position')}
              className={`${control('position')} appearance-none cursor-pointer pe-3xl`}
            >
              <option value='' disabled>
                {t('positionPlaceholder')}
              </option>
              {positions.map(option => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className='pointer-events-none absolute end-lg top-1/2 size-4 -translate-y-1/2 text-primary-500'
              aria-hidden='true'
            />
          </div>
          {errorLine('position')}
        </div>

        <div className='flex flex-col gap-xs'>
          {label('profileUrl', t('profileLabel'), false)}
          <input
            ref={el => {
              fieldRefs.current.profileUrl = el;
            }}
            id={id('profileUrl')}
            name='profileUrl'
            type='url'
            inputMode='url'
            autoComplete='url'
            dir='ltr'
            aria-invalid={Boolean(errors.profileUrl)}
            aria-describedby={describedBy('profileUrl', id('profileUrl-hint'))}
            value={values.profileUrl}
            onChange={e => setValue('profileUrl', e.target.value)}
            onBlur={() => onBlur('profileUrl')}
            placeholder='https://'
            className={`${control('profileUrl')} text-start`}
          />
          <p id={id('profileUrl-hint')} className='text-sm text-primary-500/75'>
            {t('profileHint')}
          </p>
          {errorLine('profileUrl')}
        </div>
      </div>

      {/* Their story */}
      <div className='flex flex-col gap-xs'>
        {label('letter', t('letterLabel'), true)}
        <textarea
          ref={el => {
            fieldRefs.current.letter = el;
          }}
          id={id('letter')}
          name='letter'
          required
          aria-required='true'
          rows={7}
          // No maxLength: it would silently cut a pasted letter, and it counts
          // UTF-16 units of the untrimmed text where the API counts characters
          // of the trimmed one (apiLength). The counter and the letterLong
          // error say when it is too long.
          aria-invalid={Boolean(errors.letter)}
          aria-describedby={describedBy('letter', id('letter-hint'))}
          value={values.letter}
          onChange={e => setValue('letter', e.target.value)}
          onBlur={() => onBlur('letter')}
          placeholder={t('letterPlaceholder')}
          className={`${control('letter')} min-h-[80px] resize-y leading-relaxed`}
        />
        <div className='flex items-start justify-between gap-md'>
          <p id={id('letter-hint')} className='text-sm text-primary-500/75'>
            {t('letterHint', { min: LETTER_MIN })}
          </p>
          <p
            className={`shrink-0 text-sm tabular-nums ${
              letterLength > LETTER_MAX ? 'font-semibold text-error' : 'text-primary-500/75'
            }`}
          >
            {t('letterCount', { count: letterLength, max: LETTER_MAX })}
          </p>
        </div>
        {errorLine('letter')}
      </div>

      {/* Consent */}
      <div className='flex flex-col gap-xs'>
        <label htmlFor={id('consent')} className='flex items-start gap-md cursor-pointer py-xs'>
          <input
            ref={el => {
              fieldRefs.current.consent = el;
            }}
            id={id('consent')}
            name='consent'
            type='checkbox'
            required
            aria-required='true'
            aria-invalid={Boolean(errors.consent)}
            aria-describedby={describedBy('consent')}
            checked={values.consent}
            onChange={e => setValue('consent', e.target.checked)}
            onBlur={() => onBlur('consent')}
            className='mt-xxs size-5 shrink-0 accent-primary-500 cursor-pointer'
          />
          <span className='text-sm leading-relaxed text-primary-500'>
            {t.rich('consentLabel', {
              link: (chunks: ReactNode) => (
                <Link
                  href='/privacy-policy'
                  className='font-semibold underline underline-offset-2 hover:text-brand-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm'
                >
                  {chunks}
                </Link>
              ),
            })}
            <span className='text-error ms-xxs' aria-hidden='true'>
              *
            </span>
          </span>
        </label>
        {errorLine('consent')}
      </div>

      {/*
        Honeypot. Out of sight and out of the accessibility tree, never in the
        tab order, so only a bot filling every field reaches it. The API
        answers a filled one like a real application and drops it. Its DOM
        name is deliberately not "website" or "url": browser autofill and
        password managers match those, and would silently drop a real
        applicant. It is sent as `website`, the contract's field.
      */}
      <div className='sr-only' aria-hidden='true'>
        <label htmlFor={id('hp')}>Leave blank</label>
        <input
          ref={honeypotRef}
          id={id('hp')}
          name='hp_field'
          type='text'
          tabIndex={-1}
          autoComplete='off'
          defaultValue=''
        />
      </div>

      {submitError ? (
        <div
          ref={alertRef}
          role='alert'
          tabIndex={-1}
          className='rounded-xl border border-error bg-error/10 px-lg py-md outline-none'
        >
          <p className='flex items-start gap-sm text-sm text-error'>
            <AlertCircle className='mt-xxs size-4 shrink-0' aria-hidden='true' />
            <span>
              {submitError.said.message ??
                t.rich(`errors.${submitError.kind}`, {
                  mail: (chunks: ReactNode) => (
                    <a
                      href={`mailto:${CONTACT_EMAIL}`}
                      className='font-semibold underline underline-offset-2'
                    >
                      {chunks}
                    </a>
                  ),
                  email: CONTACT_EMAIL,
                })}
            </span>
          </p>
          <FailureReference reference={submitError.said.reference} className='mt-xs ps-xl' />
        </div>
      ) : null}

      <button
        type='submit'
        disabled={submitting}
        className='w-full sm:w-auto inline-flex min-h-11 items-center justify-center gap-md bg-primary-500 text-white font-bold text-base px-4xl py-md rounded-full hover:bg-primary-600 transition-colors disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
      >
        {submitting ? <Loader2 className='size-4 animate-spin' aria-hidden='true' /> : null}
        {t('submit')}
        {submitting ? null : <ArrowRight className='size-4 rtl:rotate-180' aria-hidden='true' />}
      </button>
      {/* The label stays put while sending (§15.1); this says so out loud. */}
      <span role='status' className='sr-only'>
        {submitting ? t('sending') : ''}
      </span>
    </form>
  );
}
