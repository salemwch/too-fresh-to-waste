/**
 * The only namespaces the root `NextIntlClientProvider` carries
 * (`app/[locale]/layout.tsx`): what renders above the route groups' own
 * providers. Kept to the failure page, so every page's HTML stays small.
 */
export const ROOT_NAMESPACES = ['chunkError'] as const;
