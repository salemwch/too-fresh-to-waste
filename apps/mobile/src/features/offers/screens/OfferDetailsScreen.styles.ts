/**
 * OfferDetailsScreen styles - design C (DESIGN.md §19-E43).
 *
 * Photo hero under a white sheet; cream fact cards; the stepper and the
 * reserve button together in the footer. Type comes from the roles through the
 * `Text` atom (DESIGN.md §3.4): these styles hold layout and colour only.
 */

import { StyleSheet } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';
import { shadowTokens } from '@/design-system/tokens/shadows';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;
const { base } = colorTokens;

const HERO_HEIGHT = 290;
/** How far the sheet rises over the photo. */
const SHEET_OVERLAP = 42;
/** Where the white sheet starts: what the status-bar protection waits for (§19-E48). */
export const SHEET_TOP = HERO_HEIGHT - SHEET_OVERLAP;
const LOGO_SIZE = 56;
const ROUND_BUTTON = 44;
const PIN_SIZE = 32;
const META_BAR_HEIGHT = 12;

export const PRIMARY = base.primary[500];
export const ON_PRIMARY = base.neutral[0];
export const TEXT_STRONG = base.neutral[900];
export const TEXT_MUTED = base.neutral[700];
export const DISABLED_ICON = base.neutral[600];
/** The rating star: decoration beside the number that carries the value. */
export const STAR = colorTokens.harmonious.amber;
const BRAND_GREEN = base.brandGreen[500];
const CREAM = colorTokens.light.background;
const HAIRLINE = base.neutral[300];
export const SURFACE = base.neutral[0];
const SOLD_OUT_FILL = base.neutral[200];

