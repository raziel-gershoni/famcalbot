'use client';

// The sky band (spec 2026-12-21-sky-revamp-design.md §6.3): one per screen, AppScreen's first layer after its style
// sheets. It paints the sky's three stops top to bottom (the clock's, useSky) behind whatever sits at the screen's top;
// its place and height are SKY_CSS's (./sky-css.ts). Decorative: aria-hidden, and it takes no taps. Before the client
// knows the sky (the server's render, a hydration) it has no colour, and the page's ground shows through.
//
// Beside the band it draws the strip (.ch-sky-strip, ./sky-css.ts): the same gradient, fixed over the two top insets, so
// the sky stays under Telegram's status bar and buttons while the page scrolls (spec §12).
//
// `sun` marks the home's band, and once the client knows the sky the logo's sun is drawn on it (SunLayer, ./SunLayer.tsx:
// where the day is, down to the home's horizon).

import { useSky } from '@/src/lib/sky/use-sky';
import { SunLayer } from './SunLayer';

/** The band's paint: the three stops top to bottom, evenly (smoke-sky measures the ink over them so). */
export const skyGradient = (stops: readonly [string, string, string]) => `linear-gradient(180deg, ${stops[0]}, ${stops[1]}, ${stops[2]})`;

export function SkyBand({ sun = false }: { sun?: boolean }) {
  const sky = useSky();
  const style = sky ? { backgroundImage: skyGradient(sky.stops) } : undefined;
  return (
    <>
      <div className="ch-sky-band" aria-hidden="true" data-sun={sun ? 'true' : undefined} style={style}>
        {sun && sky ? <SunLayer sky={sky} /> : null}
      </div>
      <div className="ch-sky-strip" aria-hidden="true" data-sun={sun ? 'true' : undefined} style={style} />
    </>
  );
}
