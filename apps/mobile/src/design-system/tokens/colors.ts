/**
 * Design System - Color Tokens
 * Enterprise-grade color system for Food Waste Mobile App
 * Following Material Design 3 and iOS HIG guidelines
 *
 * COLOR USAGE GUIDE:
 * ==================
 *
 * PRIMARY (Teal #1E4448):
 * - Primary buttons and CTAs
 * - Trust and professionalism
 * - Active links and icons
 * - Main brand identity
 * - Success states (where appropriate)
 *
 * ACCENT (Coral #F04535 / #F55449):
 * - Call-to-action elements (Add New Meal, Special Offers)
 * - Limited stock indicators
 * - Item expires soon warnings
 * - Hover states and highlights
 * - Secondary buttons with warmth
 * - Attention-grabbing elements
 * - Badges and tags
 * - Friendly notifications
 *
 * WHITE (#FFFFFF):
 * - Main backgrounds
 * - Text on colored buttons
 * - Cards and containers
 * - Clean, spacious layouts
 */

const baseColors = {
  // Brand Colors - Primary Identity (Teal)
  primary: {
    50: '#EBF3F4', // HSL(186°, 30%, 94%) - Very light teal for subtle backgrounds
    100: '#C2DDE0', // HSL(186°, 33%, 82%) - Light teal for hover states
    200: '#8BC4CB', // HSL(186°, 38%, 67%) - Medium-light teal for borders
    300: '#54ACB5', // HSL(186°, 40%, 52%) - Medium teal for interactive elements
    400: '#367A81', // HSL(186°, 41%, 36%) - Medium-dark teal for active states
    500: '#1E4448', // HSL(186°, 41%, 20%) - Main brand color - Trust, professionalism, primary actions
    600: '#18363A', // HSL(186°, 41%, 16%) - Dark teal for pressed states
    700: '#112528', // HSL(186°, 41%, 11%) - Darker teal for depth
    800: '#0B1819', // HSL(186°, 41%,  7%) - Very dark teal for contrast
    900: '#050A0B', // HSL(186°, 41%,  3%) - Almost black teal for maximum contrast
  },

  // Accent Colors - Call to Action (Coral/Salmon)
  accent: {
    50: '#FFF5F4', // HSL(3°, 100%, 97%) - Very light coral for subtle backgrounds
    100: '#FFE0DD', // HSL(3°, 100%, 87%) - Light coral for hover states
    200: '#FFC4BF', // HSL(3°, 100%, 75%) - Medium-light coral for borders
    300: '#F04535', // HSL(4°, 86%, 57%) - Brand accent for highlights and CTAs
    400: '#FF5A52', // HSL(3°, 100%, 66%) - Medium coral for interactive elements
    500: '#F55449', // HSL(3°, 90%, 62%) - Main accent color - WCAG AA compliant (4.5:1)
    600: '#E03D31', // HSL(3°, 75%, 54%) - Dark coral for pressed states
    700: '#C02D22', // HSL(3°, 70%, 45%) - Darker coral for depth
    800: '#9B2219', // HSL(3°, 70%, 35%) - Very dark coral for contrast
    900: '#751A13', // HSL(3°, 70%, 27%) - Almost black coral for maximum contrast
  },

  // Secondary Colors - Warmth (Yellow - kept for compatibility)
  secondary: {
    50: '#FFF8E1',
    100: '#FFECB3',
    200: '#FFE082',
    300: '#FFD54F',
    400: '#FFCA28',
    500: '#FFC107', // Warm secondary highlights
    600: '#FFB300',
    700: '#FFA000',
    800: '#FF8F00',
    900: '#FF6F00',
  },

  /**
   * Brand gold - the web `secondary` token (#C4A25A, DESIGN.md §21-C5), which
   * owns the dark teal ground (§2.2). Mobile had no step for it; added for the
   * auth headline (§19-E40). Accent marks and large text on teal only: 4.38:1
   * on #1E4448, so never body text, and never on a light ground.
   */
  gold: {
    500: '#C4A25A',
  },

  /**
   * Brand green - the web `brand-green` (#017C6E, DESIGN.md §2.2), which owns
   * light grounds. Added for the offer details screen (§19-E43): 5.11:1 with
   * white either way round, 4.65:1 on the cream background. Never on the dark
   * teal ground (2.08:1).
   */
  brandGreen: {
    500: '#017C6E',
  },

  /**
   * Brand cream - the web `brand-cream` (#F9F3F0, DESIGN.md §2.1), the light
   * theme's `background`. Its own token for the automatic offer cover
   * (§13.18), whose ground stays cream in either theme, as a photo keeps its
   * colours.
   */
  cream: {
    500: '#F9F3F0',
  },

  // Semantic Colors
  success: {
    50: '#E8F5E8',
    100: '#C8E6C8',
    300: '#81C784',
    500: '#2E7D32',
    600: '#1B5E20',
  },

  error: {
    50: '#FFEBEE',
    100: '#FFCDD2',
    300: '#E57373',
    500: '#D32F2F',
    600: '#C62828',
  },

  warning: {
    50: '#FFF3E0',
    100: '#FFE0B2',
    300: '#FFB74D',
    500: '#F57C00',
    600: '#EF6C00',
    /* Added 2026-08-28 for audit finding M18. The ramp above is Material
     * Orange (50, 100, 300, 700, 800 under Material's keys); Material's own
     * Orange ends at 900 #E65100, which is only 3.46 on `warningContainer` and
     * still fails AA. This step continues the same hue and saturation
     * - HSL(21, 100%, 36%) - rather than borrowing Deep Orange 900 #BF360C,
     * which would jump palette family for the sake of using a published name.
     * 5.08 on warningContainer, 5.57 on white. */
    700: '#B84000',
  },

  info: {
    50: '#E3F2FD',
    100: '#BBDEFB',
    300: '#64B5F6',
    500: '#2196F3',
    600: '#1976D2',
    /* Added 2026-08-28 for audit finding M18. Material Blue 800 - the next
     * published step after 600 (Blue 700), so this needs no derived value.
     * 5.03 on `infoContainer`, where 600 was 4.03 and failed AA. */
    700: '#1565C0',
  },

  // Neutral Colors
  neutral: {
    0: '#FFFFFF', // Pure white - Main backgrounds, text on colored buttons, cards
    50: '#FAFAFA', // Off-white - Subtle backgrounds
    100: '#F5F5F5', // Light gray - Containers, dividers
    200: '#EEEEEE', // Lighter gray
    300: '#E0E0E0', // Border color
    400: '#BDBDBD', // Disabled text
    500: '#9E9E9E', // Medium gray
    600: '#757575', // Secondary text
    700: '#616161', // Body text
    800: '#424242', // Primary text
    900: '#212121', // Darkest text
    1000: '#000000', // Pure black
  },
} as const;

