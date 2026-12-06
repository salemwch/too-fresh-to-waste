import { isPublicSlug } from '@foodwaste/shared';

import type {
  MyEstablishmentAddressDto,
  MyEstablishmentBusinessHoursDto,
  MyEstablishmentDayHoursDto,
  MyEstablishmentDocumentDto,
  MyEstablishmentDto,
  MyEstablishmentLegalDocumentsDto,
} from '../DTO/my-establishment-response.dto';
import { WEEKDAYS } from '../../availability/utils/bag-listing-setup.util';
import type { PublishGateInput } from '../../offers/utils/publish-gate.util';
import {
  publicPageState,
  type PublicPageInput,
} from '../../public/public-merchant-visibility.util';
import { DOCUMENT_METADATA_FIELDS } from './establishment-document-path.util';
import { shopOrdersState } from './shop-orders-state.util';

/**
 * The stored fields `toMyEstablishment` reads, as a projection: what an
 * owner's list loads of each shop (`EstablishmentsService.findOwnShops`), so
 * the list reads no more than its answer needs. The fields it sends, plus the
 * stops and the pause `ordersState` is computed from (`PublishGateInput`) and
 * the address of the public page. Not `isDeleted`: a deleted shop is never
 * read (the schema's find middleware). Not `isActive`: it only tells a
 * trading page from a lapsed one, and both show.
 */
export const MY_ESTABLISHMENT_FIELDS = [
  'name',
  'status',
  'description',
  'type',
  'address',
  'phoneNumber',
  'email',
  'website',
  'images',
  'cuisineTypes',
  'businessHours',
  'acceptsReservations',
  'isVerified',
  'averageRating',
  'totalReviews',
  'completedOrders',
  'rejectionReason',
  'legalDocuments',
  'subscriptionStatus',
  'trialEndsAt',
  'subscriptionTier',
  'subscriptionExpiresAt',
  'tradingStop',
  'ownerHold',
  'ordersPause',
  'publishingStop',
  'publicSlug',
].join(' ');

/** The stored fields `toMyEstablishment` reads, from a document or a lean row. */
type StoredShop = Record<string, unknown>;

/** The stored establishment as plain values: a document's own object, or the row as read. */
function plainOf(establishment: object): StoredShop {
  const toObject = (establishment as { toObject?: () => unknown }).toObject;
  return (
    typeof toObject === 'function' ? toObject.call(establishment) : establishment
  ) as StoredShop;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const isoDate = (value: unknown): string | undefined => {
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
};

const record = (value: unknown): StoredShop | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as StoredShop) : undefined;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const count = (value: unknown): number => (typeof value === 'number' ? value : 0);

/** `entries` as an object, each key whose value is undefined left out. */
function defined<T extends object>(entries: Array<[string, unknown]>): T {
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined)) as T;
}

function addressOf(stored: unknown): MyEstablishmentAddressDto | undefined {
  const address = record(stored);
  return address
    ? defined([
        ['street', text(address['street'])],
        ['city', text(address['city'])],
        ['postalCode', text(address['postalCode'])],
      ])
    : undefined;
}

function businessHoursOf(stored: unknown): MyEstablishmentBusinessHoursDto | undefined {
  const hours = record(stored);
  if (!hours) {
    return undefined;
  }
  return defined(
    WEEKDAYS.map(day => {
      const hoursOfDay = record(hours[day]);
      const dto: MyEstablishmentDayHoursDto | undefined = hoursOfDay && {
        ...defined<Omit<MyEstablishmentDayHoursDto, 'closed'>>([
          ['open', text(hoursOfDay['open'])],
          ['close', text(hoursOfDay['close'])],
        ]),
        closed: hoursOfDay['closed'] === true,
      };
      return [day, dto];
    }),
  );
}

