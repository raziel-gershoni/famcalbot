// The sizes of the list and the circle on a screen of a given size, and of the wheel, the arc the line passes through half way between
// them: where the sheet's top is, where now sits on the line, how much the line bends, how big the circle is and what stands over and
// under it. Pure: numbers in, numbers out.
//
// Everything is worked out as it is read from left to right: the line at the left, each name after its time, the circle clockwise.
// Hebrew is that same drawing in a mirror (stage.ts seen).

import { clamp, type Point } from './maths';

export interface ScreenSize {
  width: number;
  height: number;
  /** What Telegram's buttons and the phone's edges take at the top, and the home indicator at the bottom. */
  top: number;
  bottom: number;
  /** The room at the far end of the title's line, for a Close button that is not the drawing's (0 without one); and how tall it is. */
  endRoom: number;
  endHeight?: number;
  /** The height the screen's own note takes in the list, between the place and the date (none without one). */
  note?: number;
}

export interface Metrics {
  width: number;
  height: number;
  /** The height that may hold words and buttons: over the home indicator. */
  low: number;
  /** A short phone: smaller labels, the date in the place's line. */
  small: boolean;
  /** No room under the circle for the hint: "back to now" takes the sentence's place. */
  tight: boolean;
  /** The screen is tall enough for the circle. */
  fits: boolean;
  /** The sheet's top in each shape. */
  sheetTop: readonly [list: number, wheel: number, circle: number];
  /** How tall the sheet's own header is: the title, the place, the date; and in the list the screen's note over the date. */
  head: number;
  note: number;
  /** The place of the line at the anchor, in each shape: where now sits. */
  anchor: readonly [list: Point, wheel: Point, circle: Point];
  /** How much the wheel bends (1 / its radius). */
  wheelBend: number;
  /** The circle: its centre, radius, the thick ring's width, and where the labels' rays start. */
  cx: number;
  cy: number;
  radius: number;
  band: number;
  pin: number;
  /** The sun's size in the circle. */
  sun: number;
  /** In Study: how far from the centre the middle of the hand's bead is (hand.ts). */
  handRadius: number;
  /** In the circle: the title's line and the date's, the highest a label may stand and the lowest. */
  titleY: number;
  dateY: number;
  roof: number;
  floor: number;
  /** The sentence under the circle, and the switch between its two views. */
  footY: number;
  switchY: number;
  /** The title and, on a short phone, the date under it stand over the names; and where that date must end. */
  nameX: number;
  titleEnd: number;
  /** In a short phone's circle: how much higher than elsewhere what stands at the end of the title's line is drawn, off that date. */
  endUp: number;
  /** The labels' sizes: a time's and a name's text, and their lines. */
  timeSize: number;
  nameSize: number;
  timeLine: number;
  nameLine: number;
}

/** The line is this far from the edge in the list, and a name this far from its dot. */
export const LINE_X = 32;
export const NAME_X = 76;

/** The least height under the top inset that holds the circle: a phone held sideways has the list only. */
const LEAST_ROOM = 500;
const LOW_GAP = 16;
/** From the middle of the hand's bead to the end of its stem. */
export const HAND_LENGTH = 14;
/** What stands at the end of the title's line begins 10 px under the head's top (css.ts); up to this tall it is over a short phone's date, not beside it. */
const OVER_DATE = 26;
/** What is taller by up to this much goes up in a short phone's circle, over the title's line, and is over the date there too. */
const END_UP = 14;
const SMALL_UNDER = 620;
const TIGHT_UNDER = 660;

export function measureLevels({ width, height, top, bottom, endRoom, endHeight = 44, note = 0 }: ScreenSize): Metrics {
  const low = height - bottom;
  // Never under Telegram's buttons; without them the home still shows over the sheet
  const under = Math.max(top, clamp(height * 0.06, 40, 52));
  const fits = low - under >= LEAST_ROOM;
  const sheet1 = fits ? under : Math.max(top, LOW_GAP); // a list alone on a low screen takes nearly all of it
  const room = low - sheet1;
  const small = room < SMALL_UNDER;
  const tight = room < TIGHT_UNDER;
  const head = small ? 104 : 112;
  const sheet0 = fits ? sheet1 + clamp((height - 560) * 0.18, 20, 48) : sheet1;
  const list0 = sheet0 + head + note;
  const list1 = sheet1 + head;
  const wheelX = Math.min(width * 0.385, 165);
  const half = (height - list1) / 2 + 34; // the wheel's rim runs from the date to below the screen
  const radius = Math.min(width, 430) * 0.288;
  const titleY = sheet1 + 10;
  // In the circle the title stays where it was, beside the arrow, and the date goes under them on a line of its own; on a small
  // screen there is no room for that line: there it takes the place's, under the title.
  const dateY = titleY + (small ? 34.5 : 62);
  const roof = small ? titleY + 54 : dateY + 16;
  // under the circle: the sentence, "back to now" (where there is no room, in the sentence's place) and the switch
  const foot = tight ? 100 : 156;
  const cy = Math.min(low - foot - (small ? 52 : 68) - radius, sheet1 + 382 + Math.max(0, height - 844) * 0.4);
  const floor = Math.min(low - foot, cy + radius + 78);
  const band = Math.round(radius * 0.22);
  const over = endHeight - OVER_DATE;
  const endUp = small && over > 0 && over <= END_UP ? over : 0;
  return {
    width,
    height,
    low,
    small,
    tight,
    fits,
    sheetTop: [sheet0, sheet1, 0],
    head,
    note,
    anchor: [
      [LINE_X, list0 + (height - list0) * 0.34],
      [wheelX, (height + list1) / 2 - 2],
      [width / 2 + radius, cy],
    ],
    wheelBend: (2 * wheelX) / (half * half + wheelX * wheelX),
    cx: width / 2,
    cy,
    radius,
    band,
    pin: radius + 8,
    sun: small ? 42 : 47,
    handRadius: radius - band - 2 - HAND_LENGTH, // its stem ends at the ring's edge, over none of it
    titleY,
    dateY,
    roof,
    floor,
    footY: tight ? cy + radius + (small ? 51 : 53) : floor - 8,
    switchY: tight ? low - 48 : floor + 104,
    nameX: LINE_X + NAME_X,
    titleEnd: width - 10 - (over > endUp ? endRoom : 0),
    endUp,
    timeSize: small ? 14 : 15,
    nameSize: small ? 12 : 12.5,
    timeLine: small ? 15.5 : 17,
    nameLine: small ? 13.5 : 14.5,
  };
}
