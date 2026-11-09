// The `@sentry/nextjs` root export is deprecated for build config and goes in v11.
const { withSentryConfig } = require('@sentry/nextjs/config');
const createNextIntlPlugin = require('next-intl/plugin');

const { buildContentSecurityPolicy } = require('./content-security-policy');
const { IMAGE_REMOTE_PATTERNS } = require('./image-remote-patterns');
const { polyfillUploadIgnorePatterns } = require('./sentry-source-map-ignore');

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// Extract origin from API URL for CSP connect-src.
// In proxy mode NEXT_PUBLIC_API_URL is relative ("/api/v1"), so we
// fall back to NEXT_PUBLIC_WS_URL (always the real backend origin).
function getBackendUrl() {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || '';
  try {
    return new URL(apiUrl).origin;
  } catch {
    // Relative API URL (proxy mode) — use WS URL as the backend origin
    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3000';
    try {
      // NEXT_PUBLIC_WS_URL may be ws:// or wss://; the HTTP origin of the same
      // host is what the API and its images are served from.
      const url = new URL(wsUrl);
      const protocol =
        url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
      return `${protocol}//${url.host}`;
    } catch {
      return 'http://localhost:3000';
    }
  }
}

function getApiOrigin() {
  return getBackendUrl();
}

function getApiWsOrigin() {
  const origin = getBackendUrl();
  try {
    const url = new URL(origin);
    const proto = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${url.host}`;
  } catch {
    return 'ws://localhost:3000';
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // React strict mode for better practices
  reactStrictMode: true,

  /*
   * React Compiler (stable, v1.0.0).
   *
   * Auto-memoises components and hooks at build time, so a value only
   * recomputes when its inputs actually change. This app has 149 client
   * components and hand-written memoisation in just 26 files - the other ~123
   * re-render whenever their parent does.
   *
   * Safe to enable here specifically because the ESLint work in 6c3fd90b
   * already fixed all 33 react-hooks violations. The compiler silently skips
   * any component it cannot prove safe, so those fixes are what turn this from
   * near-no-op into real coverage.
   *
   * Babel transform rather than experimental.turbopackRustReactCompiler: the
   * Rust port is faster but experimental, and this decides what ships to
   * production. Re-evaluate when it becomes the default.
   */
  reactCompiler: true,

  // Runs after compilation and before Sentry's own source-map upload, which
  // reads `sentryOptions` at that point. Skips Next's polyfill bundle, which
  // has no source map (sentry-source-map-ignore.js).
  compiler: {
    runAfterProductionCompile: ({ distDir }) => {
      sentryOptions.sourcemaps.ignore.push(...polyfillUploadIgnorePatterns(distDir));
      return Promise.resolve();
    },
  },

  /*
   * No `eslint` key here.
   *
   * Next 16 removed it along with `next lint`, and warns "Invalid next.config.js
   * options detected" if it is left in place. It held
   * `ignoreDuringBuilds: true`, which is now the only behaviour available:
   * `next build` no longer runs ESLint at all. Linting is a separate gate
   * (`pnpm lint`, and the CI job), so nothing is lost by dropping it.
   */

  // Performance
  compress: true,

  // Image optimization
  images: {
    formats: ['image/avif', 'image/webp'],
    qualities: [25, 50, 75, 85, 100],
    deviceSizes: [360, 640, 768, 1024, 1280, 1536],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 86400, // 1 day — optimized images are immutable until the source changes
    // One list, shared with the Heroes Wall's photo check: see the module.
    remotePatterns: IMAGE_REMOTE_PATTERNS.map(pattern => ({ ...pattern })),
  },

  // Output mode (standalone requires admin on Windows for symlinks)
  // output: 'standalone', // Enable for Docker deployment

  // Disable x-powered-by header
  poweredByHeader: false,

  // Trailing slash preference
  trailingSlash: false,

  // Allow local network IPs to access the Next.js dev server without
  // cross-origin warnings (Next.js 15+ requirement).
  // Set DEV_ALLOWED_ORIGINS to a comma-separated list of IPs/hostnames.
  ...(process.env.NODE_ENV === 'development' && {
    allowedDevOrigins: (process.env.DEV_ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  }),

  /*
   * Permanent redirects for routes that have been removed.
   *
   * `/business-signup` was a marketing page whose only action was a mailto:
   * link. It was in the sitemap, so it is indexed and will have inbound links;
   * deleting it without a redirect turns every one of those into a 404 and
   * throws away whatever authority the URL had earned. 308 tells Google to
   * transfer that to the real signup instead.
   *
   * Both forms are listed because next-intl serves the locale-prefixed URL
   * while a bare path can still arrive from an old link or a typed address.
   */
  async redirects() {
    return [
      {
        source: '/business-signup',
        destination: '/merchant-signup',
        permanent: true,
      },
      {
        source: '/:locale(en|fr|ar)/business-signup',
        destination: '/:locale/merchant-signup',
        permanent: true,
      },
    ];
  },

  // Security headers
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    return [
      {
        // Android App Links verification — must be plain JSON, no restrictive headers
        source: '/.well-known/assetlinks.json',
        headers: [
          { key: 'Content-Type', value: 'application/json' },
          { key: 'Cache-Control', value: 'public, max-age=3600' },
        ],
      },
      {
        // iOS Universal Links: the file has no extension, so without this it is
        // served as application/octet-stream; Apple expects JSON.
        source: '/.well-known/apple-app-site-association',
        headers: [
          { key: 'Content-Type', value: 'application/json' },
          { key: 'Cache-Control', value: 'public, max-age=3600' },
        ],
      },
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on',
          },
          // HSTS must only be sent over a real HTTPS connection in production.
          // Sending it in dev (over HTTP on an IP) causes the browser to cache
          // the domain as HTTPS-only, breaking future HTTP redirects.
          ...(isProd
            ? [
                {
                  key: 'Strict-Transport-Security',
                  value: 'max-age=63072000; includeSubDomains; preload',
                },
              ]
            : []),
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            // strict-origin-when-cross-origin: sends full URL for same-origin,
            // origin-only for cross-origin HTTPS→HTTPS, nothing for HTTPS→HTTP.
            // Eliminates the "origin-when-cross-origin ignored for cross-site
            // request" browser console noise produced by the previous value.
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            // Disable credential/identity APIs (prevents Chrome Android FedCM
            // prompt triggered by Google Analytics loading Google Identity scripts).
            // geolocation=(self): allow only same-origin GPS requests.
            // identity-credentials-get=(): block FedCM sign-in prompts.
            // publickey-credentials-get=(): block WebAuthn/passkey prompts.
            value:
              'camera=(), microphone=(), geolocation=(self), identity-credentials-get=(), publickey-credentials-get=()',
          },
          {
            // Isolates the top-level browsing context from cross-origin documents,
            // except pop-ups this page opens itself: the Sign In With Google
            // button signs in through a Google pop-up, which plain same-origin
            // cuts off (https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid#cross_origin_opener_policy).
            // Site-wide, not per route: COOP is fixed per document, and /login is
            // usually reached by a client-side navigation. FedCM stays blocked
            // below (Permissions-Policy): the button's FedCM mode is opt-in and
            // left off, so the March prompt suppression still holds.
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
          {
            key: 'Content-Security-Policy',
            // Built per environment; see content-security-policy.js.
            value: buildContentSecurityPolicy({
              isDev: !isProd,
              apiOrigin: getApiOrigin(),
              wsOrigin: getApiWsOrigin(),
            }),
          },
        ],
      },
    ];
  },

  // Environment variables
  env: {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_WS_URL: process.env.NEXT_PUBLIC_WS_URL,
  },

  // API proxy rewrite: browser calls /api/* (same-origin, no CORS headers needed).
  // Vercel edge forwards to the actual backend; cookies flow through unchanged.
  //
  // Uses NEXT_PUBLIC_WS_URL (always the real backend origin) as the destination,
  // so the rewrite works even when NEXT_PUBLIC_API_URL is a relative path (/api/v1).
  //
  // ACTIVATE proxy mode on Vercel:
  //   NEXT_PUBLIC_API_URL  = /api/v1            ← Axios uses relative paths
  //   NEXT_PUBLIC_WS_URL   = https://api.toofreshtowaste.com  ← rewrite destination + Socket.IO
  //
  // Production runs proxy mode (verified 2026-10-15: the live bundle's axios
  // baseURL is "/api/v1"). Set API_PROXY_SECRET on Vercel and the same value
  // as TRUSTED_PROXY_SECRET on the API, or every visitor shares Vercel's
  // address for rate limits (src/lib/api-proxy-headers.ts).
  //
  // Direct mode (no Vercel rewrite needed):
  //   NEXT_PUBLIC_API_URL  = https://api.toofreshtowaste.com/api/v1
  //   NEXT_PUBLIC_WS_URL   = https://api.toofreshtowaste.com
  async rewrites() {
    const backendUrl = process.env.NEXT_PUBLIC_WS_URL;
    if (!backendUrl) return [];
    return [
      {
        source: '/api/:path*',
        destination: `${backendUrl}/api/:path*`,
      },
      {
        source: '/socket.io/:path*',
        destination: `${backendUrl}/socket.io/:path*`,
      },
    ];
  },

  // Transpile workspace packages
  transpilePackages: ['@foodwaste/ui', '@foodwaste/shared'],

  // Generate source maps for all production bundles so Sentry can upload them.
  // hideSourceMaps:true in withSentryConfig strips the public //# sourceMappingURL
  // references, so end users cannot download the maps from the deployed bundle.
  productionBrowserSourceMaps: true,

  // Experimental features
  experimental: {
    // Only packages Next does not already optimize: lucide-react, date-fns,
    // recharts and lodash-es are on its built-in list (next/dist/server/config.js).
    optimizePackageImports: ['framer-motion'],
    // Generate source maps for server-side bundles so Sentry can upload them.
    // Fixes "could not determine a source map reference" upload warnings.
    serverSourceMaps: true,
  },
};

const sentryOptions = {
  // Sentry CLI org + project — set via Vercel env vars or CI secrets
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,

  // Only print Sentry output when running in CI (not on every local build)
  silent: !process.env.CI,

  // Upload a wider set of source maps for cleaner stack traces
  widenClientFileUpload: true,

  // Proxy Sentry events through /monitoring route so ad-blockers can't drop them.
  // Browser → /monitoring (same-origin) → Sentry ingest (server-side).
  // No CSP changes needed.
  tunnelRoute: '/monitoring',

  // Keep source maps off the client bundle (security: hides your source)
  hideSourceMaps: true,

  // Tree-shake Sentry logger statements from production bundle - for webpack
  // builds only. This app builds with Turbopack, where Sentry says tree-shaking
  // options "are not supported", and it strips nothing: measured 2026-10-19,
  // 93 `DEBUG_BUILD &&` sites still in the first-load chunks. Defining
  // `__SENTRY_DEBUG__: false` through `compiler.define` does not help either:
  // the flag is replaced, but every site reads it off another module's
  // exports, which Turbopack does not inline, so nothing becomes dead code.
  // Kept for a webpack build. disableLogger was deprecated in favour of it.
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },

  // Filled in after compilation; see compiler.runAfterProductionCompile.
  sourcemaps: {
    ignore: [],
  },
};

module.exports = withSentryConfig(withNextIntl(nextConfig), sentryOptions);
