import { Star } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

import { describeReviewText, reviewTagsOf } from '@/lib/review-text';
import { formatCount, formatDecimal } from '@/lib/format';

import type { PublicMerchantProfile } from '@/lib/public-api';

const STAR_SLOTS = [1, 2, 3, 4, 5] as const;

interface StoreReviewsProps {
  store: PublicMerchantProfile;
  locale: string;
}

/**
 * What customers say: the rating over every review, then the API's selection
 * (3 stars and more, a first name and initial or nobody). Highlights are
 * chips in the viewer's language; a comment shows only when it is one a
 * customer wrote before structured reviews, never a sentence we composed,
 * because a machine sentence under a customer's name would read as a quote.
 */
export async function StoreReviews({ store, locale }: StoreReviewsProps) {
  const t = await getTranslations({ locale, namespace: 'storePage' });
  const tReview = await getTranslations({ locale, namespace: 'dashboard.reviewText' });

  return (
    <section
      aria-labelledby='store-reviews'
      className='bg-white px-md py-3xl text-brand-deep md:px-lg md:py-4xl lg:px-xl lg:py-5xl'
    >
      <div className='mx-auto max-w-7xl'>
        <h2
          id='store-reviews'
          className='font-heading text-3xl font-semibold tracking-tight md:text-4xl'
        >
          {t('reviews.title')}
        </h2>
        <p className='mt-sm text-md font-medium tabular-nums'>
          {store.rating
            ? t('rating', {
                average: formatDecimal(locale, store.rating.average, 1),
                count: store.rating.count,
              })
            : t('noRating')}
        </p>

        {store.testimonials.length > 0 ? (
          <>
            <ul className='mt-xl grid gap-md md:grid-cols-2 lg:grid-cols-3'>
              {store.testimonials.map((review, index) => {
                const sentence = describeReviewText({
                  overallRating: review.rating,
                  tags: review.tags,
                  comment: review.comment,
                });
                const tags = reviewTagsOf(review.tags);
                return (
                  <li
                    key={`${review.createdAt}-${index}`}
                    className='rounded-md border border-brand-deep/10 bg-brand-cream p-lg'
                  >
                    <div className='flex items-center justify-between gap-sm'>
                      <p className='font-semibold'>
                        {review.name ? <bdi>{review.name}</bdi> : t('reviews.anonymous')}
                      </p>
                      <span
                        role='img'
                        aria-label={t('reviews.stars', {
                          rating: formatCount(locale, review.rating),
                        })}
                        className='flex shrink-0 gap-xxs text-primary-500'
                      >
                        {STAR_SLOTS.map(slot => (
                          <Star
                            key={slot}
                            aria-hidden='true'
                            className='size-4'
                            fill={slot <= review.rating ? 'currentColor' : 'none'}
                          />
                        ))}
                      </span>
                    </div>
                    {tags.length > 0 && (
                      <ul className='mt-md flex flex-wrap gap-xs'>
                        {tags.map(tag => (
                          <li
                            key={tag}
                            className='rounded-full bg-primary-50 px-sm py-xxs text-sm font-medium text-primary-700'
                          >
                            {tReview(`highlights.${tag}`)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {sentence.kind === 'stored' && (
                      <p className='mt-md text-md leading-relaxed text-brand-deep/75'>
                        <bdi>{sentence.text}</bdi>
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className='mt-md text-sm text-brand-deep/75'>{t('reviews.note')}</p>
          </>
        ) : (
          <p className='mt-xl text-md text-brand-deep/75'>{t('reviews.none')}</p>
        )}
      </div>
    </section>
  );
}
