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
    if ((await favoritesService.checkIsFavorite(type, itemId)) === isFavorite) return;

    const result = await favoritesService.toggleFavorite(type, itemId, itemName, itemImage);
    if (result.isFavorite !== isFavorite) {
      // i18n-exempt: never shown; the queue retries it and the mutation shows its own copy.
      throw new Error(`Favourite changed during the write (${type} ${itemId})`);
    }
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
    const response = await apiClient.get(`${FAVORITES_BASE_URL}/check/${type}/${itemId}`);
    const data = unwrapBackendResponse<CheckFavoriteResponse>(response, 'checkIsFavorite');
    return data.isFavorite;
  },

  async getFavoriteStats(): Promise<FavoriteStats> {
    const response = await apiClient.get(`${FAVORITES_BASE_URL}/stats`);
    return unwrapBackendResponse<FavoriteStats>(response, 'getFavoriteStats');
  },
};
