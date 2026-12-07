/**
 * Cache **correctness** for the filtered urgent feed — not key uniqueness.
 *
 * `urgent-establishment-filter.spec.ts` asserts that keys differ and match as
 * intended. Distinct keys are necessary but not sufficient: what actually
 * matters to a user is the invariant below, and it is possible to satisfy every
 * key assertion and still violate it — for instance by normalising for the key
 * but not for the query, which would cache a correctly-labelled entry holding
 * the wrong rows.
 *
 *   **Request A must never receive data generated for request B when their
 *   effective filters differ.**
 *
 * So these tests seed the cache through one request and then assert what a
 * *different* request gets back, rather than inspecting keys.
 */

import { OffersService } from '../offers.service';

import type { OfferCardDto } from '../DTO/offer-list.dto';

interface CachedPage {
  data: OfferCardDto[];
  total: number;
  coordinates: Record<string, [number, number]>;
}

/**
 * Cache-aside in a namespace, with an invalidation that retires every entry
 * of the namespace, so invalidation is exercised rather than assumed. In
 * production `CacheService.invalidateNamespace` moves the namespace to a new
 * generation (and purges the old entries); to a reader that is the same as
 * the entries being gone, which is what this store models. Entries are kept
 * under `<namespace><key>`.
 */
const makeCache = () => {
  const store = new Map<string, string>();
  const keys: string[] = [];

  return {
    keys,
    store,
    getOrSetInNamespace: jest.fn(
      async (namespace: string, key: string, factory: () => Promise<unknown>): Promise<unknown> => {
        keys.push(key);
        const hit = store.get(`${namespace}${key}`);
        if (hit !== undefined) {
          return JSON.parse(hit) as unknown;
        }
        const value = await factory();
        store.set(`${namespace}${key}`, JSON.stringify(value));
        return value;
      },
    ),
    invalidateNamespace: jest.fn(async (namespace: string): Promise<void> => {
      await Promise.resolve();
      for (const k of [...store.keys()]) {
        if (k.startsWith(namespace)) {
          store.delete(k);
        }
      }
    }),
  };
};

const card = (id: string): OfferCardDto => ({ id, title: `offer-${id}` }) as OfferCardDto;

/**
 * The fetcher answers strictly from the types it is handed, so any row that
 * does not belong to the requested filter can only have come from another
 * request's cache entry.
 */
const buildService = () => {
  const cache = makeCache();

  const fetchExpiring = jest.fn(
    async (_h: number, _p: number, _l: number, types?: readonly string[]) => {
      await Promise.resolve();
      const ids =
        types === undefined ? ['bakery-1', 'cafe-1', 'hotel-1'] : types.map(t => `${t}-1`);
      return { data: ids.map(card), total: ids.length, coordinates: {} } as CachedPage;
    },
  );

  const service = Object.create(OffersService.prototype) as OffersService;
  Object.assign(service, {
    cacheService: cache,
    logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    fetchExpiringOffers: fetchExpiring,
    getUserFavoriteOfferIds: jest.fn().mockResolvedValue([]),
  });

  return { service, cache, fetchExpiring };
};

const ids = (r: { data: OfferCardDto[] }): string[] => r.data.map(d => d.id);

const urgent = async (
  service: OffersService,
  types?: readonly string[] | string,
  userId = 'u',
): Promise<{ data: OfferCardDto[]; total: number }> => {
  // Block body with an awaited local: satisfies `promise-function-async`,
  // `require-await` and `no-return-await` together, which a direct-return
  // arrow cannot.
  const page = await service.getUrgentOffers(1, 1, 10, userId, undefined, types);
  return page;
};

// ============================================================================
// The invariant
// ============================================================================

describe('no cross-filter data leakage', () => {
  it('a bakery request never sees rows warmed by a cafe request', async () => {
    const { service } = buildService();

    await urgent(service, ['cafe']); // warms the cafe entry first
    const bakery = await urgent(service, ['bakery']);

    expect(ids(bakery)).toEqual(['bakery-1']);
    expect(ids(bakery)).not.toContain('cafe-1');
  });

  it('a narrower request never inherits rows from a wider one', async () => {
    const { service } = buildService();

    await urgent(service, ['bakery', 'cafe']);
    const narrow = await urgent(service, ['bakery']);

    expect(ids(narrow)).toEqual(['bakery-1']);
  });

  it('a wider request never inherits rows from a narrower one', async () => {
    const { service } = buildService();

    await urgent(service, ['bakery']);
    const wide = await urgent(service, ['bakery', 'cafe']);

    expect(ids(wide)).toEqual(['bakery-1', 'cafe-1']);
  });

  it('a filtered request never sees the unfiltered page', async () => {
    const { service } = buildService();

    await urgent(service, undefined); // warms the unfiltered entry
    const bakery = await urgent(service, ['bakery']);

    expect(ids(bakery)).toEqual(['bakery-1']);
    expect(ids(bakery)).not.toContain('hotel-1');
  });

  it('an unfiltered request never sees a filtered page', async () => {
    const { service } = buildService();

    await urgent(service, ['bakery']);
    const all = await urgent(service, undefined);

    expect(ids(all)).toEqual(['bakery-1', 'cafe-1', 'hotel-1']);
  });

  it('holds across the whole category set, warmed in sequence', async () => {
    // Every filter warms an entry, then every filter is re-read. Any key
    // collision anywhere in the set shows up as a wrong row here.
    const { service } = buildService();
    const sets = [['bakery'], ['cafe'], ['hotel'], ['supermarket'], ['bakery', 'cafe']];

    for (const s of sets) {
      await urgent(service, s);
    }

    for (const s of sets) {
      expect(ids(await urgent(service, s))).toEqual(s.map(t => `${t}-1`));
    }
  });
});

