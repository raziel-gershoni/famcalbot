// eslint-disable-next-line @typescript-eslint/no-require-imports -- next.config.js is a CommonJS config file
const { withSentryConfig } = require('@sentry/nextjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- next.config.js is a CommonJS config file
const withNextIntl = require('next-intl/plugin')();

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',

  // Kept out of the bundle: opusscript loads a .wasm binary from disk at runtime, and geo-tz reads its zone map from its
  // own data/ folder (bundled, it looks in the wrong folder and throws ENOENT), and the CAMS reader loads its WebAssembly
  // from its own package folder (GPL-2.0: it stays on the server), and geotiff (the height map abroad, world-heights.ts)
  // loads its decoders by dynamic import, which the bundle would rename
  serverExternalPackages: ['opusscript', '@resvg/resvg-js', 'geo-tz', '@openmeteo/file-reader', '@openmeteo/file-format-wasm', 'geotiff'],

  // The Israel height map (src/services/zmanim/heights.ts reads it from data/ at run time): traced into the standalone image
  outputFileTracingIncludes: {
    '/*': ['./data/israel-heights-3s.i16.br'],
  },

  // Enable experimental features for App Router
  experimental: {
    serverActions: {
      bodySizeLimit: '2mb',
    },
  },

  // Disable type checking during build (we'll do it separately)
  typescript: {
    ignoreBuildErrors: false,
  },

  // Environment variables available to the client
  env: {
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
  },

  poweredByHeader: false,

  // The notification program (public/sw.js, web push spec 2026-11-05 §3.3): never held by an HTTP cache, nor by Cloudflare in
  // front of the app, so a fix to it reaches every browser at its next check. Next serves public/ files after these rules.
  async headers() {
    return [
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] },
    ];
  },

  // The old How it works page is now the landing's section (public website spec 2026-10-28 §3.3): a permanent redirect
  // in the visitor's language, in one hop (English unprefixed). Before the proxy, so no locale redirect comes first.
  // The locales are i18n/routing.ts's; scripts/smoke-site-pages.ts keeps this list equal to them.
  async redirects() {
    return [
      // The old host moves to the new one with its path and query (rebrand spec 2026-12-16, decision 3; the hosts are
      // src/config/brand.ts's OLD_HOST and APP_ORIGIN, written here because this file can't import TypeScript, and
      // scripts/smoke-host-redirect.ts checks they match). Three paths stay on famcal.bot: /api/webhook (Telegram and
      // Meta post there and follow no redirect), /sw.js (a browser refuses a redirected service worker) and /api/v1/
      // (the owner's apps call the Jewish times API there until they move). It was temporary (307) from the cutover until
      // 2026-12-31 and is for good since (the owner's yes): browsers and search engines remember it, so a page of ours
      // can't come back to famcal.bot. 301 and not permanent: true (308), because 301 is the status Search Console's
      // Change of address tool names in its check of the old site.
      {
        source: '/:path((?!api/webhook(?:/|$)|api/v1/|sw\\.js$).*)',
        has: [{ type: 'host', value: 'famcal.bot' }],
        destination: 'https://zehayom.app/:path',
        statusCode: 301,
      },
      { source: '/how-it-works', destination: '/#how', permanent: true },
      { source: '/en/how-it-works', destination: '/#how', permanent: true },
      { source: '/:locale(he|ru)/how-it-works', destination: '/:locale#how', permanent: true },
    ];
  },
};

const sentryWebpackPluginOptions = {
  // Suppresses source map uploading logs during build
  silent: true,
  // Upload source maps to Sentry (only in production)
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  // Nothing is traced (src/lib/sentry-errors-only.ts), so instrumentation-client.ts exports no onRouterTransitionStart
  suppressOnRouterTransitionStartWarning: true,
};

const sentryOptions = {
  // Hides source maps from generated client bundles
  hideSourceMaps: true,
  // Disable Sentry build-time features in development
  disableLogger: true,
  // Automatically tree-shake Sentry SDK in production
  widenClientFileUpload: true,
};

module.exports = withSentryConfig(
  withNextIntl(nextConfig),
  sentryWebpackPluginOptions,
  sentryOptions
);