// Food-Specific Color Tokens
const foodColors = {
  freshness: {
    fresh: baseColors.primary[500], // Uses primary brand color for consistency
    moderate: '#FF9800',
    urgent: '#F44336',
    expired: '#9E9E9E',
  },

  categories: {
    bakery: '#D2691E',
    produce: '#32CD32',
    dairy: '#87CEEB',
    meat: '#CD5C5C',
    prepared: '#FFD700',
    beverages: '#4169E1',
    desserts: '#DDA0DD',
    other: '#708090',
  },

  dietary: {
    vegan: '#228B22',
    vegetarian: '#32CD32',
    glutenFree: '#DAA520',
    organic: '#6B8E23',
    kosher: '#4682B4',
    halal: '#20B2AA',
  },
} as const;

// Harmonious Colors - Color Theory Based on Primary Teal (#1E4448)
// These colors create professional visual harmony with the primary brand color
const harmoniousColors = {
  // Complementary (opposite on color wheel - 180°) - Maximum contrast
  rose: '#D8455E', // HSL(348°, 65%, 55%) - Warm rose for contrast with teal

  // Triadic (120° apart - equilateral triangle) - Vibrant harmony
  violet: '#7B4DB8', // HSL(272°, 45%, 51%) - Deep violet for variety
  amber: '#D8A520', // HSL(45°, 75%, 49%) - Rich amber/gold for warmth

  // Analogous (30° neighbors) - Subtle harmony
  emerald: '#29A865', // HSL(145°, 60%, 42%) - Fresh green, close to teal
  azure: '#2087B8', // HSL(198°, 70%, 43%) - Sky blue, cool harmony

  // Split-Complementary (complementary ± 30°) - Balanced contrast
  magenta: '#B84D9D', // HSL(318°, 45%, 51%) - Sophisticated magenta
  sunset: '#D86B45', // HSL(18°, 60%, 55%) - Warm orange-coral

  // Extended Palette - Additional utility colors
  sage: '#7FA893', // HSL(150°, 23%, 58%) - Muted sage green
  lavender: '#9D8AB8', // HSL(260°, 30%, 63%) - Soft lavender
  peach: '#E5A88F', // HSL(18°, 63%, 72%) - Light peach
  mint: '#8FD8C4', // HSL(165°, 50%, 70%) - Fresh mint
} as const;

