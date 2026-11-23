import { Types } from 'mongoose';

import {
  PUBLIC_SLUG_MAX_LENGTH,
  claimPublicSlug,
  isPublicSlug,
  publicSlugBase,
  publicSlugCandidates,
  type SlugClaimResult,
} from '../public-slug.util';

const id = new Types.ObjectId('6650a1b2c3d4e5f6a7b8c9d0');

describe('publicSlugBase', () => {
  it('joins the name and the city, lower case, ascii', () => {
    expect(publicSlugBase({ name: 'Boulangerie El Menzah', address: { city: 'Ariana' } }, id)).toBe(
      'boulangerie-el-menzah-ariana',
    );
  });

  it('drops French accents and punctuation', () => {
    expect(publicSlugBase({ name: "Pâtisserie l'Éclair", address: { city: 'Tunis' } }, id)).toBe(
      'patisserie-leclair-tunis',
    );
  });

  it('transliterates an Arabic name instead of emptying it', () => {
    expect(publicSlugBase({ name: 'مخبزة المنزه', address: { city: 'أريانة' } }, id)).toBe(
      'mkhbzh-almnzh-aryanh',
    );
  });

  it('falls back to type, city and a short id when the name has no letter', () => {
    expect(
      publicSlugBase({ name: '🍞🍞', type: 'bakery', address: { city: 'La Marsa' } }, id),
    ).toBe('bakery-la-marsa-b8c9d0');
  });

  it('falls back to the short id alone when nothing else has a letter', () => {
    expect(publicSlugBase({ name: '🍞', address: { city: '' } }, id)).toBe('shop-b8c9d0');
  });

  it('leaves the city out when it is missing', () => {
    expect(publicSlugBase({ name: 'Chez Ali' }, id)).toBe('chez-ali');
  });

  it(`never exceeds ${PUBLIC_SLUG_MAX_LENGTH} characters and never ends on a hyphen`, () => {
    const slug = publicSlugBase(
      { name: 'Boulangerie '.repeat(10), address: { city: 'Tunis' } },
      id,
    );
    expect(slug.length).toBeLessThanOrEqual(PUBLIC_SLUG_MAX_LENGTH);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('keeps the fallback within the limit too, short id intact, so the page can be read', () => {
    // The city has no length limit on the schema.
    const slug = publicSlugBase(
      { name: '🍞', type: 'bakery', address: { city: 'Sidi Bou Said '.repeat(8) } },
      id,
    );
    expect(slug.length).toBeLessThanOrEqual(PUBLIC_SLUG_MAX_LENGTH);
    expect(slug.endsWith('-b8c9d0')).toBe(true);
    expect(isPublicSlug(slug)).toBe(true);
  });
});

describe('publicSlugCandidates', () => {
  it('tries the base, then numbered suffixes, then the short id', () => {
    const candidates = publicSlugCandidates('chez-ali-tunis', id);
    expect(candidates[0]).toBe('chez-ali-tunis');
    expect(candidates[1]).toBe('chez-ali-tunis-2');
    expect(candidates.at(-1)).toBe('chez-ali-tunis-b8c9d0');
    expect(new Set(candidates).size).toBe(candidates.length);
  });

  it('every candidate, even from a name at the length limit, is an address the public read accepts', () => {
    const long = publicSlugBase(
      { name: 'Boulangerie '.repeat(10), address: { city: 'Tunis' } },
      id,
    );
    for (const slug of [
      ...publicSlugCandidates(long, id),
      ...publicSlugCandidates(publicSlugBase({ name: '🍞' }, id), id),
    ]) {
      expect(isPublicSlug(slug)).toBe(true);
    }
  });
});

describe('isPublicSlug', () => {
  it.each(['', '-a', 'a-', 'a--b', 'Chez-Ali', 'chez ali', 'a/b', '../x', 'x'.repeat(61)])(
    'refuses %j',
    value => {
      expect(isPublicSlug(value)).toBe(false);
    },
  );
});

describe('claimPublicSlug', () => {
  it('two identical names in one city get two different slugs', async () => {
    const taken = new Set<string>();
    const claimFor =
      () =>
      async (slug: string): Promise<SlugClaimResult> => {
        // The index's answer arrives after a round trip.
        await Promise.resolve();
        if (taken.has(slug)) {
          return 'taken';
        }
        taken.add(slug);
        return 'claimed';
      };
    const store = { name: 'Chez Ali', address: { city: 'Tunis' } };

    const first = await claimPublicSlug(store, new Types.ObjectId(), claimFor());
    const second = await claimPublicSlug(store, new Types.ObjectId(), claimFor());

    expect(first).toBe('chez-ali-tunis');
    expect(second).toBe('chez-ali-tunis-2');
  });

  it('stops at once when the store already has a slug, and claims nothing', async () => {
    const tried: string[] = [];
    const result = await claimPublicSlug({ name: 'Chez Ali' }, id, async slug => {
      tried.push(slug);
      const answer = await Promise.resolve<SlugClaimResult>('already-set');
      return answer;
    });
    expect(result).toBeNull();
    expect(tried).toEqual(['chez-ali']);
  });

  it('gives null when every candidate is taken, never a slug it did not claim', async () => {
    const result = await claimPublicSlug({ name: 'Chez Ali' }, id, async () => {
      const answer = await Promise.resolve<SlugClaimResult>('taken');
      return answer;
    });
    expect(result).toBeNull();
  });
});