export const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: sp.lg,
    backgroundColor: SURFACE,
  },
  retryButton: { marginTop: sp[5] },
  // The offer the API no longer has (§19-E43), as checkout words it.
  goneTitle: { marginTop: sp.md, textAlign: 'center', color: TEXT_STRONG },
  goneBody: { marginTop: sp.sm, textAlign: 'center', color: TEXT_MUTED },

  // Hero
  // The tint shows while the photo loads, and in place of a missing one.
  hero: { height: HERO_HEIGHT, width: '100%', backgroundColor: base.primary[50] },
  heroImage: { ...StyleSheet.absoluteFill },
  heroScrim: { position: 'absolute', top: 0, left: 0, right: 0, height: HERO_HEIGHT * 0.3 },
  topNav: {
    position: 'absolute',
    top: 0,
    left: sp.md,
    right: sp.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  /** The end of the top bar: "Follow shop", then the heart. */
  topNavEnd: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  roundButton: {
    width: ROUND_BUTTON,
    height: ROUND_BUTTON,
    borderRadius: radius.full,
    backgroundColor: SURFACE,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadowTokens.cross.sm,
  },

  // Sheet
  sheet: {
    marginTop: -SHEET_OVERLAP,
    backgroundColor: SURFACE,
    borderTopLeftRadius: radius['3xl'],
    borderTopRightRadius: radius['3xl'],
    paddingTop: sp.lg,
    paddingHorizontal: sp.md,
    paddingBottom: sp.md,
  },
  between: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: sp.sm,
  },
  eyebrow: { textTransform: 'uppercase', color: BRAND_GREEN, flexShrink: 1 },
  /** Arabic letters join: the label role's tracking would pull them apart. */
  eyebrowArabic: { letterSpacing: 0 },
  bagsLeftChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.xs,
    backgroundColor: base.accent[50],
    borderWidth: 1,
    borderColor: base.accent[200],
    borderRadius: radius.md,
    paddingVertical: sp.xxs,
    paddingHorizontal: sp.sm,
  },
  bagsLeftText: { color: base.accent[700] },

  store: { flexDirection: 'row', alignItems: 'center', gap: sp.md, marginTop: sp.md },
  logo: {
    width: LOGO_SIZE,
    height: LOGO_SIZE,
    borderRadius: radius.full,
    backgroundColor: PRIMARY,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  logoImage: { width: LOGO_SIZE, height: LOGO_SIZE },
  logoInitial: { color: ON_PRIMARY },
  storeText: { flex: 1, minWidth: 0 },
  storeName: { color: PRIMARY },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: sp.sm,
    rowGap: sp.xs,
    marginTop: sp.xs,
  },
  metaText: { color: TEXT_MUTED },
  metaRating: { color: TEXT_STRONG },
  metaBar: { width: 1, height: META_BAR_HEIGHT, backgroundColor: HAIRLINE },

  facts: { flexDirection: 'row', gap: sp.sm, marginTop: sp.md },
  fact: {
    flex: 1,
    backgroundColor: CREAM,
    borderRadius: radius.lg,
    paddingVertical: sp.sm,
    paddingHorizontal: sp.sm,
    gap: sp.xs,
  },
  factTitle: { color: BRAND_GREEN },
  factLine: { color: TEXT_MUTED },

  rule: { height: 1, backgroundColor: HAIRLINE, marginVertical: sp.md },
  strike: { color: TEXT_MUTED },
  // Wraps: a large font size can put the price, the saving and the label on two lines.
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: sp.md },
  price: { color: PRIMARY },
  savePill: {
    backgroundColor: BRAND_GREEN,
    borderRadius: radius.full,
    paddingVertical: sp.xxs,
    paddingHorizontal: sp.sm,
  },
  saveText: { color: ON_PRIMARY },
  // The card's "Price reduced" badge (OfferCard `priceReducedBadge`), box and colours alike.
  priceReducedBadge: {
    backgroundColor: PRIMARY,
    borderRadius: radius.sm,
    paddingVertical: 4,
    paddingHorizontal: sp.xs,
  },
  priceReducedText: { color: ON_PRIMARY },

  more: { marginTop: sp.lg, borderTopWidth: 1, borderTopColor: HAIRLINE },
  accordionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 48,
  },
  accordionTitle: { color: TEXT_STRONG },
  accordionBody: { paddingBottom: sp.md, gap: sp.sm },
  bodyText: { color: TEXT_MUTED },
  bodyStrong: { color: TEXT_STRONG },
  sectionTop: { borderTopWidth: 1, borderTopColor: HAIRLINE },
  slotLimitRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, minHeight: 48 },
  slotLimitText: { flex: 1, color: TEXT_MUTED },
  location: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    minHeight: 56,
    borderTopWidth: 1,
    borderTopColor: HAIRLINE,
  },
  pin: {
    width: PIN_SIZE,
    height: PIN_SIZE,
    borderRadius: radius.full,
    backgroundColor: PRIMARY,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locationText: { flex: 1, minWidth: 0 },
  locationAddress: { color: TEXT_STRONG },
  locationHint: { color: TEXT_MUTED },
  nutritionHeading: { color: TEXT_STRONG },
  dietaryTags: { flexDirection: 'row', flexWrap: 'wrap', gap: sp.sm },
  dietaryTag: {
    backgroundColor: CREAM,
    borderRadius: radius.full,
    paddingVertical: sp.xs,
    paddingHorizontal: sp[3],
  },
  dietaryTagText: { color: PRIMARY },

  // Footer
  footer: {
    backgroundColor: SURFACE,
    paddingTop: sp.sm,
    paddingHorizontal: sp.md,
    gap: sp.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HAIRLINE,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: CREAM,
    borderRadius: radius.full,
    padding: sp.xxs,
  },
  stepperButton: {
    width: ROUND_BUTTON,
    height: ROUND_BUTTON,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperButtonPressed: { backgroundColor: base.primary[50] },
  stepperValue: { color: TEXT_STRONG },
  cta: {
    minHeight: 48,
    borderRadius: radius.md,
    backgroundColor: PRIMARY,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sp.sm,
    paddingHorizontal: sp.md,
  },
  ctaPressed: { backgroundColor: base.primary[600] },
  ctaText: { color: ON_PRIMARY },
  ctaWaiting: { backgroundColor: SURFACE, borderWidth: 1, borderColor: PRIMARY },
  ctaWaitingText: { color: PRIMARY },
  ctaSoldOut: { backgroundColor: SOLD_OUT_FILL },
  ctaSoldOutText: { color: TEXT_MUTED },
  terms: { flexDirection: 'row', justifyContent: 'center', gap: sp.xs },
  termsText: { flexShrink: 1, color: TEXT_MUTED, textAlign: 'center' },
  termsLink: { color: PRIMARY, textDecorationLine: 'underline' },
});
