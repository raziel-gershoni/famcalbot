/**
 * Parses and polices the show writer's JSON before any of it reaches TTS.
 *
 * Hard failures throw ShowScriptError so the writer can regenerate once: bad JSON,
 * a host other than A/B, too few or too many turns, a turn over the length limit, two
 * speakers merged into one turn, a show where one host never speaks. Everything else
 * is repaired in place and noted in `warnings`: unknown moods become hype, HTML and
 * unlisted tags are stripped, |backchannels| and stage-direction cues removed, sounds
 * over budget or in the opening or closing turn dropped, and a turn left with no words
 * (a lone <laugh>) is dropped.
 *
 * The calm single voice (format 'calm') is paragraphs read by one presenter: {"turns":[{"text":"..."}]}, 2-12 of up
 * to 400 characters. A host other than A is refused; every tag goes, the show's sounds included (a <yawn>-type tag
 * also slows the whole read); the cleanup is otherwise the same.
 */

import { pointHebrewTimes, pointSecondPerson } from './hebrew-pointing';
import {
  CALM_STYLE, MAX_CALM_PARAGRAPHS, MAX_SOUNDS_PER_SHOW, MAX_TURN_CHARS, MAX_TURNS, MIN_CALM_PARAGRAPHS, MIN_TURNS, MOODS,
  SOUND_TAGS, moodStyle, type Mood, type ShowFormat, type ShowLine, type ShowScript, type ShowTurn,
} from './types';

export class ShowScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShowScriptError';
  }
}

/**
 * JSON Schema handed to the writer model. Turn-count and length limits are enforced by
 * the parser instead, so the schema only uses keywords every Gemini model accepts.
 */
export const SHOW_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    turns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          host: { type: 'string', enum: ['A', 'B'] },
          mood: { type: 'string', enum: [...MOODS] },
          text: { type: 'string' },
        },
        required: ['host', 'mood', 'text'],
      },
    },
  },
  required: ['turns'],
};

/** The calm writer's JSON: paragraphs only, read by one presenter. Bounds are the parser's, as for the show. */
export const CALM_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    turns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
        },
        required: ['text'],
      },
    },
  },
  required: ['turns'],
};

