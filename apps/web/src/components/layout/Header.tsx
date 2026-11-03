'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useHasMounted } from '@/hooks/useHasMounted';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { useScrollPosition } from '@/hooks/useScrollPosition';
import { useDisclosure } from '@/hooks/useDisclosure';
import { LanguageSwitcher, LanguageSwitcherCompact } from '@/components/LanguageSwitcher';
import { Link, usePathname } from '@/i18n/routing';
import { AppDownloadButton } from '@/components/sections/AppDownloadButton';

// Navigation types
interface DropdownLink {
  label: string;
  href: string;
}
interface DropdownSection {
  title: string;
  links: DropdownLink[];
}
interface NavItem {
  label: string;
  href: string;
  dropdown?: DropdownSection[];
  icon?: React.ReactNode;
}

/**
 * Where the skip link lands: the first thing after the header. It is the
 * header's own element because the pages differ in what follows it - some
 * open a `<main>`, some a section, and the (marketing) layout's
 * `#main-content` wraps the header itself, so skipping to it would land
 * before the navigation it is meant to skip.
 */
const PAGE_CONTENT_ID = 'page-content';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Tailwind's `lg` (tailwind.config.ts `screens.lg`): where the mobile menu gives way to the desktop nav. */
const DESKTOP_QUERY = '(min-width: 1024px)';

/** How long a panel stays after the mouse leaves its item, so crossing a gap does not close it. */
const HOVER_CLOSE_DELAY_MS = 120;

function focusablesIn(root: HTMLElement | null): HTMLElement[] {
  return root ? Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)) : [];
}

/**
 * One desktop nav item with a panel. Disclosure navigation (WAI-ARIA APG): the
 * label stays a link to its page, and the chevron is its own button that opens
 * the panel by click, Enter or Space. Esc closes it and returns focus to the
 * button, focus leaving the item or a click outside closes it
 * (`useDisclosure`).
 *
 * Hover opens it for a mouse only. A tap on a touch screen at `lg` and wider
 * (an iPad) fires an emulated `mouseenter` and then the click, so a
 * mouse-event hover opened the panel and the click closed it again at once;
 * pointer events say which pointer it was. The mouse leaving does not hide a
 * panel that holds keyboard focus - focus leaving closes that one.
 *
 * The panel lives inside the item so it follows the button in the tab order;
 * it is positioned against the header, so it still spans the full width below.
 */
