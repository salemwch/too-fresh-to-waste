---
paths:
  - 'apps/web/**/*.ts'
  - 'apps/web/**/*.tsx'
---

# Web Coding Rules

Rules specific to `apps/web`. Architecture is documented in project CLAUDE.md —
these are coding-level decisions only.

1. **No tokens in JavaScript** — auth uses HttpOnly cookies set by backend.
   Never store tokens in localStorage, sessionStorage, or Zustand. Use
   `withCredentials: true` on all API calls.
2. **Routing**: always use next-intl's `useRouter()`, `Link`, `usePathname()`
   from `@/i18n/routing` — they handle locale prefix automatically. Never use
   `next/link` or `next/navigation` directly.
3. **Route protection**: server-side via middleware (Edge JWT verification) +
   client-side via `<AuthGuard>` and `<RoleGuard>` in layout files. Both layers
   are required.
4. **Query keys**: use centralized factory (`dashboardKeys`) for all TanStack
   Query keys. Invalidate via factory, not hardcoded strings.
5. **WebSocket events**: validate all incoming payloads with Zod safe-parse.
   Patch TanStack Query cache for updates, invalidate for new data.
6. **i18n**: 3 locales (en, fr, ar). Arabic is RTL — test layout in both
   directions. Translation keys under `messages/{locale}.json`. Currency: TND
   (Tunisian Dinar).
7. **API service pattern**: thin wrappers around
   `apiClient.get/post/patch/delete`. Response envelope is
   `{ status, message, data, meta }` — extract `response.data.data` for the
   payload.
8. **Token refresh**: handled by AuthProvider (proactive 13min interval +
   reactive 401 interceptor). `performRefreshOnce()` mutex prevents concurrent
   refresh calls. Never add separate refresh logic.
9. **Fonts**: Quicksand (`font-sans`) + Comfortaa (`font-heading`), both with
   Noto Sans Arabic in the stack; RTL pages put Noto first (`lib/font-stacks.ts`
   orders the stack by page direction). Loaded via `next/font/google` in
   `app/[locale]/layout.tsx`. See `DESIGN.md` §3.1. A third face,
   `font-annotation` (Caveat + Aref Ruqaa), is for the hand-drawn marketing
   annotation only (§13.13), never headings or UI text.
10. **Guards show loading state**: AuthGuard and RoleGuard render skeletons
    while `isLoading=true`. Never render protected content before auth state
    resolves.
11. **i18n namespace registration**: Each route group layout (`(merchant)`,
    `(admin)`) uses `pickMessages()` with an explicit namespace list. When
    adding a new translation namespace to `messages/*.json`, you **must** also
    add it to the relevant layout's `*_NAMESPACES` array — otherwise keys render
    as raw `namespace.key` strings on the client. `(marketing)` is per route
    instead: each page wraps its content in `<ClientMessages>` with its entry in
    `MARKETING_ROUTE_NAMESPACES` (`src/i18n/marketing-namespaces.ts`), and the
    layout's provider covers only its own components. Providers replace, not
    merge. `marketing-messages.test.tsx` computes each route's list from its
    client imports and fails until the registry matches.
12. **User-facing errors**: Never expose technical error messages (status codes,
    stack traces, raw exception names) to users. Catch API errors and display a
    translated, human-friendly message. Use the backend's
    `response.data.message` when it's user-appropriate, otherwise use a generic
    fallback from translations.
13. **Parallel translation updates**: When adding or modifying translation keys,
    update **all 3 locale files** (`en.json`, `fr.json`, `ar.json`) in the same
    commit. Never add a key to one locale without adding it to the others.
14. **Dialog over inline for complex UI**: Multi-step or multi-option flows
    (plan selection, payment, confirmations) should use a `<Dialog>` modal, not
    inline expansion. The trigger (button) stays in the page; the flow lives in
    the modal.

## Architecture (moved from CLAUDE.md)

**Framework**: Next.js 15 App Router + React 19 + next-intl 4.7 + Zustand 5 +
TanStack Query 5.

**Provider hierarchy** (app/[locale]/layout.tsx):

```
NextIntlClientProvider → QueryProvider → ThemeProvider → AuthProvider → TooltipProvider → Toaster
```

**Route groups** under `app/[locale]/`:

| Group                   | Purpose                                              | Protection                              |
| ----------------------- | ---------------------------------------------------- | --------------------------------------- |
| `(marketing)`           | Landing, business-signup, coming-soon                | Public                                  |
| `(auth)`                | Login, register, verify-email, forgot/reset-password | Public                                  |
| `(merchant-onboarding)` | Merchant signup flow                                 | Public                                  |
| `(merchant)`            | Dashboard, offers, orders, analytics, settings       | AuthGuard + RoleGuard(MERCHANT)         |
| `(admin)`               | Admin dashboard, users, moderation, settings         | AuthGuard + RoleGuard(ADMIN, MODERATOR) |

**Auth**: HttpOnly cookies (access + refresh tokens set by backend). No tokens
in JS memory. Middleware (Edge): `jose` JWT verification. AuthProvider:
rehydrates via `GET /auth/me`, proactive refresh every 13min, cross-tab sync.

**State**: Zustand stores (`useAuthStore`, `useNotificationStore`). TanStack
Query with centralized query key factories (`dashboardKeys`).

**API client**: Axios with `withCredentials: true`. 401 interceptor triggers
refresh + retry. Refresh mutex prevents concurrent refresh calls.

**i18n**: Locales `en` (default), `fr`, `ar` (RTL). Currency: TND.

**Real-time**: Socket.IO for merchant order notifications. Zod-validates
incoming events. Patches TanStack Query cache on updates.

### Web layout

Dashboard layouts: `fixed inset-0` (not `h-screen`) on the outermost wrapper.
`min-h-0` is required on both the flex row and the `main`, or the scroll
container never forms.

```tsx
<div className='fixed inset-0 flex flex-col bg-background'>
  <Header />
  <div className='flex flex-1 min-h-0 overflow-hidden'>
    <Sidebar />
    <main className='flex-1 overflow-y-auto overscroll-contain min-h-0'>
      {children}
    </main>
  </div>
</div>
```
