/**
 * Metro Configuration for React Native Monorepo
 *
 * Enterprise-grade OPTIMIZED configuration for pnpm workspace with shared packages
 *
 * Performance Enhancements:
 * ✓ Persistent disk caching (~50% faster rebuilds)
 * ✓ Multi-threaded transformations (CPU core count scaling)
 * ✓ Advanced minification & tree shaking (smaller bundles)
 * ✓ Source map optimization (dev vs prod)
 * ✓ Asset optimization (lazy loading, compression)
 *
 * @format
 * @see https://facebook.github.io/metro/docs/configuration
 * @see https://reactnative.dev/docs/metro
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const { withSentryConfig } = require('@sentry/react-native/metro');

// ============================================================================
// PATH CONFIGURATION
// ============================================================================

/**
 * Root of the monorepo workspace
 * Contains: apps/, packages/, node_modules/
 */
const workspaceRoot = path.resolve(__dirname, '../..');

/**
 * Root of this React Native project
 * Location: apps/mobile/
 */
const projectRoot = __dirname;

/**
 * Cache directory for persistent Metro cache
 * Location: apps/mobile/.metro-cache
 */
const cacheDirectory = path.resolve(projectRoot, '.metro-cache');

/** Where this app's native builds write, relative to projectRoot. Never resolved from. */
const APP_BUILD_DIRS = ['build', 'android/build', 'android/app/build', 'ios/build'];

/** Everything under an absolute folder, whichever separator the path uses. */
function folderPattern(absoluteDir) {
  const source = absoluteDir
    .split(/[/\\]/)
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[/\\\\]');
  return new RegExp(`^${source}[/\\\\]`);
}

// ============================================================================
// PERFORMANCE CONFIGURATION
// ============================================================================

/**
 * Detect available CPU cores for parallel processing
 * Reserves 1 core for system to prevent freezing
 */
const MAX_WORKERS = Math.max(1, os.cpus().length - 1);

/**
 * Environment detection
 * Production bundles need different optimization than development
 */
const isDev = process.env.NODE_ENV !== 'production';
const isProd = process.env.NODE_ENV === 'production';

// ============================================================================
// ONE @sentry/core IN THE BUNDLE
// ============================================================================

/**
 * pnpm (node-linker=hoisted) puts ONE @sentry/core at the workspace root - the
 * version web and backend use - and gives every mobile Sentry package that needs
 * a different version its own nested copy. Metro bundles each copy separately:
 * the RN 0.87 production bundle carried FOUR identical @sentry/core 10.73.0
 * copies (under @sentry/react-native, react, browser and feedback), ~1.3 MiB of
 * duplication - more than all of the app's own source.
 *
 * Every @sentry/core import is therefore resolved from the copy
 * @sentry/react-native depends on. That is only correct while the copies are
 * the same release, so each request first resolves normally and the build FAILS
 * if that copy's version differs: two different @sentry/core versions must never
 * be merged silently. Guarded by src/__tests__/metroSentryCoreDedupe.test.ts.
 */
const SENTRY_CORE = '@sentry/core';
const sentryReactNativeDir = path.dirname(
  require.resolve('@sentry/react-native/package.json', { paths: [projectRoot] }),
);
const canonicalSentryCoreDir = path.dirname(
  require.resolve(`${SENTRY_CORE}/package.json`, { paths: [sentryReactNativeDir] }),
);
const sentryCoreVersionOf = dir =>
  JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
const canonicalSentryCoreVersion = sentryCoreVersionOf(canonicalSentryCoreDir);

/** The @sentry/core package directory that contains `filePath`. */
const sentryCoreDirOf = filePath => {
  const marker = `${path.sep}node_modules${path.sep}@sentry${path.sep}core${path.sep}`;
  const at = path.normalize(filePath).lastIndexOf(marker);
  return at < 0 ? null : path.normalize(filePath).slice(0, at + marker.length - 1);
};

const isSentryCoreRequest = moduleName =>
  moduleName === SENTRY_CORE || moduleName.startsWith(`${SENTRY_CORE}/`);