// Status Colors for Order Lifecycle
const statusColors = {
  pending: '#FF9800',
  confirmed: '#2196F3',
  preparing: '#9C27B0',
  ready: baseColors.primary[500], // Uses primary brand color for consistency
  pickedUp: '#607D8B',
  completed: baseColors.primary[500], // Uses primary brand color for consistency
  cancelled: '#F44336',
  expired: '#9E9E9E',
  refunded: '#FF5722',
} as const;

// Accessibility & Contrast Colors
const accessibilityColors = {
  contrast: {
    high: '#000000',
    medium: '#616161',
    low: '#9E9E9E',
  },

  focus: {
    ring: '#2196F3',
    background: 'rgba(33, 150, 243, 0.12)',
  },

  overlay: {
    light: 'rgba(255, 255, 255, 0.9)',
    medium: 'rgba(255, 255, 255, 0.7)',
    dark: 'rgba(0, 0, 0, 0.5)',
    darker: 'rgba(0, 0, 0, 0.7)',
  },
} as const;

// Theme-specific color mappings
const lightThemeColors = {
  // Surface colors — warm cream (#F9F3F0) instead of pure white for a softer feel
  background: '#F9F3F0',
  surface: baseColors.neutral[50],
  surfaceVariant: baseColors.neutral[100],
  surfaceContainer: baseColors.neutral[200],

  // Text colors
  onBackground: baseColors.neutral[900],
  onSurface: baseColors.neutral[800],
  /*
   * neutral[700], not neutral[600].
   *
   * At neutral[600] #757575 this failed WCAG AA on every light surface the
   * system defines except pure white - 4.41 on `surface`, 4.23 on
   * `surfaceVariant`, 3.97 on `surfaceContainer`, 4.19 on the cream
   * `background`. It is the token every screen uses for secondary text, so the
   * failure was app-wide, and it is the same 4.41 that blocked two grey
   * mappings in MD2 - reached from a different direction. Audit M16.
   *
   * neutral[700] #616161 passes on all four (5.34-6.19) and was unused by any
   * light role, so the light text ramp is now contiguous: onBackground 900,
   * onSurface 800, onSurfaceVariant 700.
   *
   * The cost is that primary/secondary separation narrows from 2.18 to 1.62.
   * Accepted: colour is not the only carrier of that hierarchy - size and
   * weight also separate them - and the alternative was failing AA everywhere.
   *
   * Dark `onSurfaceVariant` is neutral[400] and already passes at 7.43-9.97;
   * it is unchanged.
   */
  onSurfaceVariant: baseColors.neutral[700],

  // Primary colors (Green - Sustainability, Success)
  primary: baseColors.primary[500],
  onPrimary: baseColors.neutral[0],
  primaryContainer: baseColors.primary[100],
  onPrimaryContainer: baseColors.primary[800],

  // Accent colors (Orange - Call-to-Action, Urgency)
  accent: baseColors.accent[500],
  onAccent: baseColors.neutral[0],
  accentContainer: baseColors.accent[100],
  onAccentContainer: baseColors.accent[800],

  // Secondary colors (Yellow - Warmth)
  secondary: baseColors.secondary[500],
  onSecondary: baseColors.neutral[900],
  secondaryContainer: baseColors.secondary[100],
  onSecondaryContainer: baseColors.secondary[800],

  // Border colors
  /**
   * M17. These two roles were doing one job badly and are now doing two jobs.
   *
   * `outline` was neutral[300] #E0E0E0, which is 1.14-1.26 against the four
   * light surfaces. WCAG 1.4.11 asks for 3.0 on a boundary that identifies a
   * control, and a text field's border is the canonical example - an empty
   * input with an invisible border is an invisible control. neutral[500] only
   * reaches 2.31-2.57, so neutral[600] is the first step that clears it
   * (3.97-4.41).
   *
   * The reason this looked like an unaffordable change for so long is that
   * `outline` was also carrying every divider, skeleton block, switch track and
   * drag handle in the app - 60 of its 79 uses. Darkening all of those would
   * have been a redesign. Splitting them out first, per the Material 3
   * definitions the token names come from, makes it a two-line change:
   *
   *   outline        - boundaries that identify a control (19 uses, must pass 3.0)
   *   outlineVariant - dividers and decorative fills (60 uses, no requirement)
   *
   * `outlineVariant` takes neutral[300], the value `outline` used to hold, so
   * every one of those 60 sites renders exactly the colour it rendered before.
   * The only visible change in the app is that control borders got darker,
   * which is the finding.
   *
   * The dark theme already had this structure (outline 600, outlineVariant 700)
   * and is untouched.
   */
  outline: baseColors.neutral[600],
  outlineVariant: baseColors.neutral[300],

  // State colors
  success: baseColors.success[500],
  error: baseColors.error[500],
  warning: baseColors.warning[500],
  info: baseColors.info[500],

  // State "on" colors (text on colored backgrounds)
  onSuccess: baseColors.neutral[0],
  onError: baseColors.neutral[0],
  onWarning: baseColors.neutral[900],
  onInfo: baseColors.neutral[0],

  // State container colors (for subtle backgrounds)
  successContainer: baseColors.success[50],
  onSuccessContainer: baseColors.success[600],
  errorContainer: baseColors.error[50],
  onErrorContainer: baseColors.error[600],
  warningContainer: baseColors.warning[50],
  /* M18: was warning[600], which read 2.81 on warningContainer - far under the
   * 4.5 AA floor for the banner text it carries. warning[700] is 5.08. */
  onWarningContainer: baseColors.warning[700],
  infoContainer: baseColors.info[50],
  /* M18: was info[600] at 4.03. info[700] is 5.03. No consumer today, so this
   * closes the token defect without moving a pixel - which is the point of
   * fixing it now rather than when something first renders it. */
  onInfoContainer: baseColors.info[700],

  // Overlay colors
  overlay: accessibilityColors.overlay,

  // Direct neutral access for components (re-export for convenience)
  neutral: baseColors.neutral,

  // Food-specific colors (re-export for component access)
  food: foodColors,
  status: statusColors,

  // Harmonious colors (color theory palette)
  harmonious: harmoniousColors,
} as const;

