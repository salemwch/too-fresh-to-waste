import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  UseGuards,
  Logger,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { EstablishmentType, OFFER_CATEGORY_IDS, type OfferCategoryId } from '@foodwaste/shared';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { ProximitySearchDto, ComprehensiveSearchDto } from '../dto/geolocation.dto';
import {
  ProximitySearchResult,
  EstablishmentGeoData,
  OfferGeoData,
  MapEstablishmentGeoData,
  GeoCoordinate,
} from '../interfaces/geolocation.interface';
import {
  ProximitySearchService,
  ProximitySearchOptions,
} from '../services/proximity-search.service';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';
import { QueryList, QueryNumber } from '../../common/pipes/query-params.pipe';
import { SEARCH_RADIUS_METERS, SEARCH_RESULT_LIMIT } from '../constants/search-bounds.constant';

const ESTABLISHMENT_TYPES = Object.values(EstablishmentType);

/** `nearby-establishments`'s radius when none is sent, in metres. */
const NEARBY_DEFAULT_RADIUS_METERS = 2000;

/** `quick-search`'s page size when none is sent. */
const QUICK_SEARCH_DEFAULT_LIMIT = 20;

/*
 * No route takes `onlyActive`: a search lists ACTIVE shops only, whoever asks.
 * The parameter used to widen it to every shop not REJECTED (PENDING,
 * SUSPENDED, INACTIVE), on public routes. An `onlyActive` still sent in a
 * query string is ignored like any undeclared key.
 */

@ApiTags('Proximity Search')
@Controller('proximity-search')
export class ProximitySearchController {
  private readonly logger = new Logger(ProximitySearchController.name);

  constructor(private readonly proximitySearchService: ProximitySearchService) {}