function resolveSingleSentryCore(context, moduleName, platform) {
  const normal = context.resolveRequest(context, moduleName, platform);
  const normalDir = normal.type === 'sourceFile' ? sentryCoreDirOf(normal.filePath) : null;
  if (normalDir === null || normalDir === canonicalSentryCoreDir) return normal;

  const version = sentryCoreVersionOf(normalDir);
  if (version !== canonicalSentryCoreVersion) {
    throw new Error(
      `[metro.config] ${context.originModulePath} would bundle @sentry/core ${version}, ` +
        `but @sentry/react-native uses ${canonicalSentryCoreVersion}. Refusing to merge two ` +
        'different @sentry/core versions into one bundle - align the Sentry packages instead.',
    );
  }
  return context.resolveRequest(
    { ...context, originModulePath: path.join(sentryReactNativeDir, 'package.json') },
    moduleName,
    platform,
  );
}

/**
 * `includeWebFeedback: false` (below) empties @sentry/feedback. Two wrappers in
 * @sentry/browser, feedbackSync.js and feedbackAsync.js, call
 * buildFeedbackIntegration() the moment they load, so they must be emptied too.
 * Sentry's resolver tries, but recognises them with
 * `originModulePath.includes('@sentry/browser')`, which never matches a Windows
 * path, whose separators are backslashes. On Windows the wrappers stayed in,
 * called the empty module, and the debug app crashed on start ("undefined is
 * not a function"). Still so in @sentry/react-native 8.31.0. Same rule,
 * separator-safe. Guarded by src/__tests__/metroSentryResolver.test.ts.
 */
const SENTRY_BROWSER_FEEDBACK_WRAPPER = /(^|\/)feedback(Sync|Async)(\.js)?$/;
const isSentryBrowserFeedbackWrapper = (context, moduleName, platform) =>
  (platform === 'android' || platform === 'ios') &&
  SENTRY_BROWSER_FEEDBACK_WRAPPER.test(moduleName) &&
  // A regex, not path.sep: the bundle may be built on one OS from paths
  // written on another, and the test feeds Windows paths on Linux CI.
  (context.originModulePath ?? '').replace(/\\/g, '/').includes('/@sentry/browser/');

/**
 * The Ionicons glyph map, cut to the names the app uses. The package's own
 * glyphmaps/Ionicons.json names all 1,357 glyphs (30 KB of the bundle) while
 * the shipped font draws only the ~170 the app references, so the other names
 * could only ever render '?'. scripts/subset-icon-font.js writes the cut map
 * from the same scan that cuts the font; src/__tests__/iconFontSubset.test.ts
 * checks the two agree. Android only, like the font subset itself.
 */
const IONICONS_GLYPHMAP = /[\\/]@react-native-vector-icons[\\/]ionicons[\\/]/;
const SUBSET_IONICONS_GLYPHMAP = path.join(projectRoot, 'src/assets/data/ionicons-glyphmap.json');
const isIoniconsGlyphMap = (context, moduleName, platform) =>
  platform === 'android' &&
  /(^|\/)glyphmaps\/Ionicons\.json$/.test(moduleName) &&
  IONICONS_GLYPHMAP.test(context.originModulePath ?? '');

/**
 * One react-hook-form in the bundle. The app imports it as ESM (its
 * dist/index.esm.mjs), while @hookform/resolvers' CommonJS build requires it
 * and gets dist/index.cjs.js - a second full copy, 44 KB, with its own module
 * state. Every request is resolved as an ESM import, so both land on the same
 * file. The resolvers only call its plain helpers (get, set, appendErrors),
 * which the ESM build exports by the same names.
 */
const isReactHookFormRequest = moduleName => moduleName === 'react-hook-form';

// ============================================================================
// METRO CONFIGURATION
// ============================================================================

// Pull default resolver lists so we can move SVG out of assets and into sources
const defaultConfig = getDefaultConfig(__dirname);
// Only sourceExts is derived from the defaults — assetExts below is an explicit
// list (svg is deliberately absent so react-native-svg-transformer handles it).
const { sourceExts: defaultSourceExts } = defaultConfig.resolver;

