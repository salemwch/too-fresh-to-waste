/**
 * The highlights a review may carry are the shared set, `REVIEW_HIGHLIGHT_TAGS`
 * in `@foodwaste/shared`, which the mobile sheet and the web page also read.
 * The backend once kept its own hand copy, which nothing compared with the
 * shared one: a chip added to the apps would have been refused by the API.
 *
 * Proven by behaviour, not by comparing two arrays: the shared set is given a
 * chip no copy could know (`SHARED_ONLY`), and the real `CreateReviewDto` is
 * run through the application's own ValidationPipe. A backend list that does
 * not come from the shared constant refuses it.
 */
import type { ArgumentMetadata } from '@nestjs/common';
import { REVIEW_HIGHLIGHT_TAGS } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';

import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { CreateReviewDto } from '../dto/create-review.dto';
import { highlightsOf } from '../utils/review-highlights';

// jest.mock is hoisted above every import and const, so the extra chip is
// written inline here; SHARED_ONLY reads it back from the mocked module.
jest.mock('@foodwaste/shared', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@foodwaste/shared');
  return {
    ...actual,
    REVIEW_HIGHLIGHT_TAGS: [
      ...(actual['REVIEW_HIGHLIGHT_TAGS'] as readonly string[]),
      'zz-shared-only',
    ],
  };
});

const { REVIEW_HIGHLIGHT_TAGS: REAL_TAGS } =
  jest.requireActual<typeof import('@foodwaste/shared')>('@foodwaste/shared');

/** A chip that exists only in the shared set for this suite. */
const SHARED_ONLY = REVIEW_HIGHLIGHT_TAGS[REVIEW_HIGHLIGHT_TAGS.length - 1] as string;

const BODY_META: ArgumentMetadata = { type: 'body', metatype: CreateReviewDto };

const validate = async (tags: unknown): Promise<CreateReviewDto> => {
  const result = (await createAppValidationPipe().transform(
    {
      type: 'establishment',
      establishmentId: '64b7f0c2a1b2c3d4e5f60718',
      overallRating: 5,
      tags,
    },
    BODY_META,
  )) as CreateReviewDto;
  return result;
};

describe('review highlights are the shared set (through the ValidationPipe)', () => {
  it('a chip only the shared set has is accepted', async () => {
    const dto = await validate([SHARED_ONLY]);

    expect(dto.tags).toEqual([SHARED_ONLY]);
  });

  it('the stored highlights keep a chip only the shared set has', () => {
    expect(highlightsOf(['food', SHARED_ONLY, 'nope'])).toEqual(['food', SHARED_ONLY]);
  });

  it.each([...REAL_TAGS])('the shared chip %s is accepted', async tag => {
    const dto = await validate([tag]);

    expect(dto.tags).toEqual([tag]);
  });

  it('every shared chip at once is accepted: the size cap is the shared set size', async () => {
    const all = [...REAL_TAGS, SHARED_ONLY];

    const dto = await validate(all);

    expect(dto.tags).toEqual(all);
  });

  it('a chip in no set is refused', async () => {
    await expect(validate(['delicious'])).rejects.toBeInstanceOf(BadRequestException);
  });
});
