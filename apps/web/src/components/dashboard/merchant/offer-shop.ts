'use client';

import { useCallback } from 'react';
import type { OfferVisualEstablishment } from '@foodwaste/shared';

import { useMyEstablishments } from '@/hooks/use-merchant-dashboard';
import { useAuthStore } from '@/lib/auth';
import type { MyEstablishment } from '@/types/dashboard';

/** How an offer names its shop: the shortcuts send the id, `my-offers` only the name. */
export interface OfferShopRef {
  id?: string;
  name: string;
}

/** Resolves an offer's shop for its image box (`OfferThumbnail`). */
export type OfferShopOf = (ref: OfferShopRef) => OfferVisualEstablishment;

const NO_SHOPS: readonly MyEstablishment[] = Object.freeze([]);

/**
 * The merchant's own shop an offer belongs to, for its photo, type and name
 * (DESIGN.md §13.18): by id when the offer sends one; else the shop picked in
 * the switcher (`my-offers` then lists only that shop's); else the only shop;
 * else the one shop with the offer's shop name. When none of these settles it
 * (two shops of one name), the offer's own shop name alone: the cover then
 * names the right shop rather than showing another shop's photo.
 */
export function offerShop(
  ref: OfferShopRef,
  shops: readonly MyEstablishment[],
  pickedId: string | null,
): OfferVisualEstablishment {
  if (ref.id !== undefined) return shops.find(shop => shop._id === ref.id) ?? { name: ref.name };
  const picked = pickedId ? shops.find(shop => shop._id === pickedId) : undefined;
  if (picked) return picked;
  if (shops.length === 1 && shops[0]) return shops[0];
  const named = shops.filter(shop => shop.name === ref.name);
  return named.length === 1 && named[0] ? named[0] : { name: ref.name };
}

/**
 * `offerShop` over the merchant's shops, read from the cached
 * `my-establishment` list every dashboard reader shares: no request per row.
 */
export function useOfferShopOf(): OfferShopOf {
  const shops = useMyEstablishments().data ?? NO_SHOPS;
  const picked = useAuthStore(s => s.activeEstablishmentId);
  return useCallback((ref: OfferShopRef) => offerShop(ref, shops, picked), [shops, picked]);
}