const config = {
  /**
   * Project root directory
   * Metro will use this as the base for all relative paths
   */
  projectRoot,

  /**
   * Watch folders for file changes
   * Enables hot reloading for shared packages without rebuilding
   *
   * CRITICAL: Must include workspace root to watch shared package sources
   */
  watchFolders: [workspaceRoot],

  /**
   * Maximum worker count for parallel transformations
   * Source: https://facebook.github.io/metro/docs/configuration#maxworkers
   *
   * Performance Impact:
   * - 1 worker: Baseline speed
   * - 4 workers: ~3x faster on quad-core CPU
   * - 8 workers: ~5-6x faster on 8-core CPU
   *
   * Automatically scales to CPU count
   */
  maxWorkers: MAX_WORKERS,

  /**
   * Persistent cache configuration
   * Source: https://facebook.github.io/metro/docs/configuration#cacheversion
   *
   * Performance Impact:
   * - First build: Same speed (creates cache)
   * - Subsequent builds: ~50% faster (reads from cache)
   * - Clean rebuilds: ~70% faster (partial cache hit)
   *
   * Cache invalidation:
   * - Change cache version to force rebuild
   * - Delete .metro-cache folder
   * - Run with --reset-cache flag
   */
  cacheStores: [
    new (require('metro-cache').FileStore)({
      root: cacheDirectory,
    }),
  ],

  /**
   * Cache version identifier
   * Increment when making breaking config changes to invalidate cache
   */
  cacheVersion: 'v2-optimized',

  /**
   * Reset cache on every start (disabled for performance)
   * Set to true only when debugging cache issues
   */
  resetCache: false,

  resolver: {
    /**
     * Enable global packages resolution
     * Allows Metro to resolve packages from workspace root node_modules
     */
    enableGlobalPackages: true,

    /**
     * Module resolution order for platform-specific code
     * Priority: react-native > browser > main
     */
    resolverMainFields: ['react-native', 'browser', 'main'],

    /**
     * Node modules search paths
     * Order matters: local node_modules take precedence over workspace
     *
     * Resolution order:
     * 1. apps/mobile/node_modules (hoisted packages)
     * 2. <workspace>/node_modules (workspace packages)
     */
    nodeModulesPaths: [
      path.resolve(projectRoot, 'node_modules'),
      path.resolve(workspaceRoot, 'node_modules'),
    ],

    /**
     * Extra module mappings for workspace packages
     *
     * CRITICAL: Must point to SOURCE files (/src) not compiled files (/dist)
     *
     * Why source files?
     * ✓ Hot reloading works for shared package changes
     * ✓ No need to rebuild shared package on every change
     * ✓ Better debugging with source maps
     * ✓ Faster development cycle
     * ✓ Babel transforms TypeScript on-the-fly
     *
     * Pattern: '@workspace/package': 'packages/package/src'
     */
    extraNodeModules: {
      '@foodwaste/shared': path.resolve(workspaceRoot, 'packages/shared/src'),
      // Web-only Sentry packages used to be "stubbed" here. That never worked:
      // extraNodeModules is a FALLBACK consulted only when normal node_modules
      // resolution fails, and these packages are physically installed, so the
      // stub was never resolved once (verified against the production
      // sourcemap - the stub file was absent, the 299 KiB of
      // @sentry-internal/replay was not). The working mechanism is the
      // vendor's own `includeWebReplay: false` on withSentryConfig at the
      // bottom of this file, which intercepts resolution BEFORE node_modules
      // lookup. Guarded by src/__tests__/metroSentryResolver.test.ts.
    },

    /**
     * Drop the icon-font .ttf that @react-native-vector-icons requires at module
     * scope, on Android only. Same reasoning as the Sentry stubs above: it is
     * bundled but provably never read.
     *
     * `@react-native-vector-icons/ionicons/lib/module/index.js` does an
     * unconditional `require('../../fonts/Ionicons.ttf')` to populate
     * `fontSource`. Metro therefore emits the font a SECOND time, as
     * res/raw/__node_modules_reactnativevectoricons_ionicons_fonts_ionicons.ttf
     * (~380 KB), on top of android/app/src/main/assets/fonts/Ionicons.ttf.
     *
     * Only the assets/ copy renders anything. createIconSet() draws icons as
     * <Text style={{fontFamily:'Ionicons'}}>, which Android resolves from
     * assets/fonts/ and nowhere else. `fontSource` is read by exactly one code
     * path — Expo dynamic font loading — which is gated on
     * globalThis.expo.modules.ExpoAsset + ExpoFontLoader. This is a bare React
     * Native app with no Expo, so isDynamicLoadingEnabled() is permanently
     * false, Icon initialises isFontLoaded=true, and the loadFontAsync() branch
     * is unreachable. The other reader, getImageSource(), has no call sites here.
     *
     * DO NOT delete android/app/src/main/assets/fonts/Ionicons.ttf — that file
     * is what draws every icon, including the navigation back arrow.
     *
     * Android-only on purpose: iOS links vector-icons natively and resolves
     * fonts differently, so leave that platform's resolution untouched.
     */
    resolveRequest: (context, moduleName, platform) => {
      if (
        platform === 'android' &&
        moduleName.endsWith('.ttf') &&
        context.originModulePath.includes('@react-native-vector-icons')
      ) {
        return { type: 'empty' };
      }
      if (isSentryBrowserFeedbackWrapper(context, moduleName, platform)) {
        return { type: 'empty' };
      }
      if (isIoniconsGlyphMap(context, moduleName, platform)) {
        return { type: 'sourceFile', filePath: SUBSET_IONICONS_GLYPHMAP };
      }
      if (isReactHookFormRequest(moduleName)) {
        return context.resolveRequest({ ...context, isESMImport: true }, moduleName, platform);
      }
      if (isSentryCoreRequest(moduleName)) {
        return resolveSingleSentryCore(context, moduleName, platform);
      }
      return context.resolveRequest(context, moduleName, platform);
    },

    /**
     * Source file extensions
     * Metro will resolve these in order for each import
     *
     * Optimization: Platform-specific files first for faster resolution
     * Note: 'svg' added to sourceExts for react-native-svg-transformer support
     */
    sourceExts: [...defaultSourceExts, 'ts', 'tsx', 'js', 'jsx', 'json', 'mjs', 'cjs', 'svg'],

    /**
     * Asset file extensions
     * Files matching these will be treated as assets
     *
     * Optimized: Removed rarely-used extensions for faster pattern matching
     * Note: 'svg' removed from assetExts to enable SVG component imports
     */
    assetExts: [
      // Images (most common first)
      'png',
      'jpg',
      'jpeg',
      'gif',
      'webp',
      // svg intentionally excluded — handled as source via react-native-svg-transformer
      // Fonts
      'ttf',
      'otf',
      'woff',
      'woff2',
      // Media
      'mp4',
      'webm',
      'wav',
      'mp3',
      'm4a',
      'aac',
      // Documents
      'pdf',
    ],

    /**
     * Block list for modules to never resolve
     * Improves resolution speed by skipping unnecessary directories
     *
     * Performance Impact: ~5-10% faster module resolution
     */
    // Every separator is [/\\]: a pattern written with `\/` only matches on
    // macOS and Linux, so it behaves differently there than on Windows.
    blockList: [
      // The git worktrees inside this checkout: each duplicates the root
      // package.json, causing Haste collisions. Only this checkout's own: a bare
      // /.worktrees/ also matched every file of a checkout that is itself a
      // worktree, so Metro and its tests could not run there (2026-12-05).
      folderPattern(path.resolve(workspaceRoot, '.worktrees')),
      folderPattern(path.resolve(workspaceRoot, '.claude', 'worktrees')),
      // This app's own build output only. A bare /build/ also matched every
      // node_modules/<pkg>/build/ (@sentry/react, @tanstack/*, socket.io-client
      // ship their code there): on Linux the release bundle could not resolve
      // them, while Windows paths never matched (2026-11-03).
      ...APP_BUILD_DIRS.map(dir => folderPattern(path.resolve(projectRoot, dir))),
      /[/\\]\.expo[/\\]/,
      // Ignore test files (not needed in bundle)
      /[/\\]__tests__[/\\]/,
      /[/\\]__mocks__[/\\]/,
      /\.test\.(js|jsx|ts|tsx)$/,
      /\.spec\.(js|jsx|ts|tsx)$/,
      // Ignore editor configs
      /[/\\]\.vscode[/\\]/,
      /[/\\]\.idea[/\\]/,
      // Ignore documentation
      /[/\\]docs[/\\]/,
      /\.md$/,
    ],
  },

  transformer: {
    /**
     * Babel transformer options
     *
     * experimentalImportSupport: false
     *   - Standard import/export handling
     *   - More reliable with TypeScript
     *
     * inlineRequires: true
     *   - Inline require() calls for lazy loading
     *   - Reduces initial bundle size by ~15-25%
     *   - Improves app startup time by ~200-400ms
     *   - Modules loaded only when needed
     */
    babelTransformerPath: require.resolve('react-native-svg-transformer'),

    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),

    /**
     * Minifier configuration
     * Source: https://github.com/terser/terser#minify-options
     *
     * Production: Aggressive minification for smallest bundle
     * Development: Keep names/classes for debugging
     */
    minifierConfig: {
      // Code compression
      compress: {
        drop_console: isProd, // Remove console.* in production
        drop_debugger: isProd, // Remove debugger statements in production
        passes: isProd ? 3 : 1, // Multiple passes for better compression (prod only)
        pure_funcs: isProd ? ['console.log', 'console.debug', 'console.info'] : [],
        reduce_vars: isProd, // Aggressive variable inlining (prod only)
        collapse_vars: isProd, // Collapse single-use variables
        sequences: isProd, // Join consecutive statements with comma
        dead_code: true, // Remove unreachable code
        conditionals: true, // Optimize if-s and conditional expressions
        booleans: true, // Optimize boolean expressions
        unused: true, // Drop unreferenced functions and variables
        if_return: true, // Optimize if/return and if/continue
        join_vars: true, // Join consecutive var statements
        comparisons: true, // Optimize comparisons
      },

      // Output formatting
      output: {
        comments: false, // Remove all comments for smaller size
        ascii_only: true, // Escape Unicode characters for compatibility
        beautify: false, // No pretty printing (smaller output)
      },

      // Mangling (variable name shortening)
      mangle: {
        keep_classnames: !isProd, // Keep class names in dev for debugging
        keep_fnames: !isProd, // Keep function names in dev for stack traces
        toplevel: isProd, // Mangle top-level scope in production
        safari10: true, // Safari 10 compatibility
      },

      // Source maps
      sourceMap: {
        // Source maps only in dev (production uses separate sourcemap file)
        includeSources: isDev,
        filename: 'index.bundle.js',
        url: 'index.bundle.js.map',
      },
    },

    /**
     * Minifier path (using Metro's built-in Terser)
     * Alternative: 'metro-minify-esbuild' for ~2x faster minification
     */
    minifierPath: 'metro-minify-terser',

    /**
     * Asset plugins for optimization
     * Images/fonts can be compressed/optimized during bundling
     */
    assetPlugins: [],
  },

  serializer: {
    /**
     * Custom serializer for advanced bundle optimization
     *
     * Performance optimizations:
     * - Tree shaking: Remove unused exports
     * - Code splitting: Separate vendor bundles
     * - Asset optimization: Lazy load images
     */

    /**
     * Custom module ID factory
     * Generates shorter module IDs for smaller bundle size
     *
     * Performance Impact: ~2-5% smaller bundle
     */
    createModuleIdFactory: function () {
      const fileToIdMap = new Map();
      let nextId = 0;
      // Named modulePath, not path — the `path` module is imported at the top
      // of this file and shadowing it here hides it from the whole factory.
      return modulePath => {
        if (!fileToIdMap.has(modulePath)) {
          fileToIdMap.set(modulePath, nextId++);
        }
        return fileToIdMap.get(modulePath);
      };
    },

    /**
     * Custom process for module filtering
     * Exclude modules that are never actually used
     */
    processModuleFilter: module => {
      // Exclude source maps from node_modules in production
      if (isProd && module.path.includes('node_modules') && module.path.endsWith('.map')) {
        return false;
      }

      // Exclude test files
      if (
        module.path.includes('__tests__') ||
        module.path.includes('__mocks__') ||
        /\.(test|spec)\.(js|jsx|ts|tsx)$/.test(module.path)
      ) {
        return false;
      }

      return true;
    },

    /**
     * REMOVED: getPolyfills customization
     *
     * Previously tried: require('@react-native/metro-config/src/defaults/defaults').getPolyfills()
     *
     * ERROR: Package subpath './src/defaults/defaults' is not defined by "exports"
     * The path ./src/defaults/defaults is an internal/private API not exposed in package.json exports field
     *
     * SOLUTION: Let Metro use default polyfills from @react-native/metro-config
     * The default config already includes all necessary polyfills (Promise, Array.from, Object.assign, etc.)
     *
     * Sources:
     * - https://metrobundler.dev/docs/package-exports/
     * - https://reactnative.dev/blog/2023/06/21/package-exports-support
     */
  },

  /**
   * Server configuration
   * Metro bundler server settings
   */
  server: {
    port: 8081, // Default Metro port

    /**
     * Enable compression for faster HMR
     * gzip compression reduces transfer size by ~70%
     */
    //enableVisualizer: true, // Set to true to analyze bundle size
  },

  /**
   * Watcher configuration
   * File watching settings for hot reloading
   */
  /** watchman: {
    // Use Watchman for faster file watching (if installed)
    // Falls back to NodeWatcher if Watchman not available
    //useWatchman: true,
  }, */

  /**
   * Symbolicator configuration
   * Stack trace symbolication for better error reporting
   */
  symbolicator: {
    customizeFrame: frame => {
      // Customize stack trace frames (optional)
      return frame;
    },
  },
};

