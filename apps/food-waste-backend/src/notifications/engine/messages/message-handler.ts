import type { EngineOfferCheckReason } from '@foodwaste/shared';

import type { AppLocale } from '../../../common/i18n/request-locale';
import type { GuardFailure, RenderedText } from '../copy/copy-guard';
import type { EngineSettings } from '../settings/engine-settings';

import type { RecipientResult } from './favorite-back/favorite-back-recipient.check';
import type { CopyOverrides } from './favorite-back/favorite-back.slots';
import type { MessageDefinition } from './message-definition';

/** The offer side of a send: switches, facts, cutoffs. */
export type HandlerOfferCheck<F> =
  { ok: true; facts: F } | { ok: false; reason: EngineOfferCheckReason };

export interface ComposeInput {
  locale: AppLocale;
  now: Date;
  settings: EngineSettings;
  /** The admin's wording of every type, as the current settings version holds it. */
  copy: CopyOverrides;
}

/** A push as the guard passed it, or why the default wording failed (a code bug). */
export type HandlerCompose =
  | {
      ok: true;
      rendered: RenderedText;
      copySource: 'admin' | 'default';
      /** Admin slots refused at send and replaced by the default. */
      rejected: readonly { slot: string; failures: readonly GuardFailure[] }[];
    }
  | { ok: false; failures: readonly GuardFailure[] };

/**
 * What one message type brings to the engine: the offer check, the recipient
 * check, the wording and the deep link. Everything else (the claim, the
 * person's switches, quiet hours, devices, the cap, the dispatch, retries,
 * the end and the stats) is the engine's own and the same for every type.
 * `EngineMessageHandlers` holds one per type and the engine picks it by the
 * row's `type`.
 */
export interface MessageHandler<F = unknown> {
  readonly message: MessageDefinition<F>;
  checkOffer(offerId: string, settings: EngineSettings, now: Date): Promise<HandlerOfferCheck<F>>;
  checkRecipient(userId: string, facts: F): Promise<RecipientResult>;
  compose(facts: F, input: ComposeInput): HandlerCompose;
}
