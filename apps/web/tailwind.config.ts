import type { Config } from 'tailwindcss';
import tailwindAnimate from 'tailwindcss-animate';

import { STATUS_COLORS } from './src/lib/status-colors';

const config: Config = {
  darkMode: 'class',
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
    // Include packages/ui components in Tailwind scanning
    '../../packages/ui/src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        // Companies page palette (cream + teal + dark)
        cream: '#f9f3f0',
        brand: {
          teal: '#005250',
          'teal-light': '#007a78',
          dark: '#0a1f1e',
          coral: '#ff7973',
          /*
           * The light-surface accent. Coral fails AA on white (2.55) and on
           * cream (2.32); this passes both (5.11 / 4.65) in either direction.
           * Never place it on the dark teal ground - 2.08, effectively
           * invisible - and never beside gold at 2.50.
           */
          green: '#017C6E',
          // Food-waste editorial page tokens (alias of primary-500 / cream)
          deep: '#1E4448',
          cream: '#F9F3F0',
        },
        /*
         * Hand-drawn word marks on light grounds only (DESIGN.md §13.14 ink
         * palette): never UI, text, icons or fills.
         */
        ink: {
          aqua: '#00D8C6',
          sky: '#1EB4FC',
          blue: '#5ABAF6',
          marigold: '#FCB430',
        },
        // Brand colors from mobile design system (landing page uses these)
        primary: {
          50: '#EBF3F4',
          100: '#C2DDE0',
          200: '#8BC4CB',
          300: '#54ACB5',
          400: '#367A81',
          500: '#1E4448', // Main brand color
          600: '#18363A',
          700: '#112528',
          800: '#0B1819',
          900: '#050A0B',
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        accent: {
          50: '#FFF5F4',
          100: '#FFE7E5',
          200: '#FFCFCB',
          300: '#FFB7B1',
          400: '#FF9F97',
          500: '#F55449', // Main accent color
          600: '#C4433A',
          700: '#93322C',
          800: '#62221D',
          900: '#751A13',
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
          light: '#E2C48A',
          dark: '#9A7B35',
        },
        // shadcn CSS variable colors
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
          hover: 'hsl(var(--destructive-hover))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        gold: '#D4A017',
        // Status colours: one source with the code that paints without classes.
        ...STATUS_COLORS,
      },
      fontFamily: {
        /*
         * Two faces for the whole product. Both are rounded geometric sans, so
         * headings and body sit in the same family of shapes instead of pairing
         * a serif against a sans and reading as two designs.
         *
         * Noto Sans Arabic sits in both stacks: neither Latin face carries
         * Arabic glyphs. The order follows the page direction
         * (lib/font-stacks.ts, DESIGN.md 3.1): Noto first on RTL pages, so
         * Arabic text and its digits and punctuation share one face.
         *
         * Every variable here must be defined on <html> for every locale. A
         * var() pointing at an undefined custom property makes the whole
         * declaration invalid at computed-value time and the browser drops to
         * Times New Roman - which is what happened on en/fr while the Arabic
         * variable was applied only on the ar locale. Graceful degradation is
         * next/font's job, through `fallback` and `adjustFontFallback`, which
         * also size-matches the substitute to avoid layout shift.
         */
        // Built per direction in lib/font-stacks.ts and set on <html>.
        sans: ['var(--font-sans-stack)'],
        heading: ['var(--font-heading-stack)'],
        /*
         * Hand-drawn annotation only (DESIGN.md §13.13). Not a display face:
         * never headings, body or anything a task depends on.
         */
        annotation: ['var(--font-annotation-stack)'],

        /*
         * Kept as aliases so the 58 dashboard usages resolve, and deliberately
         * pointed at the same heading face: the point of this change is that no
         * screen gets a display font of its own.
         */
        playfair: ['var(--font-heading-stack)'],
        display: ['var(--font-heading-stack)'],
        mono: ['monospace'],
      },
      fontSize: {
        xs: ['10px', { lineHeight: '1.4' }],
        sm: ['12px', { lineHeight: '1.4' }],
        base: ['14px', { lineHeight: '1.5' }],
        md: ['16px', { lineHeight: '1.5' }],
        lg: ['18px', { lineHeight: '1.5' }],
        xl: ['20px', { lineHeight: '1.5' }],
        '2xl': ['24px', { lineHeight: '1.4' }],
        '3xl': ['28px', { lineHeight: '1.4' }],
        '4xl': ['32px', { lineHeight: '1.25' }],
        '5xl': ['36px', { lineHeight: '1.25' }],
        '6xl': ['42px', { lineHeight: '1.25' }],
        '7xl': ['48px', { lineHeight: '1.25' }],
      },
      /*
       * Named semantic tokens only. The numeric keys are deliberately absent so
       * Tailwind's default scale (n = n * 4px) stands: every shadcn primitive,
       * every copied snippet and every developer's muscle memory assumes it.
       *
       * Overriding keys 0-10 here is what made the default <Button> render 96px
       * tall and `size="sm"` (80px) taller than `size="lg"` (44px), because
       * keys 11 and up were never overridden - the scale climbed to 96px at 10
       * then collapsed to 44px at 11. See DESIGN_AUDIT_REPORT.md Part 1.
       *
       * These names and values match apps/mobile/src/design-system/tokens/
       * spacing.ts exactly, so web and mobile share one rhythm. Guarded by
       * src/__tests__/design/spacing-scale.test.ts.
       */
      spacing: {
        xxs: '2px',
        xs: '4px',
        sm: '8px',
        md: '16px',
        lg: '24px',
        xl: '32px',
        '2xl': '40px',
        '3xl': '48px',
        '4xl': '64px',
        '5xl': '80px',
        '6xl': '96px',
      },
      borderRadius: {
        none: '0',
        xs: '2px',
        sm: '4px',
        DEFAULT: '8px',
        md: '12px',
        lg: 'var(--radius)',
        xl: '20px',
        '2xl': '24px',
        full: '9999px',
      },
      boxShadow: {
        'teal-sm': '0 2px 12px rgba(0, 82, 80, 0.06)',
        'teal-form': '0 8px 40px rgba(0, 82, 80, 0.12)',
        soft: '0 30px 60px -30px rgba(30, 68, 72, 0.25)',
        elegant: '0 24px 60px -24px rgba(30, 68, 72, 0.25)',
        'glow-coral': '0 0 0 1px rgba(255, 121, 115, 0.4), 0 0 24px -4px rgba(255, 121, 115, 0.55)',
        coral: '0 20px 50px -20px rgba(255, 121, 115, 0.5)',
        xs: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
        sm: '0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.06)',
        DEFAULT: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
        md: '0 8px 10px -2px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.06)',
        lg: '0 12px 16px -4px rgba(0, 0, 0, 0.1), 0 6px 8px -4px rgba(0, 0, 0, 0.06)',
        xl: '0 16px 24px -8px rgba(0, 0, 0, 0.1), 0 8px 12px -8px rgba(0, 0, 0, 0.06)',
        '2xl': '0 24px 48px -12px rgba(0, 0, 0, 0.25)',
      },
      screens: {
        xs: '360px',
        sm: '640px',
        md: '768px',
        lg: '1024px',
        xl: '1280px',
        '2xl': '1536px',
      },
      keyframes: {
        // Food-waste editorial page animations
        'marquee-fw': {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(-50%)' },
        },
        // Right to left the ticker's row hangs from the right edge, so it
        // slides right by one copy instead (MarqueeTicker.tsx).
        'marquee-fw-rtl': {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(50%)' },
        },
        // /parcless-bag's floating badge: a lift with a slight tilt.
        'float-tilt': {
          '0%, 100%': { transform: 'translateY(0) rotate(0deg)' },
          '50%': { transform: 'translateY(-11px) rotate(4deg)' },
        },
        rise: {
          from: { opacity: '0', transform: 'translateY(20px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0px)' },
          '50%': { transform: 'translateY(-10px)' },
        },
        marquee: {
          '0%': { transform: 'translateX(0)' },
          '100%': { transform: 'translateX(-25%)' },
        },
        slideUp: {
          '0%': { transform: 'translateY(100%)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
      },
      animation: {
        // A ticker may set its own pace with `--marquee-duration` (/parcless-bag: 22s).
        'marquee-fw': 'marquee-fw var(--marquee-duration,40s) linear infinite',
        'marquee-fw-rtl': 'marquee-fw-rtl var(--marquee-duration,40s) linear infinite',
        'float-tilt': 'float-tilt 3s ease-in-out infinite',
        rise: 'rise 0.8s cubic-bezier(0.22, 1, 0.36, 1) both',
        // The reduced-motion stand-in for an entrance (DESIGN.md §8.3 rule 3:
        // opacity fades only), timed like the scroll reveal's (`slow`, 350ms).
        // `sr-fade` is defined once, in globals.css.
        fade: 'sr-fade 350ms ease both',
        float: 'float 4s ease-in-out infinite',
        'float-slow': 'float 6s ease-in-out infinite',
        'float-slower': 'float 8s ease-in-out infinite',
        marquee: 'marquee 30s linear infinite',
        slideUp: 'slideUp 0.3s ease-out',
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
      },
    },
  },
  plugins: [tailwindAnimate],
};

export default config;