// ============================================================================
// Equivalence — the other half, asserted on data rather than keys
// ============================================================================

describe('equivalent filters share one entry', () => {
  it.each([
    ['reordered', ['cafe', 'bakery']],
    ['duplicated', ['bakery', 'bakery', 'cafe']],
    ['whitespace-padded', [' bakery ', 'cafe']],
    ['with an unknown value', ['bakery', 'cafe', 'not_a_type']],
    ['comma-joined', 'bakery,cafe'],
  ] as ReadonlyArray<readonly [string, readonly string[] | string]>)(
    '%s input is served from the same entry',
    async (_label, variant) => {
      const { service, fetchExpiring } = buildService();

      const first = await urgent(service, ['bakery', 'cafe']);
      const second = await urgent(service, variant);

      // One fetch total means the second call was a cache hit, not a re-query.
      expect(fetchExpiring).toHaveBeenCalledTimes(1);
      expect(ids(second)).toEqual(ids(first));
    },
  );

  it('treats an all-unknown filter as unfiltered', async () => {
    // The contract is "ignore what the enum does not contain", so a filter made
    // entirely of junk degrades to no filter rather than to an empty result.
    const { service, fetchExpiring } = buildService();

    const none = await urgent(service, undefined);
    const junk = await urgent(service, ['nope', 'also_nope']);

    expect(fetchExpiring).toHaveBeenCalledTimes(1);
    expect(ids(junk)).toEqual(ids(none));
  });

  it('treats an empty array as unfiltered', async () => {
    const { service, fetchExpiring } = buildService();

    await urgent(service, undefined);
    await urgent(service, []);

    expect(fetchExpiring).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Invalidation must reach every variant
// ============================================================================

describe('invalidation clears filtered and unfiltered variants alike', () => {
  /**
   * `invalidateDiscoveryCaches` is private and fire-and-forget; this is the
   * exact namespace it passes for this feed.
   *
   * Awaited here even though production does not await: the invalidation is
   * async, so asserting the store immediately after firing it would race it
   * and pass or fail on timing rather than on behaviour.
   */
  const invalidate = async (service: OffersService): Promise<void> => {
    await (
      service as unknown as {
        cacheService: { invalidateNamespace: (namespace: string) => Promise<void> };
      }
    ).cacheService.invalidateNamespace('offers:urgent:');
  };

  it('retires every filtered entry along with the unfiltered one', async () => {
    const { service, cache } = buildService();

    await urgent(service, undefined);
    await urgent(service, ['bakery']);
    await urgent(service, ['cafe', 'hotel']);
    expect(cache.store.size).toBe(3);

    await invalidate(service);

    // A filtered page cached outside the urgent namespace would survive the
    // invalidation and serve deleted offers until TTL.
    expect(cache.store.size).toBe(0);
  });

  it('refetches after invalidation rather than serving a stale page', async () => {
    const { service, cache, fetchExpiring } = buildService();

    await urgent(service, ['bakery']);
    expect(fetchExpiring).toHaveBeenCalledTimes(1);

    await urgent(service, ['bakery']);
    expect(fetchExpiring).toHaveBeenCalledTimes(1); // cache hit

    await invalidate(service);
    await urgent(service, ['bakery']);

    expect(fetchExpiring).toHaveBeenCalledTimes(2);
    expect(cache.store.size).toBe(1);
  });

  it('leaves other feeds alone', async () => {
    // The invalidation is by namespace, so it must not take `offers:featured:` with it.
    const { service, cache } = buildService();

    await urgent(service, ['bakery']);
    cache.store.set('offers:featured:1:10', '{"data":[],"total":0,"coordinates":{}}');

    await invalidate(service);

    expect([...cache.store.keys()]).toEqual(['offers:featured:1:10']);
  });
});

// ============================================================================
// Sharing must survive the filter
// ============================================================================

describe('the filter does not make the cache per-user', () => {
  it('serves two users one entry for the same filter', async () => {
    const { service, cache, fetchExpiring } = buildService();

    await urgent(service, ['bakery'], 'user-a');
    await urgent(service, ['bakery'], 'user-b');

    expect(fetchExpiring).toHaveBeenCalledTimes(1);
    expect(cache.store.size).toBe(1);
    expect([...cache.store.keys()][0]).not.toContain('user-');
  });
});

// ============================================================================
// The window and page size are bounded before they reach the key
// ============================================================================

describe('an out-of-range window or page size', () => {
  it.each([
    ['a window past a day', 24, 10, 5000, 10],
    ['a zero window', 1, 10, 0, 10],
    ['a page past 100', 1, 100, 1, 999],
    ['a negative page', 1, 1, 1, -4],
  ])('shares the bounded entry: %s', async (_label, hours, limit, askedHours, askedLimit) => {
    const { service, cache, fetchExpiring } = buildService();

    await service.getUrgentOffers(hours, 1, limit, 'u');
    await service.getUrgentOffers(askedHours, 1, askedLimit, 'u');

    // One fetch: the second request read the first one's entry.
    expect(fetchExpiring).toHaveBeenCalledTimes(1);
    expect(fetchExpiring).toHaveBeenCalledWith(hours, 1, limit, undefined);
    expect(new Set(cache.keys).size).toBe(1);
  });

  it('opens no new entry for each window a caller invents', async () => {
    const { service, cache } = buildService();

    for (const hours of [25, 48, 100, 9999]) {
      await service.getUrgentOffers(hours, 1, 10, 'u');
    }

    expect(new Set(cache.keys)).toEqual(new Set(['24:1:10']));
  });
});
