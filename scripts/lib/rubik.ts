// Rubik's own widths in Node, for the smokes that need to know what fits where no browser is: opentype.js over
// @fontsource/rubik's woff files (the package the pages serve), each character from the face whose unicode-range holds it, as
// the browser picks the subset, kerned within a face. A browser's shaping and rounding can differ by a fraction of a pixel.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const FONT_DIR = path.resolve(__dirname, '../../node_modules/@fontsource/rubik');
const nodeRequire = createRequire(__filename);

// opentype.js ships no types: the two calls made here.
type Font = { charToGlyph(ch: string): { index: number }; getAdvanceWidth(text: string, size: number, options?: { kerning?: boolean }): number };
const opentype = nodeRequire('opentype.js') as { parse(buffer: ArrayBuffer): Font };

export type RubikFace = { file: string; ranges: Array<[number, number]>; font?: Font };

/** Rubik's @font-face rules for one weight, in the order @fontsource writes them (latin last). */
export function rubikFaces(weight: number): RubikFace[] {
  const css = fs.readFileSync(path.join(FONT_DIR, `${weight}.css`), 'utf8');
  return [...css.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => {
    const file = /url\(\.\/files\/([\w-]+\.woff)\) format\('woff'\)/.exec(m[1])?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(m[1])?.[1];
    if (!file || !range) throw new Error(`a face without a woff or a range: ${m[1].slice(0, 120)}`);
    const ranges = range.split(',').map((r): [number, number] => {
      const [a, b] = r.trim().replace(/^U\+/i, '').split('-');
      return [parseInt(a, 16), parseInt(b ?? a, 16)];
    });
    return { file, ranges };
  });
}

function fontOf(face: RubikFace): Font {
  if (!face.font) {
    const buf = fs.readFileSync(path.join(FONT_DIR, 'files', face.file));
    face.font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  }
  return face.font;
}

/** The face a character is drawn from: the last declared one whose range holds it (CSS Fonts 4 §4.5) and that has the glyph. */
function faceFor(faces: RubikFace[], ch: string): RubikFace | null {
  const cp = ch.codePointAt(0) as number;
  for (let i = faces.length - 1; i >= 0; i--) {
    const face = faces[i];
    if (face.ranges.some(([a, b]) => cp >= a && cp <= b) && fontOf(face).charToGlyph(ch).index > 0) return face;
  }
  return null;
}

/** A word's width in px: each run of characters from one face kerned with that face, plus the letter-spacing after every character. */
export function rubikWidth(faces: RubikFace[], word: string, size: number, spacingEm = 0): number {
  const runs: Array<{ face: RubikFace; text: string }> = [];
  for (const ch of word) {
    const face = faceFor(faces, ch);
    if (!face) throw new Error(`no face of Rubik draws ${JSON.stringify(ch)} (U+${(ch.codePointAt(0) as number).toString(16)})`);
    const last = runs[runs.length - 1];
    if (last && last.face === face) last.text += ch;
    else runs.push({ face, text: ch });
  }
  const advances = runs.reduce((sum, run) => sum + fontOf(run.face).getAdvanceWidth(run.text, size, { kerning: true }), 0);
  return advances + [...word].length * spacingEm * size;
}
