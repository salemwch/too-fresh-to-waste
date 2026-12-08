/**
 * Every list query's `sortBy` is one of a fixed list of keys.
 *
 * Each of these DTOs put `sortBy` into a sort as a field name: `$sort` for the
 * aggregations, `.sort()` for the finds (which reads a string as several
 * space-separated fields). With `@IsString()` alone, any text reached it: a
 * key starting with `$` made MongoDB fail (500), and any other name sorted by
 * a field the route never meant to expose, ordering admin lists by
 * `passwordHash` or `mfaSecret`.
 *
 * Runs the app's own global pipe (`createAppValidationPipe`) on each DTO as a
 * query, so the decorators are checked as the routes run them. The scan at the
 * end is the registration check: a new `sortBy` without an allowlist fails it.
 */

import * as fs from 'fs';
import * as path from 'path';

import { type ArgumentMetadata, BadRequestException } from '@nestjs/common';

import { AdminOrderQueryDto } from '../../../admin/dto/admin-order-query.dto';
import { EstablishmentSearchDto } from '../../../admin/dto/establishment-management.dto';
import { UserSearchDto } from '../../../admin/dto/user-management.dto';
import { FavoritesFilterDto } from '../../../favorites/dto/favorite.dto';
import { InventoryFiltersDto } from '../../../inventory/dto/inventory.dto';
import { ModerationLogQueryDto } from '../../../moderation/dtos/moderation-log-query.dto';
import {
  ModerationActionQueryDto,
  ReportQueryDto,
} from '../../../moderation/dtos/report-query.dto';
import { OptOutQueryDto } from '../../../notifications/dto/opt-out.dto';
import { OrderQueryDto } from '../../../orders/DTO/create-order.dto';
import { createAppValidationPipe } from '../../errors/validation-pipe';

const SRC = path.resolve(__dirname, '../../..');

type Dto = new () => object;

/** Each list DTO, and one key it must accept (the one its clients send). */
const LISTS: ReadonlyArray<[string, Dto, string]> = [
  ['admin users', UserSearchDto, 'lastLoginAt'],
  ['admin shops', EstablishmentSearchDto, 'name'],
  ['admin orders', AdminOrderQueryDto, 'pricing.total'],
  ['orders', OrderQueryDto, 'pricing.total'],
  ['favourites', FavoritesFilterDto, '-addedAt'],
  ['inventory', InventoryFiltersDto, 'currentStock'],
  ['reports', ReportQueryDto, 'priority'],
  ['moderation actions', ModerationActionQueryDto, 'severity'],
  ['moderation logs', ModerationLogQueryDto, 'level'],
  ['SMS opt-outs', OptOutQueryDto, 'optedOutAt'],
];

/** Keys that must never reach a sort: operators, other fields, several fields. */
const REFUSED = [
  '$where',
  '$natural',
  'passwordHash',
  'mfaSecret',
  'createdAt passwordHash',
  'createdAt,status',
  'pricing',
  '',
];

const pipe = createAppValidationPipe();

const validate = async (metatype: Dto, query: Record<string, unknown>): Promise<unknown> => {
  const metadata: ArgumentMetadata = { type: 'query', metatype, data: '' };
  const result: unknown = await pipe.transform(query, metadata);
  return result;
};

describe('list sortBy allowlists (the global validation pipe)', () => {
  describe.each(LISTS)('%s', (_name, metatype, accepted) => {
    it(`accepts ${accepted}`, async () => {
      await expect(validate(metatype, { sortBy: accepted })).resolves.toMatchObject({
        sortBy: accepted,
      });
    });

    it('accepts no sortBy at all', async () => {
      await expect(validate(metatype, {})).resolves.toBeDefined();
    });

    it.each(REFUSED)('refuses %j with a 400', async refused => {
      await expect(validate(metatype, { sortBy: refused })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses a repeated key (an array)', async () => {
      await expect(validate(metatype, { sortBy: [accepted, accepted] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});

/**
 * DTOs whose `sortBy` reaches no sort, with why. Shrink it; never grow it.
 * Keys are `<file relative to src>`.
 */
const NEVER_SORTED: Readonly<Record<string, string>> = {
  'analytics/dto/analytics.dto.ts':
    'AggregationOptionsDto.sortBy is copied into AggregationOptions, which nothing reads.',
  'payments/dto/payment-query.dto.ts':
    'PaymentsService always sorts by createdAt, the order its cursor pages in.',
};

/** A `sortBy` property declaration in a class. */
const SORT_PROPERTY = /^[ 	]*sortBy[!?]?:/gm;
const ALLOWLIST_DECORATOR = /@(IsIn|IsEnum)\(/;

/**
 * The decorators of the property at `index`: the text since the previous
 * member ended (its `;`) or the class began. Not a `{`: a decorator's options
 * object has one.
 */
const decoratorsBefore = (source: string, index: number): string => {
  const before = source.slice(0, index);
  return before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('class ')) + 1);
};

const filesEndingWith = (dir: string, suffix: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : filesEndingWith(full, suffix);
    }
    return entry.name.endsWith(suffix) ? [full] : [];
  });

describe('list sortBy registration (source scan)', () => {
  const files = filesEndingWith(SRC, '.dto.ts');
  const sites = files.flatMap(file => {
    const source = fs.readFileSync(file, 'utf8');
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    return [...source.matchAll(SORT_PROPERTY)].map(match => ({
      relative,
      allowlisted: ALLOWLIST_DECORATOR.test(decoratorsBefore(source, match.index)),
    }));
  });

  it('finds the sortBy properties (the scan reads the DTOs)', () => {
    expect(sites.length).toBeGreaterThanOrEqual(LISTS.length);
  });

  it('checks every sortBy against a list, outside the never-sorted ones', () => {
    const open = sites
      .filter(site => !site.allowlisted && !(site.relative in NEVER_SORTED))
      .map(site => site.relative);
    expect(open).toEqual([]);
  });

  it('keeps no stale never-sorted entry', () => {
    const unchecked = new Set(sites.filter(site => !site.allowlisted).map(site => site.relative));
    expect(Object.keys(NEVER_SORTED).filter(file => !unchecked.has(file))).toEqual([]);
  });

  it('reads no sortBy with a plain @Query in a controller', () => {
    const plain = filesEndingWith(SRC, '.controller.ts').filter(file =>
      /@Query\(\s*['"]sortBy['"]/.test(fs.readFileSync(file, 'utf8')),
    );
    expect(plain).toEqual([]);
  });
});
