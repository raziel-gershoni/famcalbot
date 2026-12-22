// Smoke test for the home's date title in Rubik (sky revamp, spec docs/superpowers/specs/2026-12-21-sky-revamp-design.md §5,
// plan Task 3): the header's lines may not get taller (spec §5; the only height the header gains is the home's room for
// the sun, §11 D2), so the title's longest word must fit the text column beside the buttons, or the buttons drop to a row
// of their own (.ch-head-text keeps min-content: a word never runs into them). Rubik is wider than the system font it
// replaces, so each language's title is drawn the least tighter it needs (a :lang() rule).
//
//  - T1 the header's geometry is the one measured here, read from the CSS: the title is 22 px in weight 600, the header's
//    inline padding 16 px, 44 px buttons whose gaps grow with --ch-head-ease (0 at a 348 px header, 16 px from 364 px),
//    the narrow gaps under 348 px, and four buttons under 348 px on a row of their own (the data-buttons="4" rule). So the
//    column beside four buttons is 120 px from 348 to 364 px and the width less 244 px above (131 at a 375 px phone, 146
//    at 390), and beside three it is 128 px at a 320 px phone.
//  - T2 the widest word the title can hold, per language: every day of 2027 through formatDayLong (the header's own
//    formatter), split on spaces, its first letter upper-case as ::first-letter draws it, measured with Rubik 600's own
//    advances (opentype.js over @fontsource/rubik's woff files: each character from the face whose unicode-range
//    holds it, as the browser picks the subset, kerned within a face) plus the title's letter-spacing for that
//    language (.ch-head-title, and a :lang() rule over it), fits the column with a pixel to spare (a browser's shaping
//    and rounding can differ from opentype.js's by a fraction) at every header width from 320 to 430 px with three
//    buttons and from 348 px with four (under 348 four take a row of their own by design), from where FITS_FROM says:
//    - English and Hebrew from the thresholds themselves: 320 px with three buttons, 348 px with four, where the day
//      keeps its 120 px. English needs its trim for that ("Wednesday," is 129 px untrimmed; today's system font drew it
//      at about 122 px in SF Pro and 117 in Roboto Medium, so on a 360 px Android it fitted).
//    - Russian from 340 px with three buttons and 390 px with four. Its two long weekdays ("Понедельник,",
//      "Воскресенье,") are wider than 120 px in any font: today's system font drew them at about 147 and 143 px (SF Pro
//      Semibold at 22 px, measured with CoreText; Roboto Medium about 145 and 139), so on an iPhone below 392 px with four
//      buttons (and 340 px with three) they already put the buttons on a row of their own, as the CSS's own note said.
//      Trimmed, Rubik's fit from 389 px (390 with the pixel to spare), so the header's lines are nowhere taller than
//      today's (the only height the header gains is the home's room for the sun, §11 D2). So on a 375 px phone (an
//      iPhone mini or SE: 131 px) and a 360 px Android (120 px) a Russian Monday or Sunday still puts four buttons on
//      their own row. Fitting them there would take the title to 20 px at -0.05em at 375 px (or -0.1em at 22 px), and to
//      about 18 px at 360, against the spec's 22 px: the owner's call (plan Task 3's report, the rulings).
//  - T3 the measure is real: without their letter-spacing English's "Wednesday," is wider than the 120 px column and
//    Russian's "Понедельник," than the 146 px one (so both trims are needed), Hebrew's widest word fits untrimmed, and the
//    fonts hold every character the titles use.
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

const LOCALES = ['en', 'he', 'ru'] as const;
type Locale = (typeof LOCALES)[number];

/** The widest header the sweep checks (a large phone upright; the column only grows with the width). */
const WIDEST = 430;
/** What a word leaves of the column: a browser's shaping and rounding can differ from opentype.js's by a fraction of a pixel. */
const SPARE = 1;

