/**
 * CheckoutScreen styles - design C alive (DESIGN.md §19-E44).
 *
 * The offer details sheet continued (§19-E43): a teal-to-cream hero with the bag
 * drawing, a white sheet, Fraunces for the store name, the price and the confirm
 * button (§3.1), illustrated choice tiles, and the button always in the footer.
 * Light only: fixed light tokens, as production is light-only (§19-E27).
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

/** Below the status bar: the screen adds the top inset to it. */
export const HERO_HEIGHT = 170;
/** How far the sheet rises over the hero. */
const SHEET_OVERLAP = 32;
const ROUND_BUTTON = 44;
const SLOT_ART_TILE = 32;
const MAP_HEIGHT = 200;
const ADDRESS_ART_TILE = 44;

export const PRIMARY = base.primary[500];
export const ON_PRIMARY = base.neutral[0];
export const TEXT_STRONG = base.neutral[900];
const TEXT_MUTED = base.neutral[700];
export const ERROR = base.error[500];
/** Hero: teal into cream, as the concept the owner picked. */
export const HERO_GRADIENT = [base.primary[200], base.primary[100], colorTokens.light.background];
export const HERO_ART_SIZE = 112;
export const SLOT_ART_SIZE = 22;
export const ADDRESS_ART_SIZE = 30;
export const MAP_PIN_SIZE = 44;
/** Where the pin's tip sits in its drawing, as a share of its height. */
const PIN_TIP_Y = 41 / 48;
const BRAND_GREEN = base.brandGreen[500];
const CREAM = colorTokens.light.background;
const HAIRLINE = base.neutral[300];
const SURFACE = base.neutral[0];
const WAITING_FILL = base.neutral[200];

/* Same reason as offer details: each Fraunces weight is its own Android asset,
 * so the weight stays normal there or React Native swaps in the system bold. */
const displayWeight = (weight: TextStyle['fontWeight']): TextStyle['fontWeight'] =>
  Platform.OS === 'android' ? 'normal' : weight;

