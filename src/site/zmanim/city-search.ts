// The search of the city sheet (spec docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §1): a listed city by its name in
// English, Hebrew or Russian, whatever the page's language is. What a phone's keyboard makes hard is ignored: case, accents, ё for
// е and й for и, apostrophes and Hebrew quotes, hyphens, dots and spaces. Pure and client-safe.

import { CITY_NAMES } from '../city-names';

/** A name's words, without what is ignored. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'"’‘“”„`´׳״.]/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Whether a name begins with what was typed (0), has a word that does (1), has it anywhere (2), or not at all (null). */
function matchOf(words: readonly string[], typed: string): 0 | 1 | 2 | null {
  const at = words.findIndex((_, i) => words.slice(i).join('').startsWith(typed));
  if (at >= 0) return at === 0 ? 0 : 1;
  return words.join('').includes(typed) ? 2 : null;
}

const NAMES: ReadonlyMap<string, readonly string[][]> = new Map(Object.entries(CITY_NAMES).map(([slug, names]) => [slug, names.map(wordsOf)]));

/**
 * The cities whose name in one of the languages has what was typed, in the order given but for this: names that begin with it, then
 * names with a word that does; one that only has it inside is found when there is no other. null when nothing was typed yet.
 */
export function searchCities<C extends { slug: string }>(cities: readonly C[], typed: string): C[] | null {
  const wanted = wordsOf(typed).join('');
  if (wanted === '') return null;
  const found: [C[], C[], C[]] = [[], [], []];
  for (const city of cities) {
    const matches = (NAMES.get(city.slug) ?? []).map((words) => matchOf(words, wanted)).filter((m) => m !== null);
    if (matches.length > 0) found[Math.min(...matches)].push(city);
  }
  const [begins, word, inside] = found;
  return begins.length + word.length > 0 ? [...begins, ...word] : inside;
}
