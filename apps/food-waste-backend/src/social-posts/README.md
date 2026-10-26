# Social posts module

> **Status:** In development (ships with the AAB after the current one).
> **Owner:** Backend. **Last updated:** 2026-10-26.

## Overview

A customer earns points for posting about a bag they saved: a video (+30) or a
photo (+15) on Instagram, Facebook, TikTok, YouTube, X or LinkedIn, tagging
@toofreshtowaste and the shop. They send the post link from the app; an admin or
moderator opens it and approves it (the points are added) or refuses it with a
reason. The customer gets a push either way.

The rules are owned by
[`.claude/work/social-post-points.md`](../../../../.claude/work/social-post-points.md).
This file says where they live in code.

## Responsibilities

- The link box: the latest bag the customer received, and the link sent for it.
- Checking a sent link and reducing it to a post key (`parseSocialPostLink`,
  `@foodwaste/shared`), so one post can be live once, however it is spelled.
- The moderation queue, approval (points in the same transaction) and refusal.
- The decision push, in the customer's language.
- Erasing a customer's links when their account is erased.

## Architecture

```
social-posts/
  social-posts.controller.ts   SocialPostsController (customer), SocialPostsModerationController
  social-posts.service.ts      SocialPostsService
  listeners/admin-user-events.listener.ts   account erasure
  schemas/social-post-claim.schema.ts       SocialPostClaim
  dto/social-post.dto.ts       request and response DTOs
  __tests__/                   real-MongoDB HTTP spec, guard metadata spec
```

**Imports:** `LoyaltyModule` (`GamificationService.awardSocialPostPoints`,
`LoyaltyService.afterPointsCredited`), `NotificationsModule`
(`NotificationService`), and the `Order`, `Establishment` and `User` models
(read only). **Exports:** `SocialPostsService`.

## Database

| Schema            | Collection         | Purpose                         |
| ----------------- | ------------------ | ------------------------------- |
| `SocialPostClaim` | `socialpostclaims` | One link sent for one order bag |

| Index                                   | Why                                                            |
| --------------------------------------- | -------------------------------------------------------------- |
| `{ orderId: 1 }` unique, partial `live` | `uniq_live_claim_per_order`: one live link per bag             |
| `{ urlKey: 1 }` unique, partial `live`  | `uniq_live_claim_per_post`: one live claim per post, by anyone |
| `{ orderId: 1, createdAt: -1 }`         | the box: the bag's latest claim                                |
| `{ status: 1, createdAt: 1 }`           | the queue, pending oldest first                                |
| `{ status: 1, decidedAt: -1 }`          | the queue, decided newest first                                |

`live` is true while a claim is pending or approved and is unset when it is
refused, so a refused bag, and a refused post once fixed, can be sent again.

## API

Base path `/api/v1/social-posts`. Every route needs a signed-in user
(`JwtAuthGuard`, then `RolesGuard`).

### Customer (`@Roles(CONSUMER)`)

| Route                  | Service  | Notes                                                                          |
| ---------------------- | -------- | ------------------------------------------------------------------------------ |
| `GET /social-posts/me` | `getBox` | `{ order, open, claim, points: { video, photo, review } }`                     |
| `POST /social-posts`   | `submit` | `{ orderId, kind, url, tagsConfirmed }`; `RateLimitGuard` (10 a minute per IP) |

`submit` errors: 400 `SOCIAL_POST_LINK_INVALID` (not an https post on our
platforms; a profile or home page is not a post), 400
`SOCIAL_POST_TAGS_NOT_CONFIRMED`, 409 `SOCIAL_POST_NOT_OPEN` (not the latest bag
received, or not the caller's), 409 `SOCIAL_POST_ALREADY_SENT` (a live link for
the bag), 409 `SOCIAL_POST_LINK_USED` (a live claim for the post). The two
"already" answers come from the partial unique indexes, so two requests at once
cannot both get through.

### Moderation (`@Roles(ADMIN, MODERATOR)`)

