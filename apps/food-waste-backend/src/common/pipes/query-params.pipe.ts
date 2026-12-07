import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
  type PipeTransform,
} from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { isISO8601 } from 'class-validator';

import { appError, type ErrorCode, type ErrorParams } from '../errors/app-error';
import { fieldErrorsException } from '../errors/validation-errors';

/**
 * Typed readers for one query parameter each: `@PageQuery()`,
 * `@LimitQuery({ default, max })`, `@DaysQuery({ default })`,
 * `@OneOfQuery(name, allowed)`, `@IsoDateQuery(name)`,
 * `@QueryNumber(name, { min, max })` and `@QueryList(name, allowed)`.
 *
 * Each reads the value exactly as Express 5's simple parser left it: a
 * string, a `string[]` when the key repeats, or nothing. A plain `@Query` typed
 * `number` reaches its pipes after the global ValidationPipe has already run
 * `+value` on it, so `''` arrived as 0, `'1e3'` as 1000, `'0x10'` as 16 and
 * `'abc'` as NaN (which became an Invalid Date, a `$limit: NaN`, or a 500).
 * A custom parameter decorator is left alone by that pipe
 * (`validateCustomDecorators` is off), so the rule here sees the raw text.
 *
 * Every refusal is a 400 with a catalogue code, translated by the global
 * filter. Each decorator also documents its parameter in OpenAPI, which
 * Swagger cannot infer from a custom decorator.
 */

/** The raw query value of `name`, untouched by the global pipe. */
const rawQueryValue = createParamDecorator((name: string, context: ExecutionContext): unknown => {
  const request = context.switchToHttp().getRequest<{ query: Record<string, unknown> }>();
  return request.query[name];
});

/**
 * `?key=` and no key at all both mean "not given", for a choice (a sort key)
 * or a date. A number is different: `?page=` is refused, as `ParseIntPipe`
 * refused it, since a client that sends the key meant to send a number.
 */
const isAbsent = (raw: unknown): raw is undefined | '' => raw === undefined || raw === '';

const DIGITS = /^\d+$/;

export interface QueryIntegerRule {
  /** Returned when the parameter is absent. */
  defaultValue: number;
  /** The largest value the route accepts. */
  max: number;
  /** Above `max`: answer `max` (a page size) or refuse (a range). */
  aboveMax: 'clamp' | 'refuse';
  /** The 400's code for anything that is not a whole number from 1 to `max`. */
  code: ErrorCode;
}

/**
 * A whole number from 1 up, written in plain digits. Absent gives the
 * default; above `max` clamps or refuses per the rule; anything else
 * (empty, a repeated key, a sign, a decimal point, an exponent, hex, 0) is a
 * 400.
 */
export class QueryIntegerPipe implements PipeTransform<unknown, number> {
  constructor(private readonly rule: QueryIntegerRule) {}

  transform(raw: unknown): number {
    if (raw === undefined) {
      return this.rule.defaultValue;
    }
    if (typeof raw !== 'string' || !DIGITS.test(raw)) {
      throw new BadRequestException(appError(this.rule.code));
    }
    const value = Number(raw);
    if (value < 1) {
      throw new BadRequestException(appError(this.rule.code));
    }
    if (value > this.rule.max) {
      if (this.rule.aboveMax === 'clamp') {
        return this.rule.max;
      }
      throw new BadRequestException(appError(this.rule.code));
    }
    return value;
  }
}

/** Documents a query parameter on the method a parameter decorator sits on. */
function documentQuery(
  target: object,
  key: string | symbol | undefined,
  options: Parameters<typeof ApiQuery>[0],
): void {
  const descriptor = key === undefined ? undefined : Object.getOwnPropertyDescriptor(target, key);
  if (key !== undefined && descriptor !== undefined) {
    ApiQuery(options)(target, key, descriptor);
  }
}

/**
 * Applies a pipe to the raw value of `name` and documents the parameter.
 * Parameter decorators run before the method's own, so this description is
 * the one Swagger keeps when a route also has an `@ApiQuery` of that name.
 */
function readQuery(
  name: string,
  pipe: PipeTransform,
  doc: Parameters<typeof ApiQuery>[0],
): ParameterDecorator {
  return (target, key, index) => {
    rawQueryValue(name, pipe)(target, key, index);
    documentQuery(target, key, doc);
  };
}

/**
 * The largest page accepted: a page past the data is an empty answer, but a
 * page whose skip is not a safe integer would reach MongoDB as a rounded
 * double.
 */
export const MAX_PAGE = Number.MAX_SAFE_INTEGER;

const PAGE_PIPE = new QueryIntegerPipe({
  defaultValue: 1,
  max: MAX_PAGE,
  aboveMax: 'refuse',
  code: 'INVALID_PAGINATION',
});

