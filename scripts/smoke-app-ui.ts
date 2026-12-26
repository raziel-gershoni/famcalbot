// Smoke test for the app's design layer (components/app-ui/; F1 of the screens redesign,
// plan docs/superpowers/plans/2026-10-27-app-ui-F1.md, spec 2026-10-19-screens-and-colours §4):
//  - the tokens: every --ch-* of the parent of F1 (scripts/fixtures/app-ui-tokens-golden.json,
//    resolved from its CSS) resolves to the same colour from APP_THEME_CSS on .ch-app, in
//    light and dark, with color-mix and without, with no Telegram params and with every one set;
//  - the CSS lint over the theme, the screen and the form kit: nothing under 11 px, taps at least 44 px,
//    logical properties only, no hover, no hex outside the token blocks;
//  - contrast: the text pairs reach 4.5:1 and the marks 3:1, in light and dark, with color-mix
//    on and off, in a browser (no Telegram params) and under a Telegram theme;
//  - the sky revamp's palette (spec 2026-12-21 §5, #2d): its table's values written out in the test, against APP_TOKENS,
//    the resolved --ch-* tokens and the site's, so the golden of #1, recorded from the CSS, is not their only pin;
//  - the frame hangs on .ch-screen only: the theme scope a sheet brings into another page
//    gets no frame and no page paint;
//  - AppScreen (in real React on a small fake DOM, with a fake Telegram.WebApp): its root, the
//    scheme it provides, and Telegram's BackButton, which shows exactly while onBack is set,
//    calls the latest onBack, and goes with the screen; and no other file calls
//    useTelegramBackButton;
//  - the layer's boundary: nothing in components/app-ui/ imports from app/ or a server module,
//    so every screen can take it into its client bundle;
//  - the cards (renderToString in en, he and ru): StateCard draws the home's card with the markup
//    the busy, retry and crash cards always had; MissingParameterCard and the 404 are
//    AppScreens in the page's direction and language with their text from messages (no raw
//    key, no English in he and ru), and show no BackButton, in Telegram or in a browser; the
//    gate's card (PageGate's NoCredentialCard) in the app look closes the Mini App or links on;
//  - an unknown path under a locale calls notFound() (the catch-all), which Next answers with
//    app/[locale]/(app)/not-found.tsx;
//  - the dashboard's redirect (the 404's way back, the menu button, a launch with no user_id), in
//    real React with a fake router and Telegram: no colour call, the app loader, a push for a
//    Telegram user, and the app-look gate card without one, in a browser and inside Telegram;
//  - the home's --ch-top-h: published on the root through AppScreen's ref, and on the first commit,
//    when React has not attached that ref yet, on the wrapper's parent, the same element.
//  - the pieces W1a added (K1-K10, plan docs/superpowers/plans/2026-10-27-app-ui-W1a-settings.md): ScreenHeader
//    and SectionLabel, Notice, DayChips, AppScreen's grouped ground and what it asks Telegram for, the form kit's
//    additions (a disabled SwitchRow, a note, valueDir, the SaveBar's status, disabled and sticky), the
//    BottomSheet's closeDisabled, and the new CSS (the switch's off outline, the grouped paint, the chips);
//  - the fix round (K11, K12): the fake DOM matches the selectors the app passes and throws on the rest, and the
//    loader of a grouped page (Settings, Subscription, Pair) is on its ground, so Telegram's header does not change colour on arrival;
//  - the pieces W1b added (K13-K16, plan docs/superpowers/plans/2026-10-27-app-ui-W1b-subscription-feedback-story.md): Tag, Meter
//    (its aria, its cap, its near-limit class), the Panel card, the outlined button and the near-limit colour, and lintCss itself
//    (scripts/lib/css-lint.ts, which #2 and the screens' own smokes run over their CSS);
//  - the piece W3 added (K17, plan docs/superpowers/plans/2026-10-27-app-ui-W3-partner-invite.md): CopyField, the copy-link field
//    (its parts, a tap writing the value and saying Copied for 2 seconds, a blocked clipboard selecting the text instead, and a disabled field);
//  - the pieces plan A added (K18, plan docs/superpowers/plans/2026-10-27-app-ui-A-admin-panel.md): ListRow (a button row with a title, a quiet
//    line, tags and a chevron), the Tag tones (danger, muted) with the new --ch-danger-soft token, and FORM_CSS's list row and action row rules.
// React must log no warning. No network, no DB, no Redis.
//
// Run with the fake env from the task brief (no dotenv), under two clocks:
//   TZ=UTC npx tsx scripts/smoke-app-ui.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-app-ui.ts

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { act, createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { APP_TOKENS } from '../components/app-ui/tokens';
import { SITE_CSS, SITE_PALETTE } from '../src/site/site-css';
import { AppScreen, useAppScheme } from '../components/app-ui/AppScreen';
import { MissingParameterCard, NotFoundCard, StateCard, type StateCardProps } from '../components/app-ui/StateCard';
import { BottomSheet, TABBABLE } from '../components/app-ui/BottomSheet';
import { CopyField } from '../components/app-ui/CopyField';
import { DayChips, type DayChip } from '../components/app-ui/DayChips';
import { ButtonRow, FORM_CSS, RadioCard, SaveBar, SwitchRow, TextField, ValueRow } from '../components/app-ui/form-kit';
import { Meter, NEAR_LIMIT } from '../components/app-ui/Meter';
import { Notice } from '../components/app-ui/Notice';
import { ScreenHeader, SectionLabel } from '../components/app-ui/ScreenHeader';
import { ListRow } from '../components/app-ui/ListRow';
import { Tag } from '../components/app-ui/Tag';
import NotFound from '../app/[locale]/(app)/not-found';
import UnknownPath from '../app/[locale]/(app)/[...rest]/page';
import PageGate, { NoCredentialCard, renderPage } from '../app/[locale]/(app)/PageGate';
import TelegramDashboardRedirect from '../app/[locale]/(app)/dashboard/TelegramDashboardRedirect';
import { __resetTelegramSdkForTests, TELEGRAM_SDK_URL } from '../src/lib/telegram-sdk';
import { HOME_TOP_CSS, publishTopHeight } from '../app/[locale]/(app)/dashboard/CalendarHome';
import { AGENDA_CSS } from '../app/[locale]/(app)/dashboard/AgendaView';
import { DRAG_BAR_CSS } from '../app/[locale]/(app)/dashboard/DragBar';
import { DRAG_CSS } from '../app/[locale]/(app)/dashboard/DragSurface';
import { EDITOR_FORM_CSS } from '../app/[locale]/(app)/dashboard/form-kit';
import { TABS_CSS } from '../app/[locale]/(app)/dashboard/HomeTabs';
import { HOME_SHELL_CSS } from '../app/[locale]/(app)/dashboard/home-shell';
import { DAY_PANEL_CSS } from '../app/[locale]/(app)/dashboard/DayPanel';
import { MONTH_PANE_CSS } from '../app/[locale]/(app)/dashboard/MonthPane';
import { MONTH_SQUARES_CSS } from '../app/[locale]/(app)/dashboard/MonthSquares';
import { MONTH_VIEW_CSS } from '../app/[locale]/(app)/dashboard/MonthView';
import { SPLIT_HANDLE_CSS } from '../app/[locale]/(app)/dashboard/SplitHandle';
import { PICKER_CSS } from '../app/[locale]/(app)/dashboard/picker-kit';
import { REPEAT_CSS } from '../app/[locale]/(app)/dashboard/RepeatSheet';
import { ZMANIM_SHEET_CSS } from '../src/lib/calendar-view/zmanim-sheet-css';
import { ZMAN_SCREEN_CSS } from '../src/lib/calendar-view/zman-screen-css';
import { SHORT_QUERY } from '../src/lib/calendar-view/month-layout';
import { contrast, cssBlocks, MARK_PAIRS, resolver, TEXT_PAIRS, TG_ALL, type Theme } from './lib/css-resolve';
import { lintCss } from './lib/css-lint';
import { byRole, elements, fakeDocument, fakeTelegram, fakeWindow, installWindow, mount, type FakeElement, type Row } from './lib/fake-dom';
import { colourProblem } from './lib/telegram-colours';

const ROOT = path.resolve(__dirname, '..');
const ROOT_SELECTOR = '.ch-app';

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
const noop = () => undefined;
const messages: Record<string, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
  ru: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/ru.json'), 'utf8')),
};

// ---- Rendering ----

/** Inside next-intl's provider, as the layout gives it to every page. */
function inIntl(locale: string, el: ReactElement): ReactElement {
  // The provider's props type makes children required; createElement takes them as its third argument.
  return createElement(NextIntlClientProvider, { locale, messages: messages[locale], timeZone: 'Asia/Jerusalem' } as never, el);
}

/** The screen and the scope with their children passed as createElement arguments (the lint rule forbids the prop). */
const ScreenProbe = AppScreen as unknown as (props: Omit<ComponentProps<typeof AppScreen>, 'children'>) => ReactElement;

const CardProbe = StateCard as unknown as (props: StateCardProps) => ReactElement;
const LabelProbe = SectionLabel as unknown as (props: Record<string, never>) => ReactElement;
const NoticeProbe = Notice as unknown as (props: Omit<ComponentProps<typeof Notice>, 'children'>) => ReactElement;
const SheetProbe = BottomSheet as unknown as (props: Omit<ComponentProps<typeof BottomSheet>, 'children'>) => ReactElement;

/** The text a reader sees: style sheets, tags and React's text separators out, entities decoded, spaces collapsed. */
const textOf = (html: string) =>
  html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/g, ' ')
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** The markup without the style sheets. */
const markupOf = (html: string) => html.replace(/<style[^>]*>[\s\S]*?<\/style>/g, '');

/** A part that shows the scheme useAppScheme gives it. */
function SchemeProbe() {
  return createElement('span', { 'data-probe': 'scheme' }, useAppScheme());
}

/** The calls the fake Telegram recorded for the BackButton, a handler as `fn` (offClick removes by identity: the fake's backHandlers show it went). */
const backCalls = (calls: string[]) => calls.filter((c) => c.startsWith('BackButton')).map((c) => c.replace(/fn\d+/, 'fn'));

// ---- React must not warn ----

const reactWarnings: string[] = [];
/** What CopyField logs when the clipboard is not there to use (K17 reads it). */
const copyLogs: string[] = [];
/** What ensureTelegramSdk logs when the SDK did not load (#9b reads it). */
const telegramSdkLogs: string[] = [];
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('[telegram-ui]')) return original(...args);
    if (text.startsWith('[copy]')) return void copyLogs.push(text);
    if (text.startsWith('[telegram-sdk]')) return void telegramSdkLogs.push(text);
    // Node's own warnings (tsx's module.register() deprecation on Node 26 lands here, at a time that varies) aren't React's.
    if (text.startsWith('(node:')) return original(...args);
    reactWarnings.push(text.slice(0, 300));
  };
}

// ---- The CSS, as the lint reads it ----

const CSS = APP_THEME_CSS + APP_SCREEN_CSS + FORM_CSS;

