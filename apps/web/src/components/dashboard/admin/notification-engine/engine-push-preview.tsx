'use client';

import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';

import { locales, localeConfig, type Locale } from '@/i18n/config';
import { isPreviewFailureRule } from '@/lib/notification-engine';
import type { CopyPreviewForm } from '@/types/notification-engine';

/**
 * The form each locale shows: for a real offer, its one form; for the
 * examples, one that breaks a rule if any does (so the phone shows what is
 * wrong), else the longest body (the case closest to the limits).
 */
function formsByLocale(forms: readonly CopyPreviewForm[]): Map<Locale, CopyPreviewForm> {
  const out = new Map<Locale, CopyPreviewForm>();
  const rank = (form: CopyPreviewForm): [number, number] => [
    form.failures.length > 0 ? 1 : 0,
    form.bodyLength,
  ];
  for (const form of forms) {
    const locale = locales.find(known => known === form.locale);
    if (locale === undefined) continue;
    const kept = out.get(locale);
    if (kept === undefined) {
      out.set(locale, form);
      continue;
    }
    const [failing, length] = rank(form);
    const [keptFailing, keptLength] = rank(kept);
    if (failing > keptFailing || (failing === keptFailing && length > keptLength)) {
      out.set(locale, form);
    }
  }
  return out;
}

/**
 * A phone's notification shade with the push as the server renders it, one
 * per language. Each push is laid out in its own language's direction, so the
 * Arabic one reads right to left whatever the page's locale. A push that
 * breaks a rule says which, under it, in the page's language.
 */
export function EnginePushPreview({
  forms,
  limits,
}: {
  forms: readonly CopyPreviewForm[];
  limits: { title: number; body: number; lead: number };
}) {
  const t = useTranslations('adminNotifications.engine.wording.preview');
  const byLocale = formsByLocale(forms);
  return (
    <div className='rounded-2xl bg-primary-700 p-md' aria-label={t('phone')} role='group'>
      <div className='space-y-sm'>
        {locales.map(locale => {
          const form = byLocale.get(locale);
          if (!form) return null;
          const failures = [
            ...new Set(form.failures.map(f => (isPreviewFailureRule(f) ? f : 'other'))),
          ];
          return (
            <div key={locale} className='rounded-lg bg-background p-sm shadow-sm'>
              <div lang={locale} dir={localeConfig[locale].direction} className='text-start'>
                <div className='flex items-center gap-xs text-xs font-semibold text-muted-foreground'>
                  <span className='size-3 rounded-sm bg-primary' aria-hidden='true' />
                  <span>{t('appName')}</span>
                </div>
                <p className='mt-xs break-words text-sm font-semibold'>{form.title}</p>
                <p className='break-words text-sm'>{form.body}</p>
              </div>
              <p className='mt-xs text-xs text-muted-foreground tabular-nums' dir='auto'>
                {t('lengths', {
                  language: localeConfig[locale].nativeName,
                  title: form.titleLength,
                  titleMax: limits.title,
                  body: form.bodyLength,
                  bodyMax: limits.body,
                })}
              </p>
              {failures.length > 0 && (
                <ul className='mt-xs space-y-xxs'>
                  {failures.map(rule => (
                    <li key={rule} className='flex items-start gap-xs text-xs text-error'>
                      <CircleAlert className='mt-0.5 size-3 shrink-0' aria-hidden='true' />
                      <span>{t(`failures.${rule}`, { lead: limits.lead })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