/** `@PageQuery() page: number` - from 1, default 1; anything else is 400 INVALID_PAGINATION. */
export const PageQuery = (): ParameterDecorator =>
  readQuery('page', PAGE_PIPE, {
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
    description: 'Page number, from 1.',
  });

export interface LimitQueryOptions {
  /** Page size when the parameter is absent. */
  default: number;
  /** A larger page size is answered with this many, not refused. */
  max: number;
}

/**
 * `@LimitQuery({ default: 20, max: 100 }) limit: number` - a page size from 1;
 * above `max` it is `max`; anything else is 400 INVALID_PAGINATION.
 */
export const LimitQuery = (options: LimitQueryOptions): ParameterDecorator =>
  readQuery(
    'limit',
    new QueryIntegerPipe({
      defaultValue: options.default,
      max: options.max,
      aboveMax: 'clamp',
      code: 'INVALID_PAGINATION',
    }),
    {
      name: 'limit',
      required: false,
      schema: { type: 'integer', minimum: 1, default: options.default },
      description: `Results per page, from 1. Above ${options.max}, ${options.max} are returned.`,
    },
  );

/** The longest look-back or look-ahead a `days` parameter takes (the DAYS_OUT_OF_RANGE copy says 365). */
export const MAX_DAYS = 365;

/**
 * `@DaysQuery({ default: 30 }) days: number` - a whole number of days from 1
 * to 365; anything else, larger included, is 400 DAYS_OUT_OF_RANGE.
 */
export const DaysQuery = (options: { default: number }): ParameterDecorator =>
  readQuery(
    'days',
    new QueryIntegerPipe({
      defaultValue: options.default,
      max: MAX_DAYS,
      aboveMax: 'refuse',
      code: 'DAYS_OUT_OF_RANGE',
    }),
    {
      name: 'days',
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: MAX_DAYS, default: options.default },
      description: `Number of days, from 1 to ${MAX_DAYS}.`,
    },
  );

/** One of a fixed list, or absent. Anything else is 400 VALIDATION_ENUM. */
export class OneOfPipe<T extends string> implements PipeTransform<unknown, T | undefined> {
  constructor(private readonly allowed: readonly T[]) {}

  transform(raw: unknown): T | undefined {
    if (isAbsent(raw)) {
      return undefined;
    }
    if (typeof raw !== 'string' || !(this.allowed as readonly string[]).includes(raw)) {
      throw new BadRequestException(appError('VALIDATION_ENUM'));
    }
    return raw as T;
  }
}

/**
 * `@OneOfQuery('sortBy', SORT_KEYS) sortBy?: SortKey` - an optional value from
 * a fixed list (a sort key, a sort order). Use it for anything that becomes a
 * field name in a query: the type alone checks nothing at run time.
 */
export const OneOfQuery = <T extends string>(
  name: string,
  allowed: readonly T[],
): ParameterDecorator =>
  readQuery(name, new OneOfPipe(allowed), {
    name,
    required: false,
    enum: [...allowed],
  });

/**
 * An ISO 8601 date or date-time, or absent. Anything else is 400 INVALID_DATE.
 *
 * Both checks are needed: `new Date` alone takes `2026-02-30` (as 2 March),
 * and `isISO8601` alone takes week dates (`2026-W01`) and the basic format
 * (`20261207`), which `new Date` cannot read (an Invalid Date, then a 500 at
 * `toISOString` or in MongoDB).
 */
export class IsoDatePipe implements PipeTransform<unknown, Date | undefined> {
  transform(raw: unknown): Date | undefined {
    if (isAbsent(raw)) {
      return undefined;
    }
    const date = typeof raw === 'string' ? new Date(raw) : undefined;
    if (date === undefined || !isISO8601(raw, { strict: true }) || Number.isNaN(date.getTime())) {
      throw new BadRequestException(appError('INVALID_DATE'));
    }
    return date;
  }
}

const ISO_DATE_PIPE = new IsoDatePipe();

/** `@IsoDateQuery('startDate') startDate?: Date` - an optional ISO 8601 date, as a Date. */
export const IsoDateQuery = (name: string): ParameterDecorator =>
  readQuery(name, ISO_DATE_PIPE, {
    name,
    required: false,
    schema: { type: 'string', format: 'date-time' },
    description: 'ISO 8601 date or date-time.',
  });

export interface QueryNumberOptions {
  readonly min: number;
  readonly max: number;
  /** Whole numbers only: a `$limit`, a page size. */
  readonly integer?: boolean;
  /** The value when the parameter is absent. Without one, absent is VALIDATION_REQUIRED. */
  readonly default?: number;
  /** What the number is, for OpenAPI (the bounds and default are added). */
  readonly description?: string;
}

