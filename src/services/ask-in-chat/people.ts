/**
 * Whose lines a guest answer has, and which of them a question asked about (spec
 * docs/superpowers/specs/2026-11-08-ask-in-chat-people-design.md §3). Pure: no database, no model.
 *
 * The people come from the labels the calendars already carry (getCalendarsWithOwners): the caller, the partner, each
 * kid by the person named on their calendar (a kids calendar that names no person is known by its own title: Select
 * calendars names a person only on a spouse calendar, so a Google calendar called "Hila" is Hila), and the family (a
 * calendar with no label). The model never gets these
 * names: it says who was asked as a kind, and a person's name as the messages write it, and the name is matched here.
 */

import type { CalendarAssignment, UserConfig } from '../../types';
import type { CalendarsWithOwners } from '../calendar-provider/user-calendars';
import type { Locale } from '../../utils/locale';
import type { AskGroup, AskWho } from './window';

export type PersonKind = 'me' | 'partner' | 'kid' | 'family';

export interface Person {
  /** One line each: 'me', 'partner', 'family', or 'kid:<folded name>' ('kid:' for the kids' calendars with no name). */
  key: string;
  kind: PersonKind;
  /** The name the line starts with; null is the language's word for them (bot.askInChat.people). */
  name: string | null;
  /** The names a question may call them by, folded (foldName): each whole name and its first word. */
  aliases: string[];
  /** The calendars whose events are theirs, in the list's order. */
  calendarIds: string[];
}

/** The names a user row carries: the caller's UserConfig, or the partner's getActivePartnerSummary. */
export interface NamedUser {
  name?: string | null;
  englishName?: string | null;
}

export interface PeopleInput {
  /** The calendars the summary reads (getCalendarsWithOwners), labelled from the caller's side. */
  assignments: readonly CalendarAssignment[];
  /** The FamCal calendars the partner owns, by id. */
  partnerOwned: ReadonlySet<string>;
  me: NamedUser;
  /** The ACTIVE partner, or null. */
  partner: NamedUser | null;
  locale: Locale;
}

export interface PeopleDeps {
  /** The summary's calendars with the partner's FamCal ones by id; getCalendarsWithOwners by default. */
  calendarsOf?: (user: UserConfig) => Promise<CalendarsWithOwners>;
  /** The ACTIVE partner's names, or null; getActivePartnerSummary by default. */
  partnerOf?: (user: UserConfig) => Promise<NamedUser | null>;
}

/**
 * `user`'s summary calendars and the people on them, named in `locale`: the one read Ask in a chat, the calendar
 * questions and the reader's calendar list share, so they split calendars by person alike.
 */
export async function readPeople(user: UserConfig, locale: Locale, deps: PeopleDeps = {}): Promise<{ assignments: CalendarsWithOwners['assignments']; people: Person[] }> {
  const calendarsOf = deps.calendarsOf ?? (await import('../calendar-provider')).getCalendarsWithOwners;
  const partnerOf =
    deps.partnerOf ?? (async (u: UserConfig) => (await import('../native-reminders/ownership')).getActivePartnerSummary(u.id, u.pairingId ?? null));
  const [{ assignments, partnerOwned }, partner] = await Promise.all([calendarsOf(user), partnerOf(user)]);
  return { assignments, people: peopleOf({ assignments, partnerOwned, me: user, partner, locale }) };
}

/** Whose `calendarId` is when it isn't the person's own: null for their own and for a calendar that is no one's. */
export function whoseOf(people: readonly Person[], calendarId: string): Person | null {
  const person = people.find(p => p.calendarIds.includes(calendarId));
  return person && person.kind !== 'me' ? person : null;
}

/** Everyone, the person included, whose calendars are among `calendarIds`: in their order, each once. */
export function peopleOn(people: readonly Person[], calendarIds: readonly string[]): Person[] {
  return [...new Set(calendarIds.flatMap(id => people.find(p => p.calendarIds.includes(id)) ?? []))];
}

/** A kid's calendars, linked by the names they carry. */
interface KidGroup {
  names: Set<string>;
  calendars: CalendarAssignment[];
}

/** Google's public holiday calendars: never busy (ruling 12 of the 2026-11-07 spec), so no one's. */
export const HOLIDAY_CALENDAR = /#holiday@group\.v\.calendar\.google\.com$/;

