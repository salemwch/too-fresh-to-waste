---
status: done
scope: cross-app
gate:
  pnpm build:deps; pnpm --filter @foodwaste/backend check:all + test:db:local
  (related specs); pnpm --filter @foodwaste/web type-check + test + check:design
---

# Specific items: choose the item, options by shop type

> Owner, 2026-12-01. Implementation authorized the same day as PR 1 T7 (backend)
> and PR 3 (form) of `merchant-daily-availability.plan.md`. Code statements cite
> the file read on 2026-12-01. Corrected 2026-12-01: canonical category IDs
> only, several items per offer (Decisions).

## Intent

When a merchant creates a Specific items offer, a grid of items appears:
croissant, pain au chocolat, pizza and so on, and only the items that kind of
shop sells (a pastry shop never sees pasta). The merchant ticks one or more
items, sets the quantity and price, and publishes; the title and description are
filled from the items, so the merchant types nothing unless they choose "Other"
and name it.

## Verified facts (2026-12-01)

| #   | Fact                                                                                                                                                                                                                                                                                         | Source                                                                                                                                                                                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | Every shop has a required type, from one shared enum: restaurant, bakery, pastry shop, cafe, fast food, buffet, sushi, takeaway, grocery, supermarket, fruit and vegetables, butcher, beverages, pet store, flowers, hotel, wholesaler, other. Members are never removed.                    | `packages/shared/src/enums/establishment.enum.ts:17-37`; `establishment.schema.ts:130-131`                                                                                                                                                                                                                                     |
| F2  | Offers have an optional `categories: string[]`; the create DTO accepts it; the web form never sends it.                                                                                                                                                                                      | `offer.schema.ts:118-119`; `create-offer.dto.ts:236-240`; payload `surprise-bag-panel.tsx:425-446`                                                                                                                                                                                                                             |
| F3  | Readers of `categories`, all empty today: impact weight estimate (first category, by pattern), customer search filter (exact match, `$in`), admin top categories, admin most popular categories, the analytics filter, the admin offers page, the merchant inventory page (`categories[0]`). | `analytics/utils/item-impact.util.ts:70-82, 145`; `geolocation/services/proximity-search.service.ts:351`; `admin/services/offer-management.service.ts:366-367`; `admin-analytics.service.ts:1001-1028`; `analytics/utils/analytics.util.ts:252-253`; web `(admin)/admin/offers/page.tsx:814-822`; `inventory-page.tsx:284-286` |
| F5  | The customer app's search chips send fixed values: `pizza`, `bakery`, `pasta`, `dessert`, `breakfast`, `lunch`, `dinner`, `sandwich`, `salad`, `soup`, `sushi`, `burger`.                                                                                                                    | `apps/mobile/src/features/search/constants/filterOptions.ts:67-80`                                                                                                                                                                                                                                                             |
| F6  | `UpdateOfferDto` extends the create DTO, so PATCH `/offers/:id` accepts `itemKey` and `categories` too; `categories` from the client is spread into the offer today.                                                                                                                         | `update-offer.dto.ts:16-17`; `create-offer.dto.ts:236-240`; `offers.service.ts:827`                                                                                                                                                                                                                                            |
| F4  | The create form chooses among `surprise_bag`, `specific_items`, `meal_deal` and already writes the description itself.                                                                                                                                                                       | `surprise-bag-panel.tsx:45`, `:286` (`autoDescription`), `:627-628`                                                                                                                                                                                                                                                            |

## Design

- **Categories are the canonical IDs only**: the twelve search values of F5,
  moved to `packages/shared` (`OFFER_CATEGORY_IDS`) with the mobile chips
  derived from them (same values, no app release needed). No other category ID
  is created: an item that matches no chip (fruit, meat, flowers) carries no
  category and is found by text search, as offers are today. (Correction
  2026-12-01: the earlier list added `fruits`, `vegetables`, `meat`, `fish`,
  `dairy`, `eggs`, `beverage`, `grocery`, `non_food`, which the customer app
  cannot filter on; the owner's brief forbids inventing category IDs.)
- **One shared item list** in `packages/shared` (`OFFER_ITEMS`): each item has a
  stable ID (never shown, never translated), the shop types that see it, and its
  canonical categories (possibly none). Labels in web `messages` en / fr / ar.
  Every list ends with `other`, which needs a name typed by the merchant.
- **Form:** choosing Specific items shows the grid for the shop's type (`OTHER`
  shops see every item). The merchant ticks one or more items (at most 10), then
  quantity and price as today. The title is the item names in the merchant's
  language (editable) and the description lists them. "Other" asks for the name.
- **Server:** an optional `items: { id, name? }[]` on the offer (1 to 10, no
  duplicate ID; `name` only for `other`, required there), checked against the
  shared list and the shop's type (400 `OFFER_ITEM_NOT_ALLOWED`, translated) on
  create **and** on PATCH (F6). When items are set the server writes the union
  of their categories and ignores client `categories`; client `categories`
  without items are kept only if every value is a canonical ID. Prices,
  discounts and the 81/19 split are untouched.
- Manual offers without an item, "Repeat yesterday" and reactivation are
  unchanged.

