// Smoke test for the home's date title in Rubik (sky revamp, spec docs/superpowers/specs/2026-12-21-sky-revamp-design.md §5,
// plan Task 3): the header may not get taller, so the title's longest word must fit the text column beside the buttons, or
// the buttons drop to a row of their own (.ch-head-text keeps min-content: a word never runs into them).
//
//  - T1 the header's geometry is the one measured here: the title is 22 px in weight 600, the header's inline padding 16 px,
//    four 44 px buttons whose gaps grow with --ch-head-ease (0 at a 348 px header, 16 px from 364 px); at a 390 px phone with
//    four buttons (the zmanim clock's) that leaves the column 146 px.
//  - T2 the widest word the title can hold, per language: every day of 2027 through formatDayLong (the header's own
//    formatter), split on spaces, its first letter upper-case as ::first-letter draws it, measured with Rubik 600's own
//    advances (opentype.js over @fontsource/rubik's woff files: each character from the face whose unicode-range
//    holds it, as the browser picks the subset, kerned within a face) plus the title's letter-spacing for that
//    language (.ch-head-title, and a :lang() rule over it), fits the column.
//  - T3 the measure is real: without the letter-spacing Russian's "Понедельник," is wider than the column (so the trim is
//    needed), and the fonts hold every character the titles use.
//
// No network, no DB. The fonts are read from node_modules (the package the pages serve).
//   TZ=UTC npx tsx scripts/smoke-title-fit.ts

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { HOME_SHELL_CSS } from '../app/[locale]/(app)/dashboard/home-shell';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { formatDayLong } from '../src/lib/calendar-view/format';

const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);
const FONT_DIR = path.join(ROOT, 'node_modules/@fontsource/rubik');

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const show = (value: unknown) => JSON.stringify(value);

// opentype.js ships no types: the two calls this smoke makes.
type Glyph = { index: number };
type Font = { unitsPerEm: number; charToGlyph(ch: string): Glyph; getAdvanceWidth(text: string, size: number, options?: { kerning?: boolean }): number };
const opentype = nodeRequire('opentype.js') as { parse(buffer: ArrayBuffer): Font };

/** The body of the rule whose selector is exactly `selector`, in `css`. */
function rule(css: string, selector: string): string {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  assert(m, `no rule ${selector}`);
  return m[1];
}

// ---- The faces, as the browser picks them ----

type Face = { file: string; ranges: [number, number][]; font?: Font };

/** Rubik's @font-face rules for one weight, in the order @fontsource writes them (latin last). */
function facesOf(weight: number): Face[] {
  const css = fs.readFileSync(path.join(FONT_DIR, `${weight}.css`), 'utf8');
  return [...css.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => {
    const file = /url\(\.\/files\/([\w-]+\.woff)\) format\('woff'\)/.exec(m[1])?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(m[1])?.[1];
    assert(file && range, `a face without a woff or a range: ${m[1].slice(0, 120)}`);
    const ranges = range.split(',').map((r) => {
      const [a, b] = r.trim().replace(/^U\+/i, '').split('-');
      return [parseInt(a, 16), parseInt(b ?? a, 16)] as [number, number];
    });
    return { file, ranges };
  });
}

function fontOf(face: Face): Font {
  if (!face.font) {
    const buf = fs.readFileSync(path.join(FONT_DIR, 'files', face.file));
    face.font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  }
  return face.font;
}

/**
 * The face a character is drawn from: of the faces whose unicode-range holds it, the last one declared (CSS Fonts 4
 * §4.5: overlapping ranges are checked in reverse order), and one that has the glyph.
 */
function faceFor(faces: Face[], ch: string): Face | null {
  const cp = ch.codePointAt(0) as number;
  for (let i = faces.length - 1; i >= 0; i--) {
    const face = faces[i];
    if (!face.ranges.some(([a, b]) => cp >= a && cp <= b)) continue;
    if (fontOf(face).charToGlyph(ch).index > 0) return face;
  }
  return null;
}

/** A word's width in px: each run of characters from one face kerned with that face, plus the letter-spacing after every character. */
function widthOf(faces: Face[], word: string, size: number, spacingEm: number): number {
  const runs: { face: Face; text: string }[] = [];
  for (const ch of word) {
    const face = faceFor(faces, ch);
    assert(face, `no face of Rubik draws ${show(ch)} (U+${(ch.codePointAt(0) as number).toString(16)})`);
    const last = runs[runs.length - 1];
    if (last && last.face === face) last.text += ch;
    else runs.push({ face, text: ch });
  }
  const advances = runs.reduce((sum, run) => sum + fontOf(run.face).getAdvanceWidth(run.text, size, { kerning: true }), 0);
  return advances + [...word].length * spacingEm * size;
}

// ---- The header's geometry ----

const PHONE = 390;
const BUTTONS = 4;
const LOCALES = ['en', 'he', 'ru'] as const;

