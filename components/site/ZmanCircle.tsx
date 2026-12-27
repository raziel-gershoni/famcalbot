import type { CSSProperties } from 'react';
import { APP_HOST } from '@/src/config/brand';
import { css, hex, lineAt, skyStops } from '@/src/lib/zman-levels/colours';
import { sunSvg } from '@/src/lib/zman-levels/sun';
import { ZMAN_LINK_PATH } from '@/src/site/zman-link';
import { HOUR, ZMAN_DAY, ZMAN_DOTS, ZMAN_NOW, zmanDegrees } from '@/src/site/zman-day';
import { localeHref } from '@/src/site/zmanim/links';

// The day's zmanim in one circle (spec 2026-12-27-site-features): the one thing on the landing that anyone can use at once, so it has a
// section and a picture of its own, and both lead to /zman. The picture is the screen's circle in the drawing's own colours
// (src/lib/zman-levels/colours.ts): the day's sky and the land under it, the ring by the hour, a dot for each zman, the logo's sun. It is
// a day like any other (src/site/zman-day.ts): no city and no times. Hebrew is the exact mirror, as on the screen.
//
// No client code and no canvas: the ring is a conic gradient, the dots an SVG. As the page scrolls the picture in, the sun goes along
// the ring from sunrise to its place (site-css.ts, a scroll timeline); where a browser has none, or motion is reduced, it stands there.

type Translate = (key: string) => string;

/** The ring's colour every quarter of an hour, a stop left out where it and both its neighbours are one colour. */
function ringStops(dark: number): string {
  const all = Array.from({ length: 97 }, (_, i) => ({ deg: i * 3.75, colour: hex(lineAt((i / 4) * HOUR, ZMAN_DAY, dark)) }));
  return all
    .filter(({ colour }, i) => i === 0 || i === all.length - 1 || all[i - 1].colour !== colour || all[i + 1].colour !== colour)
    .map(({ deg, colour }) => `${colour} ${deg}deg`)
    .join(', ');
}

export function ZmanCircle({ t, locale }: { t: Translate; locale: string }) {
  const mirrored = locale === 'he';
  const href = localeHref(locale, ZMAN_LINK_PATH);
  const name = (zman: string) => t(`calendarHome.zmanim.levels.names.${zman}`);
  const { stops } = skyStops(ZMAN_NOW * HOUR, 12 * HOUR, ZMAN_DAY, true, 'UTC');
  const colours = {
    '--zman-sky': `linear-gradient(180deg, ${stops.map((c) => css(c)).join(', ')})`,
    '--zman-ring': `conic-gradient(${ringStops(0)})`,
    '--zman-ring-dark': `conic-gradient(${ringStops(1)})`,
    '--zman-from': `${zmanDegrees(ZMAN_DAY.rise / HOUR, mirrored)}deg`,
    '--zman-now': `${zmanDegrees(ZMAN_NOW, mirrored)}deg`,
  } as CSSProperties;
  return (
    <section id="zmanim" className="site-section site-zman" aria-labelledby="zman-title">
      <div className="site-wrap site-zman-grid">
        <div>
          <h2 id="zman-title" className="site-h2">
            {t('zmanimSite.link.title')}
          </h2>
          <p className="site-lead">{t('landing.circle.body')}</p>
          <a href={href} className="site-zman-open">
            {t('landing.circle.open')}
          </a>
        </div>
        <a href={href} className="site-zman-picture" style={colours} aria-hidden="true" tabIndex={-1}>
          <span className="site-zman-name site-zman-top">{name('CHATZOT')}</span>
          <span className="site-zman-name site-zman-rise">{name('NETZ')}</span>
          <span className={mirrored ? 'site-zman-dial is-mirrored' : 'site-zman-dial'}>
            <span className="site-zman-ring" />
            <svg className="site-zman-dots" viewBox="-100 -100 200 200" focusable="false">
              {ZMAN_DOTS.map((hours) => {
                const a = (zmanDegrees(hours, mirrored) * Math.PI) / 180;
                return <circle className="site-zman-dot" key={hours} cx={(97 * Math.sin(a)).toFixed(2)} cy={(-97 * Math.cos(a)).toFixed(2)} r="3.6" />;
              })}
            </svg>
            <span className="site-zman-arm">
              <span className="site-zman-sun" dangerouslySetInnerHTML={{ __html: sunSvg('site-sun') }} />
            </span>
            <span className="site-zman-middle">
              <span className="site-zman-word">{t('calendarHome.zmanimList.titleOther')}</span>
              <span className="site-zman-address" dir="ltr">{`${APP_HOST}${ZMAN_LINK_PATH}`}</span>
            </span>
          </span>
          <span className="site-zman-name site-zman-set">{name('SHKIA')}</span>
          <span className="site-zman-name site-zman-low">{name('CHATZOT_HALAYLA')}</span>
        </a>
      </div>
    </section>
  );
}
