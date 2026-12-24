// An event's place as links (spec docs/superpowers/specs/2026-12-24-event-location-maps-design.md): the one reader of a
// location for a web link, and the one builder of a map app's address. Client-safe: the details sheet and the Telegram
// alert's buttons share it. A location is a person's data: neither it nor an address built here is ever logged.

export type MapApp = 'waze' | 'google' | 'apple';

/**
 * Each app's search by free text. All https, so a phone opens the installed app and otherwise the site. Waze documents
 * starting navigation for coordinates only, and we have words: https://developers.google.com/waze/deeplinks. Google Maps:
 * https://developers.google.com/maps/documentation/urls/get-started.
 */
const SEARCH: Record<MapApp, string> = {
  waze: 'https://waze.com/ul?q=',
  google: 'https://www.google.com/maps/search/?api=1&query=',
  apple: 'https://maps.apple.com/?q=',
};

/** Google takes a Maps address of up to 2,048 characters. A Hebrew letter is 6 of them, so this is still about 240 letters. */
export const MAP_URL_MAX = 1500;

/** Half of a character on its own (text cut by another program): encodeURIComponent throws on it. */
const BROKEN = /[\uD800-\uDFFF]/gu;
/** Marks no one sees (a direction, a zero-width space), which come along with text pasted from a Hebrew chat. Not the joiners emoji are made with. */
const UNSEEN = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const WEB_LINK = /https?:\/\/[^\s<>"\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/gi;
/** What a sentence puts after a link. A closing bracket is the sentence's only when the link did not open it. */
const AFTER_LINK = /[.,;:!?}'»”’…׳״־]/;
const OPENS: Record<string, string> = { ')': '(', ']': '[' };
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]|<\s*>/g;
const AROUND_WORDS = /^[\s.,;:|–—-]+|[\s.,;:|–—-]+$/g;

export interface EventPlace {
  /** The words to look for on a map, on one line; null when the location is only a link. */
  text: string | null;
  /** The first web link in the location (http or https), or null. */
  link: string | null;
}

/** What a location gives a tap: a place's words, a web link, or both; null when it has neither (blank, a dash). */
export function placeOf(location: string | null | undefined): EventPlace | null {
  const line = (location ?? '').replace(BROKEN, '').replace(/\s+/g, ' ').trim();
  const link = (line.match(WEB_LINK) ?? []).map((found) => webLink(withoutSentence(found))).find((url) => url !== null) ?? null;
  const seen = (link === null ? line : line.replace(WEB_LINK, (found) => ` ${found.slice(withoutSentence(found).length)}`).replace(EMPTY_BRACKETS, ' ')).replace(UNSEEN, '');
  const words = link === null ? seen.trim() : seen.replace(/\s+/g, ' ').replace(AROUND_WORDS, '');
  const text = /[\p{L}\p{N}]/u.test(words) ? words : null;
  return text === null && link === null ? null : { text, link };
}

/** A link as found in a sentence, without the marks the sentence put after it. */
function withoutSentence(found: string): string {
  let end = found.length;
  for (; end > 0; end--) {
    const last = found[end - 1];
    const opens = OPENS[last];
    const link = found.slice(0, end);
    if (opens ? link.split(opens).length >= link.split(last).length : !AFTER_LINK.test(last)) return link;
  }
  return '';
}

function webLink(text: string): string | null {
  try {
    return new URL(text).href;
  } catch {
    // Not an address (a bare "https://"): the words stay words
    return null;
  }
}

/** The address that looks `text` up in `app`, cut between whole characters so it stays within MAP_URL_MAX. Never throws. */
export function mapUrl(app: MapApp, text: string): string {
  let url = SEARCH[app];
  for (const character of text.replace(BROKEN, '')) {
    const next = encodeURIComponent(character);
    if (url.length + next.length > MAP_URL_MAX) break;
    url += next;
  }
  return url;
}

/** The map apps a device is offered, in order: Apple's only on its own devices (an iPad says it is a Mac). */
export function mapAppsFor(userAgent: string | undefined): MapApp[] {
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent ?? '') ? ['waze', 'google', 'apple'] : ['waze', 'google'];
}
