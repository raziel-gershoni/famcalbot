/**
 * Two-host voice show: shapes shared by the writer, the validator and TTS.
 * See docs/superpowers/specs/2026-10-12-two-host-voice-show-design.md.
 */

export type ShowHost = 'A' | 'B';

/**
 * Which summary the show is about. Tomorrow is its own kind so the writer knows the day
 * from code: given only the summary's own "מחר" label, it still opened with "good
 * morning, today is..." in every eval run.
 */
export type ShowKind = 'daily' | 'tomorrow' | 'weekly' | 'weather';

export const MOODS = [
  'hype',
  'triumph',
  'suspense',
  'amused',
  'surprised',
  'mock_disappointed',
  'secret',
  'warm',
] as const;

export type Mood = (typeof MOODS)[number];

/**
 * The hosts' persona, on every line. Built-in voices start calmer than an excited
 * commentator, so it asks for high energy; picked by ear on 2026-10-12 from four
 * built-in pairs in two styles.
 */
export const HOST_STYLE = 'high-energy, excited sports commentator';

/**
 * The style string each mood sends in speechMetadata. Every mood keeps the hosts'
 * sports-commentator persona and only adds a colour, so each host stays one person at
 * one pace. Mood styles of their own ("slow and suspenseful", "warm and relaxed,
 * slower") dropped a host's pitch by about nine semitones and slowed suspense by 30%,
 * and the owner heard the two hosts as four people. With the persona kept, every
 * colour below measured within 8% of the base pace and 3 semitones of its pitch.
 * "Confidential" and "conspiratorial" still dropped six to seven semitones, so secret
 * leans in instead. Kept short on purpose: short styles never changed the spoken words
 * (0 of 57 takes) while long director's notes did (4 of 5).
 */
const MOOD_COLOURS: Record<Mood, string> = {
  hype: '',
  triumph: 'celebrating',
  suspense: 'teasing',
  amused: 'amused',
  surprised: 'surprised',
  mock_disappointed: 'playfully disappointed',
  secret: 'leaning in close',
  warm: 'warm',
};

/** A mood's style string: the hosts' persona plus the mood's colour. */
export function moodStyle(mood: Mood): string {
  return MOOD_COLOURS[mood] ? `${HOST_STYLE}, ${MOOD_COLOURS[mood]}` : HOST_STYLE;
}

export const MOOD_STYLES = Object.fromEntries(MOODS.map(mood => [mood, moodStyle(mood)])) as Record<Mood, string>;

/**
 * Inline sounds the hosts may use. Each was heard by a blind listener on both hosts in
 * sports style. Giggle and snicker collapse into a laugh, groan and phew into a sigh,
 * and cheer, shout, tsk and pff did nothing, so they are not offered.
 */
export const SOUND_TAGS = ['chuckle', 'laugh', 'sigh', 'gasp', 'whispers', 'throat-clearing'] as const;

export const MAX_SOUNDS_PER_SHOW = 2;
export const MIN_TURNS = 4;
export const MAX_TURNS = 30;
export const MAX_TURN_CHARS = 400;

export interface ShowTurn {
  host: ShowHost;
  mood: Mood;
  /** Words to speak, possibly with whitelisted <sound> tags. No HTML, no labels. */
  text: string;
}

export interface ShowScript {
  turns: ShowTurn[];
  /** What the validator repaired silently (stripped tags, unknown moods). For logs: kinds and lengths, never the model's words. */
  warnings: string[];
}

/** One line as TTS receives it. */
export interface ShowLine {
  host: ShowHost;
  text: string;
  style?: string;
  /** Whispered lines keep their level below the host's normal voice when mixed. */
  whisper?: boolean;
}

/** A voice note ready to send. */
export interface ProducedVoice {
  filePath: string;
  /** Admin-only metrics caption, Telegram HTML. */
  caption?: string;
  /** For analytics. */
  durationSeconds: number;
}

/**
 * How a person's summary voice notes sound (User.voiceFormat, Settings "Voice style"): the two-host show, or one
 * calm presenter reading the same content (spec docs/superpowers/specs/2026-11-07-calm-voice-design.md).
 */
export type ShowFormat = 'show' | 'calm';

/** The closed set the settings route accepts; anything else is refused with 400 and never stored. */
export function isVoiceFormat(value: unknown): value is ShowFormat {
  return value === 'show' || value === 'calm';
}

/** A row's format, the one reader of User.voiceFormat: only exactly 'calm' is calm; missing or unknown is the show. */
export function voiceFormatOf(user: { voiceFormat?: string | null }): ShowFormat {
  return user.voiceFormat === 'calm' ? 'calm' : 'show';
}

/**
 * The calm presenter's persona, the same on every paragraph. It is picked by ear with the voice in the owner's blind
 * round (spec §4) and frozen there: no mood colour, no pace word ("slowly" ran about 40% slower), no "morning"
 * (evening notes use it too). The style changes the timbre, so changing it means listening again.
 */
export const CALM_STYLE = 'calm, warm radio presenter';

/** Calm paragraphs per voice note (each is one TTS request). The prompt asks for 4-8 (weather 3-6). */
export const MIN_CALM_PARAGRAPHS = 2;
export const MAX_CALM_PARAGRAPHS = 12;
