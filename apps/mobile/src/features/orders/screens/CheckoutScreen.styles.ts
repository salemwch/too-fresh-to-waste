/**
 * CheckoutScreen styles - design C alive (DESIGN.md §19-E44).
 *
 * The offer details sheet continued (§19-E43): a teal-to-cream hero with the bag
 * drawing, a white sheet, illustrated choice tiles, and the button always in
 * the footer. Type comes from the roles through the `Text` atom (DESIGN.md
 * §3.4): these styles hold layout and colour only. Light only: fixed light
 * tokens, as production is light-only (§19-E27).
 */

import { StyleSheet } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';
import { shadowTokens } from '@/design-system/tokens/shadows';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;
const { base } = colorTokens;

/** Below the status bar: the screen adds the top inset to it. */
export const HERO_HEIGHT = 170;
/** How far the sheet rises over the hero. */
const SHEET_OVERLAP = 32;
/**
 * Where the white sheet starts, below the top inset (the screen adds it): what
 * the status-bar protection waits for (§19-E48).
 */
export const SHEET_TOP = HERO_HEIGHT - SHEET_OVERLAP;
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
export const SURFACE = base.neutral[0];
const WAITING_FILL = base.neutral[200];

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
  errorBody: { textAlign: 'center', color: TEXT_MUTED },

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
  eyebrow: { textTransform: 'uppercase', color: BRAND_GREEN },
  /** Arabic letters join: the label role's tracking would pull them apart. */
  eyebrowArabic: { letterSpacing: 0 },
  storeName: { color: PRIMARY },
  orderLine: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, marginTop: sp.sm },
  slotArt: {
    width: SLOT_ART_TILE,
    height: SLOT_ART_TILE,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  orderLineText: { flex: 1, minWidth: 0 },
  slot: { color: BRAND_GREEN },
  bagLine: { color: TEXT_MUTED },

  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: sp.sm,
    marginTop: sp.md,
  },
  price: { color: TEXT_STRONG },
  strike: { color: TEXT_MUTED },
  savePill: {
    backgroundColor: BRAND_GREEN,
    borderRadius: radius.full,
    paddingVertical: sp.xxs,
    paddingHorizontal: sp.sm,
  },
  saveText: { color: ON_PRIMARY },

  sectionLabel: {
    textTransform: 'uppercase',
    color: TEXT_MUTED,
    marginTop: sp.lg,
    marginBottom: sp.sm,
  },
  sectionLabelArabic: { letterSpacing: 0 },
  tiles: { flexDirection: 'row', gap: sp.sm },
  // FEATURE_DELIVERY_ORDERS off: one line under the pickup tile.
  deliveryOff: { marginTop: sp.sm },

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
  addressStrong: { color: TEXT_STRONG },
  addressMuted: { color: TEXT_MUTED },
  mapHint: { color: TEXT_MUTED, marginBottom: sp.sm },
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
  locateActionText: { color: PRIMARY },

  paymentCard: { backgroundColor: CREAM, borderRadius: radius.lg, overflow: 'hidden' },

  // Receipt
  lines: { gap: sp.sm },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: sp.md },
  lineLabel: { color: base.neutral[800] },
  lineValue: { color: base.neutral[800] },
  lineStrike: { color: TEXT_MUTED },
  lineDiscount: { color: base.success[600] },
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
  totalLabel: { color: TEXT_STRONG },
  totalValue: { color: TEXT_STRONG },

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
  errorText: { flex: 1, color: base.error[600] },
  /** The stock notice: its words, then the one thing to do about it. */
  stockNotice: { flex: 1, alignItems: 'flex-start' },
  stockText: { color: base.error[600] },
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
  ctaText: { color: ON_PRIMARY },
  ctaPlainText: { color: ON_PRIMARY },
  ctaWaitingText: { color: TEXT_MUTED },
});