/** The body of the rule whose selector is exactly `selector`, in `css`. */
function rule(css: string, selector: string): string {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  assert(m, `no rule ${selector}`);
  return m[1];
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const hexOf = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

// ---- The checks ----

async function main() {
  await check('#1 the tokens: every --ch-* of the golden (recorded at the sky revamp, the app\'s own palette) resolves to the same colour, or the same text for a shadow, from APP_THEME_CSS on .ch-app: light and dark, color-mix on and off, no Telegram params and every param set (the same: no token reads one); none missing', () => {
    const golden = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/app-ui-tokens-golden.json'), 'utf8')) as { combos: Record<string, Record<string, number[] | string>> };
    const names = Object.keys(golden.combos).sort();
    assert(show(names) === show(['dark/mix/plain', 'dark/mix/tg', 'dark/nomix/plain', 'dark/nomix/tg', 'light/mix/plain', 'light/mix/tg', 'light/nomix/plain', 'light/nomix/tg']), `the golden's combinations: ${show(names)}`);
    const tokens = Object.keys(golden.combos['light/mix/plain']);
    assert(tokens.length >= 43, `the golden holds ${tokens.length} tokens`);
    const problems: string[] = [];
    for (const name of names) {
      const [theme, mix, tg] = name.split('/');
      const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme as Theme, mix === 'mix', tg === 'tg' ? TG_ALL : {});
      for (const [token, want] of Object.entries(golden.combos[name])) {
        if (!r.props.has(token)) {
          problems.push(`${name} ${token}: missing`);
          continue;
        }
        const got = r.value(token);
        const same = 'rgb' in got ? Array.isArray(want) && got.rgb.every((c, i) => round(c) === want[i]) : got.text === want;
        if (!same) problems.push(`${name} ${token}: ${show('rgb' in got ? got.rgb.map(round) : got.text)}, want ${show(want)}`);
      }
    }
    assert(problems.length === 0, `${problems.length} differ, first: ${show(problems.slice(0, 5))}`);
    // The colours are the app's own (sky revamp, spec 2026-12-21 §5): Telegram's params change no token
    for (const [theme, mix] of [['light', 'mix'], ['light', 'nomix'], ['dark', 'mix'], ['dark', 'nomix']]) {
      assert(show(golden.combos[`${theme}/${mix}/tg`]) === show(golden.combos[`${theme}/${mix}/plain`]), `${theme}/${mix}: Telegram's params change the golden's tokens`);
    }
  });

  await check('#1b one palette: theme.ts and screen.ts write no colour of their own (every hex and rgba() is APP_TOKENS\', components/app-ui/tokens.ts, which the public site reads too), and the brand values APP_TOKENS holds equal app/globals.css\'s tokens the theme falls back to', () => {
    const own = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const rel of ['components/app-ui/theme.ts', 'components/app-ui/screen.ts']) {
      const literals = own(rel).match(/#[0-9a-f]{3,8}\b|rgba?\(/gi);
      assert(!literals, `${rel} writes ${show(literals)}`);
    }
    const globals = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
    const brand = (name: string) => new RegExp(`^\\s*${name}:\\s*(#[0-9a-f]{6});`, 'im').exec(globals)?.[1]?.toLowerCase();
    const L = APP_TOKENS.light;
    for (const [token, value] of [['--bg-white', L.bg], ['--text-primary', L.text], ['--brand-primary-dark', L.accent]] as const) {
      assert(brand(token) === value.toLowerCase(), `${token} is ${brand(token)} in globals.css, ${value} in APP_TOKENS`);
    }
  });

  await check('#2 the lint over the theme, the screen and the form kit (lintCss, scripts/lib/css-lint.ts): nothing under 11 px and every size in px; .ch-btn, .ch-icon-btn and .ch-sheet-close at least 44 px; logical properties only; no hover; no hex or rgb() outside the token blocks (the two page paints are the only exemptions, and are the dark --ch-bg and the light --ch-surface)', () => {
    const sizes = [...CSS.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)];
    assert(sizes.length > 5, `font sizes found: ${sizes.length}`);
    // lintCss checks the rules it finds; these must be there to be checked
    for (const selector of ['.ch-btn', '.ch-icon-btn', '.ch-sheet-close']) rule(selector === '.ch-icon-btn' ? APP_SCREEN_CSS : APP_THEME_CSS, selector);
    for (const [css, selector] of [[APP_THEME_CSS, '.ch-btn'], [APP_SCREEN_CSS, '.ch-icon-btn']] as const) {
      const body = rule(css, selector);
      assert(/min-width:\s*44px/.test(body), `${selector} min-width 44px`);
    }
    assert(/block-size:\s*44px/.test(rule(APP_SCREEN_CSS, '.ch-icon-btn')) && /inline-size:\s*44px/.test(rule(APP_SCREEN_CSS, '.ch-icon-btn')), '.ch-icon-btn is 44 x 44');
    // A token block's declarations are tokens (the shades live there); the two exemptions outside are the page paints'
    // own declarations (html has no tokens above it): the dark one's fallback is checked against the dark --ch-bg's, the
    // grouped one's against the light --ch-surface's, below.
    const paint = /(html:has\(\.ch-screen\[data-theme='dark'\]\) \{\s*)background-color:\s*#[0-9a-f]{6};/i.exec(APP_SCREEN_CSS);
    const groupedPaint = /(html:has\(\.ch-screen\.ch-grouped\) \{\s*)background-color:\s*#[0-9a-f]{6};/i.exec(APP_SCREEN_CSS);
    assert(paint, 'the dark page paint declaration');
    assert(groupedPaint, 'the grouped page paint declaration');
    const problems = lintCss(CSS, { exempt: [paint[0], groupedPaint[0]] });
    assert(problems.length === 0, `lintCss: ${show(problems)}`);
    const dark = /html:has\(\.ch-screen\[data-theme='dark'\]\) \{[^}]*background-color: (#[0-9a-f]{6});/i.exec(APP_SCREEN_CSS)?.[1];
    const darkBg = /\.ch-app\[data-theme='dark'\] \{[^}]*--ch-bg: (#[0-9a-f]{6});/i.exec(APP_THEME_CSS)?.[1];
    assert(dark && dark === darkBg && dark === APP_TOKENS.dark.bg, `the dark page paint ${dark} is the dark --ch-bg ${darkBg}`);
    const grouped = /html:has\(\.ch-screen\.ch-grouped\) \{[^}]*background-color: (#[0-9a-f]{6});/i.exec(APP_SCREEN_CSS)?.[1];
    const lightSurface = /\.ch-app \{[^}]*--ch-surface: (#[0-9a-f]{6});/i.exec(APP_THEME_CSS)?.[1];
    assert(grouped && grouped === lightSurface && grouped === APP_TOKENS.light.surface, `the grouped page paint ${grouped} is the light --ch-surface ${lightSurface}`);
    assert(/\nhtml:has\(\.ch-screen\) \{\s*background-color: var\(--bg-white\);\s*\}/.test(APP_SCREEN_CSS), 'the light page paint is the ground (globals.css\'s --bg-white, APP_TOKENS.light.bg)');
  });

  await check('#2b contrast: the text pairs reach 4.5:1 and the marks 3:1, in light and dark, with color-mix on and off, in a browser and under any Telegram theme (TG_ALL: the colours are the app\'s own, spec 2026-12-21 §5, so Telegram\'s params change nothing); the grounds are the spec\'s (#FCF9FB light, #1D1736 dark), and neither the theme nor the screen reads a --tg-theme-* colour', () => {
    assert(!/--tg-theme-/.test(APP_THEME_CSS) && !/--tg-theme-/.test(APP_SCREEN_CSS), 'the theme or the screen reads a Telegram theme colour');
    for (const [theme, ground, text] of [['light', '#fcf9fb', '#2b1f45'], ['dark', '#1d1736', '#e6def7']] as const) {
      const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, true);
      assert(hexOf(r.colour('--ch-bg')) === ground && hexOf(r.colour('--ch-text')) === text, `${theme}: the ground ${hexOf(r.colour('--ch-bg'))} and the text ${hexOf(r.colour('--ch-text'))}`);
    }
    const low: string[] = [];
    let compared = 0;
    for (const theme of ['light', 'dark'] as const) {
      for (const colorMix of [false, true]) {
        const browser = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix);
        for (const [look, tg] of [['browser', {}], ['telegram', TG_ALL]] as const) {
          const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix, tg);
          for (const [pairs, floor] of [[TEXT_PAIRS, 4.5], [MARK_PAIRS, 3]] as const) {
            for (const [fg, bg] of pairs) {
              compared++;
              const ratio = contrast(r.colour(fg), r.colour(bg));
              if (ratio < floor) low.push(`${theme}${colorMix ? '+mix' : ''} ${look} ${fg} on ${bg}: ${ratio.toFixed(2)}`);
              for (const token of [fg, bg]) {
                if (hexOf(r.colour(token)) !== hexOf(browser.colour(token))) low.push(`${theme}${colorMix ? '+mix' : ''} ${token} follows Telegram's params`);
              }
            }
          }
        }
      }
    }
    assert(compared === 2 * 2 * 2 * (TEXT_PAIRS.length + MARK_PAIRS.length), `compared ${compared} pairs`);
    assert(low.length === 0, `under the floor: ${show(low)}`);
  });

  await check("#2c the typeface is Rubik (spec 2026-12-21 §5): the app's font stack is Rubik then today's system stack, as is the public site's; the Mini App's, the connect pages' and the site's layouts import @fontsource/rubik's 400, 500, 600 and 700 (the site its 800 too) from the app's own build; the package is pinned (OFL) and no file asks Google's font servers", () => {
    const STACK = "'Rubik', system-ui, -apple-system, 'Segoe UI', Roboto, Heebo, Inter, sans-serif";
    assert(new RegExp(`font-family: ${STACK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`).test(rule(APP_THEME_CSS, '.ch-app')), `the app's font stack: ${/font-family:[^;]*/.exec(rule(APP_THEME_CSS, '.ch-app'))?.[0]}`);
    assert(new RegExp(`\\.site,\\s*\\.site-header,\\s*\\.site-footer \\{[^}]*font-family: ${STACK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`).test(SITE_CSS) && !SITE_CSS.includes('font-family: system-ui'), "the site's font stack is not Rubik's");
    const imports = (rel: string) => [...fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/^import '@fontsource\/rubik\/([\w-]+)\.css';$/gm)].map((m) => m[1]);
    for (const [rel, want] of [
      ['app/[locale]/(app)/layout.tsx', ['400', '500', '600', '700']],
      ['app/(connect)/layout.tsx', ['400', '500', '600', '700']],
      ['app/[locale]/(site)/layout.tsx', ['400', '500', '600', '700', '800']],
    ] as const) {
      assert(show(imports(rel)) === show(want), `${rel} imports Rubik's ${show(imports(rel))}, want ${show(want)}`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert(pkg.dependencies['@fontsource/rubik'] === '5.3.1', `@fontsource/rubik is ${pkg.dependencies['@fontsource/rubik']}, not pinned to 5.3.1`);
    const google: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.(tsx?|css)$/.test(entry.name) && /fonts\.(?:googleapis|gstatic)\.com|next\/font\/google/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) google.push(rel);
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(dir);
    assert(google.length === 0, `files that ask Google for a font: ${show(google)}`);
  });

  await check("#2d the spec's palette (2026-12-21 §5), its table written out here: each of its eight rows, light and dark, is APP_TOKENS' value, the --ch-* token APP_THEME_CSS resolves to (color-mix on and off, with and without Telegram's params) and the public site's (SITE_PALETTE; the site draws no handle), so a typo in tokens.ts fails here even after #1's golden is re-recorded from it", () => {
    // [the spec's row, APP_TOKENS' key, the --ch-* token, light, dark]; the filled button's row has two values
    const SPEC: [string, keyof typeof APP_TOKENS.light, string, string, string][] = [
      ['Ground', 'bg', '--ch-bg', '#FCF9FB', '#1D1736'],
      ['Text', 'text', '--ch-text', '#2B1F45', '#E6DEF7'],
      ['Secondary text', 'muted', '--ch-muted', '#553456', '#D6CDEE'],
      ['Hint / muted', 'hint', '--ch-hint', '#665776', '#B9AED6'],
      ['Day band, soft surfaces', 'surface', '--ch-surface', '#F4ECF3', '#2A2250'],
      ['Accent', 'accent', '--ch-accent', '#A8326A', '#EE93B5'],
      ['Filled button', 'button', '--ch-button', '#2B1F45', '#FFF6EC'],
      ['Filled button', 'buttonText', '--ch-button-text', '#FFF6EC', '#2B1F45'],
      ['Handle / grabber', 'done', '--ch-done', '#8E7F9E', '#8C80AE'],
    ];
    assert(new Set(SPEC.map(([row]) => row)).size === 8, "the spec's table has eight rows");
    const wrong: string[] = [];
    for (const [row, key, token, light, dark] of SPEC) {
      for (const [theme, want] of [['light', light.toLowerCase()], ['dark', dark.toLowerCase()]] as const) {
        const own = APP_TOKENS[theme][key];
        if (own.toLowerCase() !== want) wrong.push(`${theme} ${row}: APP_TOKENS.${theme}.${key} is ${own}`);
        if (key !== 'done') {
          const site = (SITE_PALETTE[theme] as Record<string, string>)[token];
          if (site?.toLowerCase() !== want) wrong.push(`${theme} ${row}: the site's ${token} is ${site}`);
        }
        for (const colorMix of [false, true]) {
          for (const [look, tg] of [['browser', {}], ['telegram', TG_ALL]] as const) {
            const got = hexOf(resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix, tg).colour(token));
            if (got !== want) wrong.push(`${theme}${colorMix ? '+mix' : ''} ${look} ${row}: ${token} is ${got}`);
          }
        }
      }
    }
    assert(wrong.length === 0, `not the spec's: ${show(wrong.slice(0, 8))}`);
  });

  await check('#3 the frame hangs on .ch-screen only: its rule (the stable height, the safe areas, overflow-x: clip) exists once and on that class alone; no rule of the theme or the screen hangs on .ch-standalone (the scope W1a removed); every html-level rule is .ch-screen\'s; the theme brings no html-level rule', () => {
    const frame = rule(APP_SCREEN_CSS, '.ch-screen');
    assert(frame.includes('min-height: var(--tg-viewport-stable-height, 100dvh)') && /overflow-x:\s*clip/.test(frame) && frame.includes('--tg-safe-area-inset-top') && frame.includes('--tg-content-safe-area-inset-top'), `the frame: ${frame}`);
    assert((CSS.match(/min-height:\s*var\(--tg-viewport-stable-height/g) ?? []).length === 1, 'the stable height is declared once');
    assert(!/ch-standalone/.test(CSS), 'no rule hangs on .ch-standalone');
    assert(!/html:has|html\s*\{|:root\s*\{/.test(APP_THEME_CSS), 'the theme scope brings no html-level rule');
    // In this order: the grouped ground paints over the plain one, and the dark ground over the grouped (same specificity, the later wins).
    const htmlLevel = [...APP_SCREEN_CSS.matchAll(/^(html[^{]*)\{/gm)].map((m) => m[1].trim());
    assert(show(htmlLevel) === show(['html:has(.ch-screen)', 'html:has(.ch-screen.ch-grouped)', "html:has(.ch-screen[data-theme='dark'])"]), `the html-level rules: ${show(htmlLevel)}`);
    // The frame properties are on no other root rule: not on the theme's .ch-app blocks.
    for (const selector of ['.ch-app', ".ch-app[data-theme='dark']"]) {
      const body = rule(APP_THEME_CSS, selector);
      assert(!/(?:min-height|padding-block-start|padding-inline|overflow-x)\s*:/.test(body), `${selector} carries a frame property`);
    }
  });

  await check('#4 AppScreen: the root is .ch-app .ch-screen plus its class, with data-theme, dir and lang, and both style sheets come first; its ref gets the root; useAppScheme gives the scheme (Telegram\'s, dark here)', () => {
    for (const locale of ['en', 'he', 'ru']) {
      const html = renderToString(inIntl(locale, createElement(ScreenProbe, { className: 'ch-home' }, createElement('i', { id: 'child' }))));
      const dir = locale === 'he' ? 'rtl' : 'ltr';
      assert(html.startsWith(`<div class="ch-app ch-screen ch-home" data-theme="light" dir="${dir}" lang="${locale}"><style>`), `${locale}: ${html.slice(0, 140)}`);
      assert(html.indexOf(APP_THEME_CSS) < html.indexOf(APP_SCREEN_CSS) && html.indexOf(APP_SCREEN_CSS) < html.indexOf('<i id="child">'), `${locale}: the theme, the screen, then the children`);
    }
    const bare = renderToString(inIntl('en', createElement(ScreenProbe, null, createElement('i'))));
    assert(bare.startsWith('<div class="ch-app ch-screen" data-theme="light" dir="ltr" lang="en">'), `no class of its own: ${bare.slice(0, 100)}`);
    installWindow();
    const calls: string[] = [];
    const tg = fakeTelegram(calls, '7.7');
    tg.colorScheme = 'dark';
    fakeWindow.Telegram = { WebApp: tg };
    const rootRef: { current: HTMLDivElement | null } = { current: null };
    const m = mount(inIntl('he', createElement(ScreenProbe, { className: 'ch-home', rootRef }, createElement(SchemeProbe))));
    try {
      const home = elements(m.container).find((e) => e.className === 'ch-app ch-screen ch-home');
      assert(home && home.getAttribute('data-theme') === 'dark' && home.getAttribute('dir') === 'rtl' && home.getAttribute('lang') === 'he', 'the mounted root');
      assert(elements(m.container).find((e) => e.getAttribute('data-probe') === 'scheme')?.textContent === 'dark', "useAppScheme gives Telegram's scheme");
      assert(colourProblem(calls, 'plain', 'dark') === null, `Telegram takes the sky's top and the page's ground: ${colourProblem(calls, 'plain', 'dark')}`);
      assert((rootRef.current as unknown) === home, 'rootRef is the root element');
    } finally {
      m.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  await check('#4b AppScreen owns the BackButton: nothing shown without onBack (it only hides a button the client kept); with onBack it registers one handler and shows; a tap calls the latest onBack; clearing onBack takes the handler off and hides; a new onBack is called by the next tap; unmounting takes it off and hides', () => {
    installWindow();
    const calls: string[] = [];
    const tg = fakeTelegram(calls, '7.7');
    fakeWindow.Telegram = { WebApp: tg };
    const taps: string[] = [];
    const screen = (onBack?: (() => void) | null) => inIntl('en', createElement(ScreenProbe, { onBack }, createElement('i')));
    const m = mount(screen());
    try {
      assert(show(backCalls(calls)) === show(['BackButton.hide()']), `no onBack: ${show(backCalls(calls))}`);
      assert(tg.backHandlers.length === 0, 'no handler registered');
      calls.length = 0;
      m.render(screen(() => taps.push('first')));
      assert(show(backCalls(calls)) === show(['BackButton.onClick(fn)', 'BackButton.show()']), `onBack set: ${show(backCalls(calls))}`);
      assert(tg.backHandlers.length === 1, 'one handler');
      tg.backHandlers[0]();
      assert(show(taps) === show(['first']), `a tap: ${show(taps)}`);
      // A new onBack with the button still showing: no new registration, the tap reaches the latest one.
      calls.length = 0;
      m.render(screen(() => taps.push('second')));
      assert(backCalls(calls).length === 0 && tg.backHandlers.length === 1, `a new onBack re-registers nothing: ${show(backCalls(calls))}`);
      tg.backHandlers[0]();
      assert(show(taps) === show(['first', 'second']), `the latest onBack: ${show(taps)}`);
      calls.length = 0;
      m.render(screen(null));
      assert(show(backCalls(calls)) === show(['BackButton.offClick(fn)', 'BackButton.hide()']) && tg.backHandlers.length === 0, `onBack cleared: ${show(backCalls(calls))}`);
      calls.length = 0;
      m.render(screen(() => taps.push('third')));
      assert(show(backCalls(calls)) === show(['BackButton.onClick(fn)', 'BackButton.show()']), `set again: ${show(backCalls(calls))}`);
    } finally {
      calls.length = 0;
      m.unmount();
    }
    assert(show(backCalls(calls)) === show(['BackButton.offClick(fn)', 'BackButton.hide()']) && tg.backHandlers.length === 0, `unmount: ${show(backCalls(calls))}`);
    fakeWindow.Telegram = undefined;
  });

  await check("#5 one BackButton owner per screen: no file calls useTelegramBackButton but AppScreen.tsx (the hook is src/lib/telegram-ui.ts's); the list is pinned, so a new caller fails", () => {
    const calls: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(entry.name)) {
          const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
          if (/\buseTelegramBackButton\(/.test(code)) calls.push(rel);
        }
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(dir);
    const expected = [
      'components/app-ui/AppScreen.tsx',
      'src/lib/telegram-ui.ts',
    ];
    assert(show(calls.sort()) === show(expected), `callers: ${show(calls)}, want ${show(expected)}`);
    const owner = fs.readFileSync(path.join(ROOT, 'components/app-ui/AppScreen.tsx'), 'utf8');
    assert((owner.match(/useTelegramBackButton\(/g) ?? []).length === 1, 'AppScreen makes the one call');
  });

  await check('#6 the layer is client-safe and stands alone: no file of components/app-ui/ imports from app/, src/services or a server-only package; the files the layer is made of are all there', () => {
    const dir = path.join(ROOT, 'components/app-ui');
    const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).sort();
    for (const want of ['AppScreen.tsx', 'BottomSheet.tsx', 'form-kit.tsx', 'screen.ts', 'theme.ts']) assert(files.includes(want), `${want} is not in components/app-ui: ${show(files)}`);
    const forbidden = /^@\/app\/|^(?:\.\.\/)+app\/|(?:^|\/)src\/(?:services|utils|config)\/|^@prisma|^@upstash|^ioredis|^server-only$|^date-fns-tz$|^@hebcal\/|^googleapis$/;
    const bad: string[] = [];
    for (const file of files) {
      const code = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
      for (const m of code.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"]([^'"]+)['"]/g)) {
        if (forbidden.test(m[1])) bad.push(`${file}: ${m[1]}`);
      }
    }
    assert(bad.length === 0, `imports the layer must not make: ${show(bad)}`);
  });

  await check('#7 StateCard draws the home\'s card with the markup its busy, retry and crash cards always had: a status paragraph title with a button; a title, a body and a button; the crash card an alert with an h1 and a ch-crash class; a link action is an anchor in the same classes; a second action stacks under the first, quieter', () => {
    const html = (props: StateCardProps) => markupOf(renderToString(inIntl('en', createElement(CardProbe, props))));
    // HomeCard before F1 (CalendarHome.tsx): busy
    assert(html({ title: 'Busy', action: { label: 'Retry', onClick: noop } }) === '<div class="ch-home-card" role="status"><p class="ch-home-card-title">Busy</p><button type="button" class="ch-btn ch-btn-primary ch-home-card-action">Retry</button></div>', 'the busy card');
    assert(html({ title: 'Oops', body: 'Try again soon', action: { label: 'Retry', onClick: noop } }) === '<div class="ch-home-card" role="status"><p class="ch-home-card-title">Oops</p><p class="ch-home-card-body">Try again soon</p><button type="button" class="ch-btn ch-btn-primary ch-home-card-action">Retry</button></div>', 'the retry card');
    // HomeCrash before F1 (HomeErrorBoundary.tsx)
    assert(html({ tone: 'crash', title: 'Stuck', body: 'Reload', action: { label: 'Reload', onClick: noop } }) === '<div class="ch-home-card ch-crash" role="alert"><h1 class="ch-home-card-title">Stuck</h1><p class="ch-home-card-body">Reload</p><button type="button" class="ch-btn ch-btn-primary ch-home-card-action">Reload</button></div>', 'the crash card');
    assert(html({ title: 'No actions' }) === '<div class="ch-home-card" role="status"><p class="ch-home-card-title">No actions</p></div>', 'no action, no body');
    assert(html({ title: 'T', action: { label: 'Go', href: '/he/dashboard' } }) === '<div class="ch-home-card" role="status"><p class="ch-home-card-title">T</p><a class="ch-btn ch-btn-primary ch-home-card-action" href="/he/dashboard">Go</a></div>', 'a link action');
    assert(
      html({ title: 'T', action: { label: 'One', href: '/a' }, secondary: { label: 'Two', href: '/b' } }) ===
        '<div class="ch-home-card" role="status"><p class="ch-home-card-title">T</p><div class="ch-home-card-actions"><a class="ch-btn ch-btn-primary ch-home-card-action" href="/a">One</a><a class="ch-btn ch-home-card-action" href="/b">Two</a></div></div>',
      'two actions',
    );
    // A third action alone is not dropped: it stacks under the first like a second would.
    assert(
      html({ title: 'T', action: { label: 'One', href: '/a' }, tertiary: { label: 'Three', href: '/c' } }) ===
        '<div class="ch-home-card" role="status"><p class="ch-home-card-title">T</p><div class="ch-home-card-actions"><a class="ch-btn ch-btn-primary ch-home-card-action" href="/a">One</a><a class="ch-btn ch-home-card-action" href="/c">Three</a></div></div>',
      'a third action without a second',
    );
    assert(
      html({ title: 'T', action: { label: 'One', href: '/a' }, secondary: { label: 'Two', href: '/b' }, tertiary: { label: 'Three', href: '/c' } }).includes('href="/b">Two</a><a class="ch-btn ch-home-card-action" href="/c">Three</a>'),
      'three actions in order',
    );
    assert(/\.ch-home-card-action \{[^}]*text-decoration:\s*none/.test(APP_SCREEN_CSS) && /\.ch-home-card-actions \{[^}]*flex-direction:\s*column/.test(APP_SCREEN_CSS), "a link reads as the card's button, and two stack");
  });

  await check("#7b MissingParameterCard and the 404 in en, he and ru: an AppScreen with the page's direction and language, the card's h1 and text from messages (no raw key; no Latin letters in he and ru), the 404's link to /<locale>/dashboard, no BackButton in Telegram or in a browser; the card paints through the theme's tokens", () => {
    for (const locale of ['en', 'he', 'ru']) {
      const dir = locale === 'he' ? 'rtl' : 'ltr';
      const ui = messages[locale].ui as Row;
      const missing = renderToString(inIntl(locale, createElement(MissingParameterCard)));
      assert(missing.startsWith(`<div class="ch-app ch-screen" data-theme="light" dir="${dir}" lang="${locale}">`), `${locale}: the root: ${missing.slice(0, 120)}`);
      assert(markupOf(missing).includes(`<h1 class="ch-home-card-title">${ui.missingParameter.title.replace(/'/g, '&#x27;')}</h1>`), `${locale}: the h1`);
      assert(textOf(missing) === `${ui.missingParameter.title} ${ui.missingParameter.body}`, `${locale}: the text: ${textOf(missing)}`);
      const gone = renderToString(inIntl(locale, createElement(NotFound)));
      assert(gone.startsWith(`<div class="ch-app ch-screen" data-theme="light" dir="${dir}" lang="${locale}">`), `${locale}: the 404's root`);
      assert(textOf(gone) === `${ui.notFound.title} ${ui.notFound.body} ${ui.notFound.home}`, `${locale}: the 404's text: ${textOf(gone)}`);
      assert(markupOf(gone).includes(`<a class="ch-btn ch-btn-primary ch-home-card-action" href="/${locale}/dashboard">${ui.notFound.home}</a>`), `${locale}: the way back`);
      for (const html of [missing, gone]) {
        assert(!/\bui\.(?:missingParameter|notFound)|ui\./.test(textOf(html)), `${locale}: a raw key`);
        if (locale !== 'en') assert(!/[A-Za-z]/.test(textOf(html)), `${locale}: Latin letters in ${textOf(html)}`);
      }
    }
    // A browser has no Telegram.WebApp calls to make; Telegram gets the BackButton hidden and never shown
    installWindow();
    for (const card of [MissingParameterCard, NotFoundCard]) {
      const plain = mount(inIntl('he', createElement(card)));
      try {
        assert(elements(plain.container).some((e) => e.className === 'ch-app ch-screen' && e.getAttribute('dir') === 'rtl'), 'mounted in a browser');
      } finally {
        plain.unmount();
      }
      const calls: string[] = [];
      fakeWindow.Telegram = { WebApp: fakeTelegram(calls, '7.7') };
      const inTelegram = mount(inIntl('en', createElement(card)));
      try {
        assert(show(backCalls(calls)) === show(['BackButton.hide()']), `in Telegram: ${show(backCalls(calls))}`);
      } finally {
        inTelegram.unmount();
        fakeWindow.Telegram = undefined;
      }
    }
    // The loader and the cards paint through the same token: the app's own ground (globals.css's --bg-white, APP_TOKENS.light.bg)
    const root = rule(APP_THEME_CSS, '.ch-app');
    assert(/--ch-bg:\s*var\(--bg-white\);/.test(root) && /background:\s*var\(--ch-bg\)/.test(root), `the root's background: ${root}`);
  });

  await check("#7c PageGate's gate card in the app look (NoCredentialCard): in Telegram its first button opens the bot's chat inside Telegram and its second closes the Mini App; in a browser it links to Sign in first (filled), then WhatsApp and Telegram (quiet); both are an AppScreen with the card's h1 and no BackButton", () => {
    installWindow();
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const calls: string[] = [];
    fakeWindow.Telegram = { WebApp: fakeTelegram(calls, '7.7') };
    const card = (inTelegram: boolean) => inIntl('he', createElement(NoCredentialCard, { inTelegram, links }));
    const tg = mount(card(true));
    try {
      const buttons = elements(tg.container).filter((e) => e.localName === 'button');
      assert(show(buttons.map((b) => [b.textContent, b.className])) === show([[messages.he.pageGate.openBotChat, 'ch-btn ch-btn-primary ch-home-card-action'], [messages.he.pageGate.close, 'ch-btn ch-home-card-action']]), `the in-Telegram card's buttons: ${show(buttons.map((b) => b.textContent))}`);
      // The bot's chat, where someone with no account presses Start: Telegram's own openTelegramLink, and the Mini App is not closed by us
      calls.length = 0;
      tg.click(buttons[0]);
      assert(show(calls) === show([`openTelegramLink(${links.telegram})`]), `the bot's chat: ${show(calls)}`);
      calls.length = 0;
      tg.click(buttons[1]);
      assert(show(calls) === show(['close()']), `back to the chat: ${show(calls)}`);
      assert(elements(tg.container).some((e) => e.localName === 'h1' && e.textContent === messages.he.pageGate.telegramTitle), 'the title is the h1');
    } finally {
      tg.unmount();
      fakeWindow.Telegram = undefined;
    }
    const browser = mount(card(false));
    try {
      const anchors = elements(browser.container).filter((e) => e.localName === 'a');
      assert(show(anchors.map((a) => [a.getAttribute('href'), a.className])) === show([['/he/signin', 'ch-btn ch-btn-primary ch-home-card-action'], [links.whatsapp, 'ch-btn ch-home-card-action'], [links.telegram, 'ch-btn ch-home-card-action']]), `the browser card's links: ${show(anchors.map((a) => [a.getAttribute('href'), a.className]))}`);
    } finally {
      browser.unmount();
    }
  });

  await check("#8 an unknown path under a locale reaches the app's 404: the catch-all page calls notFound(), and the route files are where Next looks (app/[locale]/(app)/[...rest]/page.tsx, app/[locale]/(app)/not-found.tsx)", () => {
    let digest = '';
    try {
      UnknownPath();
    } catch (err) {
      digest = String((err as Row)?.digest ?? err);
    }
    assert(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/.test(digest), `the catch-all threw ${digest || 'nothing'}`);
    for (const file of ['app/[locale]/(app)/[...rest]/page.tsx', 'app/[locale]/(app)/not-found.tsx']) assert(fs.existsSync(path.join(ROOT, file)), `no ${file}`);
    const gone = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/not-found.tsx'), 'utf8');
    assert(/NotFoundCard/.test(gone), 'the 404 is the card');
  });

  await check("#9 TelegramDashboardRedirect is in the app look: a Telegram user gets ready, expand and swipes off (and only the AppScreen's colours: the sky's top and the page's ground), the app loader and a push to their dashboard; with no user the gate card is the app's, in a browser (WhatsApp then Telegram link) and in Telegram (close); no purple anywhere", () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const pushes: string[] = [];
    const router = { push: (href: string) => void pushes.push(href), replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const el = () =>
      createElement(AppRouterContext.Provider, { value: router }, inIntl('he', createElement(TelegramDashboardRedirect as unknown as (props: Row) => ReactElement, { locale: 'he', links })));
    // AppScreen gives Telegram the sky's top (a hex) and the page's ground; no page of its own sets a colour (the old purple was #667eea)
    const purple = (calls: string[]) => calls.filter((c) => /#667eea/i.test(c));
    const run = (setup: (tg: Row) => void) => {
      const calls: string[] = [];
      const tg = fakeTelegram(calls, '7.7');
      setup(tg);
      fakeWindow.Telegram = { WebApp: tg };
      pushes.length = 0;
      const m = mount(el());
      const html = elements(m.container);
      return { m, calls, html };
    };
    // A Telegram user: the dashboard's own calls, the loader up while the push goes out
    const user = run((tg) => {
      tg.initDataUnsafe = { user: { id: 5550001 } };
    });
    try {
      assert(show(user.calls.filter((c) => /^(?:ready|expand|enableVerticalSwipes|disableVerticalSwipes)\(/.test(c))) === show(['ready()', 'expand()', 'disableVerticalSwipes()']), `the calls: ${show(user.calls)}`);
      assert(show(purple(user.calls)) === show([]) && colourProblem(user.calls, 'plain', 'light') === null, `colours: ${colourProblem(user.calls, 'plain', 'light')}`);
      assert(show(pushes) === show(['/he/dashboard?user_id=5550001']), `the push: ${show(pushes)}`);
      const loader = user.html.find((e) => e.className === 'ch-loader');
      assert(loader && user.html.some((e) => e.className === 'ch-app ch-screen') && user.html.some((e) => /ch-spin/.test(e.getAttribute('class') ?? '')), 'the app loader');
      assert(user.html.find((e) => e.className === 'ch-visually-hidden')?.textContent === messages.he.pageGate.loading, 'the loading text');
    } finally {
      user.m.unmount();
      fakeWindow.Telegram = undefined;
    }
    // No Telegram user, in a browser (the SDK is there, there is no init data): the browser card
    const browser = run((tg) => {
      tg.initData = '';
    });
    try {
      assert(show(purple(browser.calls)) === show([]) && colourProblem(browser.calls, 'plain', 'light') === null, `colours: ${colourProblem(browser.calls, 'plain', 'light')}`);
      const anchors = elements(browser.m.container).filter((e) => e.localName === 'a');
      assert(show(anchors.map((a) => [a.getAttribute('href'), a.className])) === show([['/he/signin', 'ch-btn ch-btn-primary ch-home-card-action'], [links.whatsapp, 'ch-btn ch-home-card-action'], [links.telegram, 'ch-btn ch-home-card-action']]), `the browser card: ${show(anchors.map((a) => a.getAttribute('href')))}`);
      assert(elements(browser.m.container).some((e) => e.localName === 'h1' && e.textContent === messages.he.pageGate.signInTitle) && pushes.length === 0, 'the browser title, no push');
      assert(!elements(browser.m.container).some((e) => e.className === 'ch-loader'), 'the loader is gone');
    } finally {
      browser.m.unmount();
      fakeWindow.Telegram = undefined;
    }
    // Inside Telegram with no user: the close card
    const inside = run(noop);
    try {
      assert(show(purple(inside.calls)) === show([]) && colourProblem(inside.calls, 'plain', 'light') === null, `colours: ${colourProblem(inside.calls, 'plain', 'light')}`);
      const buttons = elements(inside.m.container).filter((e) => e.localName === 'button');
      assert(show(buttons.map((b) => b.textContent)) === show([messages.he.pageGate.openBotChat, messages.he.pageGate.close]), `the in-Telegram card: ${show(buttons.map((b) => b.textContent))}`);
      assert(elements(inside.m.container).some((e) => e.localName === 'h1' && e.textContent === messages.he.pageGate.telegramTitle), 'the Telegram title');
    } finally {
      inside.m.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  await check("#9b TelegramDashboardRedirect when Telegram's SDK did not load (Next hydrates without it): no polling, the SDK's one more try (one script, its URL); when it comes, ready, expand and swipes and the push to the dashboard; when it fails too, still the push, with the user of the launch's signed initData (PageGate proves it); a launch with no user then gets the in-Telegram card, with no button that cannot work (Telegram's own close is in its header)", async () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const pushes: string[] = [];
    const router = { push: (href: string) => void pushes.push(href), replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const el = () =>
      createElement(AppRouterContext.Provider, { value: router }, inIntl('he', createElement(TelegramDashboardRedirect as unknown as (props: Row) => ReactElement, { locale: 'he', links })));
    const added: Row[] = [];
    const hadHead = 'head' in fakeDocument;
    fakeDocument.head = { appendChild: (node: Row) => void added.push(node) };
    // A launch from the menu button: the signed initData is in the hash, the SDK is not on the page
    const withUser = '#tgWebAppData=query_id%3DAAE%26user%3D%257B%2522id%2522%253A5550001%257D%26hash%3Dabc&tgWebAppVersion=8.0&tgWebAppPlatform=ios';
    const run = async (comes: boolean, hash = withUser) => {
      fakeWindow.location = { hash };
      __resetTelegramSdkForTests();
      added.length = 0;
      pushes.length = 0;
      telegramSdkLogs.length = 0;
      fakeWindow.Telegram = undefined;
      const m = mount(el());
      const calls: string[] = [];
      assert(added.length === 1 && added[0].src === TELEGRAM_SDK_URL, `the scripts added: ${show(added.map((n) => n.src))}`);
      assert(elements(m.container).some((e) => e.className === 'ch-loader'), 'the loader while it loads');
      await act(async () => {
        if (comes) {
          const tg = fakeTelegram(calls, '7.7');
          tg.initDataUnsafe = { user: { id: 5550001 } };
          fakeWindow.Telegram = { WebApp: tg };
          (added[0].onload as () => void)();
        } else {
          (added[0].onerror as () => void)();
        }
      });
      return { m, calls };
    };
    try {
      const came = await run(true);
      try {
        assert(show(came.calls.filter((c) => /^(?:ready|expand|enableVerticalSwipes|disableVerticalSwipes)\(/.test(c))) === show(['ready()', 'expand()', 'disableVerticalSwipes()']), `the calls: ${show(came.calls)}`);
        assert(show(pushes) === show(['/he/dashboard?user_id=5550001']), `the push: ${show(pushes)}`);
        const logs = [...telegramSdkLogs];
        assert(logs.length === 2 && logs[0].includes('did not load') && logs[1].includes('loaded on the second try'), `the reports: ${show(logs)}`);
      } finally {
        came.m.unmount();
      }
      const failed = await run(false);
      try {
        assert(show(pushes) === show(['/he/dashboard?user_id=5550001']) && added.length === 1, `the push and the loads: ${show([pushes, added.length])}`);
        const logs = [...telegramSdkLogs];
        assert(logs.length === 2 && logs[1].includes('did not load on the second try either'), `the reports: ${show(logs)}`);
      } finally {
        failed.m.unmount();
      }
      const noUser = await run(false, '#tgWebAppData=auth_date%3D1792000000%26hash%3Dabc&tgWebAppVersion=8.0&tgWebAppPlatform=ios');
      try {
        const text = noUser.m.container.textContent ?? '';
        const buttons = elements(noUser.m.container).filter((e) => e.localName === 'button' || e.localName === 'a');
        assert(text.includes(messages.he.pageGate.telegramTitle) && buttons.length === 0 && pushes.length === 0, `the card: ${show([text.slice(0, 60), buttons.map((b) => b.textContent), pushes])}`);
      } finally {
        noUser.m.unmount();
      }
    } finally {
      fakeWindow.Telegram = undefined;
      fakeWindow.location = { hash: '' };
      if (!hadHead) delete fakeDocument.head;
      __resetTelegramSdkForTests();
    }
  });

  await check("#9c PageGate when Telegram's SDK did not load: the data request goes out at once, beside the SDK's one more try, and the page is drawn only after both; when the try brings it, ready and expand first; a no-credential answer then gets the in-Telegram card, its buttons (the bot's chat, Back to the chat) only when the SDK is there to do them", async () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const router = { push: noop, replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const GateProbe = PageGate as unknown as (props: Row) => ReactElement;
    const added: Row[] = [];
    const hadHead = 'head' in fakeDocument;
    fakeDocument.head = { appendChild: (node: Row) => void added.push(node) };
    fakeWindow.location = { hash: '#tgWebAppData=query_id%3DAAE%26user%3D%257B%2522id%2522%253A5550001%257D%26hash%3Dabc&tgWebAppVersion=8.0&tgWebAppPlatform=ios' };
    const origFetch = globalThis.fetch;
    const run = async (comes: boolean) => {
      __resetTelegramSdkForTests();
      added.length = 0;
      telegramSdkLogs.length = 0;
      fakeWindow.Telegram = undefined;
      const requests: ((res: Row) => void)[] = [];
      globalThis.fetch = (() => new Promise<Row>((resolve) => void requests.push(resolve))) as unknown as typeof fetch;
      const m = mount(createElement(AppRouterContext.Provider, { value: router }, inIntl('en', createElement(GateProbe, { page: 'settings', userId: 5550001, locale: 'en', links }))));
      const calls: string[] = [];
      assert(requests.length === 1 && added.length === 1, `the request and the try at mount: ${show([requests.length, added.length])}`);
      await act(async () => requests[0]({ ok: false, status: 401 }));
      assert(elements(m.container).some((e) => e.className === 'ch-loader'), 'drawn before the try ended');
      await act(async () => {
        if (comes) {
          fakeWindow.Telegram = { WebApp: fakeTelegram(calls, '8.0') };
          (added[0].onload as () => void)();
        } else {
          (added[0].onerror as () => void)();
        }
      });
      const text = m.container.textContent ?? '';
      const buttons = elements(m.container).filter((e) => e.localName === 'button').map((b) => b.textContent);
      return { m, calls, text, buttons };
    };
    try {
      const came = await run(true);
      try {
        assert(came.text.includes(messages.en.pageGate.telegramTitle) && show(came.buttons) === show([messages.en.pageGate.openBotChat, messages.en.pageGate.close]), `the card: ${show([came.text.slice(0, 60), came.buttons])}`);
        assert(came.calls.includes('ready()') && came.calls.includes('expand()'), `the calls once it came: ${show(came.calls)}`);
      } finally {
        came.m.unmount();
      }
      const failed = await run(false);
      try {
        assert(failed.text.includes(messages.en.pageGate.telegramTitle) && failed.buttons.length === 0, `the card: ${show([failed.text.slice(0, 60), failed.buttons])}`);
      } finally {
        failed.m.unmount();
      }
    } finally {
      globalThis.fetch = origFetch;
      fakeWindow.Telegram = undefined;
      fakeWindow.location = { hash: '' };
      if (!hadHead) delete fakeDocument.head;
      __resetTelegramSdkForTests();
    }
  });

  await check("#9e TelegramDashboardRedirect passes a screen's link on with the user (t.me/<bot>?startapp=zmanim): from the signed start_param, or from the address where the signed data has none; an unknown value and a link this launch already used pass nothing", () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const pushes: string[] = [];
    const router = { push: (href: string) => void pushes.push(href), replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const plain = '/en/dashboard?user_id=5550001';
    const cases: [string, string, string, string | null, string][] = [
      ['the signed start_param', '', '&start_param=zmanim', null, `${plain}&open=zmanim`],
      ["the address's own", '?tgWebAppStartParam=zmanim', '', null, `${plain}&open=zmanim`],
      ['an unknown one', '?tgWebAppStartParam=zmanim', '&start_param=other', null, plain],
      ['used in this launch', '?tgWebAppStartParam=zmanim', '&start_param=zmanim', 'abc', plain],
      ['no link', '', '', null, plain],
    ];
    const session = fakeWindow.sessionStorage;
    try {
      for (const [name, search, signed, used, want] of cases) {
        const kept = new Map<string, string>(used === null ? [] : [['home-link-used', used]]);
        fakeWindow.sessionStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
        fakeWindow.location = { hash: '', search };
        const tg = fakeTelegram([], '7.7');
        tg.initData = `${tg.initData}${signed}`;
        tg.initDataUnsafe = { user: { id: 5550001 } };
        fakeWindow.Telegram = { WebApp: tg };
        pushes.length = 0;
        const m = mount(createElement(AppRouterContext.Provider, { value: router }, inIntl('en', createElement(TelegramDashboardRedirect as unknown as (props: Row) => ReactElement, { locale: 'en', links }))));
        m.unmount();
        assert(show(pushes) === show([want]), `${name}: ${show(pushes)}`);
        assert(show([...kept.keys()]) === show(used === null ? [] : ['home-link-used']), `${name}: it was used up before the home (${show([...kept.keys()])})`);
      }
    } finally {
      fakeWindow.Telegram = undefined;
      fakeWindow.location = { hash: '' };
      fakeWindow.sessionStorage = session;
    }
  });

  await check("#9f PageGate's move to the person's language keeps a screen's link (the full page load of moveInApp, in Telegram and in a browser), for the dashboard alone, and adds nothing when there is none", async () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const router = { push: noop, replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const GateProbe = PageGate as unknown as (props: Row) => ReactElement;
    const origFetch = globalThis.fetch;
    const session = fakeWindow.sessionStorage;
    const run = async (page: string, search: string, initData: string): Promise<string[]> => {
      const moves: string[] = [];
      fakeWindow.sessionStorage = { getItem: () => null, setItem: noop };
      fakeWindow.location = { hash: '', search, replace: (to: string) => void moves.push(to), assign: (to: string) => void moves.push(`assign ${to}`) };
      const tg = fakeTelegram([], '7.7');
      tg.initData = initData;
      fakeWindow.Telegram = { WebApp: tg };
      globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ kind: 'redirect', to: `/he/${page}?user_id=42` }) })) as unknown as typeof fetch;
      const m = mount(createElement(AppRouterContext.Provider, { value: router }, inIntl('en', createElement(GateProbe, { page, userId: 42, locale: 'en', links }))));
      await act(async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      });
      m.unmount();
      return moves;
    };
    try {
      const opened = ['/he/dashboard?user_id=42&open=zmanim'];
      assert(show(await run('dashboard', '?user_id=42&open=zmanim', '')) === show(opened), 'a browser');
      assert(show(await run('dashboard', '?user_id=42', 'auth_date=1792000000&start_param=zmanim&hash=abc')) === show(opened), 'Telegram, the signed value');
      assert(show(await run('dashboard', '?user_id=42&open=zmanim', 'auth_date=1792000000&hash=abc')) === show(opened), "Telegram, the address's");
      assert(show(await run('dashboard', '?user_id=42', '')) === show(['/he/dashboard?user_id=42']), 'no link');
      assert(show(await run('settings', '?user_id=42&open=zmanim', '')) === show(['/he/settings?user_id=42']), 'another page');
    } finally {
      globalThis.fetch = origFetch;
      fakeWindow.Telegram = undefined;
      fakeWindow.location = { hash: '' };
      fakeWindow.sessionStorage = session;
    }
  });

  await check("#9c the sheets stay clear of Telegram's floating buttons, the notch and the home indicator (fullscreen, spec 2026-12-21): a sheet that is not full height starts below both top insets and keeps off the larger side inset on both sides (the screen's own rule, so it is right in Hebrew as in English); its panel is at most the room left; the full sheet keeps off the same sides (its header already clears the top); the wide cards (a phone on its side is over 600 px wide) add the same insets to their 16 px, keep above the home indicator and cap their panels at the room left; inside the tablet's editor card the header clears no top inset again (the card already did)", () => {
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const bodies = (selector: string) => [...APP_THEME_CSS.matchAll(new RegExp(`(?:^|\\n)\\s*${esc(selector)} \\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    const has = (selector: string, decl: string) => bodies(selector).some((b) => b.includes(decl));
    const TOPS = 'var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px)';
    const SIDES = 'max(calc(var(--tg-safe-area-inset-left, 0px) + var(--tg-content-safe-area-inset-left, 0px)), calc(var(--tg-safe-area-inset-right, 0px) + var(--tg-content-safe-area-inset-right, 0px)))';
    const BOTTOM = 'max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px))';
    assert(rule(APP_SCREEN_CSS, '.ch-screen').includes(`padding-inline: ${SIDES};`), `the screen's sides: ${rule(APP_SCREEN_CSS, '.ch-screen')}`);
    assert(!/padding-inline:\s*calc\([^;]*\)\s+calc\(/.test(APP_THEME_CSS), 'a padding-inline that gives the left inset to the start side (wrong in Hebrew)');
    const layer = '.ch-sheet-layer:not(:has(> .ch-sheet-full))';
    assert(has(layer, `padding-block-start: calc(${TOPS});`), `the layer of a sheet that is not full: ${show(bodies(layer))}`);
    assert(has(layer, `padding-inline: ${SIDES};`), `its sides: ${show(bodies(layer))}`);
    assert(has('.ch-sheet', 'max-block-size: min(88vh, 100%);'), `the panel's cap: ${show(bodies('.ch-sheet'))}`);
    assert(has('.ch-sheet-full', 'max-block-size: none;') && has('.ch-sheet-full', `padding-inline: ${SIDES};`), `the full sheet: ${show(bodies('.ch-sheet-full'))}`);
    for (const card of ['.ch-sheet-card:not(.is-full)', '.ch-sheet-card.is-full']) {
      assert(
        has(card, `padding-block-start: calc(16px + ${TOPS});`) && has(card, `padding-inline: calc(16px + ${SIDES});`) && has(card, `padding-block-end: calc(16px + ${BOTTOM});`),
        `${card}: ${show(bodies(card))}`,
      );
    }
    assert(has('.ch-sheet-card:not(.is-full) > .ch-sheet', 'max-block-size: min(85vh, 100%);'), `the card's panel: ${show(bodies('.ch-sheet-card:not(.is-full) > .ch-sheet'))}`);
    const full = '.ch-sheet-card.is-full > .ch-sheet-full';
    assert(has(full, 'block-size: min(85vh, 100%);') && has(full, 'max-block-size: min(85vh, 100%);'), `the full card: ${show(bodies(full))}`);
    const tabletBlock = APP_THEME_CSS.slice(APP_THEME_CSS.indexOf('(min-height: 521px)'));
    assert(/\n\s*\.ch-sheet-card\.is-full \.ch-editor-head \{\s*padding-block-start: 8px;\s*\}/.test(tabletBlock.slice(0, tabletBlock.indexOf('\n}\n'))), "the tablet editor card's header keeps its 8 px top only");
  });

  await check("#10 --ch-top-h goes on the home's root, rounded up (126.4 → 127 px, so the Month's region never makes the page scroll by a fraction; final review M5): through the ref once it is attached; on the first commit React has not attached it yet (a root's ref comes after its children's layout effects), and the wrapper's parent, the same element, takes it; nothing to set it on, nothing thrown", () => {
    const fakeRoot = (): Row => {
      const set: Record<string, string> = {};
      return { set, style: { getPropertyValue: (k: string) => set[k] ?? '', setProperty: (k: string, v: string) => void (set[k] = v) } };
    };
    const topOf = (parent: Row | null, height: number) => ({ parentElement: parent, getBoundingClientRect: () => ({ height }) }) as unknown as HTMLElement;
    const asRef = (el: Row | null) => ({ current: el }) as unknown as { current: HTMLElement | null };
    // The first commit: an empty ref, and the parent is the root
    const parent = fakeRoot();
    publishTopHeight(topOf(parent, 126.4), asRef(null));
    assert(parent.set['--ch-top-h'] === '127px', `the first commit, rounded up: ${show(parent.set)}`);
    // Later commits: the ref is set and is the one that takes it
    const attached = fakeRoot();
    publishTopHeight(topOf(parent, 140), asRef(attached));
    assert(attached.set['--ch-top-h'] === '140px' && parent.set['--ch-top-h'] === '127px', `through the ref: ${show([attached.set, parent.set])}`);
    // An unchanged height sets nothing again; no root and no ref is no call and no throw
    let writes = 0;
    const counting = fakeRoot();
    const setProperty = counting.style.setProperty;
    counting.style.setProperty = (k: string, v: string) => {
      writes++;
      setProperty(k, v);
    };
    publishTopHeight(topOf(counting, 90), asRef(null));
    publishTopHeight(topOf(counting, 90), asRef(null));
    assert(writes === 1, `an unchanged height is written once: ${writes}`);
    publishTopHeight(topOf(null, 90), asRef(null));
    publishTopHeight(null, asRef(null));
  });

  // ---- W1a: the pieces Settings and the screens after it share (ScreenHeader, SectionLabel, Notice, DayChips, the grouped ground, the form kit's additions) ----

  const HeaderProbe = ScreenHeader as unknown as (props: ComponentProps<typeof ScreenHeader>) => ReactElement;
  const ChipsProbe = DayChips as unknown as (props: ComponentProps<typeof DayChips>) => ReactElement;
  const buttonsIn = (m: { container: Parameters<typeof elements>[0] }) => elements(m.container).filter((e) => e.localName === 'button');

  await check("K1 ScreenHeader: the h1 and, where Telegram has no BackButton, an in-page back (a button with its label, the chevron flipped in RTL) that calls onBack; none in Telegram 6.1+ (the BackButton is AppScreen's), none without onBack, none on the server; the file never calls useTelegramBackButton", () => {
    installWindow();
    let backs = 0;
    const header = (onBack?: (() => void) | null) => inIntl('en', createElement(HeaderProbe, { title: 'Settings', backLabel: 'Back', onBack }));
    // A browser (no init data): the in-page back is the way back
    const browser = mount(header(() => void backs++));
    try {
      const buttons = buttonsIn(browser);
      assert(buttons.length === 1 && buttons[0].getAttribute('aria-label') === 'Back' && buttons[0].getAttribute('type') === 'button', `the browser's buttons: ${show(buttons.map((b) => b.getAttribute('aria-label')))}`);
      assert(buttons[0].className === 'ch-icon-btn ch-icon-btn-plain', `the button's classes: ${buttons[0].className}`);
      const svg = elements(browser.container).find((e) => e.localName === 'svg');
      assert(svg && /\bch-flip\b/.test(svg.getAttribute('class') ?? '') && svg.getAttribute('aria-hidden') === 'true', 'the chevron flips in RTL and is hidden from assistive tech');
      browser.click(buttons[0]);
      assert(backs === 1, `a tap calls onBack: ${backs}`);
      const head = elements(browser.container).find((e) => e.localName === 'header');
      assert(head?.className === 'ch-screen-head' && elements(browser.container).some((e) => e.localName === 'h1' && e.className === 'ch-screen-title' && e.textContent === 'Settings'), 'the header and its h1');
    } finally {
      browser.unmount();
    }
    // No onBack: no button, in a browser too
    for (const none of [undefined, null]) {
      const bare = mount(header(none));
      try {
        assert(buttonsIn(bare).length === 0, `onBack ${none}: no button`);
      } finally {
        bare.unmount();
      }
    }
    // Telegram 7.7 has the BackButton (AppScreen's); 6.0 has none, and the in-page back returns
    for (const [version, want] of [['7.7', 0], ['6.0', 1]] as const) {
      fakeWindow.Telegram = { WebApp: fakeTelegram([], version) };
      const m = mount(header(() => void backs++));
      try {
        assert(buttonsIn(m).length === want, `Telegram ${version}: ${buttonsIn(m).length} in-page back button(s), want ${want}`);
      } finally {
        m.unmount();
        fakeWindow.Telegram = undefined;
      }
    }
    // The server renders what Telegram's clients get (no button), so a Telegram page hydrates without a mismatch
    const server = markupOf(renderToString(header(() => undefined)));
    assert(!server.includes('<button') && server.includes('<h1 class="ch-screen-title">Settings</h1>'), `on the server: ${server}`);
    const code = fs.readFileSync(path.join(ROOT, 'components/app-ui/ScreenHeader.tsx'), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
    assert(!/useTelegramBackButton\(/.test(code), 'ScreenHeader never calls useTelegramBackButton');
  });

  await check('K2 SectionLabel is an h2 with the section-label class', () => {
    assert(renderToString(createElement(LabelProbe, {}, 'Summaries')) === '<h2 class="ch-section-label">Summaries</h2>', 'the label');
  });

  await check('K3 Notice: role="status" by default, role="alert" for an error (the danger tone), no role when it is static text that was there from the start (live={false}: the plan screen\'s terms); its action is a button that calls onClick', () => {
    const html = (props: Omit<ComponentProps<typeof Notice>, 'children'>) => renderToString(createElement(NoticeProbe, props, 'Heads up'));
    assert(html({}) === '<div class="ch-notice" role="status"><p class="ch-notice-text">Heads up</p></div>', `info: ${html({})}`);
    assert(html({ tone: 'info' }) === html({}), 'info is the default');
    assert(html({ live: false }) === '<div class="ch-notice"><p class="ch-notice-text">Heads up</p></div>', `static: ${html({ live: false })}`);
    assert(html({ tone: 'error' }) === '<div class="ch-notice ch-notice-error" role="alert"><p class="ch-notice-text">Heads up</p></div>', `error: ${html({ tone: 'error' })}`);
    let taps = 0;
    const m = mount(createElement(NoticeProbe, { action: { label: 'See plans', onClick: () => void taps++ } }, 'Heads up'));
    try {
      const buttons = buttonsIn(m);
      assert(buttons.length === 1 && buttons[0].className === 'ch-notice-action' && buttons[0].getAttribute('type') === 'button' && buttons[0].textContent === 'See plans', 'the action button');
      m.click(buttons[0]);
      assert(taps === 1, `a tap calls onClick: ${taps}`);
    } finally {
      m.unmount();
    }
  });

  await check('K4 DayChips: a labelled group of toggle buttons (aria-pressed, the full day as the name, the short one shown); a pinned chip is aria-disabled, described by the hint, and a tap on it calls nothing; a tap on another calls onToggle with its id', () => {
    const ids = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const days: DayChip[] = ids.map((id, i) => ({ id, short: `S${i}`, full: `Day ${id}`, on: i < 3, pinned: i === 2 }));
    const toggled: string[] = [];
    const m = mount(createElement(ChipsProbe, { label: 'Days', days, onToggle: (id: string) => void toggled.push(id), describedBy: 'hint-1' }));
    try {
      const group = byRole(m.container, 'group');
      assert(group.length === 1 && group[0].getAttribute('aria-label') === 'Days' && group[0].className === 'ch-daychips', 'the group');
      const chips = buttonsIn(m);
      assert(chips.length === 7 && chips.every((c) => c.className === 'ch-daychip' && c.getAttribute('type') === 'button'), 'seven chips');
      assert(show(chips.map((c) => c.getAttribute('data-day'))) === show(ids), 'in the given order');
      assert(show(chips.map((c) => c.getAttribute('aria-pressed'))) === show(['true', 'true', 'true', 'false', 'false', 'false', 'false']), 'aria-pressed follows on');
      assert(chips[0].getAttribute('aria-label') === 'Day sun' && chips[0].textContent === 'S0', 'the full name is the label, the short one the text');
      assert(chips[2].getAttribute('aria-disabled') === 'true' && chips[2].getAttribute('aria-describedby') === 'hint-1', 'the pinned chip');
      assert(chips.filter((c) => c.getAttribute('aria-disabled') !== null || c.getAttribute('aria-describedby') !== null).length === 1, 'only the pinned chip carries either');
      m.click(chips[2]);
      assert(toggled.length === 0, `a pinned chip calls nothing: ${show(toggled)}`);
      m.click(chips[3]);
      m.click(chips[0]);
      assert(show(toggled) === show(['wed', 'sun']), `the others call onToggle(id): ${show(toggled)}`);
    } finally {
      m.unmount();
    }
  });

  await check("K5 AppScreen ground=\"grouped\": the root has ch-grouped; Telegram's header takes the sky's top (a hex), its background and (from 7.10) bottom bar the page's ground: the soft surface in a light theme and the page's own in a dark one, and a themeChanged gives the ground of the scheme it changed to; a plain screen asks its own ground in both", () => {
    const html = renderToString(inIntl('en', createElement(ScreenProbe, { ground: 'grouped', className: 'ch-settings' }, createElement('i'))));
    assert(html.startsWith('<div class="ch-app ch-screen ch-grouped ch-settings" data-theme="light" dir="ltr" lang="en">'), `the grouped root: ${html.slice(0, 120)}`);
    assert(renderToString(inIntl('en', createElement(ScreenProbe, { ground: 'plain' }, createElement('i')))).startsWith('<div class="ch-app ch-screen" '), 'plain has no ch-grouped');
    installWindow();
    const colourCalls = (calls: string[]) => calls.filter((c) => /^set(?:Header|Background|BottomBar)Color\(/.test(c)).map((c) => c.replace(/^setHeaderColor\(#[0-9A-Fa-f]{6}\)$/, 'setHeaderColor(<sky>)'));
    const run = (ground: 'plain' | 'grouped', scheme: 'light' | 'dark') => {
      const calls: string[] = [];
      const tg = fakeTelegram(calls, '7.10');
      tg.colorScheme = scheme;
      fakeWindow.Telegram = { WebApp: tg };
      const m = mount(inIntl('en', createElement(ScreenProbe, { ground }, createElement('i'))));
      return { m, tg, calls };
    };
    const light = run('grouped', 'light');
    try {
      assert(show(colourCalls(light.calls)) === show(['setHeaderColor(<sky>)', 'setBackgroundColor(#F4ECF3)', 'setBottomBarColor(#F4ECF3)']), `grouped, light: ${show(colourCalls(light.calls))}`);
      // The user switches Telegram to a dark theme: the handler asks again, with the scheme of that moment
      light.calls.length = 0;
      light.tg.colorScheme = 'dark';
      act(() => {
        for (const handler of light.tg.eventHandlers.themeChanged ?? []) handler();
      });
      assert(show(colourCalls(light.calls)) === show(['setHeaderColor(<sky>)', 'setBackgroundColor(#1D1736)', 'setBottomBarColor(#1D1736)']), `grouped, themeChanged to dark: ${show(colourCalls(light.calls))}`);
      light.calls.length = 0;
      light.tg.colorScheme = 'light';
      act(() => {
        for (const handler of light.tg.eventHandlers.themeChanged ?? []) handler();
      });
      assert(show(colourCalls(light.calls)) === show(['setHeaderColor(<sky>)', 'setBackgroundColor(#F4ECF3)', 'setBottomBarColor(#F4ECF3)']), `grouped, themeChanged back to light: ${show(colourCalls(light.calls))}`);
    } finally {
      light.m.unmount();
      fakeWindow.Telegram = undefined;
    }
    for (const [ground, scheme] of [['grouped', 'dark'], ['plain', 'light'], ['plain', 'dark']] as const) {
      const r = run(ground, scheme);
      try {
        const own = ground === 'plain' && scheme === 'light' ? '#FCF9FB' : '#1D1736';
        assert(show(colourCalls(r.calls)) === show(['setHeaderColor(<sky>)', `setBackgroundColor(${own})`, `setBottomBarColor(${own})`]), `${ground}, ${scheme}: ${show(colourCalls(r.calls))}`);
      } finally {
        r.m.unmount();
        fakeWindow.Telegram = undefined;
      }
    }
  });

  await check('K6 SwitchRow disabled: aria-disabled="true", a tap does not call onChange, and nothing dims it; an enabled one still calls onChange with the new value', () => {
    const seen: boolean[] = [];
    const m = mount(createElement(SwitchRow, { label: 'Alerts', hint: 'Soon', checked: false, disabled: true, onChange: (on: boolean) => void seen.push(on) }));
    try {
      const sw = byRole(m.container, 'switch');
      assert(sw.length === 1 && sw[0].getAttribute('aria-disabled') === 'true' && sw[0].getAttribute('aria-checked') === 'false' && !sw[0].hasAttribute('disabled'), 'the disabled switch');
      m.click(sw[0]);
      assert(seen.length === 0, `a tap on it calls nothing: ${show(seen)}`);
    } finally {
      m.unmount();
    }
    const on = mount(createElement(SwitchRow, { label: 'Alerts', checked: false, onChange: (v: boolean) => void seen.push(v) }));
    try {
      const sw = byRole(on.container, 'switch')[0];
      assert(!sw.hasAttribute('aria-disabled'), 'an enabled switch has no aria-disabled');
      on.click(sw);
      assert(show(seen) === show([true]), `an enabled one: ${show(seen)}`);
    } finally {
      on.unmount();
    }
    assert(!/button\.ch-form-row\[aria-disabled[^{]*\{/.test(FORM_CSS) && !/\.ch-form-row\[aria-disabled/.test(FORM_CSS), 'no rule dims a disabled row');
  });

  await check('K7 ButtonRow and ValueRow valueDir="ltr" draw the value as <bdi dir="ltr">09:15</bdi> (a time stays left to right in Hebrew), and without it no bdi; SwitchRow note is a second hint line under the hint', () => {
    const button = (extra: Record<string, unknown>) => markupOf(renderToString(createElement(ButtonRow, { label: 'Time', value: '09:15', onClick: noop, ...extra })));
    assert(button({ valueDir: 'ltr' }).includes('<span class="ch-form-value-text" dir="auto"><bdi dir="ltr">09:15</bdi></span>'), `ButtonRow: ${button({ valueDir: 'ltr' })}`);
    assert(!button({}).includes('<bdi') && button({}).includes('dir="auto">09:15</span>'), 'ButtonRow without valueDir');
    const value = (extra: Record<string, unknown>) => markupOf(renderToString(createElement(ValueRow, { label: 'Morning', value: '07', options: [{ value: '07', text: '07:00' }], onChange: noop, ...extra })));
    assert(value({ valueDir: 'ltr' }).includes('<span class="ch-form-value-text" dir="auto"><bdi dir="ltr">07:00</bdi></span>'), `ValueRow: ${value({ valueDir: 'ltr' })}`);
    assert(!value({}).includes('<bdi'), 'ValueRow without valueDir');
    const note = markupOf(renderToString(createElement(SwitchRow, { label: 'Text', hint: 'A message', note: '3 of 5 used', checked: true, onChange: noop })));
    assert(note.includes('<span class="ch-form-hint">A message</span><span class="ch-form-hint">3 of 5 used</span>'), `the note: ${note}`);
    assert(!markupOf(renderToString(createElement(SwitchRow, { label: 'Text', hint: 'A message', checked: true, onChange: noop }))).includes('3 of 5'), 'no note, no line');
  });

  await check('K8 SaveBar: a status renders as role="status", disabled disables the button, sticky adds the class; the error is still role="alert" and busy still disables and marks aria-busy', () => {
    const html = (props: Partial<ComponentProps<typeof SaveBar>>) => markupOf(renderToString(createElement(SaveBar, { label: 'Save', busy: false, error: null, onSave: noop, ...props })));
    assert(html({}) === '<div class="ch-save-bar"><button type="button" class="ch-btn ch-btn-primary ch-save">Save</button></div>', `the bar as it was: ${html({})}`);
    assert(html({ status: 'Saved' }).includes('<p class="ch-save-status" role="status">Saved</p>'), `the status: ${html({ status: 'Saved' })}`);
    assert(html({ disabled: true }).includes('disabled=""') && !html({}).includes('disabled'), 'disabled disables the button');
    assert(html({ sticky: true }).startsWith('<div class="ch-save-bar ch-save-bar-sticky">'), `sticky: ${html({ sticky: true })}`);
    assert(html({ error: 'Nope' }).includes('<p class="ch-form-error" role="alert">Nope</p>'), 'the error');
    assert(html({ busy: true }).includes('disabled=""') && html({ busy: true }).includes('aria-busy="true"'), 'busy');
    let saves = 0;
    const m = mount(createElement(SaveBar, { label: 'Save', busy: false, error: null, disabled: false, onSave: () => void saves++ }));
    try {
      m.click(buttonsIn(m)[0]);
      assert(saves === 1, `a tap saves: ${saves}`);
    } finally {
      m.unmount();
    }
  });

  await check("K9b BottomSheet card: without it the markup is as it was (the layer's class is 'ch-sheet-layer', the full variant's too); with it the layer is 'ch-sheet-layer ch-sheet-card' ('… ch-sheet-card is-full' for the editor's full variant) and nothing else changes; the theme's @media (min-width: 600px) block centres a small sheet's layer and sizes its card (480 px, sheet corners, no grab handle, a 180 ms ch-card-in entry) and never the full variant; the editor's full card (640 px by 85vh, or the room left below Telegram's buttons) only under (min-width: 600px) and (min-height: 521px), so a sideways phone keeps the full-height drawer (final review M9); both pass #2's lint; only the home's sheets pass card (Settings, Calendars, Select calendars, Pair, admin and the site's menu do not)", () => {
    installWindow();
    const markup = (props: Record<string, unknown>) => renderToString(createElement(SheetProbe, { label: 'Sheet', closeLabel: 'Close', onClose: noop, ...props }));
    const plain = markup({});
    assert(plain.includes('class="ch-sheet-layer"') && !plain.includes('ch-sheet-card'), `default: ${plain}`);
    const card = markup({ card: true });
    assert(card.includes('class="ch-sheet-layer ch-sheet-card"') && card.replace(' ch-sheet-card', '') === plain, `card: ${card}`);
    assert(markup({ card: false }) === plain, 'card={false} is the default');
    const plainFull = markup({ variant: 'full' });
    assert(plainFull.includes('class="ch-sheet-layer"') && !plainFull.includes('ch-sheet-card') && !plainFull.includes('is-full'), `the full variant by default: ${plainFull}`);
    const cardFull = markup({ variant: 'full', card: true });
    assert(cardFull.includes('class="ch-sheet-layer ch-sheet-card is-full"') && cardFull.replace(' ch-sheet-card is-full', '') === plainFull, `the full variant's card: ${cardFull}`);
    const blockOf = (query: string) => new RegExp(`@media ${query.replace(/[()]/g, '\\$&')} \\{([\\s\\S]*?)\\n\\}\\n`).exec(APP_THEME_CSS)?.[1] ?? '';
    const block = blockOf('(min-width: 600px)');
    assert(block.includes('.ch-sheet-card'), 'the theme has the @media (min-width: 600px) card block');
    const tall = blockOf('(min-width: 600px) and (min-height: 521px)');
    assert(tall.includes('.ch-sheet-card.is-full'), 'the theme has the @media (min-width: 600px) and (min-height: 521px) full card block');
    const ruleIn = (css: string, selector: string) => {
      const m = new RegExp(`\\n  ${selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
      assert(m, `no rule ${selector} in the card block`);
      return m[1];
    };
    const inBlock = (selector: string) => ruleIn(block, selector);
    const layer = inBlock('.ch-sheet-card:not(.is-full)');
    assert(/justify-content:\s*center/.test(layer) && /align-items:\s*center/.test(layer) && /padding:\s*16px/.test(layer), `layer: ${layer}`);
    const panel = inBlock('.ch-sheet-card:not(.is-full) > .ch-sheet');
    assert(/inline-size:\s*480px/.test(panel) && /max-inline-size:\s*100%/.test(panel) && /max-block-size:\s*min\(85vh, 100%\)/.test(panel) && /border-radius:\s*var\(--ch-r-sheet\)/.test(panel) && /padding-block-end:\s*16px/.test(panel) && /animation:\s*ch-card-in 180ms/.test(panel), `panel: ${panel}`);
    assert(!/ch-sheet-full|\.is-full[^)]/.test(block), `the width-only block never styles the full variant: ${block}`);
    const fullLayer = ruleIn(tall, '.ch-sheet-card.is-full');
    assert(/justify-content:\s*center/.test(fullLayer) && /align-items:\s*center/.test(fullLayer) && /padding:\s*16px/.test(fullLayer), `the full card's layer: ${fullLayer}`);
    const full = ruleIn(tall, '.ch-sheet-card.is-full > .ch-sheet-full');
    assert(/flex:\s*none/.test(full) && /inline-size:\s*640px/.test(full) && /max-inline-size:\s*100%/.test(full) && /block-size:\s*min\(85vh, 100%\)/.test(full) && /padding:\s*0/.test(full) && /border-radius:\s*var\(--ch-r-sheet\)/.test(full) && /overflow:\s*hidden/.test(full) && /animation:\s*ch-card-in 180ms/.test(full), `full: ${full}`);
    assert(SHORT_QUERY === '(max-height: 520px) and (orientation: landscape)', `the short window the full card leaves alone starts below 521 px: ${SHORT_QUERY}`);
    assert(/display:\s*none/.test(inBlock('.ch-sheet-card .ch-sheet-grab')), 'no grab handle on a card');
    const keyframes = /@keyframes ch-card-in \{[\s\S]*?\n\}/.exec(APP_THEME_CSS)?.[0] ?? '';
    assert(/scale\(/.test(keyframes) && /opacity:\s*0/.test(keyframes), 'the entry keyframe fades and scales in');
    assert(lintCss(APP_THEME_CSS).length === 0, `lint: ${JSON.stringify(lintCss(APP_THEME_CSS))}`);
    // Who passes card: the home's sheets, and nobody else
    const dashboard = path.join(ROOT, 'app/[locale]/(app)/dashboard');
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const tags: { file: string; tag: string; at: string }[] = [];
    for (const f of [...files(path.join(ROOT, 'app')), ...files(path.join(ROOT, 'components')), ...files(path.join(ROOT, 'src'))]) {
      if (f.endsWith('BottomSheet.tsx')) continue;
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/<(BottomSheet|DatePickerSheet|TimePickerSheet)\b/g)) {
        const rest = text.slice(m.index);
        const end = m[1] === 'BottomSheet' ? rest.indexOf('\n') : rest.indexOf('/>');
        tags.push({ file: f, tag: rest.slice(0, end), at: m[1] });
      }
    }
    const home = tags.filter((t) => t.file.startsWith(dashboard) && !/(?:Date|Time)PickerSheet\.tsx$/.test(t.file));
    const others = tags.filter((t) => !t.file.startsWith(dashboard) || /(?:Date|Time)PickerSheet\.tsx$/.test(t.file));
    const homeFiles = ['EditorSheet', 'ItemSheet', 'MenuSheet', 'RepeatSheet', 'ScopeSheet', 'SendSheet', 'ZmanimSheet', 'MonthView', 'form-kit', 'DatePickerSheet', 'TimePickerSheet'];
    assert(homeFiles.every((n) => tags.some((t) => path.basename(t.file).startsWith(n))), 'every home sheet user was found');
    for (const t of home) assert(/\bcard\b/.test(t.tag), `${path.basename(t.file)} does not pass card: ${t.tag.slice(0, 80)}`);
    for (const t of others.filter((x) => !/(?:Date|Time)PickerSheet\.tsx$/.test(x.file))) assert(!/\bcard\b/.test(t.tag), `${path.relative(ROOT, t.file)} passes card`);
    assert(home.length >= 10, `${home.length} home sheets`);
    assert(/@media \(min-width: 600px\) \{\s*\.ch-agenda \{\s*max-inline-size: 720px;\s*margin-inline: auto;\s*\}\s*\}/.test(AGENDA_CSS), 'the Agenda is a centred 720 px column from 600 px');
    assert(lintCss(AGENDA_CSS).length === 0, `the Agenda's lint: ${JSON.stringify(lintCss(AGENDA_CSS))}`);
  });

  await check('K9d BottomSheet clear (the zmanim screen): one dialog over the scrim with no grab handle and no Close of its own; its layer clears no top inset (the content does), the panel fills it, paints nothing and lets a tap on what its content leaves bare reach the scrim, which closes; on a wide window a card up to 480 by 860 px, whatever its height; a double tap\'s second press is stopped as it goes down, for this variant alone; Tab passes over a control that is not drawn', () => {
    installWindow();
    const html = renderToString(createElement(SheetProbe, { label: 'Zmanim', closeLabel: 'Close', onClose: noop, variant: 'clear', card: true }));
    assert(html.includes('class="ch-sheet-layer ch-sheet-card"') && html.includes('class="ch-sheet ch-sheet-clear"') && html.includes('role="dialog"') && !/ch-sheet-grab|ch-sheet-close|<button/.test(html), `the markup: ${html}`);
    const rule = (selector: string) => cssBlocks(APP_THEME_CSS).filter(([p]) => p.trim() === selector).map(([, body]) => body).join(';');
    assert(/padding-block-start:\s*0/.test(rule('.ch-sheet-layer:has(> .ch-sheet-clear)')), 'the layer keeps the top inset');
    const panel = rule('.ch-sheet-clear');
    for (const want of [/flex:\s*1/, /max-block-size:\s*none/, /padding:\s*0/, /background:\s*transparent/, /box-shadow:\s*none/, /pointer-events:\s*none/]) assert(want.test(panel), `${want} in ${panel}`);
    assert(/pointer-events:\s*auto/.test(rule('.ch-sheet-clear > *')), 'its content takes taps');
    const wide = /@media \(min-width: 600px\) \{([\s\S]*?)\n\}\n/.exec(APP_THEME_CSS)?.[1] ?? '';
    const cardRule = /\.ch-sheet-card:not\(\.is-full\) > \.ch-sheet-clear \{([^}]*)\}/.exec(wide)?.[1] ?? '';
    assert(/block-size:\s*min\(860px, 100%\)/.test(cardRule) && /flex:\s*none/.test(cardRule) && /inline-size:\s*480px/.test(wide), `the card: ${cardRule}`);
    for (const [variant, stops] of [['clear', true], ['sheet', false]] as const) {
      const pressed: string[] = [];
      const m = mount(createElement(SheetProbe, { label: 'Sheet', closeLabel: 'Close', onClose: noop, variant }, createElement('i', { className: 'inner', onPointerDown: () => pressed.push('down'), onClick: () => pressed.push('click') })));
      try {
        const inner = elements(m.container).find((e) => e.className === 'inner');
        assert(inner, 'the content');
        const t = performance.now();
        m.fire(inner, 'pointerdown', { timeStamp: t });
        if (stops) {
          m.fire(inner, 'click', { timeStamp: t + 5000, detail: 1 });
          assert(pressed.length === 0, `the second tap reached the content: ${pressed.join()}`);
          m.fire(inner, 'click', { timeStamp: t + 5000, detail: 0 });
          assert(pressed.join() === 'click', `a keyboard's click: ${pressed.join()}`);
          pressed.length = 0;
          m.fire(inner, 'pointerdown', { timeStamp: t + 6000 });
          m.fire(inner, 'click', { timeStamp: t + 6050, detail: 1 });
          assert(pressed.join() === 'down,click', `a later tap: ${pressed.join()}`);
        } else assert(pressed.join() === 'down', 'another variant\'s press is as it was');
      } finally {
        m.unmount();
      }
    }
    // Tab goes round what is drawn: the last control here is hidden, so from the one before it Tab starts again
    const m = mount(createElement(SheetProbe, { label: 'Sheet', closeLabel: 'Close', onClose: noop, variant: 'clear' }, createElement('div', null, createElement('button', { className: 'a' }), createElement('button', { className: 'b' }), createElement('button', { className: 'gone' }))));
    try {
      const of = (cls: string) => elements(m.container).find((e) => e.className === cls) as FakeElement;
      for (const cls of ['a', 'b', 'gone']) (of(cls) as unknown as { checkVisibility: () => boolean }).checkVisibility = () => cls !== 'gone';
      of('b').focus();
      m.key(of('b'), 'Tab');
      assert(fakeDocument.activeElement === of('a'), 'Tab left the dialog past a hidden control');
      m.key(of('a'), 'Tab', { shiftKey: true });
      assert(fakeDocument.activeElement === of('b'), 'Shift+Tab went to a hidden control');
    } finally {
      m.unmount();
    }
  });

  await check('K9 BottomSheet closeDisabled: the close button is disabled, and Escape and the scrim do not call onClose; without it all three do', () => {
    installWindow();
    const run = (closeDisabled: boolean) => {
      let closed = 0;
      const m = mount(createElement(SheetProbe, { label: 'Sheet', closeLabel: 'Close', onClose: () => void closed++, closeDisabled }, createElement('i')));
      const panel = byRole(m.container, 'dialog')[0];
      const close = elements(m.container).find((e) => e.className === 'ch-btn ch-sheet-close');
      const scrim = elements(m.container).find((e) => e.className === 'ch-sheet-backdrop');
      assert(panel && close && scrim, 'the sheet');
      return { m, panel, close, scrim, closed: () => closed };
    };
    const locked = run(true);
    try {
      assert(locked.close.hasAttribute('disabled'), 'the close button is disabled');
      locked.m.key(locked.panel, 'Escape');
      locked.m.click(locked.scrim);
      locked.m.click(locked.close);
      assert(locked.closed() === 0, `Escape, the scrim and the button: ${locked.closed()} close(s)`);
    } finally {
      locked.m.unmount();
    }
    const free = run(false);
    try {
      assert(!free.close.hasAttribute('disabled'), 'the close button is enabled');
      free.m.key(free.panel, 'Escape');
      assert(free.closed() === 1, `Escape closes: ${free.closed()}`);
      free.m.click(free.scrim);
      assert(free.closed() === 2, `the scrim closes: ${free.closed()}`);
    } finally {
      free.m.unmount();
    }
  });

  await check("K10 the new CSS: the off switch track has an outline and the on track a fill, each in a token #2b holds to 3:1 against the card; the thumb is on tokens; the grouped ground paints the surface; the sticky bar keeps .ch-save-bar's flex: none; the plain icon button follows .ch-icon-btn; a chip is 44 px tall with its transition behind no-preference, and no rule takes the Agenda's .ch-day names", () => {
    const off = /box-shadow:\s*inset 0 0 0 1\.5px var\((--[\w-]+)\)/.exec(rule(FORM_CSS, '.ch-switch'))?.[1];
    assert(off, 'the off track has an inset outline');
    const on = /background:\s*var\((--[\w-]+)\)/.exec(rule(FORM_CSS, '.ch-switch.is-on'))?.[1];
    assert(on && /box-shadow:\s*none/.test(rule(FORM_CSS, '.ch-switch.is-on')), 'the on track fills with a token and has no outline');
    const thumb = rule(FORM_CSS, '.ch-switch::after');
    assert(/background:\s*var\(--ch-switch-thumb\)/.test(thumb) && /box-shadow:\s*var\(--ch-switch-thumb-shadow\)/.test(thumb), 'the thumb is on its tokens');
    // #2b measures these pairs in every look; the CSS must draw with exactly these tokens
    const marked = (fg: string) => MARK_PAIRS.some(([a, b]) => a === fg && b === '--ch-section');
    assert(marked(off), `${off} on --ch-section is not one of #2b's mark pairs`);
    assert(marked(on), `${on} on --ch-section is not one of #2b's mark pairs`);
    assert(/\.ch-screen\.ch-grouped \{[^}]*background:\s*var\(--ch-surface\)/.test(APP_SCREEN_CSS), 'a grouped screen paints the surface');
    assert(/\.ch-app\.ch-grouped\[data-theme='dark'\] \{[^}]*background:\s*var\(--ch-bg\)/.test(APP_SCREEN_CSS), "a grouped screen in the dark paints the page's own ground");
    assert(/\.ch-save-bar-sticky \{[^}]*position:\s*sticky[^}]*inset-block-end:\s*0/.test(FORM_CSS) && /\.ch-save-bar \{[^}]*flex:\s*none/.test(FORM_CSS), 'a sticky bar that still never shrinks');
    assert(APP_SCREEN_CSS.indexOf('.ch-icon-btn-plain {') > APP_SCREEN_CSS.indexOf('.ch-icon-btn {') && /\.ch-icon-btn-plain \{[^}]*background:\s*transparent/.test(APP_SCREEN_CSS), 'the plain icon button comes after .ch-icon-btn and is transparent');
    assert(/\.ch-daychip \{[^}]*min-block-size:\s*44px/.test(FORM_CSS), 'a day chip is at least 44 px tall');
    const guarded = /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/.exec(FORM_CSS)?.[0] ?? '';
    assert(/\.ch-daychip \{[^}]*transition/.test(guarded) && !/\.ch-daychip \{[^}]*transition/.test(FORM_CSS.replace(guarded, '')), 'its transition sits behind no-preference');
    assert(!/\.ch-day\b(?!chip)|\.ch-days\b/.test(FORM_CSS), "no .ch-day or .ch-days (the Agenda's day sections have those names)");
  });

  await check("K10b the kit's classes are the kit's alone: the class selectors FORM_CSS defines (the subject of each selector, not a class it only sits under) are not defined by the home's own style sheets (the Agenda, the tabs, the month, the pickers, the editor, the sheets ...), which share a page with it and, at the same specificity, the later sheet wins (the 44 px colour swatch became the Agenda's 10 px dot's square); state modifiers (is-*, has-*) always sit on a base class and are left out; the guard sees the old clash", () => {
    /** The classes a selector's subject carries (its last compound, minus what is inside :not(...) or another pseudo's brackets). */
    const subjectClasses = (css: string) => {
      const heads = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\})\s*([^{}@][^{}]*)\{/g)].map((m) => m[1]);
      const out = new Set<string>();
      for (const head of heads) {
        for (const selector of head.split(',')) {
          const plain = selector.replace(/\[[^\]]*\]/g, '').replace(/:[\w-]+\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '').trim();
          const subject = plain.split(/[\s>+~]+/).filter(Boolean).at(-1) ?? '';
          for (const m of subject.matchAll(/\.([A-Za-z][\w-]*)/g)) out.add(m[1]);
        }
      }
      return out;
    };
    const STATE = /^(?:is|has)-/;
    const shared = (a: string, b: string) => [...subjectClasses(a)].filter((c) => !STATE.test(c) && subjectClasses(b).has(c)).sort();
    const home: Record<string, string> = { AGENDA_CSS, TABS_CSS, DRAG_BAR_CSS, DRAG_CSS, ZMANIM_SHEET_CSS, ZMAN_SCREEN_CSS, HOME_SHELL_CSS, HOME_TOP_CSS, PICKER_CSS, EDITOR_FORM_CSS, MONTH_SQUARES_CSS, MONTH_PANE_CSS, DAY_PANEL_CSS, SPLIT_HANDLE_CSS, MONTH_VIEW_CSS, REPEAT_CSS };
    assert(subjectClasses(FORM_CSS).size > 50 && subjectClasses(AGENDA_CSS).size > 20, `the guard reads the sheets: ${subjectClasses(FORM_CSS).size} and ${subjectClasses(AGENDA_CSS).size} classes`);
    assert(show(shared(FORM_CSS + '\n.ch-swatch {\n  inline-size: 44px;\n}\n', AGENDA_CSS)) === show(['ch-swatch']), "the old clash (FORM_CSS's .ch-swatch against the Agenda's) is seen");
    assert(show(shared('.a:not(.b) .c {}', '.b {} .a {}')) === show([]) && show(shared('.x .a.is-on {}', '.a {}')) === show(['a']), 'the guard reads the subject, not the context');
    const clashes = Object.entries(home).flatMap(([name, css]) => shared(FORM_CSS, css).map((c) => `${name}: .${c}`));
    assert(clashes.length === 0, `FORM_CSS and a sheet of the home define the same class: ${show(clashes)}`);
  });

  await check("K12 a boundary where the grounds are the same: a sheet's card and a muted tag draw a 1px inset ring in the token the switch's off track uses (--ch-done, which #2b holds to 3:1 against --ch-section in every look), so they stay visible under a Telegram theme whose section and secondary colours are one; the ring is on the sheet's card only (the page's cards, the full-screen editor's cards and the other tags are as they were); #2's lint covers the new CSS", () => {
    const ring = /box-shadow:\s*inset 0 0 0 1px var\((--[\w-]+)\)/;
    const off = /box-shadow:\s*inset 0 0 0 1\.5px var\((--[\w-]+)\)/.exec(rule(FORM_CSS, '.ch-switch'))?.[1];
    const sheetCard = rule(FORM_CSS, '.ch-sheet:not(.ch-sheet-full) .ch-form-card');
    const sheetRing = ring.exec(sheetCard)?.[1];
    const tagRing = ring.exec(rule(APP_SCREEN_CSS, '.ch-tag-muted'))?.[1];
    assert(off && sheetRing === off && tagRing === off, `the rings: sheet ${sheetRing}, tag ${tagRing}, switch ${off}`);
    assert(MARK_PAIRS.some(([a, b]) => a === off && b === '--ch-section'), `${off} on --ch-section is not one of #2b's mark pairs`);
    assert(/background:\s*var\(--ch-surface\)/.test(sheetCard), "the sheet's card keeps its ground");
    assert(!/box-shadow/.test(rule(FORM_CSS, '.ch-form-card')) && !/box-shadow/.test(rule(APP_SCREEN_CSS, '.ch-tag')) && !/box-shadow/.test(rule(APP_SCREEN_CSS, '.ch-tag-danger')), 'a page card, a plain tag and a danger tag carry no ring');
    const ringed = [...FORM_CSS.matchAll(/(?:^|\n)([^\n{}]*\.ch-form-card[^\n{}]*) \{([^}]*)\}/g)].filter((m) => /box-shadow/.test(m[2])).map((m) => m[1]);
    assert(show(ringed) === show(['.ch-sheet:not(.ch-sheet-full) .ch-form-card']), `the rules that ring a card: ${show(ringed)} (the full-screen editor's cards are not among them)`);
  });

  await check("K10c TextField, RadioCard and ListRow can be switched off while their screen works (disabled, dimmed by the kit's own :disabled rules), and without it they are exactly what they were: an enabled field and option, a row with no disabled attribute", () => {
    const html = (el: ReactElement) => markupOf(renderToString(el));
    const Field = TextField as unknown as (props: Row) => ReactElement;
    const Radios = RadioCard as unknown as (props: Row) => ReactElement;
    const Row2 = ListRow as unknown as (props: Row) => ReactElement;
    const field = { label: 'Name', value: 'Home', onChange: noop };
    assert(!/\bdisabled/.test(html(createElement(Field, field))) && /<input [^>]*\bdisabled=""/.test(html(createElement(Field, { ...field, disabled: true }))), `the field: ${html(createElement(Field, { ...field, disabled: true }))}`);
    assert(!/\bdisabled/.test(html(createElement(Field, { ...field, multiline: true }))) && /<textarea [^>]*\bdisabled=""/.test(html(createElement(Field, { ...field, multiline: true, disabled: true }))), 'the notes');
    const radios = { label: 'Who', value: 'a', options: [{ value: 'a', text: 'A' }, { value: 'b', text: 'B' }], onChange: noop };
    assert(!/\bdisabled/.test(html(createElement(Radios, radios))) && (html(createElement(Radios, { ...radios, disabled: true })).match(/<button [^>]*\bdisabled=""/g) ?? []).length === 2, 'the options');
    const row = { title: 'Home', onClick: noop };
    assert(!/\bdisabled/.test(html(createElement(Row2, row))) && /<button [^>]*\bdisabled=""/.test(html(createElement(Row2, { ...row, disabled: true }))), 'the list row');
    assert(/button\.ch-form-row:disabled\s*\{[^}]*opacity/.test(FORM_CSS) && /\.ch-form-field:disabled\s*\{[^}]*opacity/.test(FORM_CSS), 'the kit dims a disabled row button and a disabled field');
    // A tap on a disabled one does nothing
    installWindow();
    let taps = 0;
    const m = mount(createElement('div', null, createElement(Row2, { ...row, disabled: true, onClick: () => void taps++ }), createElement(Radios, { ...radios, disabled: true, onChange: () => void taps++ })));
    try {
      for (const b of elements(m.container).filter((e) => e.localName === 'button')) m.click(b);
      assert(taps === 0, `${taps} tap(s) reached a disabled control`);
    } finally {
      m.unmount();
    }
  });

  await check("K11 the fake DOM's selectors: it matches what the app passes (BottomSheet's TABBABLE finds only the enabled controls, a [attr] list, [attr=\"v\"], [attr^=\"v\"]) and throws \"fake-dom: unsupported selector\" on the rest, so a check that reaches one can't pass on nothing; BottomSheet's Tab trap, which runs on TABBABLE, wraps over the enabled button only", () => {
    installWindow();
    const m = mount(
      createElement(
        'div',
        null,
        createElement('button', { id: 'off', disabled: true }, 'Off'),
        createElement('button', { id: 'on' }, 'On'),
        createElement('a', { id: 'link', href: '/x' }, 'Link'),
        createElement('a', { id: 'bare' }, 'No href'),
        createElement('input', { id: 'hidden', type: 'hidden' }),
        createElement('input', { id: 'text', type: 'text', onChange: noop }),
        createElement('div', { id: 'negative', tabIndex: -1 }),
        createElement('div', { id: 'zero', tabIndex: 0 }),
        createElement('i', { id: 'day', 'data-day': '2026-10-15' }),
        createElement('i', { id: 'options', 'data-rwp-options': '' }),
        createElement('i', { id: 'highlight', 'data-rwp-highlight-wrapper': '' }),
      ),
    );
    try {
      const ids = (selector: string) => m.container.querySelectorAll(selector).map((e) => e.getAttribute('id'));
      assert(show(ids(TABBABLE)) === show(['on', 'link', 'text', 'zero']), `TABBABLE: ${show(ids(TABBABLE))}`);
      assert(show(ids('[data-rwp-options], [data-rwp-highlight-wrapper]')) === show(['options', 'highlight']), 'a list of attribute presences, in document order');
      assert(show(ids('[data-day="2026-10-15"]')) === show(['day']) && show(ids('[data-day="2026-10-16"]')) === show([]), 'an attribute value');
      assert(show(ids('[href^="/"]')) === show(['link']) && show(ids('a')) === show(['link', 'bare']) && show(ids('button:not([disabled])')) === show(['on']), 'a prefix, a tag, a tag and a :not');
      assert(m.container.querySelector('[data-rwp]') === null && m.container.querySelector('canvas') === null, 'nothing found is null');
      for (const selector of ['div > p', 'a b', '', '*', 'a:first-child', 'a, ', '[data-x*="v"]', ':not(a b)']) {
        let message = '';
        try {
          m.container.querySelectorAll(selector);
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        assert(message === `fake-dom: unsupported selector ${selector}`, `${show(selector)}: ${show(message)}`);
      }
    } finally {
      m.unmount();
    }
    // The sheet's Tab trap: Shift+Tab on its first control wraps to its last. The disabled button is no control, so the enabled one is both.
    const sheet = mount(createElement(SheetProbe, { label: 'Sheet', closeLabel: 'Close', onClose: noop, variant: 'full' }, createElement('button', { id: 'off', disabled: true }, 'Off'), createElement('button', { id: 'on' }, 'On')));
    try {
      const panel = byRole(sheet.container, 'dialog')[0];
      const enabled = elements(sheet.container).find((e) => e.getAttribute('id') === 'on');
      assert(panel && enabled, 'the sheet');
      enabled.focus();
      const event = sheet.key(panel, 'Tab', { shiftKey: true });
      assert(event.defaultPrevented === true && fakeDocument.activeElement === enabled, `Shift+Tab wraps over the enabled button only: prevented ${event.defaultPrevented}`);
    } finally {
      sheet.unmount();
    }
  });

  await check("K12 the loader is on the page's ground: PageGate's own (while the data is on its way) and the dynamic() fallback of Settings, of Subscription, of Pair, of Calendars and of Select calendars draw the grouped screen, and in a light Telegram 7.7 ask the soft surface for the background, so the background does not change colour when the page arrives; the dashboard's loader stays plain (the page's own ground)", () => {
    installWindow();
    const { AppRouterContext } = createRequire(__filename)('next/dist/shared/lib/app-router-context.shared-runtime');
    const router = { push: noop, replace: noop, prefetch: noop, back: noop, forward: noop, refresh: noop };
    const links = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };
    const inRouter = (el: ReactElement) => createElement(AppRouterContext.Provider, { value: router }, inIntl('en', el));
    const GateProbe = PageGate as unknown as (props: Row) => ReactElement;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (() => new Promise<Response>(() => undefined)) as typeof fetch;
    try {
      for (const [page, grouped] of [['settings', true], ['subscription', true], ['pair', true], ['calendars', true], ['select-calendars', true], ['dashboard', false]] as const) {
        // The gate's own loader, mounted in a light Telegram 7.7
        const calls: string[] = [];
        fakeWindow.Telegram = { WebApp: fakeTelegram(calls, '7.7') };
        const m = mount(inRouter(createElement(GateProbe, { page, userId: 1, locale: 'en', links })));
        try {
          const root = elements(m.container).find((e) => e.className.startsWith('ch-app ch-screen'));
          assert(root && root.className === (grouped ? 'ch-app ch-screen ch-grouped' : 'ch-app ch-screen') && elements(m.container).some((e) => e.className === 'ch-loader'), `${page}: the gate's loader: ${root?.className}`);
          assert(colourProblem(calls, grouped ? 'grouped' : 'plain', 'light') === null, `${page}: ${colourProblem(calls, grouped ? 'grouped' : 'plain', 'light')}`);
        } finally {
          m.unmount();
          fakeWindow.Telegram = undefined;
        }
        // The page's chunk loading (next/dynamic's fallback)
        const props = page === 'select-calendars' ? { userId: 1, currentSelections: { selectedCalendars: [], calendarLabels: [], calendarRules: [], spouseInfo: null, globalRules: [] } } : page !== 'dashboard' ? { userId: 1 } : { user: { id: 5550001, name: 'Dana', location: 'Tel Aviv', isAdmin: false }, locale: 'en', sources: ['famcal'], googleConnected: false, googleState: 'none', trial: { isTrialing: false, daysRemaining: 0, trialEndsAt: null }, isEarlyAdopter: false, hints: { reminders: true, voiceEvents: false }, lookahead7: false };
        const fallback = renderToString(inRouter(renderPage(page, props as never)));
        assert(fallback.startsWith(`<div class="${grouped ? 'ch-app ch-screen ch-grouped' : 'ch-app ch-screen'}" `) && fallback.includes('class="ch-loader"'), `${page}: the chunk's fallback: ${fallback.slice(0, 90)}`);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
    // The gate's cards (nobody proved who they are) are a different screen and stay plain
    const card = renderToString(inIntl('en', createElement(NoCredentialCard, { inTelegram: false, links })));
    assert(card.startsWith('<div class="ch-app ch-screen" '), 'the gate card is plain');
  });

  // ---- W1b: Tag, Meter, the Panel card, the outlined button and the near-limit colour (K13-K16; K1-K12 are W1a's) ----

  const TagProbe = Tag as unknown as (props: Record<string, never>) => ReactElement;
  const meterHtml = (props: ComponentProps<typeof Meter>) => markupOf(renderToString(createElement(Meter, props)));

  await check('K13 Tag is a span.ch-tag with its text', () => {
    assert(renderToString(createElement(TagProbe, {}, 'Current')) === '<span class="ch-tag">Current</span>', `the tag: ${renderToString(createElement(TagProbe, {}, 'Current'))}`);
    assert(renderToString(createElement(TagProbe, {}, 'גישה מוקדמת')) === '<span class="ch-tag">גישה מוקדמת</span>', 'the text is whatever it is given');
  });

  await check('K14 Meter: the count in a bare <bdi> (it takes the direction of its own sentence, no dir="ltr"); a track with role="meter" (min 0, max the limit, now the used count capped at the limit, text as shown) and a fill whose inline-size is used over limit, capped at 100%; near (the is-near class) from 80% (NEAR_LIMIT) and over the limit; an unlimited one (limit null) is the label and the text alone, with no track and no role', () => {
    assert(NEAR_LIMIT === 0.8, `NEAR_LIMIT ${NEAR_LIMIT}`);
    const seven = meterHtml({ label: 'Text summaries', used: 7, limit: 10, valueText: '7 of 10' });
    assert(
      seven ===
        '<div class="ch-meter"><div class="ch-meter-head"><span class="ch-meter-label">Text summaries</span><span class="ch-meter-value"><bdi>7 of 10</bdi></span></div>' +
          '<div class="ch-meter-track" role="meter" aria-label="Text summaries" aria-valuemin="0" aria-valuemax="10" aria-valuenow="7" aria-valuetext="7 of 10"><div class="ch-meter-fill" style="inline-size:70%"></div></div></div>',
      `7 of 10: ${seven}`,
    );
    // The edges: [used, limit, valuenow, fill, near]
    for (const [used, limit, now, fill, near] of [
      [8, 10, 8, '80%', true],
      [4, 5, 4, '80%', true],
      [79, 100, 79, '79%', false],
      [3, 3, 3, '100%', true],
      [12, 10, 10, '100%', true],
      [0, 3, 0, '0%', false],
      [2, 3, 2, '66.66666666666666%', false],
    ] as const) {
      const html = meterHtml({ label: 'Voice', used, limit, valueText: `${used} of ${limit}` });
      assert(html.includes(`aria-valuenow="${now}"`) && html.includes(`aria-valuemax="${limit}"`) && html.includes('aria-valuemin="0"') && html.includes(`aria-valuetext="${used} of ${limit}"`), `${used}/${limit}: the aria: ${html}`);
      assert(html.includes(`style="inline-size:${fill}"`), `${used}/${limit}: the fill ${fill}: ${html}`);
      assert(html.startsWith(near ? '<div class="ch-meter is-near">' : '<div class="ch-meter">'), `${used}/${limit}: near ${near}: ${html.slice(0, 40)}`);
    }
    const unlimited = meterHtml({ label: 'Calendars', used: 4, limit: null, valueText: 'Unlimited' });
    assert(unlimited === '<div class="ch-meter"><div class="ch-meter-head"><span class="ch-meter-label">Calendars</span><span class="ch-meter-value"><bdi>Unlimited</bdi></span></div></div>', `unlimited: ${unlimited}`);
    assert(!/role="meter"|ch-meter-track|ch-meter-fill|is-near/.test(unlimited), 'unlimited: no track, no role, never near');
    // The count is a translated sentence ("7 מתוך 10"): it takes its own direction, never a forced left to right (which reads "10 of 7" in Hebrew)
    const hebrew = meterHtml({ label: 'סיכומי טקסט', used: 7, limit: 10, valueText: '7 מתוך 10' });
    assert(hebrew.includes('<span class="ch-meter-value"><bdi>7 מתוך 10</bdi></span>') && !/dir="ltr"/.test(hebrew + seven + unlimited), `the count has no forced direction: ${hebrew}`);
    // A limit of 0 draws no NaN: an empty bar if nothing was used, a full one if anything was
    const zero = meterHtml({ label: 'x', used: 0, limit: 0, valueText: '0' });
    const over = meterHtml({ label: 'x', used: 1, limit: 0, valueText: '1' });
    assert(zero.includes('style="inline-size:0%"') && over.includes('style="inline-size:100%"') && !/NaN|Infinity/.test(zero + over), `a limit of 0: ${zero} ${over}`);
  });

  await check('K15 the Panel card, the outlined button, the tag and the meter on tokens #2b measures: .ch-panel-ring is the 1.5px --ch-button ring; .ch-btn-outline is transparent with that ring, accent text, 15px/600, at least 44 px and after .ch-btn in the cascade; the tag is --ch-accent on --ch-accent-soft; the fill is --ch-accent and, near the limit, --ch-warn with its count in --ch-warn-text; both themes declare the two warn tokens; the new pairs are in the lists, once', () => {
    const panel = rule(APP_SCREEN_CSS, '.ch-panel');
    assert(/background:\s*var\(--ch-section\)/.test(panel) && /border-radius:\s*var\(--ch-r-card\)/.test(panel) && /padding:\s*16px/.test(panel) && /flex-direction:\s*column/.test(panel) && /gap:\s*10px/.test(panel), `.ch-panel: ${panel}`);
    assert(/box-shadow:\s*inset 0 0 0 1\.5px var\(--ch-button\)/.test(rule(APP_SCREEN_CSS, '.ch-panel-ring')), '.ch-panel-ring is the 1.5px --ch-button ring');
    const outline = rule(APP_SCREEN_CSS, '.ch-btn-outline');
    assert(/background:\s*transparent/.test(outline) && /box-shadow:\s*inset 0 0 0 1\.5px var\(--ch-button\)/.test(outline) && /color:\s*var\(--ch-accent\)/.test(outline), `.ch-btn-outline: ${outline}`);
    const min = /min-(?:height|block-size):\s*(\d+)px/.exec(outline);
    assert(min && Number(min[1]) >= 44, `.ch-btn-outline is at least 44 px: ${min?.[1]}`);
    assert(/font-size:\s*15px/.test(outline) && /font-weight:\s*600/.test(outline), '.ch-btn-outline is 15px/600');
    // AppScreen renders the theme, then the screen sheet: the outline wins over .ch-btn (same specificity) by coming later
    const screen = renderToString(inIntl('en', createElement(ScreenProbe, null, createElement('i'))));
    assert(screen.indexOf('.ch-btn {') !== -1 && screen.indexOf('.ch-btn {') < screen.indexOf('.ch-btn-outline {'), '.ch-btn-outline comes after .ch-btn');
    const tag = rule(APP_SCREEN_CSS, '.ch-tag');
    assert(/background:\s*var\(--ch-accent-soft\)/.test(tag) && /color:\s*var\(--ch-accent\)/.test(tag) && /font-size:\s*12px/.test(tag) && /font-weight:\s*600/.test(tag) && /padding:\s*4px 10px/.test(tag) && /border-radius:\s*var\(--ch-r-pill\)/.test(tag) && /white-space:\s*nowrap/.test(tag), `.ch-tag: ${tag}`);
    const track = rule(APP_SCREEN_CSS, '.ch-meter-track');
    assert(/block-size:\s*6px/.test(track) && /border-radius:\s*3px/.test(track) && /background:\s*var\(--ch-separator\)/.test(track) && /overflow:\s*clip/.test(track), `.ch-meter-track: ${track}`);
    const fill = rule(APP_SCREEN_CSS, '.ch-meter-fill');
    assert(/block-size:\s*6px/.test(fill) && /border-radius:\s*3px/.test(fill) && /background:\s*var\(--ch-accent\)/.test(fill), `.ch-meter-fill: ${fill}`);
    assert(/background:\s*var\(--ch-warn\)/.test(rule(APP_SCREEN_CSS, '.ch-meter.is-near .ch-meter-fill')), 'a near meter fills with --ch-warn');
    assert(/color:\s*var\(--ch-warn-text\)/.test(rule(APP_SCREEN_CSS, '.ch-meter.is-near .ch-meter-value')), 'a near meter counts in --ch-warn-text');
    assert(/color:\s*var\(--ch-muted\)/.test(rule(APP_SCREEN_CSS, '.ch-meter-value')) && /font-size:\s*14px/.test(rule(APP_SCREEN_CSS, '.ch-meter-value')), 'the count is 14px muted');
    // The two warn tokens are declared in both themes, as colours (#2b measures them); the dark block holds its own, not the light ones through the cascade
    for (const theme of ['light', 'dark'] as const) {
      const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, true);
      for (const token of ['--ch-warn', '--ch-warn-text']) assert(r.props.has(token) && 'rgb' in r.value(token), `${theme} ${token}`);
    }
    const darkBlock = rule(APP_THEME_CSS, ".ch-app[data-theme='dark']");
    for (const token of ['--ch-warn', '--ch-warn-text']) assert(new RegExp(`\\n\\s*${token}:`).test(`\n${darkBlock}`), `the dark block declares ${token}`);
    assert(show(resolver(APP_THEME_CSS, ROOT_SELECTOR, 'light', true).colour('--ch-warn')) !== show(resolver(APP_THEME_CSS, ROOT_SELECTOR, 'dark', true).colour('--ch-warn')), 'the dark orange is its own shade');
    const count = (pairs: [string, string][], a: string, b: string) => pairs.filter(([x, y]) => x === a && y === b).length;
    for (const [a, b] of [['--ch-accent', '--ch-accent-soft'], ['--ch-warn-text', '--ch-section'], ['--ch-muted', '--ch-section']] as const) assert(count(TEXT_PAIRS, a, b) === 1, `TEXT_PAIRS holds ${a} on ${b} once: ${count(TEXT_PAIRS, a, b)}`);
    for (const [a, b] of [['--ch-warn', '--ch-section'], ['--ch-accent', '--ch-section'], ['--ch-button', '--ch-section']] as const) assert(count(MARK_PAIRS, a, b) === 1, `MARK_PAIRS holds ${a} on ${b} once: ${count(MARK_PAIRS, a, b)}`);
  });

  await check('K16 lintCss finds what #2 looks for, in any style sheet: a size under 11 px, a size not in px, a font shorthand that hides one (but not font: inherit), a .ch-btn / .ch-icon-btn / .ch-sheet-close / .ch-btn-outline under 44 px or with no minimum, a physical property, :hover, and a colour literal outside a token block; comments and token blocks are clean; an exemption is that text once, and an exemption that is not in the CSS is a problem', () => {
    const clean = `/* a #fff in a comment */\n.ch-app {\n  --ch-x: #fff;\n  --ch-y: rgba(0, 0, 0, 0.5);\n}\n.a {\n  font-size: 14px;\n  font: inherit;\n  margin-inline-start: 4px;\n  color: var(--ch-text);\n}\n.ch-btn {\n  min-height: 44px;\n}\n.ch-btn-outline {\n  min-block-size: 48px;\n}\n`;
    assert(show(lintCss(clean)) === show([]), `clean: ${show(lintCss(clean))}`);
    const bad: [string, string, RegExp][] = [
      ['a size under 11 px', '.a {\n  font-size: 10px;\n}', /11/],
      ['a size in rem', '.a {\n  font-size: 1rem;\n}', /px/],
      ['a size in %', '.a {\n  font-size: 90%;\n}', /px/],
      ['a font shorthand', '.a {\n  font: 12px/1.2 sans-serif;\n}', /shorthand/],
      ['.ch-btn under 44', '.ch-btn {\n  min-height: 40px;\n}', /ch-btn.*44/],
      ['.ch-btn with no minimum', '.ch-btn {\n  display: flex;\n}', /ch-btn/],
      ['.ch-icon-btn under 44', '.ch-icon-btn {\n  min-height: 43px;\n}', /ch-icon-btn.*44/],
      ['.ch-sheet-close under 44', '.ch-sheet-close {\n  min-height: 30px;\n}', /ch-sheet-close.*44/],
      ['.ch-btn-outline under 44', '.ch-btn-outline {\n  min-block-size: 40px;\n}', /ch-btn-outline.*44/],
      ['margin-left', '.a {\n  margin-left: 4px;\n}', /physical/],
      ['padding-right', '.a {\n  padding-right: 4px;\n}', /physical/],
      ['border-left', '.a {\n  border-left: 1px solid;\n}', /physical/],
      ['left:', '.a {\n  left: 0;\n}', /physical/],
      ['text-align: right', '.a {\n  text-align: right;\n}', /physical/],
      ['float', '.a {\n  float: left;\n}', /physical/],
      ['a hover', '.a:hover {\n  color: red;\n}', /hover/],
      ['a hex outside a token block', '.a {\n  color: #fff;\n}', /literal/],
      ['an 8-digit hex', '.a {\n  color: #ffffff80;\n}', /literal/],
      ['rgb()', '.a {\n  color: rgb(0, 0, 0);\n}', /literal/],
      ['rgba()', '.a {\n  background: rgba(0, 0, 0, 0.5);\n}', /literal/],
      ['hsl()', '.a {\n  color: hsl(0, 0%, 0%);\n}', /literal/],
    ];
    for (const [name, css, want] of bad) {
      const found = lintCss(css);
      assert(found.length >= 1 && found.some((p) => want.test(p)), `${name}: ${show(found)}`);
    }
    // An exemption is a piece of the CSS, once; the same text elsewhere, and the same declaration under another selector, are still literals
    const paint = 'html:has(.x) {\n  background-color: #1D1736;';
    const css = `${paint}\n}\n.b {\n  background-color: #1D1736;\n}`;
    assert(lintCss(`${paint}\n}`, { exempt: [paint] }).length === 0, 'the exempt text is clean');
    const twice = lintCss(css, { exempt: [paint] });
    assert(twice.length === 1 && /literal/.test(twice[0]), `the same colour elsewhere is not exempt: ${show(twice)}`);
    const declaration = 'background-color: #1D1736;';
    const repeated = lintCss(`.a {\n  ${declaration}\n}\n.b {\n  ${declaration}\n}`, { exempt: [declaration] });
    assert(repeated.length === 1 && /literal/.test(repeated[0]), `the exempt text twice: only the first is skipped: ${show(repeated)}`);
    const stale = lintCss('.a {\n  color: var(--ch-text);\n}', { exempt: ['gone'] });
    assert(stale.length === 1 && /exempt/.test(stale[0]), `an exemption not in the CSS: ${show(stale)}`);
  });

  // ---- W3: CopyField (K17; K1-K16 are W1's) ----

  await check("K17 CopyField: a field (label, value, a read-only input that reads left to right, a 44 px icon button named Copy link, a hidden status) whose tap writes the value to the clipboard, then says Copied (the button's name, the check mark and the status) for 2 seconds and goes back; with no clipboard, or one that rejects, it never says Copied, logs why ([copy] clipboard unavailable:), selects the input's whole text so a long press copies it, and throws nothing; a disabled field has a disabled button that copies nothing", async () => {
    installWindow();
    const props = { label: 'Invite link', value: 'https://zehayom.app/en/invite/abc123', copyLabel: 'Copy link', copiedLabel: 'Copied' };
    // Its parts, on the server
    const server = markupOf(renderToString(createElement(CopyField, props)));
    assert(server.startsWith('<div class="ch-copy-field"><input ') && server.includes('class="ch-copy-field-input"') && /readonly=""/i.test(server) && server.includes('dir="ltr"'), `the server markup: ${server.slice(0, 240)}`);
    assert(server.includes('<span class="ch-visually-hidden" role="status"></span></div>'), `the status: ${server.slice(-120)}`);
    // The clipboard and the 2 second timer, held by hand
    const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const written: string[] = [];
    const setNavigator = (value: Row) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
    const held: { fn: () => void; delay: number }[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, delay?: number, ...rest: unknown[]) => {
      if (delay === 2000) {
        held.push({ fn, delay });
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, delay, ...rest);
    }) as typeof setTimeout;
    // A tap whose handler throws or rejects ends in an unhandled rejection: "throws nothing" is checked here, as a failure of this check
    const tap = async (m: ReturnType<typeof mount>, el: Parameters<typeof m.click>[0]) => {
      const thrown: unknown[] = [];
      const onRejection = (reason: unknown) => void thrown.push(reason);
      process.on('unhandledRejection', onRejection);
      try {
        await act(async () => {
          m.click(el);
          for (let i = 0; i < 4; i++) await Promise.resolve();
        });
        await new Promise((resolve) => realSetTimeout(resolve, 0));
      } finally {
        process.off('unhandledRejection', onRejection);
      }
      assert(thrown.length === 0, `a tap threw: ${thrown.map(String).join('; ')}`);
    };
    const parts = (m: ReturnType<typeof mount>) => {
      const all = elements(m.container);
      const input = all.find((e) => e.localName === 'input');
      const button = all.find((e) => e.localName === 'button');
      const status = all.find((e) => e.getAttribute('role') === 'status');
      assert(input && button && status, 'the three parts');
      return { input, button, status, svg: all.find((e) => e.localName === 'svg') };
    };
    try {
      // A clipboard that works
      setNavigator({ clipboard: { writeText: async (text: string) => void written.push(text) } });
      const m = mount(createElement(CopyField, props));
      try {
        const field = elements(m.container).find((e) => e.className === 'ch-copy-field');
        const { input, button, status, svg } = parts(m);
        assert(field && show(field.childNodes.map((n) => (n as { localName?: string }).localName)) === show(['input', 'button', 'span']), 'the field holds an input, a button and a status, in that order');
        assert(input.className === 'ch-copy-field-input' && (input.hasAttribute('readonly') || input.hasAttribute('readOnly')) && input.getAttribute('dir') === 'ltr' && input.getAttribute('aria-label') === props.label && input.value === props.value, `the input: ${show([...input.attributes])}`);
        assert(button.className === 'ch-icon-btn ch-copy-field-btn' && button.getAttribute('type') === 'button' && button.getAttribute('aria-label') === 'Copy link', `the button: ${button.className} ${button.getAttribute('aria-label')}`);
        assert(svg?.getAttribute('aria-hidden') === 'true' && /lucide-copy\b/.test(svg.getAttribute('class') ?? ''), `the icon before: ${svg?.getAttribute('class')}`);
        assert(status.className === 'ch-visually-hidden' && status.textContent === '', 'the status is empty');
        await tap(m, button);
        assert(show(written) === show([props.value]), `written: ${show(written)}`);
        const after = parts(m);
        assert(after.status.textContent === 'Copied' && after.button.getAttribute('aria-label') === 'Copied' && /lucide-check\b/.test(after.svg?.getAttribute('class') ?? ''), `copied: ${after.status.textContent} ${after.button.getAttribute('aria-label')} ${after.svg?.getAttribute('class')}`);
        assert(held.length === 1 && copyLogs.length === 0 && after.input.selection === null, `after a tap: ${held.length} timer(s), ${show(copyLogs)}, selection ${show(after.input.selection)}`);
        act(() => held[0].fn());
        const back = parts(m);
        assert(back.status.textContent === '' && back.button.getAttribute('aria-label') === 'Copy link' && /lucide-copy\b/.test(back.svg?.getAttribute('class') ?? ''), 'after 2 seconds it goes back');
      } finally {
        m.unmount();
      }
      // A disabled field (a request is changing the link): the button is disabled and a tap copies nothing
      written.length = 0;
      const waiting = mount(createElement(CopyField, { ...props, disabled: true }));
      try {
        const { button } = parts(waiting);
        assert(button.hasAttribute('disabled'), 'the button is disabled');
        await tap(waiting, button);
        assert(written.length === 0 && copyLogs.length === 0 && parts(waiting).status.textContent === '', `a tap on the disabled button: ${show(written)}`);
      } finally {
        waiting.unmount();
      }
      // No clipboard API at all, then one that rejects: never Copied, the text selected, the reason logged, nothing thrown
      for (const [name, clipboard] of [['no clipboard', undefined], ['a rejecting clipboard', { writeText: () => Promise.reject(new Error('denied')) }]] as const) {
        copyLogs.length = 0;
        held.length = 0;
        setNavigator(clipboard ? { clipboard } : {});
        const blocked = mount(createElement(CopyField, props));
        try {
          const { input, button } = parts(blocked);
          await tap(blocked, button);
          const now = parts(blocked);
          assert(now.status.textContent === '' && now.button.getAttribute('aria-label') === 'Copy link' && held.length === 0, `${name}: Copied was said (${now.status.textContent}), ${held.length} timer(s)`);
          assert(copyLogs.length === 1 && copyLogs[0].startsWith('[copy] clipboard unavailable:'), `${name}: the log ${show(copyLogs)}`);
          assert(show(input.selection) === show({ start: 0, end: props.value.length }), `${name}: the selection ${show(input.selection)}`);
        } finally {
          blocked.unmount();
        }
      }
    } finally {
      globalThis.setTimeout = realSetTimeout;
      if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
    }
  });

  // ---- Plan A: ListRow and the Tag tones (K18) ----

  await check('K18 ListRow and the Tag tones (plan A): a list row is a button row (ch-form-row ch-list-row) with the title (dir="auto"), a quiet line, a row of tags and the chevron, in that order, without the lines it was not given, and a tap calls onClick once; a Tag takes a tone (accent is the plain ch-tag; danger and muted add their class); the tones follow .ch-tag in the cascade on tokens #2b measures (--ch-danger on --ch-danger-soft, --ch-muted on --ch-surface), --ch-danger-soft is declared in both themes as its own shade, and FORM_CSS holds the list row\'s rules after the grouped page\'s row padding', () => {
    const RowProbe = ListRow as unknown as (props: Omit<ComponentProps<typeof ListRow>, 'children'>) => ReactElement;
    const TonedTag = Tag as unknown as (props: { tone?: 'accent' | 'danger' | 'muted' }) => ReactElement;
    const row = markupOf(renderToString(createElement(RowProbe, { title: 'Noa', meta: '9 days left', tags: createElement(TonedTag, { tone: 'danger' }, 'Suspended'), onClick: noop, describedBy: 'hint' })));
    const order = ['<button type="button" class="ch-form-row ch-list-row" aria-describedby="hint">', '<span class="ch-form-label">', '<span class="ch-list-title" dir="auto">Noa</span>', '<span class="ch-form-hint">9 days left</span>', '<span class="ch-list-tags"><span class="ch-tag ch-tag-danger">Suspended</span></span>', 'class="ch-form-chevron"', '</button>'];
    let at = -1;
    for (const part of order) {
      const found = row.indexOf(part, at + 1);
      assert(found > at, `the list row: "${part}" is missing or out of order in ${row}`);
      at = found;
    }
    const bare = markupOf(renderToString(createElement(RowProbe, { title: 'Users', onClick: noop })));
    assert(!bare.includes('ch-form-hint') && !bare.includes('ch-list-tags') && !bare.includes('aria-describedby') && bare.includes('class="ch-form-chevron"'), `a list row with a title only: ${bare}`);
    installWindow();
    let taps = 0;
    const m = mount(createElement(RowProbe, { title: 'Dan', onClick: () => void taps++ }));
    try {
      const button = elements(m.container).find((e) => e.localName === 'button');
      assert(button, 'the row is a button');
      m.click(button);
      assert(taps === 1, `a tap called onClick ${taps} time(s)`);
    } finally {
      m.unmount();
    }
    // Tones
    const tag = (tone?: 'accent' | 'danger' | 'muted') => renderToString(createElement(TonedTag, { tone }, 'x'));
    assert(tag() === '<span class="ch-tag">x</span>' && tag('accent') === '<span class="ch-tag">x</span>', `the accent tag: ${tag()} ${tag('accent')}`);
    assert(tag('danger') === '<span class="ch-tag ch-tag-danger">x</span>' && tag('muted') === '<span class="ch-tag ch-tag-muted">x</span>', `the toned tags: ${tag('danger')} ${tag('muted')}`);
    assert(/background:\s*var\(--ch-danger-soft\)/.test(rule(APP_SCREEN_CSS, '.ch-tag-danger')) && /color:\s*var\(--ch-danger\)/.test(rule(APP_SCREEN_CSS, '.ch-tag-danger')), '.ch-tag-danger is --ch-danger on --ch-danger-soft');
    assert(/background:\s*var\(--ch-surface\)/.test(rule(APP_SCREEN_CSS, '.ch-tag-muted')) && /color:\s*var\(--ch-muted\)/.test(rule(APP_SCREEN_CSS, '.ch-tag-muted')), '.ch-tag-muted is --ch-muted on --ch-surface');
    assert(APP_SCREEN_CSS.indexOf('.ch-tag {') < APP_SCREEN_CSS.indexOf('.ch-tag-danger {') && APP_SCREEN_CSS.indexOf('.ch-tag-danger {') < APP_SCREEN_CSS.indexOf('.ch-tag-muted {'), 'the tones follow .ch-tag');
    for (const theme of ['light', 'dark'] as const) {
      const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, true);
      assert(r.props.has('--ch-danger-soft') && 'rgb' in r.value('--ch-danger-soft'), `${theme}: --ch-danger-soft is a colour`);
    }
    const darkBlock = rule(APP_THEME_CSS, ".ch-app[data-theme='dark']");
    assert(/\n\s*--ch-danger-soft:/.test(`\n${darkBlock}`), 'the dark block declares --ch-danger-soft');
    assert(show(resolver(APP_THEME_CSS, ROOT_SELECTOR, 'light', false).colour('--ch-danger-soft')) !== show(resolver(APP_THEME_CSS, ROOT_SELECTOR, 'dark', false).colour('--ch-danger-soft')), 'the dark danger ground is its own shade');
    const count = (pairs: [string, string][], a: string, b: string) => pairs.filter(([x, y]) => x === a && y === b).length;
    assert(count(TEXT_PAIRS, '--ch-danger', '--ch-danger-soft') === 1 && count(TEXT_PAIRS, '--ch-muted', '--ch-surface') === 1, 'TEXT_PAIRS holds the danger tag and the muted tag once each');
    // FORM_CSS: the list row's rules, and the grouped page's row padding must not undo them
    const grouped = FORM_CSS.indexOf('.ch-form-page-grouped .ch-form-row {');
    const listInGrouped = FORM_CSS.indexOf('.ch-form-page-grouped .ch-list-row {');
    assert(grouped !== -1 && listInGrouped > grouped, 'the list row beats the grouped page\'s row padding by coming after it at the same specificity');
    assert(/padding-block:\s*10px/.test(rule(FORM_CSS, '.ch-list-row')) && /padding-block:\s*10px/.test(rule(FORM_CSS, '.ch-form-page-grouped .ch-list-row')), 'a list row is 10px above and below');
    assert(/font-size:\s*16px/.test(rule(FORM_CSS, '.ch-list-title')) && /overflow-wrap:\s*anywhere/.test(rule(FORM_CSS, '.ch-list-title')), 'the title is 16px and wraps');
    assert(/flex-wrap:\s*wrap/.test(rule(FORM_CSS, '.ch-list-tags')) && /gap:\s*6px/.test(rule(FORM_CSS, '.ch-list-tags')), 'the tags wrap with a 6px gap');
    // An action row (a row that does something, as a danger row does something that cannot be undone): the accent, after the danger row
    assert(/color:\s*var\(--ch-accent\)/.test(rule(FORM_CSS, 'button.ch-action-row')) && FORM_CSS.indexOf('button.ch-action-row {') > FORM_CSS.indexOf('button.ch-danger-row {'), 'an action row reads in the accent, after the danger row');
  });

  await check('K19 the separator above a card row survives the row\'s own border reset: every element a FormCard\'s direct child can be and that resets its border (button.ch-form-row, .ch-form-field) has a separator rule of at least the reset\'s specificity (or the same and later), for the rows after the first only; so a switch, a button row and a text field show the line like a plain row, and the first row and the card itself get none', () => {
    const rules = [...FORM_CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\n)([^\n{}@][^{}@]*?) \{([^}]*)\}/g)].map((m, order) => ({ sel: m[1].trim().replace(/\s*\n\s*/g, ' '), body: m[2], order }));
    // Specificity as [classes + attributes + pseudo-classes, types]; :not(x) counts as x; pseudo-elements count as types.
    const spec = (sel: string): [number, number] => {
      const s = sel.replace(/:not\(([^)]*)\)/g, ' $1 ');
      return [(s.match(/(?<!:)[.:[]/g) ?? []).length - (s.match(/::/g) ?? []).length, (s.match(/(?:^|[\s>+~])[a-z][\w-]*/g) ?? []).length + (s.match(/::/g) ?? []).length];
    };
    const beats = (a: { sel: string; order: number }, b: { sel: string; order: number }) => {
      const [x, y] = [spec(a.sel), spec(b.sel)];
      return x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : a.order > b.order;
    };
    const lines = rules.filter((r) => /border-block-start:\s*1px solid var\(--ch-separator\)/.test(r.body) && /\.ch-form-card\s*>/.test(r.sel));
    for (const [subject, name] of [['button.ch-form-row', 'a button row'], ['.ch-form-field', 'a text field']] as const) {
      const resets = rules.filter((r) => r.sel === subject && /(^|\s)border:\s*0;/.test(r.body));
      assert(resets.length === 1, `${name}: the border reset is ${resets.length} rules`);
      const line = lines.filter((l) => l.sel.split(',').some((one) => one.includes(subject) && one.includes(':not(:first-child)')));
      assert(line.length === 1, `${name}: ${line.length} separator rules name it`);
      // The weight of the one selector of the list that names the subject, not of the whole list
      const one = line[0].sel.split(',').map((x) => x.trim()).find((x) => x.includes(subject) && x.includes(':not(:first-child)'))!;
      assert(beats({ sel: one, order: line[0].order }, resets[0]), `${name}: its separator "${one}" does not beat "${resets[0].sel}"`);
    }
    const generic = lines.filter((l) => l.sel.split(',').some((one) => one.trim() === '.ch-form-card > * + *'));
    assert(generic.length === 1, 'the plain rows keep the one general separator rule (rows after the first)');
    assert(lines.every((l) => l.sel.split(',').every((one) => /\* \+ \*$/.test(one.trim()) || /:not\(:first-child\)$/.test(one.trim()))), `a separator rule that can reach a first row: ${lines.map((l) => l.sel)}`);
  });

  await check("#2e the shapes (spec 2026-12-21 §5): APP_THEME_CSS declares --ch-r-card 18px, --ch-r-sheet 28px, --ch-r-band 15px and --ch-r-pill 999px once on .ch-app; in the app's own CSS (components/app-ui, the (app) pages, the connect pages, the forecast sheet) no border-radius takes a literal of 12 px or more (a mark, a grabber, a dot and a small inner control are under that, a circle is 50%): the radii are the tokens; the sheets (.ch-sheet, the full sheet and the home's region) take --ch-r-sheet, the cards (.ch-form-card, .ch-panel, .ch-card, .ch-home-card, .ch-notice) --ch-r-card, the day bands (.ch-state, .ch-fold) --ch-r-band, and the chips, the tag and the month's number pills --ch-r-pill", () => {
    const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, 'light', true);
    for (const [token, want] of [['--ch-r-card', '18px'], ['--ch-r-sheet', '28px'], ['--ch-r-band', '15px'], ['--ch-r-pill', '999px']] as const) {
      assert(r.props.has(token) && (r.value(token) as { text: string }).text === want, `${token} is ${r.props.has(token) ? (r.value(token) as { text: string }).text : 'missing'}, want ${want}`);
      assert(APP_THEME_CSS.split(`${token}:`).length === 2, `${token} is declared ${APP_THEME_CSS.split(`${token}:`).length - 1} times`);
    }
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(entry.name)) files.push(rel);
      }
    };
    for (const dir of ['components/app-ui', 'app/[locale]/(app)', 'app/(connect)']) walk(dir);
    files.push('src/lib/calendar-view/forecast-sheet-css.ts');
    const bad: string[] = [];
    let seen = 0;
    for (const rel of files) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
      for (const m of text.matchAll(/border(?:-(?:start|end)-(?:start|end))?-radius:\s*([^;}]+)[;}]/g)) {
        seen++;
        if (/^calc\(var\(--ch-r-(card|sheet|band|pill)\) - \d+px\)$/.test(m[1].trim())) continue;
        for (const part of m[1].trim().split(/\s+/)) {
          const px = /^(\d+(?:\.\d+)?)px$/.exec(part);
          const ok = part === '0' || part === '50%' || /^var\(--ch-r-(card|sheet|band|pill)\)$/.test(part) || (px && Number(px[1]) < 12);
          if (!ok) bad.push(`${rel}: ${m[0].trim()}`);
        }
      }
    }
    assert(seen > 60, `radius declarations found: ${seen}`);
    assert(bad.length === 0, `${bad.length} literal radii of 12 px or more, first: ${show(bad.slice(0, 6))}`);
    const concentric = (css: string, selector: string, token: string, pad: number, what: string) => {
      const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
      assert(m, `no rule ${selector}`);
      assert(m[1].includes(`border-radius: calc(var(--ch-r-${token}) - ${pad}px);`), `${what} is not concentric with its --ch-r-${token} track (calc(var(--ch-r-${token}) - ${pad}px)): ${m[1].match(/border-radius:[^;]*/)}`);
    };
    concentric(CSS, '.ch-segment', 'band', 3, "the segmented control's inner segment");
    concentric(DRAG_BAR_CSS, '.ch-dbar-undo', 'card', 4, "the drag bar's undo button");
    concentric(TABS_CSS, '.ch-tab-pill', 'band', 4, "the Agenda/Month tab's selected pill (4 px inside its tab)");
    const uses = (css: string, selector: string, token: string) => {
      const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
      assert(m, `no rule ${selector}`);
      assert(m[1].includes(`var(--ch-r-${token})`), `${selector} does not use --ch-r-${token}: ${m[1].match(/border[\w-]*radius:[^;]*/g)}`);
    };
    uses(APP_THEME_CSS, '.ch-sheet', 'sheet');
    uses(CSS, '.ch-form-card', 'card');
    uses(CSS, '.ch-panel', 'card');
    uses(CSS, '.ch-notice', 'card');
    uses(CSS, '.ch-home-card', 'card');
    uses(CSS, '.ch-tag', 'pill');
    uses(AGENDA_CSS, '.ch-card', 'card');
    uses(AGENDA_CSS, '.ch-state', 'band');
    uses(AGENDA_CSS, '.ch-fold', 'band');
    uses(MONTH_SQUARES_CSS, '.ch-sq-pill', 'pill');
    // Chips are fully round (spec §5): the calendar, invitation and partner chips, the item badge and the month square's +N
    uses(APP_THEME_CSS, '.ch-chip', 'pill');
    uses(AGENDA_CSS, '.ch-badge', 'pill');
    uses(MONTH_SQUARES_CSS, '.ch-sq-count', 'pill');
    assert(/border-start-start-radius:\s*var\(--ch-r-sheet\)/.test(fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/region-css.ts'), 'utf8')), "the home's region has no sheet radius");
  });

  await check("#2h a done item's title is text a person still reads (to check it or undo it): the colour the Agenda's done rule gives it reaches 4.5:1 on every ground a row sits on (the page, the day band, the card), in light and dark, with color-mix on and off; the line-through is the done cue, and --ch-done stays a mark (the ring, the grabber)", () => {
    const body = /\.is-done \.ch-title,\s*\.is-done \.ch-sheet-title \{([^}]*)\}/.exec(AGENDA_CSS)?.[1];
    assert(body && /text-decoration:\s*line-through;/.test(body), `the done rule: ${body}`);
    const token = /(?:^|\s)color:\s*var\((--ch-[\w-]+)\);/.exec(body)?.[1];
    assert(token, `the done title's colour is not a token: ${body}`);
    const low: string[] = [];
    for (const theme of ['light', 'dark'] as const) {
      for (const colorMix of [false, true]) {
        const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix);
        for (const ground of ['--ch-bg', '--ch-surface', '--ch-section']) {
          const ratio = contrast(r.colour(token), r.colour(ground));
          if (ratio < 4.5) low.push(`${theme}${colorMix ? '+mix' : ''} ${token} on ${ground}: ${ratio.toFixed(2)}`);
        }
      }
    }
    assert(low.length === 0, `a done title under 4.5:1: ${show(low)}`);
    for (const ground of ['--ch-bg', '--ch-surface', '--ch-section']) assert(TEXT_PAIRS.some(([fg, bg]) => fg === token && bg === ground), `TEXT_PAIRS has no ${token} on ${ground}`);
  });

  await check("#2j a sheet's panel is a ground of its own: its Close button, and the chips, cards and rows on --ch-surface inside it, keep their shape on it in both looks, in the app and on the website (the dark panel was --ch-section, the dark surface itself, so Close was a floating label)", () => {
    // The ground a rule's own selector (or the look's .ch-app override of it) gives, the later rule winning
    const groundOf = (css: string, selector: string, theme: 'light' | 'dark'): string | undefined => {
      const own = [selector, ...(theme === 'dark' ? [`.ch-app[data-theme='dark'] ${selector}`] : [])];
      let token: string | undefined;
      for (const [prelude, body] of cssBlocks(css)) {
        if (!prelude.split(',').some((sel) => own.includes(sel.trim()))) continue;
        const bg = /(?:^|[;\s])background:\s*var\((--ch-[\w-]+)\);/.exec(body)?.[1];
        if (bg) token = bg;
      }
      return token;
    };
    const flat: string[] = [];
    for (const theme of ['light', 'dark'] as const) {
      const panel = groundOf(APP_THEME_CSS, '.ch-sheet', theme);
      const close = groundOf(APP_THEME_CSS, '.ch-sheet-close', theme) ?? groundOf(APP_THEME_CSS, '.ch-btn', theme);
      assert(panel && close, `${theme}: the panel's ground ${panel}, the Close button's ${close}`);
      for (const colorMix of [false, true]) {
        const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix);
        for (const [what, token] of [['Close', close], ['--ch-surface', '--ch-surface']] as const) {
          const ratio = contrast(r.colour(panel), r.colour(token));
          if (ratio < 1.08) flat.push(`app ${theme}${colorMix ? '+mix' : ''}: ${what} (${token}) on the panel (${panel}): ${ratio.toFixed(3)}`);
        }
      }
      const site = SITE_PALETTE[theme] as Record<string, string>;
      for (const token of [close, '--ch-surface']) {
        if (!site[panel] || !site[token] || site[panel].toLowerCase() === site[token].toLowerCase()) flat.push(`site ${theme}: ${token} ${site[token]} on the panel ${panel} ${site[panel]}`);
      }
    }
    assert(flat.length === 0, `a shape lost on its sheet: ${show(flat)}`);
  });

  await check("#2i the Month's floating pill casts the palette's shadow (spec §5: shadows come from the palette, the plum the sheet and the tabs use): .ch-sq-pill reads --ch-pill-shadow, declared in both looks from APP_TOKENS (pillShadow), and no CSS of the app's casts the old navy shadow", () => {
    const pill = /(?:^|\n)\.ch-sq-pill \{([^}]*)\}/.exec(MONTH_SQUARES_CSS)?.[1];
    assert(pill && /box-shadow:\s*var\(--ch-pill-shadow\);/.test(pill), `the pill's shadow: ${pill?.match(/box-shadow:[^;]*/)}`);
    const tokens = APP_TOKENS as unknown as Record<'light' | 'dark', Record<string, string>>;
    assert(tokens.light.pillShadow === '0 2px 8px rgba(43, 31, 69, 0.12)' && tokens.dark.pillShadow === '0 2px 8px rgba(0, 0, 0, 0.4)', `the tokens: ${tokens.light.pillShadow} / ${tokens.dark.pillShadow}`);
    for (const theme of ['light', 'dark'] as const) {
      const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, true);
      assert(r.props.has('--ch-pill-shadow') && (r.value('--ch-pill-shadow') as { text: string }).text === tokens[theme].pillShadow, `${theme}: --ch-pill-shadow is ${r.props.has('--ch-pill-shadow') ? (r.value('--ch-pill-shadow') as { text: string }).text : 'missing'}`);
    }
    const navy: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(entry.name) && /rgba\(18,\s*18,\s*32/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) navy.push(rel);
      }
    };
    for (const dir of ['components/app-ui', 'app/[locale]/(app)', 'app/(connect)', 'src/lib/calendar-view']) walk(dir);
    assert(navy.length === 0, `the old navy shadow: ${show(navy)}`);
  });

  await check("#2f today is a sun-gold disc (spec §5): --ch-today is #FFD36E in both looks with the ink --ch-today-text (4.5:1 on it, in TEXT_PAIRS); on the light page the disc has a ring in --ch-today-ring, a deeper gold that reaches 3:1 against the ground and against the day band (MARK_PAIRS, measured with color-mix on and off), on the dark page the disc alone passes and the ring is the disc's own gold; the month's today number draws the ring as an inset shadow, a selected day that is today keeps both, and the week pane's today is the same cell", () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const colorMix of [false, true]) {
        const r = resolver(APP_THEME_CSS, ROOT_SELECTOR, theme, colorMix);
        assert(hexOf(r.colour('--ch-today')) === '#ffd36e', `${theme}: --ch-today is ${hexOf(r.colour('--ch-today'))}`);
        assert(contrast(r.colour('--ch-today-text'), r.colour('--ch-today')) >= 4.5, `${theme}: today's number on the disc ${contrast(r.colour('--ch-today-text'), r.colour('--ch-today')).toFixed(2)}`);
        for (const ground of ['--ch-bg', '--ch-surface']) {
          const ratio = contrast(r.colour('--ch-today-ring'), r.colour(ground));
          assert(ratio >= 3, `${theme}${colorMix ? '+mix' : ''}: the ring on ${ground} ${ratio.toFixed(2)}`);
        }
      }
    }
    const light = resolver(APP_THEME_CSS, ROOT_SELECTOR, 'light', true);
    assert(hexOf(light.colour('--ch-today-ring')) !== '#ffd36e', 'the light ring is the gold itself (1.4:1 on the ground)');
    assert(MARK_PAIRS.some(([a, b]) => a === '--ch-today-ring' && b === '--ch-bg') && MARK_PAIRS.some(([a, b]) => a === '--ch-today-ring' && b === '--ch-surface'), 'the ring is missing from MARK_PAIRS on the ground and the band');
    assert(!MARK_PAIRS.some(([a]) => a === '--ch-today'), 'the gold disc alone is still measured as a mark on the ground (1.4:1 in light)');
    const today = rule(MONTH_SQUARES_CSS, '.ch-sq.is-today .ch-sq-num');
    assert(/box-shadow:\s*inset 0 0 0 1\.5px var\(--ch-today-ring\)/.test(today), `today's number has no ring: ${today}`);
    assert(/box-shadow:\s*inset 0 0 0 1\.5px var\(--ch-today-ring\)/.test(rule(MONTH_SQUARES_CSS, ".ch-sq.is-today[aria-pressed='true'] .ch-sq-num")), 'a selected today loses its ring');
    assert(/import \{[^}]*MonthSquares|from '\.\/MonthSquares'/.test(fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/WeekPane.tsx'), 'utf8')) || /MonthPane/.test(fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/WeekPane.tsx'), 'utf8')), "the week pane draws its own today");
  });

  await check('#99 React logged no warning', () => {
    assert(reactWarnings.length === 0, show(reactWarnings));
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