  @Public()
  @Post('establishments')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Search establishments within proximity',
    description:
      'Find establishments (restaurants, stores) within a specified radius of given coordinates',
  })
  @ApiResponse({
    status: 200,
    description: 'Establishments found successfully',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: {
            type: 'object',
            properties: {
              _id: { type: 'string' },
              name: { type: 'string' },
              type: { type: 'string' },
              address: {
                type: 'object',
                properties: {
                  street: { type: 'string' },
                  city: { type: 'string' },
                  postalCode: { type: 'string' },
                  country: { type: 'string' },
                  formattedAddress: { type: 'string' },
                },
              },
              coordinates: {
                type: 'object',
                properties: {
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                },
              },
              averageRating: { type: 'number' },
              totalOffers: { type: 'number' },
              isActive: { type: 'boolean' },
              isVerified: { type: 'boolean' },
            },
          },
          distance: {
            type: 'object',
            properties: {
              value: { type: 'number' },
              unit: { type: 'string' },
              formatted: { type: 'string' },
            },
          },
          geoData: {
            type: 'object',
            properties: {
              coordinates: {
                type: 'object',
                properties: {
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                },
              },
              address: {
                type: 'object',
                properties: {
                  street: { type: 'string' },
                  city: { type: 'string' },
                  postalCode: { type: 'string' },
                  country: { type: 'string' },
                  formattedAddress: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid search parameters' })
  async searchEstablishments(
    @Body() searchDto: ProximitySearchDto,
    @QueryList('establishmentTypes', ESTABLISHMENT_TYPES) establishmentTypes?: EstablishmentType[],
    @Query('minRating') minRating?: number,
  ): Promise<ProximitySearchResult<EstablishmentGeoData>[]> {
    this.logger.log(`Searching establishments within ${searchDto.radius}m radius`);

    const options: ProximitySearchOptions = {
      establishmentTypes,
      minRating: minRating ? +minRating : undefined,
    };

    const result = await this.proximitySearchService.searchEstablishments(searchDto, options);
    return result;
  }

  @Public()
  @Post('map-establishments')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Search establishments with active offers for map view',
    description:
      'Returns establishments within radius, each enriched with their active offers. Public endpoint for map markers.',
  })
  @ApiResponse({
    status: 200,
    description: 'Map establishments found successfully',
  })
  @ApiResponse({ status: 400, description: 'Invalid search parameters' })
  async searchMapEstablishments(
    @Body() searchDto: ProximitySearchDto,
    @QueryList('establishmentTypes', ESTABLISHMENT_TYPES) establishmentTypes?: EstablishmentType[],
    @Query('minRating') minRating?: number,
  ): Promise<ProximitySearchResult<MapEstablishmentGeoData>[]> {
    this.logger.log(`Searching map establishments within ${searchDto.radius}m radius`);

    const options: ProximitySearchOptions = {
      establishmentTypes,
      minRating: minRating ? +minRating : undefined,
    };

    const result = await this.proximitySearchService.searchMapEstablishments(searchDto, options);
    return result;
  }

  @Post('offers')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Search offers within proximity',
    description: 'Find available food offers within a specified radius of given coordinates',
  })
  @ApiResponse({
    status: 200,
    description: 'Offers found successfully',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: {
            type: 'object',
            properties: {
              _id: { type: 'string' },
              title: { type: 'string' },
              establishmentId: { type: 'string' },
              establishmentName: { type: 'string' },
              establishmentImage: {
                type: 'string',
                description:
                  "The shop's own first photo, left out when it has none (never the owner's picture)",
              },
              establishmentType: {
                type: 'string',
                enum: Object.values(EstablishmentType),
                description: "The shop's type: the automatic cover's icon and label",
              },
              coordinates: {
                type: 'object',
                properties: {
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                },
              },
              address: {
                type: 'object',
                properties: {
                  street: { type: 'string' },
                  city: { type: 'string' },
                  postalCode: { type: 'string' },
                  country: { type: 'string' },
                  formattedAddress: { type: 'string' },
                },
              },
              pricing: {
                type: 'object',
                properties: {
                  originalPrice: { type: 'number' },
                  discountedPrice: { type: 'number' },
                  discountPercentage: { type: 'number' },
                  currency: { type: 'string' },
                },
              },
              availableUntil: { type: 'string', format: 'date-time' },
              availableQuantity: { type: 'number' },
              categories: { type: 'array', items: { type: 'string' } },
              images: { type: 'array', items: { type: 'string' } },
            },
          },
          distance: {
            type: 'object',
            properties: {
              value: { type: 'number' },
              unit: { type: 'string' },
              formatted: { type: 'string' },
            },
          },
          geoData: {
            type: 'object',
            properties: {
              coordinates: {
                type: 'object',
                properties: {
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                },
              },
              address: {
                type: 'object',
                properties: {
                  street: { type: 'string' },
                  city: { type: 'string' },
                  postalCode: { type: 'string' },
                  country: { type: 'string' },
                  formattedAddress: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid search parameters' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async searchOffers(
    @Body() searchDto: ProximitySearchDto,
    @QueryList('offerCategories', OFFER_CATEGORY_IDS) offerCategories?: OfferCategoryId[],
    @Query('maxPrice') maxPrice?: number,
  ): Promise<ProximitySearchResult<OfferGeoData>[]> {
    this.logger.log(`Searching offers within ${searchDto.radius}m radius`);

    const options: ProximitySearchOptions = {
      offerCategories,
      maxPrice: maxPrice ? +maxPrice : undefined,
    };

    const result = await this.proximitySearchService.searchOffers(searchDto, options);
    return result;
  }

  @Post('all')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Search both establishments and offers within proximity',
    description:
      'Find both establishments and offers within a specified radius for comprehensive results',
  })
  @ApiResponse({
    status: 200,
    description: 'Combined search results',
    schema: {
      type: 'object',
      properties: {
        establishments: {
          type: 'array',
          items: {
            type: 'object',
            description: 'Establishment search result',
          },
        },
        offers: {
          type: 'array',
          items: {
            type: 'object',
            description: 'Offer search result',
          },
        },
        totalResults: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid search parameters' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async searchAll(@Body() searchRequest: ComprehensiveSearchDto): Promise<{
    establishments: ProximitySearchResult<EstablishmentGeoData>[];
    offers: ProximitySearchResult<OfferGeoData>[];
    totalResults: number;
  }> {
    this.logger.log(`Comprehensive search within ${searchRequest.searchParams.radius}m radius`);

    const options: ProximitySearchOptions = {
      includeEstablishments: searchRequest.options.includeEstablishments,
      includeOffers: searchRequest.options.includeOffers,
      establishmentTypes: searchRequest.options.establishmentTypes?.length
        ? searchRequest.options.establishmentTypes
        : undefined,
      offerCategories: searchRequest.options.offerCategories?.length
        ? searchRequest.options.offerCategories
        : undefined,
      minRating: searchRequest.options.minRating,
      maxPrice: searchRequest.options.maxPrice,
    };

    const result = await this.proximitySearchService.searchAll(searchRequest.searchParams, options);
    return result;
  }

  @Get('nearby-establishments/:offerId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get nearby establishments for a specific offer',
    description: 'Find establishments near a specific offer location for recommendations',
  })
  @ApiResponse({
    status: 200,
    description: 'Nearby establishments found',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        description: 'Establishment search result',
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid offer ID' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  async getNearbyEstablishments(
    @ObjectIdParam('offerId') offerId: string,
    @QueryNumber('radius', {
      ...SEARCH_RADIUS_METERS,
      default: NEARBY_DEFAULT_RADIUS_METERS,
      description: 'Search radius in meters',
    })
    radius: number,
  ): Promise<ProximitySearchResult<EstablishmentGeoData>[]> {
    this.logger.log(`Finding establishments near offer ${offerId}`);

    const result = await this.proximitySearchService.getNearbyEstablishments(offerId, radius);
    return result;
  }

  @Post('delivery-radius')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get establishments within delivery radius',
    description: 'Find establishments that can deliver to or be picked up from user location',
  })
  @ApiResponse({
    status: 200,
    description: 'Establishments within delivery radius',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        description: 'Establishment search result with delivery information',
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid user location' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getEstablishmentsInDeliveryRadius(
    @Body() body: { userLocation: { latitude: number; longitude: number }; maxRadius?: number },
  ): Promise<ProximitySearchResult<EstablishmentGeoData>[]> {
    this.logger.log(`Finding establishments in delivery radius`);

    const userLocation: GeoCoordinate = {
      latitude: body.userLocation.latitude,
      longitude: body.userLocation.longitude,
    };

    const result = await this.proximitySearchService.getEstablishmentsInDeliveryRadius(
      userLocation,
      body.maxRadius ?? 10000,
    );
    return result;
  }

  @Get('quick-search')
  @ApiOperation({
    summary: 'Quick proximity search with query parameters',
    description: 'Quick search for establishments using query parameters instead of request body',
  })
  @ApiResponse({
    status: 200,
    description: 'Quick search results',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        description: 'Establishment search result',
      },
    },
  })
  async quickSearch(
    @QueryNumber('latitude', { ...LATITUDE, description: 'Search center latitude' })
    latitude: number,
    @QueryNumber('longitude', { ...LONGITUDE, description: 'Search center longitude' })
    longitude: number,
    @QueryNumber('radius', { ...SEARCH_RADIUS_METERS, description: 'Search radius in meters' })
    radius: number,
    @QueryNumber('limit', {
      ...SEARCH_RESULT_LIMIT,
      integer: true,
      default: QUICK_SEARCH_DEFAULT_LIMIT,
      description: 'Max results',
    })
    limit: number,
    @QueryList('categories', ESTABLISHMENT_TYPES) categories?: EstablishmentType[],
  ): Promise<ProximitySearchResult<EstablishmentGeoData>[]> {
    this.logger.log(`Quick search at ${latitude},${longitude} within ${radius}m`);

    const searchDto: ProximitySearchDto = {
      center: { latitude, longitude },
      radius,
      limit,
      categories,
    };

    const result = await this.proximitySearchService.searchEstablishments(searchDto);
    return result;
  }
}
