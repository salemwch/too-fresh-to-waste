import type { NotificationRouteTrigger } from '@foodwaste/shared';

type MessageCategory = 'promotional' | 'transactional';

/**
 * One message type the engine sends. What it says lives in its copy and
 * renderer; what is true at dispatch, in its facts loader and recipient check.
 * This is the part every reader shares: what kind of message it is, which
 * consent it needs, and where a tap opens.
 */
export interface MessageDefinition<F> {
  type: NotificationRouteTrigger;
  category: MessageCategory;
  consent: 'favoriteBack';
  deliveryGuarantee: 'at-most-once';
  deepLink(facts: F): {
    trigger: NotificationRouteTrigger;
    params: Readonly<Record<string, string>>;
  };
}
