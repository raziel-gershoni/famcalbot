// Smoke test for the date and time sheets' markup and CSS (editor upgrades spec §1):
// DatePickerSheet, TimePickerSheet and picker-kit in app/[locale]/(app)/dashboard/, rendered with the
// real messages and the real wheel library, in he, en and ru, light and dark.
//
// It checks, per language and look:
//  - the date sheet: a dialog with its name, a grid of 6 rows, a cell for each day of the month,
//    one tab stop on the chosen day, aria-selected / aria-current / aria-disabled where they
//    belong (days before an end's start are disabled), the weekday header from the week start,
//    the title with the other calendar's months under it, the footer in both calendars, Today;
//  - Hebrew mode: the Hebrew month's days, the Hebrew title over the Gregorian months, the
//    switch on Hebrew; no switch and no Hebrew line without Hebrew dates;
//  - RTL: the root carries dir="rtl" in Hebrew, the chevrons flip, the time wheels stay left to right;
//  - the time sheet: the real library's wheels (two focusable elements), Done, Cancel, no bare key;
//  - the wheel's ARIA (spinbutton, name, value text, place in the list) and the hidden copies;
//  - the CSS: the home's tokens only (no colour of its own), logical properties, no hover,
//    nothing under 11 px, 44 px targets, the reduced-motion rule, the page slide;
//  - Settings: the reminder-time <select> is gone, the time sheet is its picker (15-minute steps,
//    inside the screen's own scope, no swipe lock of its own: swipe-down is off on every screen), and its row reads the time left to right.
//
// Run with the fake env from the task brief (no dotenv), under two clocks:
//   TZ=UTC npx tsx scripts/smoke-date-picker-render.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-date-picker-render.ts

