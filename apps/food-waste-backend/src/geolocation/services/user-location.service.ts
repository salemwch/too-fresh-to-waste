import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { User, UserDocument } from '../../users/schemas/user.schema';
import { SaveLocationDto, UpdateLocationPreferencesDto } from '../dto/geolocation.dto';
import {
  GeoCoordinate,
  UserLocationPreferences,
  SavedLocation,
  LocationHistoryEntry,
  LocationCategory,
} from '../interfaces/geolocation.interface';
import { DistanceCalculator } from '../utils/distance.util';

import { GeolocationService } from './geolocation.service';

import { appError } from '../../common/errors';
@Injectable()
export class UserLocationService {
  private readonly logger = new Logger(UserLocationService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly _geolocationService: GeolocationService,
  ) {
    void this._geolocationService;
  }

  /**
   * Get user's location preferences
   */
  async getUserLocationPreferences(userId: string): Promise<UserLocationPreferences> {
    try {
      const user = await this.userModel.findById(userId).exec();
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      return (
        (user.locationPreferences as UserLocationPreferences | undefined) ??
        this.getDefaultLocationPreferences()
      );
    } catch (error) {
      this.logger.error('Failed to get user location preferences:', error);
      throw error;
    }
  }

  /**
   * Update user's location preferences
   */
  async updateLocationPreferences(
    userId: string,
    dto: UpdateLocationPreferencesDto,
  ): Promise<UserLocationPreferences> {
    try {
      const user = await this.userModel.findById(userId).exec();
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      // Validate default location coordinates if provided
      if (dto.defaultLocation && !DistanceCalculator.isValidCoordinate(dto.defaultLocation)) {
        throw new BadRequestException(appError('INVALID_COORDINATES'));
      }

      const updatedPreferences: Partial<UserLocationPreferences> = {
        ...(user.locationPreferences as UserLocationPreferences),
        ...dto,
        defaultLocation: dto.defaultLocation ?? user.locationPreferences?.defaultLocation,
      };

      await this.userModel
        .findByIdAndUpdate(userId, { locationPreferences: updatedPreferences }, { new: true })
        .exec();

      this.logger.log(`Updated location preferences for user ${userId}`);
      return updatedPreferences as UserLocationPreferences;
    } catch (error) {
      this.logger.error('Failed to update location preferences:', error);
      throw error;
    }
  }

  /**
   * Save a new location for user
   */
  async saveUserLocation(userId: string, dto: SaveLocationDto): Promise<SavedLocation> {
    try {
      const user = await this.userModel.findById(userId).exec();
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      if (!DistanceCalculator.isValidCoordinate(dto.coordinates)) {
        throw new BadRequestException(appError('INVALID_COORDINATES'));
      }

      // Create new saved location
      const savedLocation: SavedLocation = {
        id: new Types.ObjectId().toString(),
        name: dto.name,
        coordinates: dto.coordinates,
        address: {
          street: dto.street,
          city: dto.city ?? 'Unknown',
          postalCode: dto.postalCode ?? '',
          country: dto.country ?? 'Unknown',
          formattedAddress: this.formatAddress({
            street: dto.street,
            city: dto.city,
            postalCode: dto.postalCode,
            country: dto.country,
          }),
        },
        category: dto.category,
        createdAt: new Date(),
      };

      // Initialize preferences if not exist
      user.locationPreferences ??= this.getDefaultLocationPreferences();

      // Add to saved locations
      user.locationPreferences.savedLocations.push(savedLocation);

      // Limit saved locations to prevent unbounded growth
      const maxSavedLocations = 20;
      if (user.locationPreferences.savedLocations.length > maxSavedLocations) {
        user.locationPreferences.savedLocations =
          user.locationPreferences.savedLocations.slice(-maxSavedLocations);
      }

      await user.save();

      this.logger.log(`Saved location "${dto.name}" for user ${userId}`);
      return savedLocation;
    } catch (error) {
      this.logger.error('Failed to save user location:', error);
      throw error;
    }
  }

  /**
   * Update saved location
   */
  async updateSavedLocation(
    userId: string,
    locationId: string,
    updates: Partial<SaveLocationDto>,
  ): Promise<SavedLocation> {
    try {
      const user = await this.userModel.findById(userId).exec();
      if (!user?.locationPreferences) {
        throw new NotFoundException(appError('LOCATION_PREFERENCES_NOT_FOUND'));
      }

      const locationIndex = user.locationPreferences.savedLocations.findIndex(
        loc => loc.id === locationId,
      );

      if (locationIndex === -1) {
        throw new NotFoundException(appError('SAVED_LOCATION_NOT_FOUND'));
      }

      // Validate coordinates if being updated
      if (updates.coordinates && !DistanceCalculator.isValidCoordinate(updates.coordinates)) {
        throw new BadRequestException(appError('INVALID_COORDINATES'));
      }

      const currentLocation = user.locationPreferences.savedLocations[locationIndex];
      if (!currentLocation) {
        throw new NotFoundException(appError('SAVED_LOCATION_NOT_FOUND'));
      }

      // Update the location
      const updatedLocation: SavedLocation = {
        ...currentLocation,
        id: currentLocation.id ?? locationId,
        name: updates.name ?? currentLocation.name,
        coordinates: updates.coordinates ?? currentLocation.coordinates,
        category: updates.category ?? (currentLocation.category as LocationCategory),
        address: {
          ...currentLocation.address,
          street: updates.street ?? currentLocation.address.street,
          city: updates.city ?? currentLocation.address.city,
          postalCode: updates.postalCode ?? currentLocation.address.postalCode,
          country: updates.country ?? currentLocation.address.country,
          formattedAddress: this.formatAddress({
            street: updates.street ?? currentLocation.address.street,
            city: updates.city ?? currentLocation.address.city,
            postalCode: updates.postalCode ?? currentLocation.address.postalCode,
            country: updates.country ?? currentLocation.address.country,
          }),
        },
        createdAt: currentLocation.createdAt ?? new Date(),
      };

      user.locationPreferences.savedLocations[locationIndex] = updatedLocation;
      await user.save();

      this.logger.log(`Updated saved location ${locationId} for user ${userId}`);
      return updatedLocation;
    } catch (error) {
      this.logger.error('Failed to update saved location:', error);
      throw error;
    }
  }

