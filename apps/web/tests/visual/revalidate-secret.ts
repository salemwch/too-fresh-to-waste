/**
 * The takedown route's bearer (`STORE_PAGE_REVALIDATE_SECRET`) in a
 * real-browser run: playwright.config.ts gives it to the production server,
 * store-page.spec.ts posts it. A test value, never a deployed one.
 */
export const VISUAL_REVALIDATE_SECRET = 'visual-run-revalidate-secret-0123456789abcdef';