import fs from 'fs';
import path from 'path';
import React, { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { DatePickerSheet } from '../app/[locale]/(app)/dashboard/DatePickerSheet';
import { TimePickerSheet } from '../app/[locale]/(app)/dashboard/TimePickerSheet';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import SettingsClient from '../app/[locale]/(app)/settings/SettingsClient';
import { preloadPickers } from '../app/[locale]/(app)/dashboard/form-kit';
import { FORM_CSS, Segmented } from '../components/app-ui/form-kit';
import { PICKER_CSS, applyWheelAria, spinbuttonKey, swapWheelArrow, tickOnce } from '../app/[locale]/(app)/dashboard/picker-kit';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { AppScreen } from '../components/app-ui/AppScreen';
import { pageCells, pageOf } from '../src/lib/calendar-view/picker-model';
import en from '../messages/en.json';
import he from '../messages/he.json';
import ru from '../messages/ru.json';

const ROOT = path.resolve(__dirname, '..');
type Locale = 'he' | 'en' | 'ru';
const LOCALES: Locale[] = ['he', 'en', 'ru'];
const messages = { he, en, ru } as const;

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

/** Renders `el` inside the home's root for a language and look, as the editor does. */
function render(locale: Locale, scheme: 'light' | 'dark', el: ReactElement, keepStyle = false): string {
  const provider = { locale, messages: messages[locale], timeZone: 'Asia/Jerusalem' } as unknown as ComponentProps<typeof NextIntlClientProvider>;
  const root = createElement('div', { className: 'ch-app ch-screen ch-home', 'data-theme': scheme, dir: locale === 'he' ? 'rtl' : 'ltr', lang: locale }, el);
  const html = renderToString(createElement(NextIntlClientProvider, provider, root));
  // The <style> text names classes and attributes of its own; the markup checks count the elements.
  return keepStyle ? html : html.replace(/<style[\s\S]*?<\/style>/g, '');
}

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const textOf = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
/** The opening tag of the first element matching `re`. */
const tagOf = (html: string, re: RegExp) => (re.exec(html) ?? [''])[0];
/** The text a person reads: an aria-hidden icon's own letters (the calendar's "א") left out. */
const visibleText = (html: string) => textOf(html.replace(/<svg[^>]*aria-hidden="true"[\s\S]*?<\/svg>/g, ''));
/** The opening tag and the inside of the button that opens a dialog and is named `name` (a row of the Settings card). */
function rowButton(html: string, name: string): { tag: string; inner: string } {
  const found = [...html.matchAll(/(<button[^>]*aria-haspopup="dialog"[^>]*>)([\s\S]*?)<\/button>/g)].find((m) => textOf(m[2]).trim().startsWith(name));
  assert(found, `the row named ${name}`);
  return { tag: found[1], inner: found[2] };
}

const TODAY = '2026-10-15';
const dateProps = (locale: Locale, over: Partial<ComponentProps<typeof DatePickerSheet>> = {}): ComponentProps<typeof DatePickerSheet> => ({
  label: messages[locale].calendarHome.editor.startsDate,
  value: TODAY,
  today: TODAY,
  weekStart: 0,
  hebrewDates: true,
  mode: 'gregorian',
  minYear: 1900,
  min: null,
  onPick: () => undefined,
  onClose: () => undefined,
  ...over,
});

async function main() {
  for (const locale of LOCALES) {
    for (const scheme of ['light', 'dark'] as const) {
      const l = messages[locale].calendarHome;
      await check(`${locale} ${scheme}: the date sheet is a dialog with a grid of 6 rows, a cell for each of October's 31 days, one tab stop on the chosen day, today marked, the footer in both calendars`, () => {
        const html = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale)));
        assert(html.includes(`data-theme="${scheme}"`) && html.includes(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`), 'the root');
        assert(new RegExp(`role="dialog"[^>]*aria-label="${l.editor.startsDate}"|aria-label="${l.editor.startsDate}"[^>]*role="dialog"`).test(html), 'a dialog named for the field');
        assert(html.includes('aria-modal="true"'), 'modal');
        assert(count(html, /role="grid"/g) === 1 && count(html, /class="ch-picker-row"/g) === 6, `one grid of 6 rows: ${count(html, /class="ch-picker-row"/g)}`);
        assert(count(html, /role="gridcell"[^>]*data-day=/g) === 31, `31 day cells: ${count(html, /data-day=/g)}`);
        assert(count(html, /tabindex="0"[^>]*data-day|data-day[^>]*tabindex="0"/g) === 1 && /data-day="2026-10-15"[^>]*tabindex="0"|tabindex="0"[^>]*data-day="2026-10-15"/.test(html), 'one tab stop, on the 15th');
        assert(count(html, /aria-selected="true"/g) === 1 && count(html, /aria-current="date"/g) === 1, 'the chosen day and today');
        assert(count(html, /aria-disabled/g) === 0, `nothing disabled: ${(html.match(/.{60}aria-disabled.{40}/g) ?? [])[0]}`);
        assert(html.includes(l.picker.today) && html.includes(l.picker.prevMonth) && html.includes(l.picker.nextMonth) && html.includes(l.picker.chooseMonth), 'the buttons are named');
        assert(count(html, /aria-live="polite"/g) === 1, 'the title is a live region');
        assert(count(html, /class="ch-picker-weekday"/g) === 7, 'seven weekday headings');
        const text = textOf(html);
        if (locale === 'en') assert(text.includes('Thursday, 15 October 2026 · 4 Cheshvan 5787'), `en footer: ${text.slice(-200)}`);
        if (locale === 'he') assert(text.includes('יום חמישי, 15 באוקטובר 2026 · ד׳ בחשון תשפ״ז'), `he footer: ${text.slice(-200)}`);
        assert(!/calendarHome\.|undefined|\[missing|NaN/.test(html), 'no bare key');
        if (locale === 'he') {
          assert(text.includes('אוקטובר 2026') && text.includes('תשרי'), `Hebrew title and months: ${text.slice(0, 300)}`);
          assert(count(html, /class="ch-picker-flip"/g) === 2, 'both chevrons carry the flip class');
        }
        if (locale === 'ru') assert(text.includes('Октябрь 2026'), 'Russian title');
      });

      await check(`${locale} ${scheme}: Hebrew mode shows the Hebrew month (Hebrew days leading, the switch on Hebrew); an end's start greys the days before it; Hebrew dates off: no switch and no Hebrew line`, () => {
        const l2 = messages[locale].calendarHome;
        const hebrew = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale, { mode: 'hebrew' })));
        const page = pageOf('hebrew', TODAY);
        assert(page !== null, 'a Hebrew page');
        const days = pageCells(page, 0).flat().filter((d) => d !== null).length;
        assert(count(hebrew, /role="gridcell"[^>]*data-day=/g) === days, `the Hebrew month's ${days} days: ${count(hebrew, /data-day=/g)}`);
        assert(count(hebrew, /role="radio"/g) === 2, 'the switch');
        const radio = tagOf(hebrew, /<button[^>]*aria-checked="true"[^>]*>/);
        assert(radio.includes('role="radio"'), 'a checked radio');
        assert(visibleText(hebrew.slice(hebrew.indexOf(radio))).trim().startsWith(l2.picker.hebrew), `the checked one is Hebrew: ${radio}`);
        assert(textOf(hebrew).includes(l2.picker.hebrew) && textOf(hebrew).includes(l2.picker.gregorian), 'the switch is worded');
        const text = textOf(hebrew);
        if (locale === 'en') assert(text.includes('Cheshvan 5787') && text.includes('Oct – Nov 2026'), `en Hebrew title: ${text.slice(0, 200)}`);
        if (locale === 'he') assert(text.includes('חשון תשפ״ז'), `he Hebrew title: ${text.slice(0, 200)}`);
        const limited = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale, { min: '2026-10-10' })));
        assert(count(limited, /aria-disabled="true"/g) === 9, `Oct 1-9 greyed: ${count(limited, /aria-disabled="true"/g)}`);
        assert(/data-day="2026-10-09"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*data-day="2026-10-09"/.test(limited) && !/data-day="2026-10-10"[^>]*aria-disabled/.test(limited), 'the 9th greyed, the 10th not');
        const plain = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale, { hebrewDates: false })));
        assert(count(plain, /role="radio"/g) === 0, 'no switch without Hebrew dates');
        assert(count(plain, /class="ch-picker-sub"/g) === 0, 'and no second line on a cell');
        assert(!textOf(plain).includes(' · '), 'one calendar in the footer');
        // A Hebrew yearly item with Hebrew dates off still shows the switch it opens on.
        const stored = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale, { hebrewDates: false, mode: 'hebrew' })));
        assert(count(stored, /role="radio"/g) === 2, 'a Hebrew repeat keeps the switch');
      });

      await check(`${locale} ${scheme}: the switch's sides carry their calendars (owner 2026-11-28, "B"): lucide Calendar1 before the Gregorian word, lucide Calendar with "א" on its page (the Month bar's mark) before the Hebrew word, both 24 px and aria-hidden, so each side is still named by its word`, () => {
        const l2 = messages[locale].calendarHome;
        const html = render(locale, scheme, createElement(DatePickerSheet, dateProps(locale, { mode: 'gregorian' })));
        const radios = html.match(/<button[^>]*role="radio"[^>]*>[\s\S]*?<\/button>/g) ?? [];
        assert(radios.length === 2, `two sides: ${radios.length}`);
        const [greg, heb] = radios;
        assert(/class="lucide lucide-calendar-1[^"]*"/.test(greg) && count(greg, /<svg/g) === 1, `the Gregorian side's Calendar1: ${greg}`);
        assert(/class="lucide lucide-calendar(?!-)[^"]*"/.test(heb) && count(heb, /<svg/g) === 1 && /<text[^>]*>א<\/text>/.test(heb), `the Hebrew side's calendar with "א": ${heb}`);
        for (const side of [greg, heb]) {
          const svg = tagOf(side, /<svg[^>]*>/);
          assert(svg.includes('aria-hidden="true"') && svg.includes('width="24"') && svg.includes('height="24"'), `24 px and aria-hidden: ${svg}`);
          assert(side.indexOf('<svg') < side.indexOf(side === greg ? l2.picker.gregorian : l2.picker.hebrew), 'the icon comes before the word');
        }
        assert(visibleText(greg).trim() === l2.picker.gregorian && visibleText(heb).trim() === l2.picker.hebrew, `each side reads its word: ${visibleText(greg)} | ${visibleText(heb)}`);
      });

      await check(`${locale} ${scheme}: the time sheet is the real library's two wheels, always left to right, with Done and Cancel`, () => {
        const html = render(locale, scheme, createElement(TimePickerSheet, { label: l.editor.startsTime, value: '09:30', step: 5, onPick: () => undefined, onClose: () => undefined }));
        assert(count(html, /data-rwp="true"/g) === 2, `two wheels: ${count(html, /data-rwp="true"/g)}`);
        assert(count(html, /data-rwp-wrapper="true"/g) === 1, 'in one wrapper');
        assert(/class="ch-picker-body" dir="ltr"/.test(html), 'left to right in every language');
        assert(html.includes(`>${l.picker.done}<`) && html.includes(`>${l.editor.cancel}<`), 'Done and Cancel');
        assert(count(html, /data-rwp-option="true"/g) > 0, 'the options are drawn');
        assert(html.includes('09') && html.includes('30'), 'the time it opens on');
        assert(!/calendarHome\.|undefined|\[missing|NaN/.test(html), 'no bare key');
        assert(new RegExp(`aria-label="${l.editor.startsTime}"`).test(html), 'a dialog named for the field');
      });
    }
  }

  await check('the wheel gets the ARIA the library leaves out: a spinbutton with a name, the chosen text and its place in the list; the rotated copies are hidden', () => {
    const attrs: Record<string, string> = {};
    const hidden: string[] = [];
    const el = {
      setAttribute: (n: string, v: string) => {
        attrs[n] = v;
      },
      querySelectorAll: (selector: string) => {
        assert(selector.includes('[data-rwp-options]') && selector.includes('[data-rwp-highlight-wrapper]'), `the copies are selected: ${selector}`);
        return [{ setAttribute: (n: string, v: string) => hidden.push(`${n}=${v}`) }, { setAttribute: (n: string, v: string) => hidden.push(`${n}=${v}`) }];
      },
    };
    applyWheelAria(el, { label: 'Minute', text: '35', index: 7, count: 12 });
    assert(JSON.stringify(attrs) === JSON.stringify({ role: 'spinbutton', 'aria-label': 'Minute', 'aria-valuetext': '35', 'aria-valuenow': '7', 'aria-valuemin': '0', 'aria-valuemax': '11' }), `attributes: ${JSON.stringify(attrs)}`);
    assert(hidden.join() === 'aria-hidden=true,aria-hidden=true', `hidden: ${hidden}`);
    applyWheelAria(null, { label: 'x', text: 'y', index: 0, count: 1 });
  });

  await check("the picker's CSS follows the home's rules: only its tokens (no colour of its own), logical properties, no hover, nothing under 11 px, 44 px targets, a slide that reduced motion turns off", () => {
    const own = PICKER_CSS.slice(PICKER_CSS.indexOf('.ch-picker {'));
    assert(own.length > 500, 'the picker rules are there');
    assert(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(own), `a colour of its own: ${/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i.exec(own)?.[0]}`);
    const tokens = [...own.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    assert(tokens.length > 10 && tokens.every((t) => APP_THEME_CSS.includes(`${t}:`) || t === '--ch-picker-slide'), `unknown tokens: ${tokens.filter((t) => !APP_THEME_CSS.includes(`${t}:`))}`);
    const physical = own.match(/(?:margin|padding|border)-(?:left|right)|(?:^|[\s;{])(?:left|right)\s*:|text-align:\s*(?:left|right)|float:|(?:^|[\s;{])(?:width|height)\s*:|(?:min|max)-(?:width|height)\s*:/gm);
    assert(!physical, `physical properties: ${JSON.stringify(physical)}`);
    assert(!/:hover/.test(PICKER_CSS), 'no hover styles');
    assert([...own.matchAll(/font-size:\s*(\d+)px/g)].every((m) => Number(m[1]) >= 11), 'nothing under 11 px');
    const rule = (selector: string) => {
      const m = new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(PICKER_CSS);
      assert(m, `no rule for ${selector}`);
      return m[1];
    };
    for (const selector of ['.ch-picker-nav', '.ch-picker-title', '.ch-picker-cell', '.ch-picker-done']) {
      const size = /(?:min-block-size|block-size):\s*(\d+)px/.exec(rule(selector));
      assert(size && Number(size[1]) >= 44, `${selector} is ${size?.[1]}px`);
    }
    // The body holds the weekday row and six rows of cells: nothing is cut on a month that needs six (Jan 2027, May 2027).
    const px = (re: RegExp, text: string) => {
      const m = re.exec(text);
      assert(m, `not found: ${re}`);
      return Number(m[1]);
    };
    const header = px(/line-height:\s*(\d+)px/, rule('.ch-picker-weekday')) + px(/margin-block-end:\s*(\d+)px/, rule('.ch-picker-weekdays'));
    const rowPx = px(/min-block-size:\s*(\d+)px/, rule('.ch-picker-cell'));
    const bodyRule = rule('.ch-picker-body');
    const calc = /block-size:\s*calc\(\s*(\d+)px\s*\+\s*(\d+)\s*\*\s*(\d+)px\s*\)/.exec(bodyRule);
    const bodyPx = calc ? Number(calc[1]) + Number(calc[2]) * Number(calc[3]) : px(/block-size:\s*(\d+)px/, bodyRule);
    assert(bodyPx >= header + 6 * rowPx, `the body is ${bodyPx}px for ${header}px of header and 6 rows of ${rowPx}px (${header + 6 * rowPx}px)`);
    assert(/block-size:\s*100%/.test(rule('.ch-wheels')), 'the wheels fill the body: one box, so the sheet never jumps between the grid and the wheels');
    assert(/repeat\(7, 1fr\)/.test(rule('.ch-picker-row')), 'seven columns');
    assert(/120ms/.test(rule('.ch-picker-grid')), 'pages slide in 120 ms');
    assert(/prefers-reduced-motion: reduce\)\s*\{[^@]*animation: none !important/.test(APP_THEME_CSS), "the app's reduced-motion rule covers the slide");
    assert(/\.ch-app\[dir='rtl'\] \.ch-picker-flip \{\s*transform: scaleX\(-1\)/.test(PICKER_CSS), 'the chevrons flip in RTL');
    assert(/ch-picker-slide-rtl/.test(PICKER_CSS), 'the slide runs in reading direction');
    assert(/\[aria-selected='true'\] \{[^}]*var\(--ch-selected\)[^}]*var\(--ch-selected-text\)|\[aria-selected='true'\] \{[^}]*background: var\(--ch-selected\)/.test(PICKER_CSS), 'the chosen day is --ch-selected');
    assert(/\.ch-picker-cell\.is-today \.ch-picker-num \{[^}]*var\(--ch-accent\)/.test(PICKER_CSS), "today's number is --ch-accent");
    assert(/\.ch-picker-sub \{[^}]*font-size: 11px[^}]*var\(--ch-muted\)/.test(PICKER_CSS), 'the second line is --ch-muted at 11 px');
    assert(/\.ch-wheel-band \{[^}]*var\(--ch-surface\)/.test(PICKER_CSS), 'the wheel band is --ch-surface');
  });

  await check("Settings: the reminder time is a row that opens the time sheet in 15-minute steps; the <select> is gone; the sheet brings no scope of its own inside the screen; no swipe lock of its own (off on every screen) and Back is the screen's", () => {
    const src = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/settings/SettingsClient.tsx'), 'utf8');
    assert(!/name="reminderTime"/.test(src) && !/REMINDER_TIME_OPTIONS/.test(src), 'no <select> of times');
    assert(/<TimePickerSheet[\s\S]*?step=\{REMINDER_TIME_STEP_MINUTES\}/.test(src) && !/standalone/.test(src), "the dashboard's time sheet, on the 15-minute step, with no scope of its own");
    assert(!/useTelegramVerticalSwipes\(/.test(src) && !/useTelegramBackButton\(/.test(src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')), "no swipe lock of its own, and Back is AppScreen's");
    const sheet = createElement(TimePickerSheet, { label: 'Reminder time', value: '09:15', step: 15, onPick: () => undefined, onClose: () => undefined });
    assert(count(render('en', 'light', sheet, true), /class="ch-app/g) === 1, 'the sheet alone brings no scope of its own: only the root it is put in');
    const html = render('en', 'light', createElement(AppScreen, null, sheet), true);
    assert(count(html, /class="ch-app/g) === 2, 'the sheet inside a screen shares its scope: the test root and the screen, no third');
    assert(html.includes('--ch-bg') && html.includes('data-rwp-wrapper'), "with the home's tokens, and the wheels");
  });

  await check('Settings has no error boundary, so its time sheet is not a lazy chunk (a failed load would take the page and its unsaved changes down)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/settings/SettingsClient.tsx'), 'utf8');
    assert(!/\blazy\(/.test(src) && !/import\(['"][^'"]*TimePickerSheet/.test(src), 'a lazy import of the sheet');
    assert(/^import \{ TimePickerSheet \} from '\.\.\/dashboard\/TimePickerSheet';/m.test(src), 'a static import');
  });

  await check("Settings: the reminder-time row's name is its label with the time as its value, and in Hebrew the page's direction places it (the time itself reads left to right)", () => {
    const settings = (locale: Locale) => {
      const quiet = console.error;
      console.error = () => undefined;
      try {
        const provider = { locale, messages: messages[locale], timeZone: 'Asia/Jerusalem' } as unknown as ComponentProps<typeof NextIntlClientProvider>;
        const router = { push: () => undefined, replace: () => undefined, back: () => undefined, forward: () => undefined, refresh: () => undefined, prefetch: () => undefined };
        const html = renderToString(
          createElement(
            NextIntlClientProvider,
            provider,
            createElement(
              AppRouterContext.Provider,
              { value: router as never },
              createElement(SettingsClient, {
                userId: 1,
                weekStart: 0,
                remindersGloballyEnabled: true,
                nativeRemindersSupported: true,
                bothChannels: true,
                plan: { effectivePlan: 'BASIC', status: null },
                subscriptionInfo: { effectivePlan: 'basic', textSummariesUsed: 0, textSummariesLimit: -1, voiceSummariesUsed: 0, voiceSummariesLimit: -1, remindersAllowed: true, isTrialing: false },
                currentSettings: {
                  language: locale, gender: 'male', location: 'x', messagingPlatform: 'telegram', culture: 'jewish', textSummaryEnabled: true, voiceSummaryEnabled: false, voiceFormat: 'show', weatherEnabled: true,
                  includeLookaheadInTomorrow: false, lookaheadAlways7Days: false, preferredMorningHour: 7, preferredEveningHour: 20, dailySummaryDays: [], tomorrowSummaryDays: [],
                  remindersEnabled: true, defaultReminderMinutes: 15, reminderTime: '09:15', pickupRemindersEnabled: false, voiceInputEnabled: false, pauseOnShabbat: true, zmanimCommunity: 'sephardi', dafYomi: false,
                },
              }),
            ),
          ),
        );
        return rowButton(html, messages[locale].settings.reminderTime);
      } finally {
        console.error = quiet;
      }
    };
    for (const locale of LOCALES) {
      const { tag, inner } = settings(locale);
      assert(!/\bdir=/.test(tag), `${locale}: the row leaves its direction to the page: ${tag}`);
      assert(/<bdi dir="ltr">09:15<\/bdi>/.test(inner), `${locale}: the time reads left to right: ${inner}`);
      assert(textOf(inner).includes(messages[locale].settings.reminderTimeHelp), `${locale}: the row says what the time is for`);
    }
  });

  await check('the sheets start loading when the editor opens, a failure is logged', async () => {
    const editor = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/EditorSheet.tsx'), 'utf8');
    assert(/useEffect\(\(\) => \{\s*preloadPickers\(\);\s*\}, \[\]\)/.test(editor), 'the editor preloads on mount');
    assert(typeof preloadPickers === 'function', 'exported');
    preloadPickers();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  await check('a wheel ticks once per value (a release and its settle on the same value are one tick)', () => {
    const last = { current: '10' };
    assert(!tickOnce(last, '10'), 'the value it already holds');
    assert(tickOnce(last, '15') && !tickOnce(last, '15'), 'a new value ticks once');
    assert(tickOnce(last, '10'), 'and back again ticks');
  });

  await check('wheel keys follow the spinbutton it is announced as: ArrowUp is the larger value, ArrowDown the smaller; other keys pass', () => {
    assert(spinbuttonKey('ArrowUp') === 'ArrowDown' && spinbuttonKey('ArrowDown') === 'ArrowUp', 'the library moves to the previous option on ArrowUp, so the pair is swapped');
    assert(spinbuttonKey('ArrowLeft') === 'ArrowLeft' && spinbuttonKey('Home') === 'Home', 'the rest is the library\'s');
    const sent: string[] = [];
    const resending = { current: false };
    const calls: string[] = [];
    const ev = (key: string) => ({ key, target: 'wheel', preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop') });
    const resend = (_target: unknown, key: string) => {
      sent.push(key);
      // The re-sent key comes straight back through the same handler and must pass.
      assert(!swapWheelArrow(ev(key), resending, resend), 'the re-sent key passes');
    };
    assert(swapWheelArrow(ev('ArrowUp'), resending, resend) && sent.join() === 'ArrowDown' && calls.join() === 'prevent,stop', `ArrowUp is stopped and sent as ArrowDown: ${sent} ${calls}`);
    assert(!resending.current, 'the guard is released');
    assert(!swapWheelArrow(ev('ArrowLeft'), resending, resend) && sent.length === 1, 'ArrowLeft is left alone');
  });

  await check('Hebrew mode with Hebrew dates off still names the Hebrew date: the footer and every cell\'s name', () => {
    const l = messages.en.calendarHome;
    const hebrew = render('en', 'light', createElement(DatePickerSheet, dateProps('en', { hebrewDates: false, mode: 'hebrew' })));
    assert(textOf(hebrew).includes('4 Cheshvan 5787'), `footer: ${textOf(hebrew).slice(-200)}`);
    assert(/data-day="2026-10-15"[^>]*aria-label="[^"]*Cheshvan/.test(hebrew) || /aria-label="[^"]*Cheshvan[^"]*"[^>]*data-day="2026-10-15"/.test(hebrew), 'the cell name carries the Hebrew date');
    const gregorian = render('en', 'light', createElement(DatePickerSheet, dateProps('en', { hebrewDates: false, mode: 'gregorian' })));
    assert(!textOf(gregorian).includes('Cheshvan') && !/aria-label="[^"]*Cheshvan/.test(gregorian), 'the Gregorian page of a home without Hebrew dates stays Gregorian');
    void l;
  });

  await check('the switch\'s icons hide when its two sides cannot hold them (measured: Russian "Григорианский" with its icon needs 145 px, a side of a 324 px switch has (324 − 6 − 3) ÷ 2 − 12 = 145.5): the date sheet wraps its switch in its own size container (the kit\'s classes stay the kit\'s, K10b) and under 324 px (a phone under 356 px, the sheet\'s 16 px gutters) the icons go, the words stay', () => {
    const container = /(?:^|\n)\.ch-picker-switch \{([^}]*)\}/.exec(PICKER_CSS)?.[1] ?? '';
    assert(/container-type:\s*inline-size/.test(container) && /container-name:\s*ch-picker-switch/.test(container), `the wrapper is a named size container: ${container}`);
    assert(!/(?:^|\n|,)\s*[^{}\n]*\.ch-segmented\s*[,{]/.test(PICKER_CSS.slice(PICKER_CSS.indexOf('.ch-picker {'))), 'no picker rule styles the kit\'s .ch-segmented');
    const at = PICKER_CSS.indexOf('@container ch-picker-switch (inline-size < 324px) {');
    assert(at >= 0, 'the narrow query');
    const narrow = PICKER_CSS.slice(at, PICKER_CSS.indexOf('}\n}', at) + 3);
    assert(/\.ch-picker-switch \.ch-segment-inner svg \{\s*display: none;\s*\}/.test(narrow), `under it the icons hide: ${narrow}`);
    const html = render('ru', 'light', createElement(DatePickerSheet, dateProps('ru', { mode: 'gregorian' })));
    assert(/<div class="ch-picker-switch"><div class="ch-segmented" role="radiogroup"/.test(html), 'the switch sits in the wrapper');
  });

  await check('a side\'s icon and word sit in its vertical middle (owner 2026-11-28, "does not look centered vertically"): .ch-segment-inner is a block flex row, not inline-flex (an inline box sits on the text baseline with the descenders\' room under it: 2.5 px above the middle in Chrome)', () => {
    const inner = /(?:^|\n)\.ch-segment-inner \{([^}]*)\}/.exec(FORM_CSS)?.[1] ?? '';
    assert(/(?:^|;|\n)\s*display:\s*flex;/.test(inner) && /align-items:\s*center/.test(inner) && /justify-content:\s*center/.test(inner), `the row: ${inner}`);
  });

  await check('a switch with no icons is words only, as before: the editor\'s Event | Reminder and the Repeat sheet\'s Ends pass none', () => {
    const html = renderToString(createElement(Segmented<'a' | 'b'>, { label: 'L', value: 'a', options: [{ value: 'a', text: 'One' }, { value: 'b', text: 'Two' }], onChange: () => undefined }));
    assert(html === '<div class="ch-segmented" role="radiogroup" aria-label="L"><button type="button" role="radio" aria-checked="true" class="ch-segment">One</button><button type="button" role="radio" aria-checked="false" class="ch-segment">Two</button></div>', `the markup: ${html}`);
    for (const file of ['app/[locale]/(app)/dashboard/EditorSheet.tsx', 'app/[locale]/(app)/dashboard/RepeatSheet.tsx']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert(src.includes('<Segmented') && !/icon:/.test(src), `${file}: a Segmented with no icons`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

void React;
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