function DesktopNavDisclosure({
  item,
  panelId,
  isOpen,
  onOpenChange,
  linkClassName,
  buttonClassName,
  panelClassName,
  sectionTitleClassName,
  panelLinkClassName,
  currentPage,
}: {
  item: NavItem & { dropdown: DropdownSection[] };
  panelId: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  linkClassName: string;
  buttonClassName: string;
  panelClassName: string;
  sectionTitleClassName: string;
  panelLinkClassName: string;
  currentPage: (href: string) => { 'aria-current'?: 'page' };
}) {
  const t = useTranslations('header');
  const { open, close, toggle, triggerRef, containerRef, onBlur } = useDisclosure({
    open: isOpen,
    onOpenChange,
  });
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);

  return (
    // The handlers only catch events from the link and the button inside
    // (hover, focus leaving); the item itself is not a control.
    <div
      ref={containerRef}
      role='presentation'
      className='flex items-center'
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse') return;
        cancelClose();
        open();
      }}
      onPointerLeave={event => {
        if (event.pointerType !== 'mouse') return;
        cancelClose();
        closeTimer.current = setTimeout(() => {
          closeTimer.current = null;
          if (containerRef.current?.contains(document.activeElement)) return;
          close();
        }, HOVER_CLOSE_DELAY_MS);
      }}
      onBlur={onBlur}
    >
      <Link href={item.href} {...currentPage(item.href)} className={linkClassName}>
        {item.label}
        {item.icon}
      </Link>
      <button
        type='button'
        ref={triggerRef}
        onClick={() => {
          cancelClose();
          toggle();
        }}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label={t('a11y.submenu', { label: item.label })}
        className={buttonClassName}
      >
        <svg
          className={`w-3 h-3 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          fill='none'
          stroke='currentColor'
          viewBox='0 0 24 24'
          aria-hidden='true'
        >
          <path strokeLinecap='round' strokeLinejoin='round' strokeWidth={2} d='M19 9l-7 7-7-7' />
        </svg>
      </button>

      {/* ── Mega Menu - full-width, drops from bottom of header ── */}
      <div
        id={panelId}
        hidden={!isOpen}
        className={`${isOpen ? 'hidden lg:block' : 'hidden'} absolute top-full inset-x-0 shadow-2xl z-20 backdrop-blur-md ${panelClassName}`}
      >
        <div className='w-full px-2xl lg:px-6xl py-2xl'>
          <div className='flex gap-4xl xl:gap-3xl'>
            {item.dropdown.map(section => (
              <div key={section.title} className='w-44 xl:w-52 shrink-0'>
                <p
                  className={`text-sm font-bold uppercase tracking-widest mb-md ${sectionTitleClassName}`}
                >
                  {section.title}
                </p>
                <ul className='space-y-1.5'>
                  {section.links.map(link => (
                    <li key={link.label}>
                      <Link
                        href={link.href}
                        {...currentPage(link.href)}
                        className={`group flex items-start gap-xs text-base py-xs transition-colors leading-snug outline-none focus-visible:ring-2 ${panelLinkClassName}`}
                        onClick={close}
                      >
                        <span className='group-hover:translate-x-xxs rtl:group-hover:-translate-x-xxs transition-transform duration-150'>
                          {link.label}
                        </span>
                        <ChevronRight
                          aria-hidden='true'
                          className='size-3 shrink-0 mt-xs opacity-0 group-hover:opacity-100 transition-opacity duration-150 rtl:-scale-x-100'
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Header() {
  const t = useTranslations('header');
  const { isScrolled } = useScrollPosition(50);
  const hasMounted = useHasMounted();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [openMobileAccordion, setOpenMobileAccordion] = useState<string | null>(null);
  const pathname = usePathname();

  /*
   * The mobile menu behaves like a dialog for the keyboard (DESIGN.md §13.5):
   * focus moves into it on open, Tab cycles through the menu and the close
   * button, Esc closes it, and focus goes back to the hamburger on close -
   * however it closed (Esc, the backdrop, a link, scrolling, the window
   * growing to the desktop layout). The backdrop is its "outside".
   */
  const {
    triggerRef: hamburgerRef,
    containerRef: mobilePanelRef,
    toggle: toggleMobileMenu,
    close: closeMobileMenu,
  } = useDisclosure({
    open: isMobileMenuOpen,
    onOpenChange: next => {
      setIsMobileMenuOpen(next);
      if (!next) setOpenMobileAccordion(null);
    },
    closeOnOutsidePointer: false,
    returnFocus: 'always',
  });

  const isHomePage = pathname === '/';

  const NAV_ITEMS: NavItem[] = [
    {
      label: t('nav.whyChooseUs'),
      href: isHomePage ? '#features' : '/#features',
      dropdown: [
        {
          title: t('dropdown.about.sections.theApp.title'),
          links: [
            {
              label: t('dropdown.about.sections.theApp.links.howToCollect'),
              href: '/how-to-collect',
            },
          ],
        },
        {
          title: t('dropdown.about.sections.aboutUs.title'),
          links: [
            { label: t('dropdown.about.sections.aboutUs.links.careers'), href: '/careers' },
            {
              label: t('dropdown.about.sections.aboutUs.links.missionDriven'),
              href: '/mission-driven',
            },
            { label: t('dropdown.about.sections.aboutUs.links.esg'), href: '/esg' },
            { label: t('dropdown.about.sections.aboutUs.links.heroes'), href: '/heroes' },
          ],
        },
        {
          title: t('dropdown.about.sections.aboutFoodWaste.title'),
          links: [
            {
              label: t('dropdown.about.sections.aboutFoodWaste.links.facts'),
              href: '/food-waste-facts',
            },
            { label: t('dropdown.about.sections.aboutFoodWaste.links.blog'), href: '/blog' },
          ],
        },
      ],
    },
    {
      label: t('nav.theApp'),
      href: '/consumer',
    },
    {
      label: t('nav.ourPath'),
      href: '/dream',
    },
    {
      label: t('nav.businessSolution'),
      href: isHomePage ? '#faq' : '/#faq',
      dropdown: [
        {
          title: t('dropdown.business.sections.businessSolution.title'),
          links: [
            {
              label: t('dropdown.business.sections.businessSolution.links.marketplaceBag'),
              href: '/marketplace-surprise-bag',
            },
            {
              label: t('dropdown.business.sections.businessSolution.links.parclessBag'),
              href: '/parcless-bag',
            },
            {
              label: t('dropdown.business.sections.businessSolution.links.partnerWithUs'),
              href: '/partners',
            },
          ],
        },
      ],
    },
    {
      label: t('nav.enterprise'),
      href: '/companies',
    },
    {
      label: t('nav.humanityMission'),
      href: '/humanity-mission',
      icon: (
        <svg
          viewBox='0 0 512 512'
          className='w-3.5 h-3.5 flex-shrink-0 text-brand-coral'
          aria-hidden='true'
        >
          <path
            d='M365.4,59.628c60.56,0,109.6,49.03,109.6,109.47c0,109.47-109.6,171.8-219.06,281.271
            C146.47,340.898,37,278.568,37,169.099c0-60.44,49.04-109.47,109.47-109.47
            c54.73,0,82.1,27.37,109.47,82.1C283.3,86.999,310.67,59.628,365.4,59.628z'
            fill='currentColor'
          />
        </svg>
      ),
    },
  ];

  /*
   * No scroll-to-top here. This header used to call `window.scrollTo(0, 0)`
   * twice on every pathname change "so the header starts in its teal colour".
   * The colour already follows the real position (`useScrollPosition` reads it
   * on mount and on every scroll), and Next.js scrolls a forward navigation to
   * the top on its own - so the only thing the reset still did was throw away
   * the reader's place when they pressed Back.
   */

  useEffect(() => {
    if (isMobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isMobileMenuOpen]);

  /*
   * Focus into the menu on open, and the Tab trap. Esc and the focus return
   * on close are `useDisclosure`'s (above).
   */
  useEffect(() => {
    if (!isMobileMenuOpen) return undefined;
    focusablesIn(mobilePanelRef.current)[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const cycle = [
        ...(hamburgerRef.current ? [hamburgerRef.current] : []),
        ...focusablesIn(mobilePanelRef.current),
      ];
      const first = cycle[0];
      const last = cycle[cycle.length - 1];
      if (!first || !last) return;
      const active = document.activeElement as HTMLElement | null;
      const inside = active !== null && cycle.includes(active);
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMobileMenuOpen, hamburgerRef, mobilePanelRef]);

  /*
   * The window growing to the desktop layout (rotating a tablet, resizing a
   * browser) hides the menu with `lg:hidden` but would leave it open: the
   * page still scroll-locked and Tab still trapped in a menu nobody sees.
   * Closing it releases both.
   */
  useEffect(() => {
    if (!isMobileMenuOpen || typeof window.matchMedia !== 'function') return undefined;
    const desktop = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => {
      if (!desktop.matches) return;
      setIsMobileMenuOpen(false);
      setOpenMobileAccordion(null);
    };
    desktop.addEventListener('change', onChange);
    return () => desktop.removeEventListener('change', onChange);
  }, [isMobileMenuOpen]);

  /*
   * Close the mobile menu when the page scrolls.
   *
   * Adjusted during render rather than in an effect: React re-runs the
   * component immediately with the new state, before committing, so the menu
   * never paints in its open state after a scroll. The effect version
   * committed the open menu first and closed it on a second pass, which is the
   * cascading render react-hooks reports.
   *
   * This also retires the exhaustive-deps suppression that was here - the
   * previous-value comparison is explicit now, so there is no lying dep array
   * to silence.
   */
  const [lastScrolled, setLastScrolled] = useState(isScrolled);
  if (lastScrolled !== isScrolled) {
    setLastScrolled(isScrolled);
    if (isMobileMenuOpen) setIsMobileMenuOpen(false);
  }

  /** One desktop panel at a time: opening one replaces the other at once, closing only closes itself. */
  const setDropdownOpen = (label: string, open: boolean) =>
    setOpenDropdown(current => (open ? label : current === label ? null : current));

  /** `aria-current="page"` on the link to the page being shown, not colour alone (§11.5). */
  const currentPage = (href: string) =>
    href === pathname ? ({ 'aria-current': 'page' } as const) : {};

  const isScrolledState = hasMounted ? isScrolled : false;

  const headerBgClass = isScrolledState ? 'bg-brand-cream' : 'bg-primary-500';
  const linkColorClass = isScrolledState ? 'text-primary-500' : 'text-white';
  const buttonBorderClass = isScrolledState
    ? 'border-primary-500 text-primary-500'
    : 'border-white text-white';
  /*
   * The focus ring sits outside the element, on the page ground, so it must
   * contrast with the header background rather than with the control. On the
   * cream ground that is the teal; on the teal ground it is white. Measured:
   * teal on cream 9.67, white on teal 10.63 - both clear the 3:1 that WCAG
   * 1.4.11 requires for a focus indicator.
   */
  const focusRingClass = isScrolledState
    ? 'focus-visible:ring-primary-500'
    : 'focus-visible:ring-white';
  const groupFocusRingClass = isScrolledState
    ? 'group-focus-visible:ring-primary-500 group-focus-visible:ring-offset-brand-cream'
    : 'group-focus-visible:ring-white group-focus-visible:ring-offset-primary-500';
  const headerShadow = isScrolledState
    ? '0 4px 6px -1px rgba(0, 37, 32, 0.5), 0 2px 4px -2px rgba(0, 37, 32, 0.3)'
    : 'none';

  return (
    <>
      {/*
        Skip link, the first focusable element of the page (DESIGN.md §11.5).
        Hidden until focused. The click handler moves focus itself, so the
        next Tab continues from the content in every browser, and keeps the
        hash out of the URL and the history.
      */}
      <a
        href={`#${PAGE_CONTENT_ID}`}
        onClick={event => {
          event.preventDefault();
          document.getElementById(PAGE_CONTENT_ID)?.focus();
        }}
        className='sr-only focus:not-sr-only focus:fixed focus:top-sm focus:start-sm focus:z-50 focus:rounded-md focus:bg-background focus:px-md focus:py-sm focus:text-base focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2'
      >
        {t('a11y.skipToContent')}
      </a>

      {/* Fixed Header - z-30 keeps it above page content that layers itself at z-10 */}
      <header
        className={`fixed top-0 left-0 right-0 z-30 h-14 flex items-center transition-colors duration-200 ease-in-out ${headerBgClass}`}
        style={{
          boxShadow: headerShadow,
          transition: 'background-color 200ms ease-in-out, box-shadow 200ms ease-in-out',
        }}
        role='banner'
      >
        <div className='w-full px-md lg:px-2xl'>
          <nav
            className='grid grid-cols-[1fr_auto_1fr] items-center h-14 gap-sm'
            aria-label={t('a11y.mainNav')}
          >
            {/* LEFT - Nav links (desktop) / Language switcher (mobile) */}
            <div className='flex items-center justify-start'>
              {/* Mobile: Language Switcher (compact icon-only, 44px hit area) */}
              <div className='lg:hidden -ms-2.5'>
                <LanguageSwitcherCompact
                  align='start'
                  className={`w-6 h-6 ${groupFocusRingClass} ${
                    isScrolledState
                      ? 'text-primary-500 bg-primary-500/10 hover:bg-primary-500/20'
                      : ''
                  }`}
                />
              </div>

              {/* Desktop: Navigation Links */}
              <div className='hidden lg:flex items-center gap-md xl:gap-2xl'>
                {NAV_ITEMS.map((item, index) => {
                  const linkClassName = `text-xs xl:text-sm font-bold tracking-tighter lg:tracking-tight xl:tracking-wide transition-colors duration-200 hover:opacity-75 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent flex items-center gap-xs ${linkColorClass}`;
                  if (!item.dropdown) {
                    return (
                      <div key={item.label} className='flex items-center'>
                        <Link
                          href={item.href}
                          {...currentPage(item.href)}
                          className={linkClassName}
                        >
                          {item.label}
                          {item.icon}
                        </Link>
                      </div>
                    );
                  }
                  return (
                    <DesktopNavDisclosure
                      key={item.label}
                      item={{ ...item, dropdown: item.dropdown }}
                      panelId={`mega-menu-${index}`}
                      isOpen={openDropdown === item.label}
                      onOpenChange={open => setDropdownOpen(item.label, open)}
                      linkClassName={linkClassName}
                      buttonClassName={`inline-flex size-6 items-center justify-center rounded-sm transition-opacity hover:opacity-75 outline-none focus-visible:ring-2 ${focusRingClass} ${linkColorClass}`}
                      panelClassName={
                        isScrolledState ? 'bg-white/95 border-t border-gray-100' : 'bg-black/25'
                      }
                      sectionTitleClassName={
                        isScrolledState ? 'text-primary-500/60' : 'text-white/75'
                      }
                      panelLinkClassName={`${focusRingClass} ${
                        isScrolledState
                          ? 'text-gray-800 hover:text-primary-500'
                          : 'text-white hover:text-white/75'
                      }`}
                      currentPage={currentPage}
                    />
                  );
                })}
              </div>
            </div>

            {/* CENTER - Logo */}
            <div className='flex items-center justify-center'>
              <Link href='/' aria-label={t('a11y.home')}>
                <div className='relative w-12 lg:w-24 xl:w-32 h-8 lg:h-12 xl:h-16'>
                  <Image
                    src='/images/green-header-center.png'
                    alt=''
                    fill
                    className={`object-contain transition-opacity duration-200 ${
                      isScrolledState ? 'opacity-0' : 'opacity-100'
                    }`}
                    sizes='(max-width: 1024px) 48px, (max-width: 1280px) 96px, 128px'
                    loading='eager'
                  />
                  <Image
                    src='/images/white-header-center-logo.png'
                    alt=''
                    fill
                    className={`object-contain transition-opacity duration-200 ${
                      isScrolledState ? 'opacity-100' : 'opacity-0'
                    }`}
                    sizes='(max-width: 1024px) 48px, (max-width: 1280px) 96px, 128px'
                    loading='eager'
                  />
                </div>
              </Link>
            </div>

            {/* RIGHT - CTA buttons (desktop) / Hamburger (mobile) */}
            <div className='flex items-center justify-end gap-sm'>
              {/* Desktop: CTA Buttons */}
              <div className='hidden lg:flex items-center gap-sm xl:gap-md'>
                <AppDownloadButton
                  className={`px-2.5 xl:px-md py-sm rounded-full font-bold text-xs xl:text-sm tracking-tight transition-all duration-200 hover:opacity-90 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${
                    isScrolledState ? 'bg-primary-500 text-white' : 'bg-white text-primary-500'
                  }`}
                  aria-label={t('cta.downloadApp')}
                >
                  {t('cta.downloadApp')}
                </AppDownloadButton>
                <span
                  className={`text-base font-light select-none ${isScrolledState ? 'text-primary-500/40' : 'text-white/75'}`}
                  aria-hidden='true'
                >
                  |
                </span>
                <Link
                  href='/merchant-signup'
                  className={`px-2.5 xl:px-md py-sm rounded-full font-bold text-xs xl:text-sm tracking-tight transition-all duration-200 hover:opacity-75 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${linkColorClass}`}
                  aria-label={t('cta.businessSignup')}
                >
                  {t('cta.businessSignupShort')}
                </Link>
                <LanguageSwitcher
                  showIcon={false}
                  buttonClassName={`flex items-center gap-sm px-2.5 xl:px-md py-sm rounded-full border-[0.5px] font-bold text-xs xl:text-sm tracking-tight transition-all duration-200 hover:opacity-75 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${buttonBorderClass}`}
                />
                <Link
                  href='/login'
                  {...currentPage('/login')}
                  className={`flex flex-col items-center gap-xxs shrink-0 transition-all duration-200 hover:opacity-75 outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${linkColorClass}`}
                >
                  <Image
                    src='/icons/login.svg'
                    alt=''
                    width={22}
                    height={22}
                    aria-hidden='true'
                    className={`transition-all duration-200 ${isScrolledState ? '' : 'brightness-0 invert'}`}
                  />
                  <span className='text-xs xl:text-sm font-bold tracking-wide whitespace-nowrap'>
                    {t('cta.login')}
                  </span>
                </Link>
              </div>

              {/* Mobile: Hamburger - 16px glyph, 44px hit area (DESIGN.md §5.6) */}
              <button
                ref={hamburgerRef}
                type='button'
                onClick={toggleMobileMenu}
                className={`lg:hidden -me-sm inline-flex size-11 items-center justify-center rounded-md transition-colors duration-300 outline-none focus-visible:ring-2 ${focusRingClass} ${linkColorClass}`}
                aria-label={isMobileMenuOpen ? t('a11y.closeMenu') : t('a11y.openMenu')}
                aria-expanded={isMobileMenuOpen}
                aria-controls='mobile-menu'
              >
                <svg
                  className='w-4 h-4'
                  fill='none'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='2'
                  viewBox='0 0 24 24'
                  stroke='currentColor'
                  aria-hidden='true'
                >
                  {isMobileMenuOpen ? (
                    <path d='M6 18L18 6M6 6l12 12' />
                  ) : (
                    <path d='M4 6h16M4 12h16M4 18h16' />
                  )}
                </svg>
              </button>
            </div>
          </nav>
        </div>
      </header>

      {/*
        Mobile menu (drawer layer, z-40). It starts below the header, so the
        hamburger - now the close button - stays visible and reachable, and it
        is part of the focus cycle above.
      */}
      {isMobileMenuOpen && (
        <div className='fixed inset-x-0 top-14 bottom-0 z-40 lg:hidden'>
          {/* A pointer shortcut only: Esc and the close button are the keyboard way out. */}
          <div
            aria-hidden='true'
            role='presentation'
            className='absolute inset-0 bg-black/50 backdrop-blur-sm'
            onClick={closeMobileMenu}
          />
          <div
            id='mobile-menu'
            ref={mobilePanelRef}
            className={`absolute top-0 inset-x-0 max-h-[calc(100dvh-3.5rem)] overflow-y-auto shadow-xl ${
              isScrolledState ? 'bg-brand-cream' : 'bg-primary-500'
            }`}
          >
            <nav aria-label={t('a11y.mobileNav')} className='px-lg py-2xl'>
              <ul className='space-y-xs'>
                {NAV_ITEMS.map((item, index) => {
                  const isAccordionOpen = openMobileAccordion === item.label;
                  if (item.dropdown) {
                    const submenuId = `mobile-submenu-${index}`;
                    return (
                      <li key={item.label}>
                        <button
                          type='button'
                          className={`w-full flex items-center justify-between px-lg py-md text-base font-semibold tracking-wide transition-colors duration-200 hover:bg-white/10 rounded-lg outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${linkColorClass}`}
                          onClick={() =>
                            setOpenMobileAccordion(isAccordionOpen ? null : item.label)
                          }
                          aria-expanded={isAccordionOpen}
                          aria-controls={submenuId}
                        >
                          <span className='flex items-center gap-xs'>
                            {item.label}
                            {item.icon}
                          </span>
                          <svg
                            className={`w-4 h-4 transition-transform duration-200 ${isAccordionOpen ? 'rotate-180' : ''}`}
                            fill='none'
                            stroke='currentColor'
                            viewBox='0 0 24 24'
                            aria-hidden='true'
                          >
                            <path
                              strokeLinecap='round'
                              strokeLinejoin='round'
                              strokeWidth={2}
                              d='M19 9l-7 7-7-7'
                            />
                          </svg>
                        </button>
                        <div
                          id={submenuId}
                          hidden={!isAccordionOpen}
                          className='mt-xs mb-sm ms-lg ps-lg border-s border-white/20 space-y-xxs'
                        >
                          {item.dropdown.map(section => (
                            <div key={section.title}>
                              <p
                                className={`px-md pt-md pb-xs text-sm font-bold uppercase tracking-widest ${isScrolledState ? 'text-primary-500/50' : 'text-white/75'}`}
                              >
                                {section.title}
                              </p>
                              <ul>
                                {section.links.map(link => (
                                  <li key={link.label}>
                                    <Link
                                      href={link.href}
                                      {...currentPage(link.href)}
                                      className={`block px-md py-sm text-sm font-medium rounded-lg transition-colors hover:bg-white/10 outline-none focus-visible:ring-2 ${focusRingClass} ${linkColorClass}`}
                                      onClick={closeMobileMenu}
                                    >
                                      {link.label}
                                    </Link>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      </li>
                    );
                  }
                  return (
                    <li key={item.label}>
                      <Link
                        href={item.href}
                        {...currentPage(item.href)}
                        className={`flex items-center gap-xs px-lg py-md text-base font-semibold tracking-wide transition-colors duration-200 hover:bg-white/10 rounded-lg outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${linkColorClass}`}
                        onClick={closeMobileMenu}
                      >
                        {item.label}
                        {item.icon}
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <div
                className={`my-lg border-t ${isScrolledState ? 'border-primary-500/20' : 'border-white/20'}`}
              />
              <div className='space-y-md px-lg'>
                <AppDownloadButton
                  onActivate={closeMobileMenu}
                  className={`block w-full text-center px-2xl py-md border-[0.5px] rounded-full font-semibold text-sm tracking-wide transition-all duration-200 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${buttonBorderClass}`}
                >
                  {t('cta.downloadApp')}
                </AppDownloadButton>
                <Link
                  href='/merchant-signup'
                  className={`block text-center px-2xl py-md border-[0.5px] rounded-full font-semibold text-sm tracking-wide transition-all duration-200 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${buttonBorderClass}`}
                  onClick={closeMobileMenu}
                >
                  {t('cta.businessSignup')}
                </Link>
                <Link
                  href='/login'
                  {...currentPage('/login')}
                  className={`flex items-center justify-center gap-sm px-2xl py-md border-[0.5px] rounded-full font-semibold text-sm tracking-wide transition-all duration-200 whitespace-nowrap outline-none focus-visible:ring-2 ${focusRingClass} focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${buttonBorderClass}`}
                  onClick={closeMobileMenu}
                >
                  <Image
                    src='/icons/login.svg'
                    alt=''
                    width={20}
                    height={20}
                    aria-hidden='true'
                    className={`transition-all duration-200 ${isScrolledState ? '' : 'brightness-0 invert'}`}
                  />
                  {t('cta.login')}
                </Link>
              </div>
            </nav>
          </div>
        </div>
      )}

      {/* Spacer */}
      <div className={`h-14 ${!isScrolledState ? 'bg-primary-500' : ''}`} aria-hidden='true' />
      {/* Skip-link target: focusable by script only, never in the Tab order */}
      <div id={PAGE_CONTENT_ID} tabIndex={-1} className='outline-none' />
    </>
  );
}