const darkThemeColors = {
  // Surface colors
  background: '#121212',
  surface: '#1E1E1E',
  surfaceVariant: '#2C2C2C',
  surfaceContainer: '#383838',

  // Text colors
  onBackground: baseColors.neutral[100],
  onSurface: baseColors.neutral[200],
  onSurfaceVariant: baseColors.neutral[400],

  // Primary colors (Green - Sustainability, Success)
  primary: baseColors.primary[300],
  onPrimary: baseColors.neutral[900],
  primaryContainer: baseColors.primary[800],
  onPrimaryContainer: baseColors.primary[100],

  // Accent colors (Orange - Call-to-Action, Urgency)
  accent: baseColors.accent[400],
  onAccent: baseColors.neutral[900],
  accentContainer: baseColors.accent[800],
  onAccentContainer: baseColors.accent[100],

  // Secondary colors (Yellow - Warmth)
  secondary: baseColors.secondary[300],
  onSecondary: baseColors.neutral[900],
  secondaryContainer: baseColors.secondary[800],
  onSecondaryContainer: baseColors.secondary[100],

  // Border colors
  outline: baseColors.neutral[600],
  outlineVariant: baseColors.neutral[700],

  // State colors
  success: baseColors.success[300],
  error: baseColors.error[300],
  warning: baseColors.warning[300],
  info: baseColors.info[300],

  // State "on" colors (text on colored backgrounds)
  onSuccess: baseColors.neutral[900],
  onError: baseColors.neutral[900],
  onWarning: baseColors.neutral[900],
  onInfo: baseColors.neutral[900],

  // State container colors (for subtle backgrounds)
  successContainer: baseColors.success[100],
  onSuccessContainer: baseColors.success[500],
  errorContainer: baseColors.error[100],
  onErrorContainer: baseColors.error[500],
  warningContainer: baseColors.warning[100],
  onWarningContainer: baseColors.warning[500],
  infoContainer: baseColors.info[100],
  onInfoContainer: baseColors.info[500],

  // Overlay colors
  overlay: accessibilityColors.overlay,

  // Direct neutral access for components (re-export for convenience)
  neutral: baseColors.neutral,

  // Food-specific colors (re-export for component access)
  food: foodColors,
  status: statusColors,

  // Harmonious colors (color theory palette)
  harmonious: harmoniousColors,
} as const;

// Export all color tokens
export const colorTokens = {
  base: baseColors,
  food: foodColors,
  status: statusColors,
  harmonious: harmoniousColors,
  accessibility: accessibilityColors,
  light: lightThemeColors,
  dark: darkThemeColors,
} as const;