/** The raw text as a number; blank, a repeated key or anything not text is NaN. */
function toNumber(raw: unknown): number {
  if (typeof raw === 'string' && raw.trim() !== '') {
    return Number(raw);
  }
  return Number.NaN;
}

/**
 * A query number bounded at both ends, or 400 in the global validation pipe's
 * shape (`VALIDATION_FAILED` with one coded field error, its bounds as params,
 * which the filter translates), so NaN, Infinity, out-of-range or fractional
 * values never reach a `$geoNear` or a `$limit` (where MongoDB answered 500).
 * A coordinate or a radius takes decimals, so this reads any JavaScript
 * number; a page or a page size uses `QueryIntegerPipe` (plain digits).
 */
export class QueryNumberPipe implements PipeTransform<unknown, number> {
  constructor(
    private readonly field: string,
    private readonly options: QueryNumberOptions,
  ) {}

  transform(raw: unknown): number {
    const refuse = (code: ErrorCode, params?: ErrorParams) =>
      fieldErrorsException([{ field: this.field, code, ...(params ? { params } : {}) }]);

    if (raw === undefined) {
      if (this.options.default === undefined) {
        throw refuse('VALIDATION_REQUIRED');
      }
      return this.options.default;
    }
    const n = toNumber(raw);
    if (!Number.isFinite(n)) {
      throw refuse('VALIDATION_NUMBER');
    }
    if (this.options.integer === true && !Number.isInteger(n)) {
      throw refuse('VALIDATION_INTEGER');
    }
    if (n < this.options.min) {
      throw refuse('VALIDATION_MIN', { min: this.options.min });
    }
    if (n > this.options.max) {
      throw refuse('VALIDATION_MAX', { max: this.options.max });
    }
    return n;
  }
}

/**
 * `@QueryNumber('radius', { min: 100, max: 50_000 }) radius: number` - a
 * number from the query string, within `[min, max]` (and whole when
 * `integer`), or a translated 400. Required unless it has a `default`.
 */
export const QueryNumber = (name: string, options: QueryNumberOptions): ParameterDecorator =>
  readQuery(name, new QueryNumberPipe(name, options), {
    name,
    required: options.default === undefined,
    schema: {
      type: options.integer === true ? 'integer' : 'number',
      minimum: options.min,
      maximum: options.max,
      ...(options.default === undefined ? {} : { default: options.default }),
    },
    ...(options.description === undefined ? {} : { description: options.description }),
  });

/**
 * A list filter from the query string, in one canonical form.
 *
 * Express's `simple` parser gives `?k=a` as the string `'a'` and `?k=a&k=b` as
 * `['a', 'b']`; clients also send `?k=a,b`. A route that declared `string[]`
 * and passed the value on put the bare string into `{ $in: 'a' }`, which
 * MongoDB refuses (500). Here every shape becomes one list:
 *
 * - each value split on commas and trimmed;
 * - only values in `allowed` kept (an unknown value is ignored, not refused,
 *   so a stale client is not broken by a value it no longer needs);
 * - duplicates removed and the result sorted, so equal filters read equal;
 * - nothing left (absent, empty, or only unknown values) is `undefined`:
 *   "no filter", never `[]`.
 *
 * Same rules as `normalizeEstablishmentTypes` (offers), for any allowlist.
 */
export function normalizeQueryList<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
): T[] | undefined {
  const raw: unknown[] = Array.isArray(value) ? value : [value];
  const kept = raw
    .flatMap(item => (typeof item === 'string' ? item.split(',') : []))
    .map(item => item.trim())
    .filter((item): item is T => (allowed as ReadonlySet<string>).has(item));
  if (kept.length === 0) {
    return undefined;
  }
  return [...new Set(kept)].sort();
}

class QueryListPipe<T extends string> implements PipeTransform<unknown, T[] | undefined> {
  private readonly allowed: ReadonlySet<T>;

  constructor(allowed: readonly T[]) {
    this.allowed = new Set(allowed);
  }

  transform(raw: unknown): T[] | undefined {
    return normalizeQueryList(raw, this.allowed);
  }
}

/** How a list filter is documented: what `QueryList` accepts. */
export const QUERY_LIST_SHAPE =
  'One value, a comma-separated list, or the key repeated; unknown values are ignored.';

/**
 * `@QueryList('establishmentTypes', Object.values(EstablishmentType)) types?: EstablishmentType[]`
 * - `normalizeQueryList` over the parameter's raw value.
 */
export const QueryList = <T extends string>(
  name: string,
  allowed: readonly T[],
): ParameterDecorator =>
  readQuery(name, new QueryListPipe(allowed), {
    name,
    required: false,
    isArray: true,
    enum: [...allowed],
    description: QUERY_LIST_SHAPE,
  });
