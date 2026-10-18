/**
 * Search suggestions against a real replica set.
 *
 * Every scoring stage used `{ $log: <expr> }`, but `$log` takes
 * `[number, base]`; the natural log is `$ln` (MongoDB manual, $log). The server
 * rejects that when it parses the pipeline, before reading a document, and
 * getSuggestions catches every error and returns empty lists, so suggestions
 * were always empty with no visible failure. Found by the 2026-10-17 k6 run
 * ("Expression $log takes exactly 2 arguments" on every suggestion request).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { type Connection, type Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  PopularityPeriod,
  PopularSearch,
  PopularSearchSchema,
  type PopularSearchDocument,
} from '../schemas/popular-search.schema';
import { SearchQuery, SearchQuerySchema } from '../schemas/search-query.schema';
import {
  SearchSuggestion,
  SearchSuggestionSchema,
  SuggestionSource,
  SuggestionType,
  type SearchSuggestionDocument,
} from '../schemas/search-suggestion.schema';
import type { SearchCacheService } from '../services/search-cache.service';
import { SearchSuggestionService } from '../services/search-suggestion.service';

const MONGO_URI = requireMongoTestUri();

/** Never a hit, so every call runs the pipelines. */
const noCache = {
  get: async (): Promise<null> => {
    await Promise.resolve();
    return null;
  },
  set: async (): Promise<void> => {
    await Promise.resolve();
  },
} as unknown as SearchCacheService;

/** A user with one recent search in their history. */
const SIGNED_IN = new mongoose.Types.ObjectId().toString();