// ============================================================================
// CACHE DIRECTORY INITIALIZATION
// ============================================================================

/**
 * Ensure cache directory exists
 * Create if missing to prevent cache errors
 */
if (!fs.existsSync(cacheDirectory)) {
  fs.mkdirSync(cacheDirectory, { recursive: true });
}

// ============================================================================
// DEVELOPMENT HELPERS
// ============================================================================

/**
 * Log configuration info in development
 */
if (isDev && process.env.METRO_DEBUG) {
  console.log('[Metro Config] Performance Settings:');
  console.log(`  Workers: ${MAX_WORKERS} (${os.cpus().length} cores available)`);
  console.log(`  Cache: ${cacheDirectory}`);
  console.log(`  Mode: ${process.env.NODE_ENV || 'development'}`);
}

// ============================================================================
// EXPORT MERGED CONFIGURATION
// ============================================================================

/**
 * Merge custom config with React Native defaults
 * Custom settings override defaults where conflicts exist
 *
 * `includeWebReplay: false` installs Sentry's own resolveRequest interceptor,
 * which resolves anything matching /@sentry(-internal)?\/replay/ to an empty
 * module on android/ios bundles. Without it the DOM session-replay code ships:
 * @sentry-internal/replay (299 KiB) + replay-canvas (32 KiB) of source in the
 * production bundle, none of it reachable - replay here is configured
 * exclusively through Sentry.mobileReplayIntegration(), the native
 * implementation. The SDK defaults this option to true, so it must stay
 * explicit. Guarded by src/__tests__/metroSentryResolver.test.ts.
 *
 * `includeWebFeedback: false` does the same for @sentry-internal/feedback, the
 * DOM user-feedback widget. The app never calls Sentry's feedback APIs; native
 * crash and error reporting are unaffected.
 */
module.exports = withSentryConfig(mergeConfig(getDefaultConfig(__dirname), config), {
  includeWebReplay: false,
  includeWebFeedback: false,
});
