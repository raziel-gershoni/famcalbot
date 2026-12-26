// Writes src/site/city-names.ts, the listed cities' names in the three languages, from the messages (cities.*). A page's messages
// hold its own language only, and the search of the city sheet takes a name in any of the three; the whole catalogues would be
// hundreds of kilobytes for 135 names. Run it after a city or a name changes (scripts/smoke-zmanim-visitor.ts fails until then):
//   npx tsx scripts/build-city-names.ts

import fs from 'node:fs';
import path from 'node:path';
import { CITIES } from '../src/site/cities';

const ROOT = path.resolve(__dirname, '..');

/** The module's text. */
export function cityNamesSource(): string {
  const [en, he, ru] = ['en', 'he', 'ru'].map((locale) => JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${locale}.json`), 'utf8')).cities as Record<string, string>);
  const quoted = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const rows = CITIES.map(({ slug }) => `  ${/^[a-z]+$/.test(slug) ? slug : quoted(slug)}: [${[en, he, ru].map((names) => quoted(names[slug])).join(', ')}],`);
  return [
    "// The listed cities' names in English, Hebrew and Russian, for a search that takes any of the three",
    '// (src/site/zmanim/city-search.ts). Written by scripts/build-city-names.ts from the messages (cities.*); not edited by hand.',
    '',
    'export const CITY_NAMES: Readonly<Record<string, readonly [en: string, he: string, ru: string]>> = {',
    ...rows,
    '};',
    '',
  ].join('\n');
}

if (require.main === module) fs.writeFileSync(path.join(ROOT, 'src/site/city-names.ts'), cityNamesSource());
