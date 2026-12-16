import type { MetadataRoute } from 'next';
import { APP_TOKENS } from '@/components/app-ui/tokens';
import { BRAND_NAME } from '@/src/config/brand';

// FamCal as a web app a person can add to the Home Screen or install (web push spec 2026-11-05 §3.3): on an iPhone or iPad
// notifications work only for an app added there, and Android and desktop browsers install it from the same file.
//
// - Served at /manifest.webmanifest, which the proxy skips (a path with a dot), so no locale is added. Next links it from
//   every page's head, the public site's too (a file convention of the app folder).
// - start_url is /dashboard: the proxy picks the person's language, and the dashboard page then adds ?user_id= for a signed-in
//   session (a visitor with none gets the sign-in).
// - The colours are the app's own tokens (components/app-ui/tokens.ts), the light ones: a manifest holds one. The (app)
//   layout's viewport gives the dark one to a device in dark mode.
// - The icons are ZeHayom's sun (docs/brand/zehayom-mark.svg: a light sun with long and short rays over a soft glow, on a
//   sky from sunrise to sunset; owner 2026-12-16) made smaller once and committed. It fills the square, and its rays end
//   inside the maskable safe zone, so the maskable one is the same picture and a round or rounded crop cuts none of it.
//   app/apple-icon.png is the Home Screen icon. The browser tab's icon is not the full drawing, whose rays are under a pixel
//   at 16-48 px: app/favicon.ico holds the simpler versions of docs/brand (zehayom-16, -32 and -48.svg), and the browser
//   picks the frame for its size.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND_NAME,
    short_name: BRAND_NAME,
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: APP_TOKENS.light.bg,
    theme_color: APP_TOKENS.light.bg,
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