## Tasks & Acceptance

- [x] **Backend (PR 1 T7).** Shared category IDs and item list; `items` on
      schema and DTO; server check on create and PATCH; OpenAPI regenerated.
      Accept: a pastry shop is refused pasta by the server; an offer with a
      croissant is found by the customer app's `bakery` and `breakfast` chips;
      an offer without items behaves as today. - done in code (audit 2026-12-07:
      `packages/shared/src/constants/offer.constants.ts:118` `OFFER_ITEM_IDS`,
      `:167` `categoriesOfItems`;
      `common/validators/has-distinct-offer-items.validator.ts`;
      `offers/__tests__/offer-items-openapi.spec.ts`. The "pastry shop refused
      pasta" acceptance was reversed by design: the shop type only orders the
      suggestions (domain.md))
- [x] **Web form (PR 3).** Grid by shop type, several ticks, "Other" with a
      name; title and description filled with no typing; `used-keys` and
      `registration-chains` green. - done in code (audit 2026-12-07:
      `apps/web/src/components/dashboard/merchant/offer-item-picker.tsx` (#218))

## Decisions

### 2026-12-01 (owner)

- One item per Specific items offer.
- Options depend on the shop type.

### 2026-12-01 (owner, implementation brief) - reversal

- **Several items per offer where appropriate** (reverses "one item per offer"
  above). Stable item IDs separate from labels; a custom item text.
- Use the repository's category IDs; never invent one; no parallel category
  system. Pricing and discount rules unchanged.

## Open questions

**Blocking:** the item list for each shop type. A draft is below for the owner
to correct (add, remove, rename); nothing is built from it until the owner
approves it.

### Draft item list (assistant, 2026-12-01, NOT approved)

The words in brackets were food groups of the withdrawn vocabulary. Under the
correction each item maps only to canonical IDs: bread and viennoiserie to
`bakery` (+ `breakfast`), cakes and sweets to `dessert`, pizza / pasta /
sandwich / burger / salad / soup / sushi to their own ID, prepared dishes to
`lunch` + `dinner`; fruit, vegetables, meat, dairy, drinks, flowers and pet food
get no category.

| Shop type                           | Items (group)                                                                                                                                                                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bakery                              | Baguette, Pain complet / de campagne, Pain de mie (bread); Croissant, Pain au chocolat, Brioche, Assortiment viennoiseries (pastry); Assortiment salé (prepared_meal)                                                                    |
| Pastry shop                         | Croissant, Pain au chocolat, Assortiment viennoiseries, Gâteau / entremets, Tarte, Éclairs / choux, Mille-feuille, Pâtisseries tunisiennes (baklawa, makroudh, kaak warka), Assortiment sucré (pastry); Assortiment salé (prepared_meal) |
| Cafe                                | Croissant, Pain au chocolat, Cake / muffin, Assortiment sucré (pastry); Sandwich, Quiche / feuilleté (prepared_meal); Jus frais (beverage)                                                                                               |
| Restaurant, Buffet, Takeaway, Hotel | Plat du jour, Couscous, Pizza, Sandwich, Ojja, Lablabi / chorba, Grillade (prepared_meal); Pâtes (pasta); Riz (grain); Salade (vegetables); Poisson (fish); Dessert (pastry); Hotel adds Buffet petit-déjeuner (pastry), Pain (bread)    |
| Fast food                           | Pizza, Sandwich / makloub / chapati, Burger, Tacos, Frites, Salade (prepared_meal)                                                                                                                                                       |
| Sushi                               | Box sushi / maki, Poke bowl, Plat chaud asiatique (fish / prepared_meal)                                                                                                                                                                 |
| Grocery, Supermarket, Wholesaler    | Fruits, Légumes, Produits laitiers, Œufs, Pain, Viennoiseries, Viande / charcuterie, Plats préparés, Boissons, Pâtes / riz (each its own group)                                                                                          |
| Fruit and vegetables                | Fruits, Légumes, Panier mixte (fruit / vegetables)                                                                                                                                                                                       |
| Butcher                             | Viande rouge, Volaille, Viande hachée, Merguez / saucisses, Charcuterie (meat)                                                                                                                                                           |
| Beverages                           | Jus frais, Smoothie, Boissons (beverage)                                                                                                                                                                                                 |
| Pet store                           | Nourriture animaux (other)                                                                                                                                                                                                               |
| Flowers and plants                  | Bouquet, Plantes (other)                                                                                                                                                                                                                 |
| Other                               | every item above                                                                                                                                                                                                                         |

Every list ends with "Other" (merchant types the name).

**Non-blocking:** should flowers and pet food count in the "food saved" impact
figures? Today an offer without a known category gets the default food weight.
Without a `non_food` category the impact estimate cannot tell them apart;
deciding it needs either an item-based weight or a new canonical ID, which is
the owner's call.

**Non-blocking:** showing the translated item name to customers (instead of the
merchant's title) needs a mobile release: later.

## Closed (2026-12-06 audit)

In master (#218): `OFFER_ITEM_IDS` / `categoriesOfItems` in the offer schema,
DTO and service; web `offer-item-picker.tsx`.
