// The zmanim screen's words in Node: the real messages through next-intl's createTranslator over calendarHome, and Rubik's own widths.

import fs from 'node:fs';
import path from 'node:path';
import { createTranslator } from 'next-intl';
import { zmanShortName } from '../../src/lib/calendar-view/zman-how';
import { fastName, type ZmanWordsT } from '../../src/lib/calendar-view/zman-words';
import type { LabelWords } from '../../src/lib/zman-levels/labels';
import { Measure } from '../../src/lib/zman-levels/text';
import { rubikFaces, rubikWidth } from './rubik';
import { LOCALES, ROOT, type Locale } from './zman-world';

export const homeWords = Object.fromEntries(
  LOCALES.map((l) => {
    const messages = JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8')) as never;
    return [l, createTranslator({ locale: l, messages, namespace: 'calendarHome' as never, onError: (error) => { throw error; } }) as unknown as ZmanWordsT];
  }),
) as Record<Locale, ZmanWordsT>;

export const labelWords = (locale: Locale): LabelWords => {
  const t = homeWords[locale];
  return { name: (row) => zmanShortName(t, row.source), fast: (row) => (row.fast ? fastName(t, row.fast) : null) };
};

const faces = { 400: rubikFaces(400), 500: rubikFaces(500), 600: rubikFaces(600) };
/** Rubik as the screen measures it: a word's advances, a space's too. */
export const rubikMeasure = (): Measure => new Measure((text, weight) => rubikWidth(faces[weight], text, 15));
