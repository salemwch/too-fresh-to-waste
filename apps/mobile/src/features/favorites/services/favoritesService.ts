/**
 * Favorites Service
 * API client for favorites endpoints
 */

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { Logger } from '@/utils/logger';

import type {
  AddFavoriteRequest,
  CheckFavoriteResponse,
  Favorite,
  FavoritesFilterRequest,
  FavoritesResponse,
  FavoriteStats,
  FavoriteType,
  UpdateFavoriteRequest,
} from '../types';

const FAVORITES_BASE_URL = '/favorites';

type FavoritesApiData = FavoritesResponse | BackendApiResponse<FavoritesResponse>;
type PartialFavoritesResponse = Partial<FavoritesResponse>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

/** `setFavorite` bookkeeping, per item: the write running, and what it sets. */
const writeKey = (type: FavoriteType, itemId: string): string => `${type}:${itemId}`;
const writes = new Map<string, Promise<void>>();
const intents = new Map<string, { readonly isFavorite: boolean }>();

export const favoritesService = {
  async addFavorite(data: AddFavoriteRequest): Promise<Favorite> {
    const response = await apiClient.post(FAVORITES_BASE_URL, data);
    return unwrapBackendResponse<Favorite>(response, 'addFavorite');
  },

  async getFavorites(filters?: FavoritesFilterRequest): Promise<FavoritesResponse> {
    Logger.debug('[favoritesService] Fetching favorites', { filters });

    const response = await apiClient.get<FavoritesApiData>(FAVORITES_BASE_URL, {
      params: filters,
    });

    const wrappedData = response.data;
    const actualData =
      isRecord(wrappedData) && 'data' in wrappedData && isRecord(wrappedData.data)
        ? (wrappedData.data as PartialFavoritesResponse)
        : (wrappedData as PartialFavoritesResponse);

    Logger.debug('[favoritesService] Raw API response structure', {
      dataKeys: isRecord(wrappedData) ? Object.keys(wrappedData) : [],
      hasData: response.data !== undefined,
      hasNestedData: isRecord(wrappedData) && 'data' in wrappedData && isRecord(wrappedData.data),
      nestedDataKeys:
        isRecord(wrappedData) && 'data' in wrappedData && isRecord(wrappedData.data)
          ? Object.keys(wrappedData.data)
          : [],
    });

    const favorites = Array.isArray(actualData.favorites) ? actualData.favorites : [];
    const result: FavoritesResponse = {
      favorites,
      total: actualData.total ?? 0,
      page: actualData.page ?? 1,
      totalPages: actualData.totalPages ?? 0,
    };

    const firstFavorite = result.favorites[0];
    const populatedItem =
      firstFavorite !== undefined &&
      typeof firstFavorite.itemId === 'object' &&
      firstFavorite.itemId !== null
        ? firstFavorite.itemId
        : undefined;

    Logger.debug('[favoritesService] Favorites API response', {
      favoritesCount: result.favorites.length,
      filters,
      firstFavorite:
        firstFavorite !== undefined
          ? {
              hasPopulatedOffer: populatedItem !== undefined,
              id: firstFavorite._id,
              isActive: firstFavorite.isActive,
              itemIdIsString: typeof firstFavorite.itemId === 'string',
              itemIdKeys: populatedItem !== undefined ? Object.keys(populatedItem) : [],
              itemIdType: typeof firstFavorite.itemId,
              itemIdValue: firstFavorite.itemId,
              type: firstFavorite.type,
            }
          : null,
      page: result.page,
      total: result.total,
      totalPages: result.totalPages,
    });

    return result;
  },

  async getFavoriteIds(): Promise<{ ids: string[] }> {
    const response = await apiClient.get(`${FAVORITES_BASE_URL}/ids`);
    return unwrapBackendResponse<{ ids: string[] }>(response, 'getFavoriteIds');
  },

  async toggleFavorite(
    type: FavoriteType,
    itemId: string,
    itemName?: string,
    itemImage?: string,
  ): Promise<{ isFavorite: boolean; message: string }> {
    const response = await apiClient.post(`${FAVORITES_BASE_URL}/toggle`, {
      type,
      itemId,
      itemName,
      itemImage,
    });

    return unwrapBackendResponse<{ isFavorite: boolean; message: string }>(
      response,
      'toggleFavorite',
    );
  },

  /**
   * Make the server hold `isFavorite` for this item, whatever it holds now.
   *
   * Writes to one item run one after another, whoever starts them (the card's
   * heart, the details screen's, the offline queue): interleaved, a read could
   * see the state before another write's toggle and skip its own, losing the
   * user's last tap. While a write runs, `favoritesBeingSet` reports the state
   * it sets, so a refetch landing meanwhile does not show the old one.
   *
   * The toggle is the one write that keeps the offer's favourite count right,
   * but a toggle sent against a state the app did not expect does the opposite
   * of what the user asked: a heart gone stale (changed on another device), a
   * retry whose first reply was lost, two offline taps that cancel out. So this
   * reads first, toggles only when the server differs, and checks the answer.
   *
   * @throws when the toggle's answer is not `isFavorite`: the item changed
   *   between the read and the toggle. The caller retries; the next read sees
   *   the new state.
   */
  async setFavorite(
    type: FavoriteType,
    itemId: string,
    isFavorite: boolean,
    itemName?: string,
    itemImage?: string,
  ): Promise<void> {
    const key = writeKey(type, itemId);
    const intent = { isFavorite };
    intents.set(key, intent);

    const write = (writes.get(key) ?? Promise.resolve())
      .catch(() => undefined) // an earlier write's failure is its caller's
      .then(async () => {
        if ((await favoritesService.checkIsFavorite(type, itemId)) === isFavorite) return;

        const result = await favoritesService.toggleFavorite(type, itemId, itemName, itemImage);
        if (result.isFavorite !== isFavorite) {
          // i18n-exempt: never shown; the queue retries it and the mutation shows its own copy.
          throw new Error(`Favourite changed during the write (${type} ${itemId})`);
        }
      })
      .finally(() => {
        // A later call for this item owns both entries from the moment it starts.
        if (intents.get(key) === intent) intents.delete(key);
        if (writes.get(key) === write) writes.delete(key);
      });
    writes.set(key, write);

    await write;
  },

  /** The state each item of this type is being set to, while its write runs. */
  favoritesBeingSet(type: FavoriteType): ReadonlyMap<string, boolean> {
    const prefix = writeKey(type, '');
    const being = new Map<string, boolean>();
    for (const [key, intent] of intents) {
      if (key.startsWith(prefix)) being.set(key.slice(prefix.length), intent.isFavorite);
    }
    return being;
  },

  async removeFavorite(favoriteId: string): Promise<void> {
    await apiClient.delete(`${FAVORITES_BASE_URL}/${favoriteId}`);
  },

  async removeFavoriteByItem(type: FavoriteType, itemId: string): Promise<void> {
    await apiClient.delete(`${FAVORITES_BASE_URL}/item/${type}/${itemId}`);
  },

  async updateFavorite(favoriteId: string, data: UpdateFavoriteRequest): Promise<Favorite> {
    const response = await apiClient.put(`${FAVORITES_BASE_URL}/${favoriteId}`, data);
    return unwrapBackendResponse<Favorite>(response, 'updateFavorite');
  },

  async checkIsFavorite(type: FavoriteType, itemId: string): Promise<boolean> {
    const data = await favoritesService.getFavoriteCheck(type, itemId);
    return data.isFavorite;
  },

  /** The caller's own favourite of one item: saved or not, and when saved its id and push alerts. */
  async getFavoriteCheck(
    type: FavoriteType,
    itemId: string,
    signal?: AbortSignal,
  ): Promise<CheckFavoriteResponse> {
    const response = await apiClient.get(`${FAVORITES_BASE_URL}/check/${type}/${itemId}`, {
      ...(signal !== undefined && { signal }),
    });
    return unwrapBackendResponse<CheckFavoriteResponse>(response, 'checkIsFavorite');
  },

  async getFavoriteStats(): Promise<FavoriteStats> {
    const response = await apiClient.get(`${FAVORITES_BASE_URL}/stats`);
    return unwrapBackendResponse<FavoriteStats>(response, 'getFavoriteStats');
  },
};
