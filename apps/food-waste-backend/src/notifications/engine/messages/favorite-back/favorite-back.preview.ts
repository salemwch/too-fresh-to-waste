import { APP_LOCALES } from '../../../../common/i18n/request-locale';
import { checkNotification } from '../../copy/copy-guard';
import { visibleLength } from '../../copy/graphemes';

import { FAVORITE_BACK_DEFAULT_COPY } from './favorite-back.copy';
import type { FavoriteBackFacts } from './favorite-back.facts';
import { type WorstCase, worstCaseCases } from './favorite-back.fixtures';
import { renderFavoriteBack } from './favorite-back.render';
import { type CopyOverride, mergeCopy } from './favorite-back.slots';

interface PreviewForm {
  locale: string;
  slots: string[];
  title: string;
  body: string;
  titleLength: number;
  bodyLength: number;
  failures: string[];
}

function formsOf(cases: readonly WorstCase[], override: CopyOverride): PreviewForm[] {
  const copy = mergeCopy(FAVORITE_BACK_DEFAULT_COPY, override);
  return cases.map(({ facts, choice }) => {
    const rendered = renderFavoriteBack(copy[choice.locale], facts, choice);
    return {
      locale: choice.locale,
      slots: [...rendered.slots],
      title: rendered.title,
      body: rendered.body,
      titleLength: visibleLength(rendered.title),
      bodyLength: visibleLength(rendered.body),
      failures: checkNotification(rendered).map(failure => failure.rule),
    };
  });
}

/** The 72 worst cases, in the given wording. */
export function previewWorstCases(override: CopyOverride): PreviewForm[] {
  return formsOf(worstCaseCases(), override);
}

/** One real offer in every locale, at `now`. */
export function previewOffer(
  facts: FavoriteBackFacts,
  override: CopyOverride,
  now: Date,
  scarcityMaxLeft: number,
): PreviewForm[] {
  return formsOf(
    APP_LOCALES.map(locale => ({ facts, choice: { locale, now, scarcityMaxLeft } })),
    override,
  );
}
