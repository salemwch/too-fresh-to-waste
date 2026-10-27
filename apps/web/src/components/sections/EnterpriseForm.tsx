'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';

import { API_BASE_URL } from '@/lib/api-base-url';

export function EnterpriseForm() {
  const t = useTranslations('companies');
  // The form renders twice on /companies, so each field's id must be unique.
  const id = useId();
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle');
  const [form, setForm] = useState({
    businessName: '',
    email: '',
    firstName: '',
    lastName: '',
    phone: '',
    message: '',
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm(prev => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus('submitting');
    try {
      const res = await fetch(`${API_BASE_URL}/enterprise/inquiry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: form.businessName,
          email: form.email,
          firstName: form.firstName,
          lastName: form.lastName,
          phone: form.phone,
          message: form.message || undefined,
        }),
      });
      if (!res.ok) throw new Error('Request failed');
      setStatus('success');
    } catch {
      setStatus('error');
    }
  };

  return (
    // No scroll reveal. /companies renders this form twice, in the hero and in
    // the closing section, and DESIGN.md §8.4 keeps the reveal off any control
    // the user is about to use (and, for the first, off the hero).
    <div className='relative rounded-3xl overflow-hidden bg-white border border-brand-teal/15 shadow-teal-form'>
      <div className='p-4xl md:p-6xl'>
        <p className='text-xs font-bold uppercase tracking-[0.2em] mb-sm text-accent-500'>
          {t('hero.eyebrow')}
        </p>
        <h2 className='text-2xl md:text-3xl font-bold mb-sm font-heading text-brand-dark'>
          {t('form.title')}
        </h2>
        <p className='text-sm mb-4xl text-brand-dark/55'>{t('form.sub')}</p>

        {status === 'success' ? (
          // Same entrance as the dialogs (`fade-in-0 zoom-in-95`), in CSS.
          <div className='flex flex-col items-center text-center py-4xl gap-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-200'>
            <div className='w-16 h-16 rounded-full flex items-center justify-center bg-brand-teal/[.08] border border-brand-teal/25'>
              <svg
                className='w-8 h-8 text-brand-teal'
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth={2}
                  d='M5 13l4 4L19 7'
                />
              </svg>
            </div>
            <p className='font-semibold text-lg text-brand-dark'>{t('form.success')}</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className='space-y-lg'>
            {/* Company Name */}
            <div>
              <label
                htmlFor={`${id}-businessName`}
                className='block text-xs font-semibold mb-xs text-brand-dark/70'
              >
                {t('form.fields.businessName')} *
              </label>
              <input
                type='text'
                id={`${id}-businessName`}
                name='businessName'
                required
                value={form.businessName}
                onChange={handleChange}
                className='w-full rounded-full px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border border-brand-teal/15 text-brand-dark'
              />
            </div>

            {/* Work Email */}
            <div>
              <label
                htmlFor={`${id}-email`}
                className='block text-xs font-semibold mb-xs text-brand-dark/70'
              >
                {t('form.fields.email')} *
              </label>
              <input
                type='email'
                id={`${id}-email`}
                name='email'
                required
                value={form.email}
                onChange={handleChange}
                className='w-full rounded-full px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border border-brand-teal/15 text-brand-dark'
              />
            </div>

            {/* First / Last Name */}
            <div className='grid grid-cols-2 gap-md'>
              <div>
                <label
                  htmlFor={`${id}-firstName`}
                  className='block text-xs font-semibold mb-xs text-brand-dark/70'
                >
                  {t('form.fields.firstName')} *
                </label>
                <input
                  type='text'
                  id={`${id}-firstName`}
                  name='firstName'
                  required
                  value={form.firstName}
                  onChange={handleChange}
                  className='w-full rounded-full px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border border-brand-teal/15 text-brand-dark'
                />
              </div>
              <div>
                <label
                  htmlFor={`${id}-lastName`}
                  className='block text-xs font-semibold mb-xs text-brand-dark/70'
                >
                  {t('form.fields.lastName')} *
                </label>
                <input
                  type='text'
                  id={`${id}-lastName`}
                  name='lastName'
                  required
                  value={form.lastName}
                  onChange={handleChange}
                  className='w-full rounded-full px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border border-brand-teal/15 text-brand-dark'
                />
              </div>
            </div>

            {/* Phone, deliberately optional. A required number blocks an
                  enterprise buyer who is not ready to be called, and company,
                  name and work email are already enough to make the contact the
                  page promises. */}
            <div>
              <label
                htmlFor={`${id}-phone`}
                className='block text-xs font-semibold mb-xs text-brand-dark/70'
              >
                {t('form.fields.phone')}
              </label>
              <input
                type='tel'
                id={`${id}-phone`}
                name='phone'
                value={form.phone}
                onChange={handleChange}
                className='w-full rounded-full px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all bg-cream border border-brand-teal/15 text-brand-dark'
              />
            </div>

            {/* Optional message */}
            <div>
              <label
                htmlFor={`${id}-message`}
                className='block text-xs font-semibold mb-xs text-brand-dark/70'
              >
                {t('form.fields.message')}
              </label>
              <textarea
                id={`${id}-message`}
                name='message'
                rows={2}
                value={form.message}
                onChange={handleChange}
                className='w-full rounded-2xl px-lg py-sm text-sm outline-none focus:ring-2 focus:ring-brand-teal transition-all resize-none bg-cream border border-brand-teal/15 text-brand-dark'
              />
            </div>

            <button
              type='submit'
              disabled={status === 'submitting'}
              className='w-full py-2.5 rounded-full font-bold text-sm tracking-wide text-white flex items-center justify-center gap-sm transition-[opacity,transform] duration-150 disabled:opacity-70 bg-gradient-teal motion-safe:enabled:hover:scale-[1.02] motion-safe:enabled:active:scale-[0.98]'
            >
              {status === 'submitting' ? (
                <>
                  <svg className='w-4 h-4 animate-spin' fill='none' viewBox='0 0 24 24'>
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
                  <svg className='w-4 h-4' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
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
              <p className='text-center text-sm text-accent-500'>{t('form.error')}</p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
