// What a page added to the Home Screen opens as (app/manifest.ts says why each value is what it is): the app itself, and the zmanim link
// (app/zman-manifest/[file]/route.ts), which opens there again and not on the calendar.

import type { MetadataRoute } from 'next';
import { APP_TOKENS } from '@/components/app-ui/tokens';

export function webManifest({ name, startUrl }: { name: string; startUrl: string }): MetadataRoute.Manifest {
  return {
    name,
    short_name: name,
    start_url: startUrl,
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
