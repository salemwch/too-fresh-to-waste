'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle } from 'lucide-react';

import { FailureReference } from '@/components/failure-reference';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import type { EnterpriseInquiryField } from '@/lib/enterprise-inquiry';

import { useEnterpriseInquiryForm } from './use-enterprise-inquiry-form';

/**
 * Field geometry (DESIGN.md §5.1, §13.2): inputs 44px tall, 16px text on
 * phones so iOS Safari does not zoom on focus, 14px from `md`.
 */
const FIELD =
  'w-full px-lg text-md md:text-base outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border text-brand-dark';
const INPUT = `${FIELD} h-11 rounded-full`;
/** The Label role (§3.4); `text-xs` is for legal lines only (§3.2). */
const LABEL = 'block text-sm font-semibold mb-xs text-brand-dark/70';

/** In page order: the first one in error takes focus. */
const FIELDS = [
  'companyName',
  'email',
  'firstName',
  'lastName',
  'phone',
  'message',
] as const satisfies readonly EnterpriseInquiryField[];

export function EnterpriseForm() {
  const t = useTranslations('companies');
  // What it checks and how it fails is shared with /parcless-bag (§15.1). Its
  // ids come from useId: the form renders twice on /companies.
  const inquiry = useEnterpriseInquiryForm({ fields: FIELDS });
  const { status } = inquiry;

  // The form is replaced by the thank-you, so focus would fall to <body> with
  // the button it was on. It moves to the message instead (as on /careers).
  const successRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (status === 'success') successRef.current?.focus();
  }, [status]);

  /** The border that says a field is in error (§13.2 Error state). */
  const border = (name: EnterpriseInquiryField) =>
    inquiry.error(name) ? 'border-error' : 'border-brand-teal/15';

  /** §15.1: under the field, in the error red with an icon, saying what to do. */
  const fieldError = (name: EnterpriseInquiryField) => {
    const error = inquiry.error(name);
    return error ? (
      <p id={inquiry.errorId(name)} className='mt-xs flex items-start gap-xs text-sm text-error'>
        <AlertCircle className='mt-xxs size-4 shrink-0' aria-hidden='true' />
        {error}
      </p>
    ) : null;
  };

  return (
    // No scroll reveal. /companies renders this form twice, in the hero and in
    // the closing section, and DESIGN.md §8.4 keeps the reveal off any control
    // the user is about to use (and, for the first, off the hero).
    <div className='relative rounded-3xl overflow-hidden bg-white border border-brand-teal/15 shadow-teal-form'>
      <div className='p-4xl md:p-6xl'>
        {/* Coral is never text on a light ground (§2.3: 3.38 on white); the
            light-surface accent is brand green (5.11). Overline size (§3.4):
            `text-xs` is for legal lines only (§3.2). */}
        <p className='text-sm font-bold uppercase tracking-[0.2em] mb-sm text-brand-green'>
          {t('hero.eyebrow')}
        </p>
        <h2 className='text-2xl md:text-3xl font-bold mb-sm font-heading text-brand-dark'>
          {t('form.title')}
        </h2>
        {/* 70% ink, 6.36 on the white card (as the labels): 55% measured 3.87. */}
        <p className='text-sm mb-4xl text-brand-dark/70'>{t('form.sub')}</p>

        {status === 'success' ? (
          // Same entrance as the dialogs (`fade-in-0 zoom-in-95`), in CSS.
          <div
            role='status'
            className='flex flex-col items-center text-center py-4xl gap-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-200'
          >
            <div className='w-16 h-16 rounded-full flex items-center justify-center bg-brand-teal/[.08] border border-brand-teal/25'>
              <svg
                className='w-8 h-8 text-brand-teal'
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
                aria-hidden='true'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth={2}
                  d='M5 13l4 4L19 7'
                />
              </svg>
            </div>
            <p
              ref={successRef}
              tabIndex={-1}
              className='font-semibold text-lg text-brand-dark outline-none'
            >
              {t('form.success')}
            </p>
          </div>
        ) : (
          <form onSubmit={inquiry.submit} className='space-y-lg'>
            {/* Company Name */}
            <div>
              <label htmlFor={inquiry.inputId('companyName')} className={LABEL}>
                {t('form.fields.businessName')} *
              </label>
              <input
                {...inquiry.control('companyName')}
                type='text'
                autoComplete='organization'
                required
                className={`${INPUT} ${border('companyName')}`}
              />
              {fieldError('companyName')}
            </div>

            {/* Work Email */}
            <div>
              <label htmlFor={inquiry.inputId('email')} className={LABEL}>
                {t('form.fields.email')} *
              </label>
              <input
                {...inquiry.control('email')}
                type='email'
                autoComplete='email'
                required
                className={`${INPUT} ${border('email')}`}
              />
              {fieldError('email')}
            </div>

            {/* First / Last Name */}
            {/* One column on phones: inside the card's padding two columns left
                each field under 100px at 360px. */}
            <div className='grid grid-cols-1 gap-lg sm:grid-cols-2 sm:gap-md'>
              <div>
                <label htmlFor={inquiry.inputId('firstName')} className={LABEL}>
                  {t('form.fields.firstName')} *
                </label>
                <input
                  {...inquiry.control('firstName')}
                  type='text'
                  autoComplete='given-name'
                  required
                  className={`${INPUT} ${border('firstName')}`}
                />
                {fieldError('firstName')}
              </div>
              <div>
                <label htmlFor={inquiry.inputId('lastName')} className={LABEL}>
                  {t('form.fields.lastName')} *
                </label>
                <input
                  {...inquiry.control('lastName')}
                  type='text'
                  autoComplete='family-name'
                  required
                  className={`${INPUT} ${border('lastName')}`}
                />
                {fieldError('lastName')}
              </div>
            </div>

            {/* Phone, deliberately optional. A required number blocks an
                  enterprise buyer who is not ready to be called, and company,
                  name and work email are already enough to make the contact the
                  page promises. */}
            <div>
              <label htmlFor={inquiry.inputId('phone')} className={LABEL}>
                {t('form.fields.phone')}
              </label>
              <input
                {...inquiry.control('phone')}
                type='tel'
                autoComplete='tel'
                className={`${INPUT} ${border('phone')}`}
              />
              {fieldError('phone')}
            </div>

            {/* Optional message */}
            <div>
              <label htmlFor={inquiry.inputId('message')} className={LABEL}>
                {t('form.fields.message')}
              </label>
              <textarea
                {...inquiry.control('message')}
                rows={2}
                className={`${FIELD} ${border('message')} min-h-[80px] rounded-2xl py-sm resize-none`}
              />
              {fieldError('message')}
            </div>

            <button
              type='submit'
              disabled={status === 'submitting'}
              className='w-full min-h-12 py-sm rounded-full font-bold text-base tracking-wide text-white flex items-center justify-center gap-sm transition-[opacity,transform] duration-150 disabled:opacity-70 bg-gradient-teal motion-safe:enabled:hover:scale-[1.02] motion-safe:enabled:active:scale-[0.98]'
            >
              {status === 'submitting' ? (
                <>
                  <svg
                    className='w-4 h-4 animate-spin'
                    fill='none'
                    viewBox='0 0 24 24'
                    aria-hidden='true'
                  >
                    <circle
                      className='opacity-25'
                      cx='12'
                      cy='12'
                      r='10'
                      stroke='currentColor'
                      strokeWidth='4'
                    />
                    <path className='opacity-75' fill='currentColor' d='M4 12a8 8 0 018-8v8H4z' />
                  </svg>
                  {t('form.submitting')}
                </>
              ) : (
                <>
                  {t('form.submit')}
                  <svg
                    className='w-4 h-4 rtl:rotate-180'
                    fill='none'
                    stroke='currentColor'
                    viewBox='0 0 24 24'
                    aria-hidden='true'
                  >
                    <path
                      strokeLinecap='round'
                      strokeLinejoin='round'
                      strokeWidth={2}
                      d='M17 8l4 4m0 0l-4 4m4-4H3'
                    />
                  </svg>
                </>
              )}
            </button>

            {status === 'error' && (
              <div role='alert' className='text-center text-sm text-error'>
                <p>{inquiry.failure?.message ?? t('form.error')}</p>
                <FailureReference reference={inquiry.failure?.reference ?? null} />
              </div>
            )}
          </form>
        )}
        <UnsavedChangesGuard {...inquiry.unsaved} />
      </div>
    </div>
  );
}
