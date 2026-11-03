'use client';

import { useId, type MouseEvent, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from '@/i18n/routing';
import { locales, type Locale, localeConfig } from '@/i18n/config';
import { writeLocaleCookie } from '@/lib/locale-cookie';
import { unsavedChanges } from '@/lib/unsaved-changes';
import { useDisclosure } from '@/hooks/useDisclosure';
import { cn } from '@foodwaste/ui';

/**
 * Switches the page language. It reloads the page in the new locale, so a form
 * with unsaved changes asks first (DESIGN.md §15.6): "Keep editing" keeps the
 * language too, and the preference cookie is written only once the user leaves.
 *
 * The query string and the hash go with it: a reset-password or verify-email
 * link carries its token in the query, a long page its place in the hash, and
 * switching language must not throw either away.
 */
function useSwitchLocale(): (next: Locale) => void {
  const router = useRouter();
  const pathname = usePathname();
  return (next: Locale) =>
    unsavedChanges.leave(() => {
      writeLocaleCookie(next);
      router.replace(`${pathname}${window.location.search}${window.location.hash}`, {
        locale: next,
      });
    });
}

/** The same page in `locale` (`localePrefix: 'always'`), for "open in a new tab" and crawlers. */
const localizedHref = (locale: Locale, pathname: string) =>
  `/${locale}${pathname === '/' ? '' : pathname}`;

const isModifiedClick = (event: MouseEvent) =>
  event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;

/**
 * The picker both buttons open: a disclosure of links, not an ARIA menu. The
 * Radix menu it replaced cost ~58 KB on every page with a header, for three
 * links. The button says whether the list is open (`aria-expanded`); each
 * language is a link to the same page in that language, written in its own
 * language and marked with `lang` / `hrefLang` so a screen reader pronounces
 * it right, and the current one is `aria-current`. Esc closes the list and
 * puts focus back on the button without closing a menu around it; a click
 * outside or focus leaving closes it too (`useDisclosure`).
 */
function LanguageMenu({
  align,
  buttonClassName,
  children,
}: {
  align: 'start' | 'end';
  buttonClassName: string;
  /** What the button shows; its name is always "Language: <current>. Change language". */
  children: ReactNode;
}) {
  const t = useTranslations('languageSwitcher');
  const locale = useLocale() as Locale;
  const pathname = usePathname();
  const switchLocale = useSwitchLocale();
  const listId = useId();
  const { isOpen, close, toggle, triggerRef, containerRef, onBlur } = useDisclosure();

  const choose = (event: MouseEvent<HTMLAnchorElement>, next: Locale) => {
    // A modified click opens the link where the browser puts it.
    if (isModifiedClick(event)) return;
    event.preventDefault();
    close();
    if (next !== locale) switchLocale(next);
  };

  return (
    <div ref={containerRef} className='relative' onBlur={onBlur}>
      <button
        ref={triggerRef}
        type='button'
        onClick={toggle}
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-label={t('trigger', { language: localeConfig[locale].nativeName })}
        className={buttonClassName}
      >
        {children}
      </button>
      <ul
        id={listId}
        hidden={!isOpen}
        className={cn(
          'absolute top-full z-50 mt-xs min-w-[8rem] rounded-md border bg-popover p-xs text-popover-foreground shadow-md',
          align === 'end' ? 'end-0' : 'start-0',
        )}
      >
        {locales.map(loc => (
          <li key={loc}>
            <a
              href={localizedHref(loc, pathname)}
              hrefLang={loc}
              lang={loc}
              dir={localeConfig[loc].direction}
              {...(loc === locale ? { 'aria-current': 'true' as const } : {})}
              onClick={event => choose(event, loc)}
              className={cn(
                'flex min-h-11 items-center rounded-sm px-sm text-base outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground',
                loc === locale && 'font-semibold',
              )}
            >
              {localeConfig[loc].nativeName}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface LanguageSwitcherProps {
  className?: string;
  buttonClassName?: string;
  showIcon?: boolean;
}

export function LanguageSwitcher({
  className = '',
  buttonClassName,
  showIcon = true,
}: LanguageSwitcherProps) {
  const locale = useLocale() as Locale;

  return (
    <div className={className}>
      <LanguageMenu
        align='end'
        buttonClassName={
          buttonClassName ??
          'flex min-h-11 items-center gap-sm px-md py-sm rounded-md bg-white/10 hover:bg-white/20 transition-colors text-white outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
        }
      >
        {showIcon && (
          <svg
            className='w-5 h-5'
            fill='none'
            stroke='currentColor'
            viewBox='0 0 24 24'
            aria-hidden='true'
          >
            <path
              strokeLinecap='round'
              strokeLinejoin='round'
              strokeWidth={2}
              d='M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9'
            />
          </svg>
        )}
        <span className='text-sm font-medium uppercase'>{locale}</span>
      </LanguageMenu>
    </div>
  );
}

/**
 * The phone and dashboard version: a small round badge with the current code.
 * It opens the same picker rather than cycling en -> fr -> ar, which reloaded
 * the page on every tap to reach the language two steps away.
 *
 * `className` styles the visible badge; the button around it is the 44px hit
 * area DESIGN.md §5.6 asks for, whatever size the badge is drawn at. `align`
 * is the edge the list lines up with: `start` at the start of the site
 * header, `end` (default) in the admin header.
 */
export function LanguageSwitcherCompact({
  className = '',
  align = 'end',
}: {
  className?: string;
  align?: 'start' | 'end';
}) {
  const locale = useLocale() as Locale;

  return (
    <LanguageMenu
      align={align}
      buttonClassName='group inline-flex size-11 items-center justify-center rounded-full outline-none'
    >
      <span
        aria-hidden='true'
        className={cn(
          'flex items-center justify-center w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2',
          className,
        )}
      >
        <span className='text-sm font-bold uppercase'>{locale}</span>
      </span>
    </LanguageMenu>
  );
}