const NIQQUD = /[֑-ׇ]/g;
const QUOTES = /['’`"׳״]/g;
/** One Hebrew prefix letter (ו, ב, כ, ל, מ, ש, ה) before at least two more letters: "למאיה". */
const HEBREW_PREFIX = /^[ובכלמשה](?=[א-ת]{2})/;

/** A name as both sides may write it: no niqqud, no apostrophe or geresh, ё as е, lower case, single spaces. */
export function foldName(name: string): string {
  return name
    .normalize('NFD')
    .replace(NIQQUD, '')
    .normalize('NFC')
    .replace(QUOTES, '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A name as a line shows it: on one line, trimmed; empty is none. */
const tidy = (name?: string | null): string => (name ?? '').replace(/\s+/g, ' ').trim();
const firstWord = (name?: string | null): string => tidy(name).split(' ')[0];

/** Each name folded, whole and its first word, without empties or repeats. */
function aliasesOf(...names: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const folded = foldName(name ?? '');
    if (!folded) continue;
    out.add(folded);
    out.add(folded.split(' ')[0]);
  }
  return [...out];
}

/**
 * The title of a kids calendar that names no person, which then stands in for the person's name; '' for any other. A
 * title with an @ is no name: Google titles a shared account's calendar with its owner's address, and a calendar saved
 * with no title carries its id, and the answer would show either in the chat.
 */
const standInTitle = (a: CalendarAssignment): string => {
  if (tidy(a.personName) || tidy(a.personEnglishName)) return '';
  const title = tidy(a.name);
  return title.includes('@') ? '' : title;
};

/** A calendar's person in the answer's language: the English name in an English or Russian answer, when it is set. */
function personNameOf(a: CalendarAssignment, locale: Locale): string {
  const english = tidy(a.personEnglishName);
  return locale !== 'he' && english ? english : tidy(a.personName);
}

/**
 * The people of an answer, in its order: the caller, the partner, the kids (in calendar order), the family.
 * - A FamCal calendar the partner owns is the partner's; one the partner labelled spouse (about the caller: `yours` from
 *   the caller's side) is the caller's, as the summaries read it; labelled kids (labelsFromViewerSide keeps it) it is the
 *   kids'. A calendar with several labels counts for each.
 * - Any other calendar: primary or yours is the caller's, spouse the partner's, kids the kid its person names, and no
 *   label the family's. A calendar with several labels counts for each of them.
 * - A birthdays calendar and a Google holiday calendar are no one's: they are never busy.
 * Kids' calendars that name the same person are one line, in every language: they share a line when any of their
 * folded names, personName or personEnglishName, is the same. A kids calendar that names no person (a Google one: Select
 * calendars saves a person only for spouse) is known by its own title in their place, so "Hila" and "Noa" are two lines
 * and a calendar titled "הילה" shares a line with the one whose person is "הילה"; a calendar that names a person never
 * uses its title (two kids' calendars both titled "School" stay two lines). Those with no person and no title share one
 * nameless line ("Kids"). The caller is there with no calendar when no calendar is anyone's, so an answer always has a line.
 * Names: the caller's first name (user.name); the partner's first name from the pairing, else the first spouse
 * calendar's person; a kid's person (personEnglishName in an English or Russian answer when set, from the first
 * calendar of the kid that has one, else a calendar's title when none names a person). None is null.
 */
export function peopleOf(input: PeopleInput): Person[] {
  const mine: string[] = [];
  const partners: string[] = [];
  const family: string[] = [];
  const kidGroups: KidGroup[] = [];
  const order = new Map<string, number>();
  input.assignments.forEach((a, i) => order.set(a.calendarId, i));
  // A kid's calendars share a line when any whole name (personName or personEnglishName, folded) is the same, whatever
  // the answer's language: a group is the calendars so linked, and a calendar linking several groups joins them.
  const addKid = (a: CalendarAssignment) => {
    const names = [...new Set([foldName(tidy(a.personName)), foldName(tidy(a.personEnglishName)), foldName(standInTitle(a))].filter(Boolean))];
    const linked = kidGroups.filter(g => (names.length === 0 ? g.names.size === 0 : names.some(n => g.names.has(n))));
    const group = linked[0] ?? { names: new Set<string>(), calendars: [] };
    if (!linked[0]) kidGroups.push(group);
    for (const other of linked.slice(1)) {
      other.names.forEach(n => group.names.add(n));
      group.calendars.push(...other.calendars);
      kidGroups.splice(kidGroups.indexOf(other), 1);
    }
    names.forEach(n => group.names.add(n));
    group.calendars.push(a);
  };
  let spouseName = '';
  const spouseAliases: string[] = [];
  for (const a of input.assignments) {
    const labels = a.labels ?? [];
    if (labels.includes('birthdays') || HOLIDAY_CALENDAR.test(a.calendarId)) continue;
    const kid = labels.includes('kids');
    const partnersOwn = input.partnerOwned.has(a.calendarId);
    // labels are from the caller's side already (labelsFromViewerSide): on a calendar the partner owns, `yours` is one
    // the partner labelled spouse (about the caller), `spouse` is the partner's own; no other label makes it the partner's.
    // The one about the caller is the caller's line, as the summaries read it (the owner's ruling, 2026-11-08).
    const about = labels.includes('yours');
    const partner = partnersOwn ? labels.includes('spouse') || (!about && !kid) : labels.includes('spouse');
    const me = partnersOwn ? about : labels.includes('primary') || about;
    if (me) mine.push(a.calendarId);
    if (partner) {
      partners.push(a.calendarId);
      if (!spouseName) spouseName = personNameOf(a, input.locale);
      spouseAliases.push(...aliasesOf(a.personName, a.personEnglishName));
    }
    if (kid) addKid(a);
    if (!me && !partner && !kid) family.push(a.calendarId);
  }
  const meName = firstWord(input.me.name) || null;
  const meAliases = aliasesOf(input.me.name, input.me.englishName);
  const people: Person[] = [];
  if (mine.length > 0) people.push({ key: 'me', kind: 'me', name: meName, aliases: meAliases, calendarIds: mine });
  if (partners.length > 0) {
    people.push({
      key: 'partner',
      kind: 'partner',
      name: firstWord(input.partner?.name) || spouseName || null,
      aliases: [...new Set([...aliasesOf(input.partner?.name, input.partner?.englishName), ...spouseAliases])],
      calendarIds: partners,
    });
  }
  for (const group of kidGroups) {
    const calendars = [...group.calendars].sort((x, y) => order.get(x.calendarId)! - order.get(y.calendarId)!);
    // the line's name: the first calendar's in the answer's language (the English name in an English or Russian answer),
    // else the first name the group has in the other one
    const hebrew = calendars.map(c => tidy(c.personName)).find(Boolean);
    const english = calendars.map(c => tidy(c.personEnglishName)).find(Boolean);
    const title = calendars.map(standInTitle).find(Boolean);
    const name = (input.locale !== 'he' ? english || hebrew : hebrew || english) ?? title ?? '';
    people.push({
      key: `kid:${foldName(name)}`,
      kind: 'kid',
      name: name || null,
      aliases: [...new Set(calendars.flatMap(c => aliasesOf(c.personName, c.personEnglishName, standInTitle(c))))],
      calendarIds: calendars.map(c => c.calendarId),
    });
  }
  if (family.length > 0) people.push({ key: 'family', kind: 'family', name: null, aliases: [], calendarIds: family });
  if (people.length === 0) people.push({ key: 'me', kind: 'me', name: meName, aliases: meAliases, calendarIds: [] });
  return people;
}

/** Which lines the question asked for. */
export interface Asked {
  /** The lines asked for, by key, each shown busy or free; null: no one in particular (the caller's line and every busy one). */
  keys: ReadonlySet<string> | null;
  /** For the log, never a name: the kind asked, `<kind>-none` when no line is theirs, `none` when no one was asked. */
  log: string;
}

const GROUP_KIND: Record<Exclude<AskGroup, 'everyone'>, PersonKind> = { me: 'me', partner: 'partner', kids: 'kid', family: 'family' };

/** The ways an asked name may match, in order: as written, its first word, each without a Hebrew prefix letter. */
function askedForms(name: string): string[] {
  const folded = foldName(name);
  const first = folded.split(' ')[0];
  return [...new Set([folded, first, folded.replace(HEBREW_PREFIX, ''), first.replace(HEBREW_PREFIX, '')])].filter(Boolean);
}

/**
 * The lines a question asked for (spec §3.3): a group's lines, everyone's, or the lines one name matches: every line
 * that the whole name or any of its spellings in the other alphabets answers (one child's calendars titled "Hila" and
 * "הילה" are two lines, and both are asked for), else the first shorter form (its first word, without a Hebrew prefix
 * letter) that any line answers, the name's before its spellings'; folded, so case, niqqud and ё don't matter. A group with no line, or a name no line
 * answers, is no one in particular. So is a question about the caller alone ("can you pick me up?", or the caller's own
 * name): the others' plans bear on the caller's time, so it shows the caller's line and every busy one (the owner,
 * 2026-11-08). Only the partner, the kids, the family, everyone or another person's name narrows an answer.
 */
export function askedLines(who: AskWho | null, people: readonly Person[]): Asked {
  if (!who) return { keys: null, log: 'none' };
  let picked: readonly Person[] = [];
  if (who.kind === 'person') {
    // The whole name and each spelling together: every line any of them answers
    const names = [who.name, ...who.spellings];
    const whole = new Set(names.map(foldName).filter(Boolean));
    picked = people.filter(p => p.aliases.some(a => whole.has(a)));
    // Else the shorter forms, the name's before its spellings': the first form any line answers wins
    if (picked.length === 0) {
      for (const form of names.flatMap(askedForms)) {
        picked = people.filter(p => p.aliases.includes(form));
        if (picked.length > 0) break;
      }
    }
  } else if (who.kind === 'everyone') {
    picked = people;
  } else {
    const kind = GROUP_KIND[who.kind];
    picked = people.filter(p => p.kind === kind);
  }
  if (picked.length === 0) return { keys: null, log: `${who.kind}-none` };
  if (who.kind !== 'everyone' && picked.every(p => p.kind === 'me')) return { keys: null, log: who.kind === 'me' ? 'me' : `${who.kind}-me` };
  return { keys: new Set(picked.map(p => p.key)), log: who.kind };
}
