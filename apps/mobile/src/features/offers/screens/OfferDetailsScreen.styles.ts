/**
 * OfferDetailsScreen styles - design C (DESIGN.md §19-E43).
 *
 * Photo hero under a white sheet; Fraunces for the store name, the price and
 * the reserve button (§3.1); cream fact cards; the stepper and the reserve
 * button together in the footer.
 */

import { Platform, StyleSheet } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';
import { shadowTokens } from '@/design-system/tokens/shadows';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

import type { TextStyle } from 'react-native';

const { base: sp, radius } = spacingTokens;
const { fontFamily, fontSize } = typographyTokens;
const { base } = colorTokens;

const HERO_HEIGHT = 290;
/** How far the sheet rises over the photo. */
const SHEET_OVERLAP = 42;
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
const SURFACE = base.neutral[0];
const SOLD_OUT_FILL = base.neutral[200];

/*
 * Each Fraunces weight is its own asset, picked by name, so the weight stays
 * normal on Android: at 700 or more React Native looks for
 * `<name>_bold.ttf`, finds none, and draws the system bold instead of
 * Fraunces. Where Fraunces is not registered (iOS today) the platform face
 * needs the weight.
 */
const displayWeight = (weight: TextStyle['fontWeight']): TextStyle['fontWeight'] =>
  Platform.OS === 'android' ? 'normal' : weight;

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
  goneTitle: { marginTop: sp.md, textAlign: 'center', fontSize: fontSize.lg, color: TEXT_STRONG },
  goneBody: { marginTop: sp.sm, textAlign: 'center', fontSize: fontSize.base, color: TEXT_MUTED },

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
  eyebrow: {
    fontSize: fontSize.sm,
    fontWeight: '600',
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: BRAND_GREEN,
    flexShrink: 1,
  },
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
  bagsLeftText: { fontSize: fontSize.sm, fontWeight: '600', color: base.accent[700] },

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
  logoInitial: { color: ON_PRIMARY, fontSize: fontSize['2xl'] },
  storeText: { flex: 1, minWidth: 0 },
  storeName: {
    fontFamily: fontFamily.displayStrong,
    fontWeight: displayWeight('700'),
    fontSize: fontSize['2xl'],
    lineHeight: 30,
    color: PRIMARY,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: sp.sm,
    rowGap: sp.xs,
    marginTop: sp.xs,
  },
  metaText: { fontSize: fontSize.sm, color: TEXT_MUTED },
  metaRating: { fontSize: fontSize.sm, fontWeight: '600', color: TEXT_STRONG },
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
  factTitle: { fontSize: fontSize.sm, fontWeight: '600', color: BRAND_GREEN },
  factLine: { fontSize: fontSize.sm, color: TEXT_MUTED },

  rule: { height: 1, backgroundColor: HAIRLINE, marginVertical: sp.md },
  strike: { fontSize: fontSize.base, color: TEXT_MUTED, textDecorationLine: 'line-through' },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: sp.md },
  price: {
    fontFamily: fontFamily.displayStrong,
    fontWeight: displayWeight('700'),
    fontSize: fontSize['4xl'],
    lineHeight: 40,
    color: PRIMARY,
  },
  savePill: {
    backgroundColor: BRAND_GREEN,
    borderRadius: radius.full,
    paddingVertical: sp.xxs,
    paddingHorizontal: sp.sm,
  },
  saveText: { fontSize: fontSize.sm, fontWeight: '600', color: ON_PRIMARY },

  more: { marginTop: sp.lg, borderTopWidth: 1, borderTopColor: HAIRLINE },
  accordionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 48,
  },
  accordionTitle: { fontSize: fontSize.md, fontWeight: '600', color: TEXT_STRONG },
  accordionBody: { paddingBottom: sp.md, gap: sp.sm },
  bodyText: { color: TEXT_MUTED, lineHeight: 21 },
  bodyStrong: { color: TEXT_STRONG, fontWeight: '600' },
  sectionTop: { borderTopWidth: 1, borderTopColor: HAIRLINE },
  slotLimitRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, minHeight: 48 },
  slotLimitText: { flex: 1, fontSize: fontSize.sm, color: TEXT_MUTED },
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
  locationAddress: { fontWeight: '600', color: TEXT_STRONG },
  locationHint: { fontSize: fontSize.sm, color: TEXT_MUTED },
  nutritionHeading: { fontSize: fontSize.sm, fontWeight: '600', color: TEXT_STRONG },
  dietaryTags: { flexDirection: 'row', flexWrap: 'wrap', gap: sp.sm },
  dietaryTag: {
    backgroundColor: CREAM,
    borderRadius: radius.full,
    paddingVertical: sp.xs,
    paddingHorizontal: sp[3],
  },
  dietaryTagText: { fontSize: fontSize.sm, color: PRIMARY },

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
  stepperValue: { fontSize: fontSize.md, fontWeight: '500', color: TEXT_STRONG },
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
  ctaText: {
    fontFamily: fontFamily.display,
    fontWeight: displayWeight('600'),
    fontSize: fontSize.lg,
    color: ON_PRIMARY,
  },
  ctaWaiting: { backgroundColor: SURFACE, borderWidth: 1, borderColor: PRIMARY },
  ctaWaitingText: { fontSize: fontSize.base, fontWeight: '500', color: PRIMARY },
  ctaSoldOut: { backgroundColor: SOLD_OUT_FILL },
  ctaSoldOutText: { fontSize: fontSize.base, fontWeight: '500', color: TEXT_MUTED },
  terms: { flexDirection: 'row', justifyContent: 'center', gap: sp.xs },
  termsText: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    lineHeight: 17,
    color: TEXT_MUTED,
    textAlign: 'center',
  },
  termsLink: { color: PRIMARY, fontWeight: '600', textDecorationLine: 'underline' },

  /** Arabic has no Fraunces letters: the primary family, bold, same size. */
  displayArabic: { fontFamily: fontFamily.primary, fontWeight: '700' },
});