describe('SearchSuggestionService (real replica set)', () => {
  let connection: Connection;
  let suggestions: Model<SearchSuggestionDocument>;
  let popular: Model<PopularSearchDocument>;
  let service: SearchSuggestionService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI, { dbName: `search_suggestions_${Date.now()}` })
      .asPromise();
    // The repo's pattern for real-database specs (see establishment-reactivation).
    suggestions = connection.model(
      SearchSuggestion.name,
      SearchSuggestionSchema,
    ) as unknown as Model<SearchSuggestionDocument>;
    popular = connection.model(
      PopularSearch.name,
      PopularSearchSchema,
    ) as unknown as Model<PopularSearchDocument>;
    const queries = connection.model(SearchQuery.name, SearchQuerySchema);
    await Promise.all([suggestions.syncIndexes(), popular.syncIndexes(), queries.syncIndexes()]);

    await suggestions.create([
      {
        text: 'pain au chocolat',
        type: SuggestionType.QUERY,
        source: SuggestionSource.AUTOCOMPLETE,
        frequency: 40,
        relevanceScore: 0.5,
      },
      {
        text: 'pain complet',
        type: SuggestionType.QUERY,
        source: SuggestionSource.AUTOCOMPLETE,
        frequency: 0,
        relevanceScore: 0.5,
      },
      {
        // ~1 km from the searcher at (10.18, 36.8).
        text: 'boulangerie du lac',
        type: SuggestionType.ESTABLISHMENT,
        source: SuggestionSource.LOCATION_BASED,
        frequency: 3,
        relevanceScore: 0.5,
        metadata: { location: { coordinates: [10.19, 36.8], name: 'Lac' } },
      },
      {
        // ~100 km away: outside the default 5 km radius.
        text: 'boulangerie de sousse',
        type: SuggestionType.LOCATION,
        source: SuggestionSource.LOCATION_BASED,
        frequency: 3,
        relevanceScore: 0.5,
        metadata: { location: { coordinates: [10.64, 35.83], name: 'Sousse' } },
      },
    ]);
    const now = new Date();
    // The popular stage reads weekly entries that are trending (trendScore > 0).
    await popular.create({
      query: 'pain de mie',
      period: PopularityPeriod.WEEKLY,
      periodStart: new Date(now.getTime() - 7 * 86_400_000),
      periodEnd: now,
      searchCount: 12,
      trendScore: 0.6,
      isActive: true,
    });
    await queries.create({
      query: 'pain aux raisins',
      userId: new mongoose.Types.ObjectId(SIGNED_IN),
    });

    service = new SearchSuggestionService(
      suggestions,
      popular,
      queries as never,
      noCache,
      new RegexSecurityUtil(),
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('returns text suggestions, the more frequent one first', async () => {
    const result = await service.getSuggestions({ query: 'pain', limit: 10 } as never);

    const texts = result.suggestions.map(s => s.text);
    expect(texts).toEqual(expect.arrayContaining(['pain au chocolat', 'pain complet']));
    expect(texts.indexOf('pain au chocolat')).toBeLessThan(texts.indexOf('pain complet'));
  });

  it('forgives the way it was typed: words in any order, case, a plural', async () => {
    // The old `$text` matched these too (any word, stemmed); this pins that the
    // word search keeps finding them. The negative case below is where the two
    // differ: `$text` matched "chocolat complet" on either word.
    for (const query of ['CHOCOLAT PAIN', 'chocolats', 'pain choco']) {
      const result = await service.getSuggestions({ query, limit: 10 } as never);
      expect(result.suggestions.map(s => s.text)).toContain('pain au chocolat');
    }
    const none = await service.getSuggestions({ query: 'chocolat complet', limit: 10 } as never);
    expect(none.suggestions.map(s => s.text)).not.toContain('pain au chocolat');
  });

  it('includes popular searches, only the ones that match', async () => {
    const result = await service.getSuggestions({ query: 'pain', limit: 10 } as never);
    expect(result.suggestions.map(s => s.text)).toContain('pain de mie');

    const other = await service.getSuggestions({ query: 'chocolat', limit: 10 } as never);
    expect(other.suggestions.map(s => s.text)).not.toContain('pain de mie');
  });

  it('suggests only history that matches what is typed', async () => {
    const result = await service.getSuggestions(
      { query: 'chocolat', limit: 10 } as never,
      SIGNED_IN,
    );
    expect(result.personalized).toEqual([]);
  });

  it('suggests a nearby place only when its name matches', async () => {
    const result = await service.getSuggestions({
      query: 'pizza',
      limit: 10,
      location: { longitude: 10.18, latitude: 36.8 },
    } as never);
    expect(result.suggestions.map(s => s.text)).not.toContain('boulangerie du lac');
  });

  it('answers nothing for a query with nothing searchable', async () => {
    const result = await service.getSuggestions({ query: " ' - ", limit: 10 } as never);
    expect(result).toEqual({ suggestions: [], trending: [], personalized: [] });
  });

  it('a type filter that names places still leaves places to the location stage', async () => {
    const result = await service.getSuggestions({
      query: 'boulang',
      limit: 10,
      types: ['establishment', 'query'],
    } as never);
    expect(result.suggestions.map(s => s.text)).toEqual([]);
  });

  it("suggests from a signed-in user's own recent searches", async () => {
    const result = await service.getSuggestions({ query: 'pain', limit: 10 } as never, SIGNED_IN);

    expect(result.personalized).toEqual(['pain aux raisins']);
    expect(result.suggestions.length).toBeGreaterThan(0);
  });

  it('gives another user none of that history', async () => {
    const someoneElse = new mongoose.Types.ObjectId().toString();

    const result = await service.getSuggestions({ query: 'pain', limit: 10 } as never, someoneElse);

    expect(result.personalized).toEqual([]);
  });

  it('works with a limit that does not divide evenly', async () => {
    const result = await service.getSuggestions({ query: 'pain', limit: 5 } as never, SIGNED_IN);

    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeLessThanOrEqual(5);
  });

  /*
   * "boulang" is a prefix: the location stage matches it (a regex), the text
   * stage does not ($text matches whole words), so what comes back here comes
   * from the location stage alone.
   */
  it('suggests places near the searcher, and not far ones', async () => {
    const result = await service.getSuggestions({
      query: 'boulang',
      limit: 10,
      location: { longitude: 10.18, latitude: 36.8 },
    } as never);

    expect(result.suggestions.map(s => s.text)).toEqual(['boulangerie du lac']);
  });

  it('finds neither place without a location', async () => {
    const result = await service.getSuggestions({ query: 'boulang', limit: 10 } as never);

    expect(result.suggestions).toEqual([]);
  });
});
