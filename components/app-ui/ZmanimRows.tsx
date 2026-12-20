// The rows of a day's zmanim (spec docs/superpowers/specs/2026-10-30-public-zmanim-design.md §6.1): the one drawing the
// sun sheet (app/[locale]/(app)/dashboard/ZmanimSheet.tsx) and the public city pages share, so both show the same words,
// accent and dash.
//
// - each row is the set's zman named with its opinion (zman-words.ts zmanRowName, the editor's words), or a window row (WINDOW_ROW_KEYS:
//   the candle lighting, the candle lighting "not before", the end of Shabbat, of Yom Tov or of both) in the accent
//   (is-key); its time in 24 hours in the list's zone, left to right inside Hebrew;
// - a row a fast begins or ends at (row.fast, spec docs/superpowers/specs/2026-12-20-fast-times-design.md) keeps its own name
//   and time, and a second line under the name names the fast in the accent (is-fast); with `fastOnly` (the public month
//   list's fast entries, whose subject is the fast) it is named by the fast alone, in the accent (is-key);
// - a zman the sun does not make that day shows a dash, with "No time this day" for a reader (is-none);
// - under the rows, the halachic hour under each opinion the set counts by, when the list has any (a no-break space after
//   each middle dot, so a dash for an hour the sun does not make never starts a line: smoke-site-truth T6's rule).
//
// A plain component: no 'use client', no hooks and no next-intl import. The caller gives it calendarHome's translator
// (useTranslations in the sheet, getTranslations on a server page) and a list in the shape both the Mini App's answer
// (ZmanimListResponse) and the engine's day list have. Its CSS is ZMANIM_SHEET_CSS (src/lib/calendar-view/zmanim-sheet-css.ts).

import type { ReactElement } from 'react';
import { formatTime } from '@/src/lib/calendar-view/format';
import { fastName, zmanRowName, type ZmanWordsT } from '@/src/lib/calendar-view/zman-words';
import { WINDOW_ROW_KEYS, formatHalachicHour, type ZmanimListResponse } from '@/src/lib/calendar-view/zmanim-list';

/** What the rows read of a day's list: the zone, the rows and the hours (ZmanimListResponse and the engine's ZmanDayList both fit). */
export type ZmanimRowsList = Pick<ZmanimListResponse, 'tz' | 'rows' | 'hours'>;

export interface ZmanimRowsProps {
  list: ZmanimRowsList;
  locale: string;
  /** calendarHome's translator. */
  t: ZmanWordsT;
  /** Name a fast's row by the fast alone (the month list's fast entries), not by its zman with the fast under it. */
  fastOnly?: boolean;
}

export function ZmanimRows({ list, locale, t, fastOnly = false }: ZmanimRowsProps): ReactElement {
  return (
    <>
      <ul className="ch-zl-rows" role="list">
        {list.rows.map((row) => (
          <li key={row.key} className={`ch-zl-row${WINDOW_ROW_KEYS.includes(row.key) || (fastOnly && row.fast) ? ' is-key' : ''}${row.fast && !fastOnly ? ' is-fast' : ''}${row.at === null ? ' is-none' : ''}`} data-zman={row.key}>
            {row.fast && fastOnly ? (
              <span className="ch-zl-name">{fastName(t, row.fast)}</span>
            ) : row.fast ? (
              <span className="ch-zl-name">
                {zmanRowName(t, row)}
                <span className="ch-visually-hidden">, </span>
                <span className="ch-zl-fast">{fastName(t, row.fast)}</span>
              </span>
            ) : (
              <span className="ch-zl-name">{zmanRowName(t, row)}</span>
            )}
            <span className="ch-zl-time">
              {row.at === null ? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="ch-visually-hidden">{t('zmanimList.noTime')}</span>
                </>
              ) : (
                <bdi dir="ltr">{formatTime(row.at, list.tz, locale)}</bdi>
              )}
            </span>
          </li>
        ))}
      </ul>
      {list.hours.length > 0 ? (
        <p className="ch-zl-hours">
          {t('zmanimList.hourLabel')}{' '}
          {list.hours.map((hour) => t('zmanim.withOpinion', { name: formatHalachicHour(hour.ms), opinion: t(`zmanim.opinions.${hour.opinion}`) })).join(' ·\u00a0')}
        </p>
      ) : null}
    </>
  );
}