const SOUNDS: ReadonlySet<string> = new Set(SOUND_TAGS);
// Any tag, with a Latin or Hebrew name: <b>, </laugh>, <cheer x="1">, <צחוק>.
const ANY_TAG = /<\s*(\/?)\s*(\p{L}[\p{L}\p{M}\w-]*)[^<>]*>/gu;
const SOUND_TAG = /<([a-z-]+)>/g;
// A whitelisted sound exactly as TTS gets it, or else a stray angle bracket.
const KEPT_SOUND_OR_BRACKET = new RegExp(`<(?:${SOUND_TAGS.join('|')})>|[<>]`, 'g');
// A label may follow leading sounds: "<laugh> A: ..." keeps the laugh, loses the label.
// Russian writers may use Cyrillic А and Б, which look like Latin A and B.
const LEADING_LABEL = /^((?:\s*<[a-z-]+>)*)\s*(?:host\s*|ведущий\s*)?[ABАБ]\s*[:：]\s*/i;
// '>' is a boundary too, so "... <laugh> B: ..." is caught.
const INNER_LABEL = /(?:^|[.!?]\s+|>\s*)(?:host\s*|ведущий\s*)?[ABАБ]\s*[:：]\s/i;
const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi;
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// A keycap (1️⃣) goes whole, digit included. Then pictographs, skin tones, flag letters,
// tag characters, and the joiners and selectors that hold emoji sequences together.
const KEYCAP = /[0-9#*]\uFE0F?\u20E3/g;
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0E\uFE0F\u20E3\u{E0020}-\u{E007F}]/gu;
// Stage directions written out as words: TTS would read "צוחק" aloud instead of laughing.
// A cue anywhere in a starred, underscored or bracketed span marks it, so "(nervous
// laugh)", "(פורץ בצחוק)", "(смеётся)" and "*(laughs)*" all go. Stems are picked to miss everyday
// words: a bare אנח would catch אנחנו, לחש לחשבון, לחיש לחישוב, צחק the name יצחק.
const CUE_WORD = new RegExp([
  'צוחק', 'צחוק', 'צחקק', 'ציחקק', 'צחקוק', '(?<!\\p{L})[וב]?צחק[הו]?(?!\\p{L})', 'חחח', 'הא הא',
  'נאנח', 'תאנח', 'אנחה', 'אנחת', 'אנחות',
  'לוחש', 'בלחש', 'לחישה', 'לחישות', 'לחשה', 'תלחש',
  'מגחכ', 'מגחך', 'גיחוך', 'גיחכ', 'גיחך',
  'מחייכ', 'מחייך', 'חייכה', 'חייכו', 'חיוכ', 'חיוך', 'מחויכ', 'מחויך',
  'מפהק', 'פיהוק', 'פיהק', 'כחכח', 'כחכוח',
  'מתנשפ', 'מתנשף', 'התנשפות', 'משתנק', 'נושמ(?:ת)? עמוק', 'נשימה עמוקה',
  // Russian stems: смеётся, хихикает, вздыхает, шепчет, улыбается, зевает, откашливается...
  // The noun smile and cough count only in their stage-direction shapes, so a clinic
  // called "Улыбка" or a cough syrup keeps its words.
  'смеёт', 'смеет', 'смея', 'смеют', 'смеюс', 'смех', 'смешк', 'смешок', 'посмеива', 'хихик', 'хохоч', 'хохот',
  'вздых', 'вздох', 'шепч', 'шёпот', 'шепот', 'шепн', 'вполголоса',
  'усмех', 'ухмыл', 'хмык', 'улыба', 'улыбн', '(?<!\\p{L})с улыбк', 'фырк', 'прыска', 'прысн',
  'зева', 'зевн', 'кашляет', 'кашлян', 'откашл', 'покашл', 'ахнул', 'ахнув', 'ахает',
  '(?<!\\p{L})(?:ха|хи|хе)(?:-(?:ха|хи|хе))+(?!\\p{L})',
  '\\b(?:laugh|sigh(?:s|ing|ed)?\\b|whisper|chuckl|giggl|gasp|snicker|smil|grin(?:s|ning)?\\b|yawn|clears? (?:his |her |their )?throat|haha|hehe)',
].join('|'), 'iu');
const STAGE_SPAN = /\*{1,2}([^*\n]{1,50})\*{1,2}|_{1,2}([^_\n]{1,50})_{1,2}|\(([^()\n]{1,50})\)/g;
// Vowel points and cantillation. Not the maqaf (U+05BE), which joins words like a hyphen.
const NIQQUD = /[\u0591-\u05BD\u05BF-\u05C7]/g;
// Words that only say how a cue is performed. A span made of cues and these alone is a
// stage direction however the summary reads: "(עם חיוך)" could echo its sign-off.
const MANNER_WORD = /^(?:ו?עם|קצת|תוך|כדי|בקול|בשקט|ממש|כמעט|מאוד|שניהם|כולם|קטן|קטנה|גדול|גדולה|חזק|חזקה|with|a|an|little|bit|soft|softly|quiet|quietly|loud|loudly|in|and|both|nervous|nervously|dramatic|dramatically|deep|deeply|small|big|с|со|тихо|громко|немного|слегка|нервно|глубоко|оба|все)$/;