/**
 * The header width from which each language's title must keep the day beside three and four buttons (the note at the top):
 * English and Hebrew from the thresholds, Russian, whose two long weekdays fit no 120 px column in any font, from where
 * today's system font kept them there (340 px with three) or earlier (390 px with four, where it took 392).
 */
const FITS_FROM: Record<Locale, Record<3 | 4, number>> = {
  en: { 3: 320, 4: 348 },
  he: { 3: 320, 4: 348 },
  ru: { 3: 340, 4: 390 },
};

const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The bodies of every `@container <query> { … }` block of `css`, braces balanced. */
function containerBlocks(css: string, query: string): string[] {
  const head = `@container ${query} {`;
  const blocks: string[] = [];
  for (let at = css.indexOf(head); at !== -1; at = css.indexOf(head, at + 1)) {
    let depth = 0;
    for (let i = at + head.length - 1; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        blocks.push(css.slice(at + head.length, i));
        break;
      }
    }
  }
  return blocks;
}

/** The body of the rule whose selector is exactly `selector` in one of `blocks`. */
function ruleIn(blocks: string[], selector: string): string {
  for (const block of blocks) {
    const m = new RegExp(`\\n\\s*${esc(selector)} \\{([^}]*)\\}`).exec(block);
    if (m) return m[1];
  }
  throw new Error(`no rule ${selector} in the narrow container query`);
}

/** The header's numbers as the CSS writes them (T1 reads them). */
type Geometry = {
  padding: number;
  button: number;
  /** Where the ease starts (and the narrow container query ends), and its most. */
  narrow: number;
  easeMax: number;
  /** The gaps' least, each plus a quarter of the ease. */
  columnGap: number;
  buttonGap: number;
  /** The gaps under `narrow`. */
  narrowColumnGap: number;
  narrowButtonGap: number;
};

