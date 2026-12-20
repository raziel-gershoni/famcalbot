import type { City } from '@/src/site/cities';
import { COPERNICUS_NOTICE } from '@/src/site/zmanim/sources';
import type { SiteT } from './words';

// The credits at the bottom of the zmanim pages (spec §5.3, and 2026-12-20-heights-abroad §7): GeoNames (CC BY 4.0) with
// a link; the OpenStreetMap contributors for the towns (the outlines behind Israel's heights, the points abroad) and
// the heights mapped there; Wikidata (CC0, no credit owed, named for honesty) where the height came from it; and the
// Copernicus DEM with its required notice and the liability sentence, in English, where the height is the map's
// (src/site/zmanim/sources.ts). A city page passes its city's `heightSource` and shows only the lines its height used;
// the index, which lists every city, shows them all.
export function Sources({ t, heightSource = 'all' }: { t: SiteT; heightSource?: City['heightSource'] | 'all' }) {
  const shows = (source: NonNullable<City['heightSource']>) => heightSource === 'all' || heightSource === source;
  return (
    <section className="site-zm-sources" aria-labelledby="sources-title">
      <h2 id="sources-title" className="site-h3">
        {t('zmanimSite.sources.title')}
      </h2>
      <ul>
        <li>{t.rich('zmanimSite.sources.geonames', { link: (chunks) => <a href="https://www.geonames.org/">{chunks}</a> })}</li>
        <li>{t.rich('zmanimSite.sources.osm', { link: (chunks) => <a href="https://www.openstreetmap.org/copyright">{chunks}</a> })}</li>
        {shows('wikidata') ? <li>{t.rich('zmanimSite.sources.wikidata', { link: (chunks) => <a href="https://www.wikidata.org/">{chunks}</a> })}</li> : null}
        {shows('copernicus') ? (
          <li>
            {t('zmanimSite.sources.copernicus')}{' '}
            <span lang="en" dir="ltr">
              {COPERNICUS_NOTICE}
            </span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
