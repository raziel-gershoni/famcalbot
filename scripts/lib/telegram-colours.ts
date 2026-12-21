// What a screen's colour calls to Telegram must be: shared by the screens' render smokes.

/** The page grounds Telegram's background and bottom bar get (spec 2026-12-21-sky-revamp §5), written out as literals. */
export const PAGE_GROUND_HEX = { plain: { light: '#FCF9FB', dark: '#1D1736' }, grouped: { light: '#F4ECF3', dark: '#1D1736' } } as const;

/**
 * What a screen's colour calls to Telegram must be (spec §8): a setHeaderColor with a hex colour (the sky's top, which
 * moves with the clock, so only its shape is pinned here; Task 1's smoke pins the sky), a setBackgroundColor with the
 * page's ground, a setBottomBarColor with it from 7.10, and no theme key. Returns the problem, or null when right.
 */
export function colourProblem(calls: string[], ground: 'plain' | 'grouped', scheme: 'light' | 'dark', bottomBar = false): string | null {
  const colours = calls.filter((c) => /^set(?:Header|Background|BottomBar)Color\(/.test(c));
  const ground_ = PAGE_GROUND_HEX[ground][scheme];
  // A page may mount more than one screen in a row (a loader, then the card): each says the same things
  const allowed = (c: string) => /^setHeaderColor\(#[0-9A-Fa-f]{6}\)$/.test(c) || c === `setBackgroundColor(${ground_})` || (bottomBar && c === `setBottomBarColor(${ground_})`);
  const stray = colours.filter((c) => !allowed(c));
  if (stray.length > 0) return `not the app's colours: ${JSON.stringify(stray)} of ${JSON.stringify(colours)}`;
  if (!colours.some((c) => c.startsWith('setHeaderColor('))) return `no header colour: ${JSON.stringify(colours)}`;
  if (!colours.includes(`setBackgroundColor(${ground_})`)) return `no background ${ground_}: ${JSON.stringify(colours)}`;
  if (bottomBar && !colours.includes(`setBottomBarColor(${ground_})`)) return `no bottom bar ${ground_}: ${JSON.stringify(colours)}`;
  return null;
}
