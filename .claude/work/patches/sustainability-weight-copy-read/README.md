# Moved out of PR B (owner, 2026-11-08)

The sustainability pipeline's read of the weight copied onto the order line
(`items.estimatedWeight`), and the three real-MongoDB tests that proved it.

Moved because it is a partial fix: title, description, type and category are
still read from the live offer, so an edit can still restate a past order. It
belongs with the historical sustainability integrity PR, which captures all the
impact inputs at order creation.

- `analytics.service.diff`: the pipeline change, as `git diff` against
  `60c17877`.
- `order-item-offer-copy.integration.spec.ts.txt`: the spec as it was, with its
  `describe('the sustainability figures')` block (the last one) and the
  `AnalyticsService` setup in `beforeAll`.

Apply with
`git apply .claude/work/patches/sustainability-weight-copy-read/analytics.service.diff`.