function legalDocumentsOf(stored: unknown): MyEstablishmentLegalDocumentsDto | undefined {
  const documents = record(stored);
  if (!documents) {
    return undefined;
  }
  return defined(
    Object.entries(DOCUMENT_METADATA_FIELDS).flatMap(([pathField, metadataField]) => {
      const metadata = record(documents[metadataField]);
      const shown: MyEstablishmentDocumentDto | undefined = metadata
        ? defined([
            ['uploadedAt', isoDate(metadata['uploadedAt'])],
            [
              'verified',
              typeof metadata['verified'] === 'boolean' ? metadata['verified'] : undefined,
            ],
          ])
        : undefined;
      return [
        [pathField, text(documents[pathField])],
        [metadataField, shown],
      ];
    }),
  );
}

/**
 * The public page's address, while the page shows (`publicPageState`, the
 * rule GET /public/merchants/{slug} answers by) and the address is one that
 * route accepts (`isPublicSlug`); otherwise nothing.
 */
function publicSlugOf(stored: StoredShop, now: Date): string | undefined {
  const slug = stored['publicSlug'];
  if (typeof slug !== 'string' || !isPublicSlug(slug)) {
    return undefined;
  }
  // A stored establishment: the schema gives it every field the rule reads.
  return publicPageState(stored as unknown as PublicPageInput, now) === 'hidden' ? undefined : slug;
}

/** The shop's orders state as sent: `pausedAt` as an ISO string. */
function ordersStateOf(stored: StoredShop, now: Date): MyEstablishmentDto['ordersState'] {
  // A stored establishment: the schema gives it every field the gate reads.
  const state = shopOrdersState(stored as unknown as PublishGateInput, now);
  return { ...state, pausedAt: state.pausedAt ? state.pausedAt.toISOString() : null };
}

/**
 * One of the caller's shops as `GET /establishments/my-establishment` sends
 * it (`MyEstablishmentDto`): the fields its dashboard reads, each built from
 * the stored value, plus `ordersState` at `now`, computed on each answer (a
 * trial ends and a day turns without any write). Never the stored document:
 * its other fields (the owner's account, internal stops and pauses, the
 * place id, the audit trail of a document) stay on the server. A field the
 * shop never set is left out; a counter or a flag reads the schema's default,
 * as a document read through Mongoose would (the owner's list is an
 * aggregate, which applies none).
 */
export function toMyEstablishment(establishment: object, now: Date): MyEstablishmentDto {
  const stored = plainOf(establishment);
  const subscriptionStatus = stored['subscriptionStatus'];
  const tier = stored['subscriptionTier'];
  return {
    ...defined<Partial<MyEstablishmentDto>>([
      ['description', text(stored['description'])],
      ['type', text(stored['type'])],
      ['address', addressOf(stored['address'])],
      ['phoneNumber', text(stored['phoneNumber'])],
      ['email', text(stored['email'])],
      ['website', text(stored['website'])],
      ['businessHours', businessHoursOf(stored['businessHours'])],
      ['rejectionReason', text(stored['rejectionReason'])],
      ['legalDocuments', legalDocumentsOf(stored['legalDocuments'])],
      ['trialEndsAt', isoDate(stored['trialEndsAt'])],
      ['subscriptionTier', tier === 'standard' || tier === 'pro' ? tier : undefined],
      ['subscriptionExpiresAt', isoDate(stored['subscriptionExpiresAt'])],
      ['publicSlug', publicSlugOf(stored, now)],
    ]),
    _id: String(stored['_id']),
    name: text(stored['name']) ?? '',
    status: stored['status'] as MyEstablishmentDto['status'],
    ordersState: ordersStateOf(stored, now),
    images: strings(stored['images']),
    cuisineTypes: strings(stored['cuisineTypes']),
    acceptsReservations: stored['acceptsReservations'] === true,
    isVerified: stored['isVerified'] === true,
    averageRating: count(stored['averageRating']),
    totalReviews: count(stored['totalReviews']),
    completedOrders: count(stored['completedOrders']),
    subscriptionStatus:
      subscriptionStatus === 'paid' || subscriptionStatus === 'suspended'
        ? subscriptionStatus
        : 'trial',
  };
}