export const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  scroll: { flexGrow: 1 },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: sp.lg,
    gap: sp.md,
    backgroundColor: SURFACE,
  },
  errorTitle: { textAlign: 'center', color: TEXT_STRONG },
  errorBody: { textAlign: 'center', fontSize: fontSize.base, color: TEXT_MUTED },

  // Hero
  hero: {
    height: HERO_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: SHEET_OVERLAP,
  },
  topNav: { position: 'absolute', left: sp.md, right: sp.md, flexDirection: 'row' },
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
    flexGrow: 1,
    marginTop: -SHEET_OVERLAP,
    backgroundColor: SURFACE,
    borderTopLeftRadius: radius['3xl'],
    borderTopRightRadius: radius['3xl'],
    paddingTop: sp.lg,
    paddingHorizontal: sp.md,
    paddingBottom: sp.lg,
  },
  eyebrow: {
    fontSize: fontSize.sm,
    fontWeight: '600',
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: BRAND_GREEN,
  },
  eyebrowArabic: { letterSpacing: 0 },
  storeName: {
    fontFamily: fontFamily.displayStrong,
    fontWeight: displayWeight('700'),
    fontSize: fontSize['2xl'],
    lineHeight: 30,
    color: PRIMARY,
  },
  /** Arabic has no Fraunces letters: the primary family, bold, same size. */
  displayArabic: { fontFamily: fontFamily.primary, fontWeight: '700' },
  orderLine: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, marginTop: sp.sm },
  slotArt: {
    width: SLOT_ART_TILE,
    height: SLOT_ART_TILE,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  orderLineText: { flex: 1, minWidth: 0 },
  slot: { fontSize: fontSize.sm, fontWeight: '600', color: BRAND_GREEN },
  bagLine: { fontSize: fontSize.sm, color: TEXT_MUTED },

  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: sp.sm,
    marginTop: sp.md,
  },
  price: {
    fontFamily: fontFamily.displayStrong,
    fontWeight: displayWeight('700'),
    fontSize: fontSize['4xl'],
    lineHeight: 40,
    color: TEXT_STRONG,
  },
  strike: { fontSize: fontSize.sm, color: TEXT_MUTED, textDecorationLine: 'line-through' },
  savePill: {
    backgroundColor: BRAND_GREEN,
    borderRadius: radius.full,
    paddingVertical: sp.xxs,
    paddingHorizontal: sp.sm,
  },
  saveText: { fontSize: fontSize.sm, fontWeight: '600', color: ON_PRIMARY },

  sectionLabel: {
    fontSize: fontSize.sm,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    color: TEXT_MUTED,
    marginTop: sp.lg,
    marginBottom: sp.sm,
  },
  sectionLabelArabic: { letterSpacing: 0 },
  tiles: { flexDirection: 'row', gap: sp.sm },

  // Where: the shop, or the delivery map
  where: { marginTop: sp.sm },
  addressCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    backgroundColor: CREAM,
    borderRadius: radius.lg,
    padding: sp.md,
  },
  addressArt: {
    width: ADDRESS_ART_TILE,
    height: ADDRESS_ART_TILE,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addressText: { flex: 1, minWidth: 0 },
  addressStrong: { fontSize: fontSize.sm, fontWeight: '600', color: TEXT_STRONG },
  addressMuted: { fontSize: fontSize.sm, color: TEXT_MUTED },
  mapHint: { fontSize: fontSize.sm, color: TEXT_MUTED, marginBottom: sp.sm },
  map: { height: MAP_HEIGHT, borderRadius: radius.lg, overflow: 'hidden' },
  mapPin: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    // The pin's point, not its middle, marks the centre of the map: the tip is
    // drawn at y 41 of the 48 viewBox (pin.svg), so the box rises by twice
    // the tip's offset below its middle.
    paddingBottom: Math.round(MAP_PIN_SIZE * (2 * PIN_TIP_Y - 1)),
  },
  deliveryAddress: { flexDirection: 'row', alignItems: 'center', gap: sp.md, marginTop: sp.sm },
  /** A text button with a full touch target (§11). */
  locateAction: {
    minHeight: ROUND_BUTTON,
    justifyContent: 'center',
    paddingHorizontal: sp.sm,
  },
  locateActionText: { fontSize: fontSize.sm, fontWeight: '600', color: PRIMARY },

  paymentCard: { backgroundColor: CREAM, borderRadius: radius.lg, overflow: 'hidden' },

  // Receipt
  lines: { gap: sp.sm },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: sp.md },
  lineLabel: { color: base.neutral[800] },
  lineValue: { color: base.neutral[800] },
  lineStrike: { color: TEXT_MUTED, textDecorationLine: 'line-through' },
  lineDiscount: { color: base.success[600], fontWeight: '500' },
  lineCalculating: { color: TEXT_MUTED, fontStyle: 'italic' },
  totalLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: sp.md,
    borderTopWidth: 1,
    borderTopColor: HAIRLINE,
    paddingTop: sp.sm,
    marginTop: sp.xs,
  },
  totalLabel: { fontSize: fontSize.lg, fontWeight: '700', color: TEXT_STRONG },
  totalValue: { fontSize: fontSize.lg, fontWeight: '700', color: TEXT_STRONG },

  // Footer
  footer: {
    backgroundColor: SURFACE,
    paddingTop: sp.sm,
    paddingHorizontal: sp.md,
    gap: sp.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HAIRLINE,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: sp.sm,
    backgroundColor: base.error[50],
    borderRadius: radius.md,
    paddingVertical: sp.sm,
    paddingHorizontal: sp.md,
  },
  errorText: { flex: 1, fontSize: fontSize.base, color: base.error[600] },
  /** The stock notice: its words, then the one thing to do about it. */
  stockNotice: { flex: 1, alignItems: 'flex-start' },
  stockText: { fontSize: fontSize.base, color: base.error[600] },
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
  ctaBusy: { backgroundColor: base.primary[400] },
  ctaWaiting: { backgroundColor: WAITING_FILL },
  ctaText: {
    fontFamily: fontFamily.display,
    fontWeight: displayWeight('600'),
    fontSize: fontSize.lg,
    color: ON_PRIMARY,
  },
  ctaPlainText: { fontSize: fontSize.base, fontWeight: '500', color: ON_PRIMARY },
  ctaWaitingText: { fontSize: fontSize.base, fontWeight: '500', color: TEXT_MUTED },
});