/** Lowercase, no niqqud, HTML, entities, quotes, punctuation, markdown or hyphens, single spaces. */
function forMatching(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(NIQQUD, '')
    .replace(/ё/g, 'е')
    .replace(/["'\u05F3\u05F4«»„“”‹›!?,.;:]/g, '')
    .replace(/[*_`~()\u05BE-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does the summary hold the span's words? Then the writer copied the user's content, an
 * event called "(ערב צחוק)" say, and it must be spoken. A Hebrew prefix letter on either
 * side still matches ("לערב צחוק", "(בערב צחוק)"). A lone cue word ("(צחוק)") is the
 * commonest stage direction there is, so it counts only when the summary brackets it too.
 */
function isFromSummary(span: string, source: string): boolean {
  const words = forMatching(span);
  if (!words) return false;
  const list = words.split(' ');
  if (list.length === 1) {
    const bracketed = new RegExp(`\\(\\s*${escapeRegExp(words)}\\s*\\)`, 'u');
    return bracketed.test(source.toLowerCase().replace(NIQQUD, ''));
  }
  if (!list.some(w => !CUE_WORD.test(w) && !MANNER_WORD.test(w))) return false;
  if (/\p{Script=Cyrillic}/u.test(words)) return hasStemRun(list, forMatching(source).split(' '));
  const variants = /^[ובכלמהש]\p{L}{2}/u.test(words) ? [words, words.slice(1)] : [words];
  const haystack = forMatching(source);
  return variants.some(v =>
    new RegExp(`(?:^|[^\\p{L}\\p{N}])[ובכלמהש]{0,2}${escapeRegExp(v)}(?:[^\\p{L}\\p{N}]|$)`, 'u').test(haystack));
}

// Russian declines names and nouns, so the writer's "(в комнате смеха)" must still match
// the summary's "Комната смеха": words match on their stems, in order, and a leading
// preposition in the span may be missing from the summary.
const RU_PREPOSITION = /^(?:в|во|на|к|ко|с|со|у|из|по|о|об|от|до|за|для)$/;
const stem = (word: string) => (word.length <= 3 ? word : word.slice(0, Math.max(3, word.length - 2)));
const sameStem = (a: string, b: string) => a.startsWith(stem(b)) || b.startsWith(stem(a));

function hasStemRun(span: string[], source: string[]): boolean {
  const words = RU_PREPOSITION.test(span[0]) && span.length > 2 ? span.slice(1) : span;
  for (let i = 0; i + words.length <= source.length; i++) {
    if (words.every((word, j) => sameStem(word, source[i + j]))) return true;
  }
  return false;
}

function isStageDirection(span: string, source: string): boolean {
  const bare = span.replace(NIQQUD, '');
  return CUE_WORD.test(bare) && !(source && isFromSummary(bare, source));
}

/**
 * @param source The summary the show was written from. Bracketed text found in it word
 *   for word is the user's content, never a stage direction.
 * @param format 'calm' reads the calm single voice's paragraphs (parseCalmParagraphs); the show is the default.
 */
export function parseShowScript(raw: string, source = '', format: ShowFormat = 'show'): ShowScript {
  let data: unknown;
  try {
    data = JSON.parse(stripCodeFence(raw));
  } catch {
    throw new ShowScriptError('Response is not valid JSON');
  }

  const rawTurns = (data as { turns?: unknown } | null)?.turns;
  if (!Array.isArray(rawTurns)) throw new ShowScriptError('Response has no "turns" array');
  if (format === 'calm') return parseCalmParagraphs(rawTurns, source);
  if (rawTurns.length < MIN_TURNS || rawTurns.length > MAX_TURNS) {
    throw new ShowScriptError(`Expected ${MIN_TURNS}-${MAX_TURNS} turns, got ${rawTurns.length}`);
  }

  const warnings: string[] = [];
  const turns = rawTurns
    .map((value, i) => normalizeTurn(value, i + 1, warnings, source))
    .filter((turn): turn is ShowTurn => turn !== null);
  if (turns.length < MIN_TURNS) {
    throw new ShowScriptError(`Only ${turns.length} turns left after dropping turns with no words; need ${MIN_TURNS}`);
  }
  if (!turns.some(t => t.host === 'A') || !turns.some(t => t.host === 'B')) {
    throw new ShowScriptError('Both hosts must speak');
  }
  enforceSoundBudget(turns, warnings);
  return { turns, warnings };
}

function stripCodeFence(raw: string): string {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(raw);
  return fenced ? fenced[1] : raw.trim();
}

/** The turn, cleaned; null for a turn with no words to speak. */
function normalizeTurn(value: unknown, n: number, warnings: string[], source: string): ShowTurn | null {
  const t = (value ?? {}) as { host?: unknown; mood?: unknown; text?: unknown };
  if (t.host !== 'A' && t.host !== 'B') throw new ShowScriptError(`Turn ${n}: host must be "A" or "B"`);
  if (typeof t.text !== 'string') throw new ShowScriptError(`Turn ${n}: text must be a string`);

  let mood: Mood = 'hype';
  if (typeof t.mood === 'string' && (MOODS as readonly string[]).includes(t.mood)) {
    mood = t.mood as Mood;
  } else {
    warnings.push(`Turn ${n}: unknown mood, using hype`);
  }

  const text = cleanText(t.text, n, warnings, source);
  // A reaction that is only a sound ({B: '<laugh>'}) is not worth a regeneration.
  if (!/\p{L}/u.test(text.replace(SOUND_TAG, ''))) {
    warnings.push(`Turn ${n}: dropped, no words to speak (${t.text.length} chars)`);
    return null;
  }
  if (text.length > MAX_TURN_CHARS) {
    throw new ShowScriptError(`Turn ${n}: ${text.length} characters, limit ${MAX_TURN_CHARS}`);
  }
  if (/\d/.test(text)) warnings.push(`Turn ${n}: contains digits (numbers should be words)`);
  return { host: t.host, mood, text };
}

/** The calm voice's paragraphs, cleaned: one presenter (A), no tag of any kind, 2-12 left with words. */
function parseCalmParagraphs(rawTurns: unknown[], source: string): ShowScript {
  if (rawTurns.length < MIN_CALM_PARAGRAPHS || rawTurns.length > MAX_CALM_PARAGRAPHS) {
    throw new ShowScriptError(`Expected ${MIN_CALM_PARAGRAPHS}-${MAX_CALM_PARAGRAPHS} paragraphs, got ${rawTurns.length}`);
  }
  const warnings: string[] = [];
  const turns: ShowTurn[] = [];
  rawTurns.forEach((value, i) => {
    const n = i + 1;
    const t = (value ?? {}) as { host?: unknown; text?: unknown };
    // One presenter: a paragraph may name host A or no host, never anyone else. A mood is ignored.
    if (t.host !== undefined && t.host !== 'A') throw new ShowScriptError(`Paragraph ${n}: one presenter only, host must be "A" or absent`);
    if (typeof t.text !== 'string') throw new ShowScriptError(`Paragraph ${n}: text must be a string`);
    const text = cleanText(t.text, n, warnings, source, false);
    if (!/\p{L}/u.test(text)) {
      warnings.push(`Paragraph ${n}: dropped, no words to speak (${t.text.length} chars)`);
      return;
    }
    if (text.length > MAX_TURN_CHARS) throw new ShowScriptError(`Paragraph ${n}: ${text.length} characters, limit ${MAX_TURN_CHARS}`);
    if (/\d/.test(text)) warnings.push(`Paragraph ${n}: contains digits (numbers should be words)`);
    // Host and mood are unused by calm; they keep the ShowTurn shape the rest of the pipeline reads.
    turns.push({ host: 'A', mood: 'warm', text });
  });
  if (turns.length < MIN_CALM_PARAGRAPHS) {
    throw new ShowScriptError(`Only ${turns.length} paragraphs left after dropping ones with no words; need ${MIN_CALM_PARAGRAPHS}`);
  }
  return { turns, warnings };
}

/**
 * Every strip comes before the label and tag checks, so nothing they would catch can
 * reappear afterwards: "**B:**" only becomes a label once the asterisks go, "<*cheer*>"
 * only a tag. Gemini reads whatever is left verbatim.
 * keepSounds false (calm): every tag goes, the whitelisted sounds too.
 */
function cleanText(input: string, n: number, warnings: string[], source: string, keepSounds = true): string {
  let text = input.replace(ENTITY, (_m, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()];
    const code = dec ? parseInt(dec, 10) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
  });

  text = text.replace(KEYCAP, ' ').replace(EMOJI, ' ');

  // [laughs] goes whatever it says; *...*, _..._ and (...) only when they are a stage
  // direction, so "*יופי*", "(בזום)" and a summary's own "(ערב צחוק)" keep their words.
  // Before the markdown strip, which would otherwise turn "*צוחק*" into the word itself.
  text = text.replace(/\[[^\]\n]{0,30}\]/g, m => {
    warnings.push(`Turn ${n}: removed a cue of ${m.length} chars`);
    return ' ';
  });
  text = text.replace(STAGE_SPAN, (m, starred: string | undefined, underscored: string | undefined, paren: string | undefined) => {
    if (!isStageDirection(starred ?? underscored ?? paren ?? '', source)) return m;
    warnings.push(`Turn ${n}: removed a cue of ${m.length} chars`);
    return ' ';
  });

  text = text.replace(/[*_#`~]/g, '');

  // |wow| backchannels make a phantom second voice in a single-voice request.
  text = text.replace(/\|[^|\n]{0,40}\|/g, m => {
    warnings.push(`Turn ${n}: removed a backchannel of ${m.length} chars`);
    return ' ';
  }).replace(/\|/g, ' ');

  // Keep whitelisted sounds, normalised to <name>. HTML and any other tag go.
  text = text.replace(ANY_TAG, (m, slash: string, name: string) => {
    const tag = name.toLowerCase();
    if (keepSounds && !slash && SOUNDS.has(tag)) return ` <${tag}> `;
    warnings.push(`Turn ${n}: removed a tag of ${m.length} chars`);
    return ' ';
  });

  text = text.replace(LEADING_LABEL, '$1 ');
  if (INNER_LABEL.test(text)) {
    throw new ShowScriptError(`Turn ${n}: contains another speaker label; one host per turn`);
  }

  // Last guard: only exact sound tags may carry angle brackets (and none at all without sounds).
  text = text.replace(keepSounds ? KEPT_SOUND_OR_BRACKET : /[<>]/g, m => {
    if (m.length > 1) return m;
    warnings.push(`Turn ${n}: removed stray ${m}`);
    return ' ';
  });

  return text.replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim();
}

/**
 * At most MAX_SOUNDS_PER_SHOW sounds, never on consecutive turns. Later ones are dropped.
 * The opening greets and the closing signs off, so a sound there answers nothing in the
 * script: it goes too, without using the budget.
 */
function enforceSoundBudget(turns: ShowTurn[], warnings: string[]): void {
  let used = 0;
  let lastTurn = -2;
  turns.forEach((turn, i) => {
    const edge = i === 0 ? 'opening' : i === turns.length - 1 ? 'closing' : null;
    turn.text = turn.text
      .replace(SOUND_TAG, tag => {
        if (edge) {
          warnings.push(`Turn ${i + 1}: dropped ${tag} (${edge} turn)`);
          return ' ';
        }
        if (used < MAX_SOUNDS_PER_SHOW && (lastTurn === i || lastTurn < i - 1)) {
          used++;
          lastTurn = i;
          return tag;
        }
        warnings.push(`Turn ${i + 1}: dropped ${tag} (sound budget)`);
        return ' ';
      })
      .replace(/\s+/g, ' ')
      .trim();
  });
}

function speakable(text: string, language: string, listenerGender: 'male' | 'female'): string {
  return language === 'he' ? pointSecondPerson(pointHebrewTimes(text), listenerGender) : text;
}

/**
 * Turns as TTS lines: mood becomes its style string; Hebrew words get their niqqud. Calm: one voice (A) and
 * CALM_STYLE on every line, the same pointing.
 */
export function toShowLines(turns: ShowTurn[], language: string, listenerGender: 'male' | 'female', format: ShowFormat = 'show'): ShowLine[] {
  if (format === 'calm') {
    return turns.map(turn => ({ host: 'A', text: speakable(turn.text, language, listenerGender), style: CALM_STYLE }));
  }
  return turns.map(turn => ({
    host: turn.host,
    text: speakable(turn.text, language, listenerGender),
    style: moodStyle(turn.mood),
    whisper: turn.text.includes('<whispers>'),
  }));
}