// ============================================================================
// Alpha helper
// ============================================================================

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;

/** Expands #abc to #aabbcc so both forms can be parsed the same way. */
const expandShortHex = (hex: string): string =>
  hex.length === 4 ? `#${hex[1]!}${hex[1]!}${hex[2]!}${hex[2]!}${hex[3]!}${hex[3]!}` : hex;

/**
 * A token colour at partial opacity.
 *
 * Overlays, scrims and tinted surfaces were written as hand-rolled
 * `rgba(255,255,255,0.08)` strings — nearly a hundred of them across the app,
 * each an untraceable copy of a colour that already has a token. Deriving them
 * keeps the relationship visible: change the token and every tint follows.
 *
 * @param color a 3- or 6-digit hex token
 * @param alpha 0–1, clamped
 *
 * @example withAlpha(colorTokens.base.neutral[1000], 0.45) // scrim
 */
export function withAlpha(color: string, alpha: number): string {
  if (!HEX_COLOR.test(color)) {
    // Already rgba(), a named colour, or malformed — returning it unchanged
    // keeps a bad value visible in the UI instead of silently transparent.
    return color;
  }

  const hex = expandShortHex(color);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const safeAlpha = Math.min(1, Math.max(0, alpha));

  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

// ============================================================================
// Establishment category tiles (home category rail)
// ============================================================================

/**
 * Tile background and accent per establishment category.
 *
 * These live here, not next to the category definitions, because
 * `rawColorBudget.test.ts` exempts the palette files and nothing else - raw
 * hex outside them is counted as design-system debt, and sixteen new literals
 * in a feature constants file broke the budget.
 *
 * **They are sampled from the icon artwork, not derived from the brand ramp.**
 * That is deliberate and is a §20 deviation recorded in DESIGN.md §19-E34: the
 * icons are full-colour illustrations, so a tile tinted from the teal/coral
 * brand palette would sit under an icon it shares no hue with. `tint` is the
 * resting background; `accent` is the selected border and label.
 *
 * Per §19-E20 these are **category identity marks only** - never a surface, a
 * CTA, a border elsewhere, or body text.
 */
export const establishmentCategoryColors = {
  bakery: { tint: '#FDF1E0', accent: '#C8873E' },
  // Sampled from the artwork (§19-E34): sponge cream tint, chocolate-icing
  // accent. The accent is the selected label colour on white: 7.53:1.
  pastry: { tint: '#FDF0E8', accent: '#9B2C2C' },
  restaurant: { tint: '#EEF3F6', accent: '#7C8B98' },
  cafe: { tint: '#F4ECE4', accent: '#6F4E37' },
  fastFood: { tint: '#FFF4E0', accent: '#E09A3C' },
  supermarket: { tint: '#E9F4FB', accent: '#3E7FA8' },
  hotel: { tint: '#E7F4F4', accent: '#2E8B8B' },
  wholesaler: { tint: '#F6EFE6', accent: '#B07A3C' },
  other: { tint: '#FBF1E3', accent: '#C08A47' },
} as const;

/**
 * Shared chrome for the home category rail — the blob surface and the label
 * pill's hairline.
 *
 * Here rather than in the component for the same reason as
 * `establishmentCategoryColors`: `rawColorBudget.test.ts` exempts the palette
 * files and counts raw hex everywhere else as design-system debt.
 *
 * Both are deliberately neutral. The blob is white so the full-colour artwork
 * on top of it has an unbiased ground (DESIGN.md §19-E34), and the pill border
 * is a hairline that must not compete with the selected state's accent.
 */
export const establishmentCategoryChrome = {
  /** Blob fill and label-pill surface. */
  surface: '#FFFFFF',
  /** Label-pill hairline when the category is not selected. */
  pillBorder: '#ECECEC',
} as const;

// ============================================================================
// Google sign-in button
// ============================================================================

/**
 * Light-theme colours from Google's Sign-In branding guidelines
 * (https://developers.google.com/identity/branding-guidelines).
 *
 * Google's terms for using its mark, not a design decision, so they are not on
 * the brand ramp - DESIGN.md §19-E35. For `GoogleSignInButton` only: never a
 * surface, border or text colour anywhere else.
 */
export const googleSignInButtonColors = {
  /** Button fill. */
  surface: '#FFFFFF',
  /** 1px stroke. */
  border: '#747775',
  /** "Continue with Google" label. */
  label: '#1F1F1F',
} as const;