/** The title's letter-spacing in em for a language: .ch-head-title's, or its :lang() rule's. */
function spacingFor(locale: string): number {
  const read = (body: string | null) => {
    if (body === null) return null;
    const m = /letter-spacing:\s*([^;]+);/.exec(body);
    if (!m) return null;
    const em = /^(-?\d*\.?\d+)em$/.exec(m[1].trim());
    assert(em || m[1].trim() === 'normal' || m[1].trim() === '0', `the title's letter-spacing is not in em: ${m[1]}`);
    return em ? Number(em[1]) : 0;
  };
  const own = (() => {
    try {
      return rule(HOME_SHELL_CSS, `.ch-head-title:lang(${locale})`);
    } catch {
      return null;
    }
  })();
  return read(own) ?? read(rule(HOME_SHELL_CSS, '.ch-head-title')) ?? 0;
}

/** The title's words for a language: every day of 2027, its first letter upper-case (::first-letter), split on spaces. */
function wordsOf(locale: string): string[] {
  const words = new Set<string>();
  for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 24 * 60 * 60 * 1000) {
    const title = formatDayLong(new Date(t).toISOString().slice(0, 10), locale);
    assert(title, `${locale}: no title for ${new Date(t).toISOString().slice(0, 10)}`);
    const shown = title.charAt(0).toLocaleUpperCase(locale) + title.slice(1);
    for (const word of shown.split(/\s+/)) if (word) words.add(word);
  }
  return [...words];
}

async function main() {
  let room = 0;
  const faces = facesOf(600);

  await check('T1 the header\'s geometry: the title 22 px in weight 600; 16 px inline padding; four 44 px buttons; the gaps 4 and 8 px plus a quarter of --ch-head-ease (0 at a 348 px header, 16 px from 364 px); the text column at a 390 px phone with four buttons is 146 px', () => {
    const title = rule(HOME_SHELL_CSS, '.ch-head-title');
    assert(/font-size:\s*22px;/.test(title) && /font-weight:\s*600;/.test(title), `the title: ${title}`);
    const head = rule(HOME_SHELL_CSS, '.ch-head');
    const padding = /padding:\s*(\d+)px (\d+)px/.exec(head);
    assert(padding && padding[2] === '16', `the header's padding: ${padding?.[0]}`);
    const ease = /--ch-head-ease:\s*clamp\(0px, 100cqi - (\d+)px, (\d+)px\);/.exec(head);
    assert(ease && ease[1] === '348' && ease[2] === '16', `the ease: ${ease?.[0]}`);
    const columnGap = /column-gap:\s*calc\((\d+)px \+ var\(--ch-head-ease\) \/ 4\);/.exec(head);
    const buttonGap = /gap:\s*calc\((\d+)px \+ var\(--ch-head-ease\) \/ 4\);/.exec(rule(HOME_SHELL_CSS, '.ch-head-buttons'));
    assert(columnGap && buttonGap, `the gaps: ${columnGap?.[0]} / ${buttonGap?.[0]}`);
    const button = rule(APP_SCREEN_CSS, '.ch-icon-btn');
    assert(/inline-size:\s*44px;/.test(button), `a header button: ${button}`);
    const e = Math.min(Number(ease[2]), Math.max(0, PHONE - Number(ease[1])));
    room = PHONE - 2 * Number(padding[2]) - (BUTTONS * 44 + (BUTTONS - 1) * (Number(buttonGap[1]) + e / 4)) - (Number(columnGap[1]) + e / 4);
    assert(room === 146, `the column at ${PHONE} px: ${room}`);
  });

  await check('T2 the widest word of the title fits the column in en, he and ru: every day of 2027 (formatDayLong), first letter upper-case, in Rubik 600 at 22 px with the language\'s letter-spacing', () => {
    assert(room > 0, 'T1 found no room');
    const over: string[] = [];
    const widest: Record<string, string> = {};
    for (const locale of LOCALES) {
      const spacing = spacingFor(locale);
      let best = { word: '', width: 0 };
      for (const word of wordsOf(locale)) {
        const width = widthOf(faces, word, 22, spacing);
        if (width > best.width) best = { word, width };
        if (width > room) over.push(`${locale} ${word}: ${width.toFixed(1)} px`);
      }
      widest[locale] = `${best.word} ${best.width.toFixed(1)} px (letter-spacing ${spacing}em)`;
    }
    assert(over.length === 0, `wider than the ${room} px column: ${show(over.slice(0, 6))} (widest ${show(widest)})`);
  });

  await check('T3 the measure is real: Rubik draws every character of the titles, and without its letter-spacing Russian\'s "Понедельник," (155 px) is wider than the column, while Hebrew\'s widest word is under it', () => {
    for (const locale of LOCALES) for (const word of wordsOf(locale)) widthOf(faces, word, 22, 0);
    const monday = widthOf(faces, 'Понедельник,', 22, 0);
    assert(monday > room && monday > 150 && monday < 160, `"Понедельник," at 22 px: ${monday.toFixed(1)} px`);
    const hebrew = Math.max(...wordsOf('he').map((w) => widthOf(faces, w, 22, 0)));
    assert(hebrew > 60 && hebrew < room, `Hebrew's widest: ${hebrew.toFixed(1)} px`);
  });

  let failed = 0;
  for (const r of results) {
    process.stdout.write(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}\n`);
    if (!r.ok) failed++;
  }
  process.stdout.write(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  process.stdout.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
