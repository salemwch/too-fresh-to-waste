import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';

/** A shop's Surprise Bag as `GET /establishments/:id/bag-listings` answers it. */
export type BagListing = ApiSchemas['BagListingDto'];
/** `POST /establishments/:id/bag-listings`: a complete bag. */
export type CreateBagListingBody = ApiSchemas['CreateBagListingDto'];
/** `PATCH /bag-listings/:id`: the parts sent replace the stored ones. */
export type UpdateBagListingBody = ApiSchemas['UpdateBagListingDto'];
/** One Surprise Bag today, as the shop's dashboard shows it. */
export type DailyBag = ApiSchemas['DailyBagDto'];
/** The shop's state after a pause or a resume. */
export type ShopPauseState = ApiSchemas['ShopPauseStateDto'];
/** An offer the shop put on sale several days running, offered as a daily bag. */
export type BagSuggestion = ApiSchemas['BagSuggestionDto'];
/** The bag a suggestion fills the form with. */
export type BagSuggestionListing = ApiSchemas['BagSuggestionListingDto'];

const ESTABLISHMENTS_BASE = '/establishments';
const BAG_LISTINGS_BASE = '/bag-listings';

/**
 * The daily Surprise Bag routes (`apps/food-waste-backend/src/availability`):
 * the shop's bags, today's bags, and the shop's own pause. Every one answers
 * 403 `DAILY_BAGS_UNAVAILABLE` while the feature is off, except the pause.
 */
export const availabilityService = {
  /** GET /establishments/:id/bag-listings - the default bag first, then oldest first. */
  listBagListings(establishmentId: string) {
    return apiClient.get<BackendEnvelope<BagListing[]>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/bag-listings`,
    );
  },

  /** POST /establishments/:id/bag-listings - a complete bag, active at once. */
  createBagListing(establishmentId: string, body: CreateBagListingBody) {
    return apiClient.post<BackendEnvelope<BagListing>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/bag-listings`,
      body,
    );
  },

  /** PATCH /bag-listings/:id - a bag that becomes complete becomes active, unless switched off. */
  updateBagListing(listingId: string, body: UpdateBagListingBody) {
    return apiClient.patch<BackendEnvelope<BagListing>>(`${BAG_LISTINGS_BASE}/${listingId}`, body);
  },

  /**
   * PUT /bag-listings/:id/image - the bag's photo (one JPEG, PNG or WebP, the
   * `image` part of `FileInterceptor('image')`). Today's offer of the bag shows
   * it at once while on sale or paused. The server holds the size limit
   * (`SUPABASE_MAX_FILE_SIZE_MB`) and names it in its FILE_TOO_LARGE refusal.
   */
  setBagListingImage(listingId: string, image: File) {
    const formData = new FormData();
    formData.append('image', image, image.name);
    return apiClient.put<BackendEnvelope<BagListing>>(
      `${BAG_LISTINGS_BASE}/${listingId}/image`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );
  },

  /** PATCH /bag-listings/:id/deactivate - nothing more goes on sale from it. */
  deactivateBagListing(listingId: string) {
    return apiClient.patch<BackendEnvelope<BagListing>>(
      `${BAG_LISTINGS_BASE}/${listingId}/deactivate`,
    );
  },

  /** PATCH /bag-listings/:id/activate - only once its setup is complete. */
  activateBagListing(listingId: string) {
    return apiClient.patch<BackendEnvelope<BagListing>>(
      `${BAG_LISTINGS_BASE}/${listingId}/activate`,
    );
  },

  /** GET /establishments/:id/bag-listings/suggestions - the daily bag suggestions, most recent first. */
  listSuggestions(establishmentId: string) {
    return apiClient.get<BackendEnvelope<BagSuggestion[]>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/bag-listings/suggestions`,
    );
  },

  /** POST /establishments/:id/bag-listings/suggestions/dismiss - "Not now" for 14 days; answers the ones left. */
  dismissSuggestion(establishmentId: string, key: string) {
    const body: ApiSchemas['DismissBagSuggestionDto'] = { key };
    return apiClient.post<BackendEnvelope<BagSuggestion[]>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/bag-listings/suggestions/dismiss`,
      body,
    );
  },

  /** GET /establishments/:id/bag-listings/today - each bag and where it stands today. */
  todayBags(establishmentId: string) {
    return apiClient.get<BackendEnvelope<DailyBag[]>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/bag-listings/today`,
    );
  },

  /** PATCH /bag-listings/:id/today - today's number of bags (the offer's total once on sale). */
  setTodayQuantity(listingId: string, quantity: number) {
    const body: ApiSchemas['DailyBagQuantityDto'] = { quantity };
    return apiClient.patch<BackendEnvelope<DailyBag>>(
      `${BAG_LISTINGS_BASE}/${listingId}/today`,
      body,
    );
  },

  /** PATCH /bag-listings/:id/today/pause - nothing goes on sale from it today. */
  pauseToday(listingId: string) {
    return apiClient.patch<BackendEnvelope<DailyBag>>(
      `${BAG_LISTINGS_BASE}/${listingId}/today/pause`,
    );
  },

  /** PATCH /bag-listings/:id/today/resume - takes back today's pause. */
  resumeToday(listingId: string) {
    return apiClient.patch<BackendEnvelope<DailyBag>>(
      `${BAG_LISTINGS_BASE}/${listingId}/today/resume`,
    );
  },

  /** POST /bag-listings/:id/today/publish - Yes, Publish and Retry: on sale at once. */
  publishToday(listingId: string) {
    return apiClient.post<BackendEnvelope<DailyBag>>(
      `${BAG_LISTINGS_BASE}/${listingId}/today/publish`,
    );
  },

  /** PATCH /establishments/:id/orders/pause - no new orders; its offers on sale pause with it. */
  pauseShop(establishmentId: string) {
    return apiClient.patch<BackendEnvelope<ShopPauseState>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/orders/pause`,
    );
  },

  /** PATCH /establishments/:id/orders/resume - takes orders again. */
  resumeShop(establishmentId: string) {
    return apiClient.patch<BackendEnvelope<ShopPauseState>>(
      `${ESTABLISHMENTS_BASE}/${establishmentId}/orders/resume`,
    );
  },
};