| Route                                            | Service   | Body                                     |
| ------------------------------------------------ | --------- | ---------------------------------------- |
| `GET /social-posts/moderation?status&page&limit` | `queue`   | `{ items, points }` + pagination meta    |
| `POST /social-posts/moderation/:id/approve`      | `approve` | `{ kind }`                               |
| `POST /social-posts/moderation/:id/refuse`       | `refuse`  | `{ reason }` (`SocialPostRefusalReason`) |

Checks on approve, all before anything is written, inside the transaction:
unknown claim (404 `SOCIAL_POST_NOT_FOUND`), the moderator's own claim (403
`SOCIAL_POST_OWN_CLAIM`), already decided (409 `SOCIAL_POST_ALREADY_DECIDED`), a
kind the claim cannot be approved as (400 `SOCIAL_POST_KIND_NOT_ALLOWED`:
`approvableKinds`, a video may be paid as a photo, never a photo as a video),
the claimant not `ACTIVE` (409 `SOCIAL_POST_USER_INACTIVE`), the order refunded
or cancelled since (409 `SOCIAL_POST_ORDER_NOT_ELIGIBLE`, whose message tells
the moderator to refuse it as `order_cancelled`). Then the conditional PENDING
-> APPROVED write and the award; an order that already holds a social award
answers 409 `SOCIAL_POST_ALREADY_PAID` and the transaction rolls back.

Refuse runs the same first three checks, then the conditional PENDING -> REFUSED
write. An approve racing a refuse ends in one decision; the loser gets 409
`SOCIAL_POST_ALREADY_DECIDED`.

## Rules

- **Points once, in the decision's transaction.** `awardSocialPostPoints`
  credits through `creditPointsInTransaction`; `SOCIAL_VIDEO` and `SOCIAL_PHOTO`
  count as one kind per order, so an order holds one social award. They are not
  order-completion codes: `totalBagsSaved` and `totalOrdersCount` do not move.
- **After the commit**, never undoing it: `afterPointsCredited` (badges,
  leaderboard) for the claimant, then the push.
- **The box** is the latest order in `REVIEWABLE_ORDER_STATUSES` by the time the
  bag reached the customer (picked up, delivered or completed). It is open while
  it has no claim or its latest claim was refused.
- **The refusal push** says "send another link" only while the refused bag is
  still the latest one (its box is open again), never for `order_cancelled`.
  Without the shop's name the copy leaves the shop out
  (`notifications/i18n/notification-copy.ts`).
- **Points** (30 / 15, and the in-app rating's 10) are server constants sent in
  the box and the queue, so no app hardcodes them.

## Events

| Event                | Handler                              | Effect                                                                                                                                              |
| -------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.user.deleted` | `SocialPostsAdminUserEventsListener` | With `hardDelete` (an erasure, at once or 30 days after closing): deletes the user's claims. A closing alone keeps them. Never throws; logs the id. |

The push uses trigger `NotificationTrigger.SOCIAL_POST_DECIDED` (data:
`claimId`, `status`); the app routes a tap by it.

## Testing

```bash
docker compose up -d mongodb mongo-init
pnpm --filter @foodwaste/backend test:db:local src/social-posts   # real MongoDB, HTTP
pnpm --filter @foodwaste/backend exec jest src/social-posts src/notifications/i18n
```

`social-posts.integration.spec.ts` runs the controllers, guards, validation,
service, loyalty credit, indexes and transaction against a replica set.
`social-posts.controller.spec.ts` reads the guard metadata (the integration spec
stubs the rate limit). `notifications/i18n/__tests__/social-post-copy.spec.ts`
covers every kind and reason in en / fr / ar.

## Security

- Role guards on both controllers; route ids through `@ObjectIdParam`.
- Links are parsed, never fetched: no request leaves the server for a pasted
  link. Stored with a lower-case scheme and host; the web panel renders only
  `https://` links, with `rel="noopener noreferrer"`.
- A post link names the customer's account elsewhere: it is erased with the
  account (see Events).