/** The text column's room beside `buttons` buttons at a header `width` px wide; null where four take a row of their own. */
function roomAt(g: Geometry, width: number, buttons: number): number | null {
  if (width < g.narrow) {
    if (buttons >= 4) return null;
    return width - 2 * g.padding - (buttons * g.button + (buttons - 1) * g.narrowButtonGap) - g.narrowColumnGap;
  }
  const ease = Math.min(g.easeMax, Math.max(0, width - g.narrow));
  return width - 2 * g.padding - (buttons * g.button + (buttons - 1) * (g.buttonGap + ease / 4)) - (g.columnGap + ease / 4);
}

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
  let geometry: Geometry | null = null;
  const faces = facesOf(600);

  await check('T1 the header\'s geometry: the title 22 px in weight 600; 16 px inline padding; 44 px buttons; the gaps 4 and 8 px plus a quarter of --ch-head-ease (0 at a 348 px header, 16 px from 364 px), 8 and 12 px under 348 px, where four buttons take a row of their own; so the column beside four buttons is 120 px from 348 to 364 px, 131 px at a 375 px phone and 146 px at 390, and beside three 128 px at 320', () => {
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
    const narrow = containerBlocks(HOME_SHELL_CSS, `(inline-size < ${ease[1]}px)`);
    assert(narrow.length > 0, `no @container (inline-size < ${ease[1]}px) block`);
    const narrowColumnGap = /column-gap:\s*(\d+)px;/.exec(ruleIn(narrow, '.ch-head'));
    const narrowButtonGap = /gap:\s*(\d+)px;/.exec(ruleIn(narrow, '.ch-head-buttons'));
    assert(narrowColumnGap && narrowButtonGap, `the narrow gaps: ${narrowColumnGap?.[0]} / ${narrowButtonGap?.[0]}`);
    assert(/flex-basis:\s*100%;/.test(ruleIn(narrow, '.ch-head[data-buttons="4"] .ch-head-text')), 'four buttons under the threshold do not take a row of their own');
    const button = rule(APP_SCREEN_CSS, '.ch-icon-btn');
    assert(/inline-size:\s*44px;/.test(button), `a header button: ${button}`);
    const g: Geometry = {
      padding: Number(padding[2]),
      button: 44,
      narrow: Number(ease[1]),
      easeMax: Number(ease[2]),
      columnGap: Number(columnGap[1]),
      buttonGap: Number(buttonGap[1]),
      narrowColumnGap: Number(narrowColumnGap[1]),
      narrowButtonGap: Number(narrowButtonGap[1]),
    };
    const pins: [number, number, number | null][] = [[347, 4, null], [348, 4, 120], [360, 4, 120], [364, 4, 120], [375, 4, 131], [390, 4, 146], [320, 3, 128], [348, 3, 168]];
    const got = pins.map(([width, buttons]) => roomAt(g, width, buttons));
    assert(show(got) === show(pins.map(([, , room]) => room)), `the column at ${show(pins.map(([w, b]) => `${w}/${b}`))}: ${show(got)}`);
    geometry = g;
  });

  await check(`T2 the widest word of the title fits the column with ${SPARE} px to spare in en, he and ru, every day of 2027 (formatDayLong), first letter upper-case, in Rubik 600 at 22 px with the language's letter-spacing: at every header width up to ${WIDEST} px from ${show(FITS_FROM)} (three and four buttons)`, () => {
    const g = geometry;
    assert(g, 'T1 read no geometry');
    const over: string[] = [];
    const widest: Record<string, string> = {};
    for (const locale of LOCALES) {
      const spacing = spacingFor(locale);
      let best = { word: '', width: 0 };
      for (const word of wordsOf(locale)) {
        const width = widthOf(faces, word, 22, spacing);
        if (width > best.width) best = { word, width };
      }
      let fitsFrom = 0;
      for (let width = WIDEST; width >= g.narrow; width--) {
        const room = roomAt(g, width, 4) as number;
        if (best.width > room - SPARE) break;
        fitsFrom = width;
      }
      widest[locale] = `${best.word} ${best.width.toFixed(1)} px (letter-spacing ${spacing}em), beside four buttons from ${fitsFrom || 'never'} px`;
      for (const buttons of [3, 4] as const) {
        for (let width = FITS_FROM[locale][buttons]; width <= WIDEST; width++) {
          const room = roomAt(g, width, buttons);
          assert(room !== null, `${locale}: no column beside ${buttons} buttons at ${width} px`);
          if (best.width > room - SPARE) {
            over.push(`${locale} beside ${buttons} buttons at ${width} px: ${best.word} ${best.width.toFixed(1)} px in ${room} px`);
            break;
          }
        }
      }
    }
    assert(over.length === 0, `too wide: ${show(over)} (widest ${show(widest)})`);
  });

  await check('T3 the measure is real: Rubik draws every character of the titles; without their letter-spacing English\'s "Wednesday," (129 px) is wider than the 120 px column and Russian\'s "Понедельник," (155 px) than the 146 px one, so both trims are needed, while Hebrew\'s widest word fits untrimmed', () => {
    const g = geometry;
    assert(g, 'T1 read no geometry');
    for (const locale of LOCALES) for (const word of wordsOf(locale)) widthOf(faces, word, 22, 0);
    const wednesday = widthOf(faces, 'Wednesday,', 22, 0);
    assert(wednesday > (roomAt(g, 348, 4) as number) - SPARE && wednesday > 125 && wednesday < 132, `"Wednesday," at 22 px: ${wednesday.toFixed(1)} px`);
    const monday = widthOf(faces, 'Понедельник,', 22, 0);
    assert(monday > (roomAt(g, 390, 4) as number) - SPARE && monday > 150 && monday < 160, `"Понедельник," at 22 px: ${monday.toFixed(1)} px`);
    const hebrew = Math.max(...wordsOf('he').map((w) => widthOf(faces, w, 22, 0)));
    assert(hebrew > 60 && hebrew <= (roomAt(g, 348, 4) as number) - SPARE, `Hebrew's widest: ${hebrew.toFixed(1)} px`);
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