  /**
   * Delete saved location
   */
  async deleteSavedLocation(userId: string, locationId: string): Promise<void> {
    try {
      const user = await this.userModel.findById(userId).exec();
      if (!user?.locationPreferences) {
        throw new NotFoundException(appError('LOCATION_PREFERENCES_NOT_FOUND'));
      }

      const initialLength = user.locationPreferences.savedLocations.length;
      user.locationPreferences.savedLocations = user.locationPreferences.savedLocations.filter(
        loc => loc.id !== locationId,
      );

      if (user.locationPreferences.savedLocations.length === initialLength) {
        throw new NotFoundException(appError('SAVED_LOCATION_NOT_FOUND'));
      }

      await user.save();
      this.logger.log(`Deleted saved location ${locationId} for user ${userId}`);
    } catch (error) {
      this.logger.error('Failed to delete saved location:', error);
      throw error;
    }
  }

  /**
   * Get user's saved locations
   */
  async getSavedLocations(userId: string): Promise<SavedLocation[]> {
    try {
      const preferences = await this.getUserLocationPreferences(userId);
      return preferences.savedLocations ?? [];
    } catch (error) {
      this.logger.error('Failed to get saved locations:', error);
      throw error;
    }
  }

  /**
   * Get saved locations by category
   */
  async getSavedLocationsByCategory(
    userId: string,
    category: LocationCategory,
  ): Promise<SavedLocation[]> {
    try {
      const savedLocations = await this.getSavedLocations(userId);
      return savedLocations.filter(loc => loc.category === category);
    } catch (error) {
      this.logger.error('Failed to get saved locations by category:', error);
      throw error;
    }
  }

  /**
   * Get user's location history
   */
  async getLocationHistory(userId: string, limit: number = 50): Promise<LocationHistoryEntry[]> {
    try {
      const preferences = await this.getUserLocationPreferences(userId);
      const history = preferences.locationHistory ?? [];

      return history.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime()).slice(0, limit);
    } catch (error) {
      this.logger.error('Failed to get location history:', error);
      throw error;
    }
  }

  /**
   * Clear user's location history
   */
  async clearLocationHistory(userId: string): Promise<void> {
    try {
      await this.userModel
        .findByIdAndUpdate(userId, { 'locationPreferences.locationHistory': [] })
        .exec();

      this.logger.log(`Cleared location history for user ${userId}`);
    } catch (error) {
      this.logger.error('Failed to clear location history:', error);
      throw error;
    }
  }

  /**
   * The account's stored place. No history of places is written any more
   * (owner, 2026-12-07), so a trail stored before is never taken as current.
   */
  async getUserCurrentLocation(userId: string): Promise<GeoCoordinate | null> {
    try {
      const preferences = await this.getUserLocationPreferences(userId);

      const place = preferences.defaultLocation;
      // An account with no place hydrates the nested path as `{}`.
      return place !== undefined && DistanceCalculator.isValidCoordinate(place) ? place : null;
    } catch (error) {
      this.logger.error('Failed to get user current location:', error);
      return null;
    }
  }

  /**
   * Get default location preferences
   */
  private getDefaultLocationPreferences(): UserLocationPreferences {
    return {
      searchRadius: 5000, // 5km default
      savedLocations: [] as SavedLocation[],
      locationHistory: [] as LocationHistoryEntry[],
      autoDetectLocation: true,
      shareLocation: true,
    };
  }

  /**
   * Format address string
   */
  private formatAddress(address: {
    street?: string | undefined;
    city?: string | undefined;
    postalCode?: string | undefined;
    country?: string | undefined;
    formattedAddress?: string | undefined;
  }): string {
    const parts = [address.street, address.city, address.postalCode, address.country].filter(
      Boolean,
    );

    return parts.join(', ');
  }

  /**
   * Find nearby saved locations
   */
  async findNearbySavedLocations(
    userId: string,
    center: GeoCoordinate,
    radiusInMeters: number = 1000,
  ): Promise<Array<SavedLocation & { distance: number }>> {
    try {
      if (!DistanceCalculator.isValidCoordinate(center)) {
        throw new BadRequestException(appError('INVALID_COORDINATES'));
      }

      const savedLocations = await this.getSavedLocations(userId);

      const nearby = savedLocations
        .map(location => ({
          ...location,
          distance: DistanceCalculator.calculateDistance(center, location.coordinates).value * 1000, // Convert to meters
        }))
        .filter(location => location.distance <= radiusInMeters)
        .sort((a, b) => a.distance - b.distance);

      this.logger.log(`Found ${nearby.length} nearby saved locations for user ${userId}`);
      return nearby;
    } catch (error) {
      this.logger.error('Failed to find nearby saved locations:', error);
      throw error;
    }
  }
}
