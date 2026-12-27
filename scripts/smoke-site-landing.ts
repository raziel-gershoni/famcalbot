// Smoke test for the public landing (plan docs/superpowers/plans/2026-10-29-public-website.md, Task 4; spec
// 2026-10-28-public-website §3.2, §4, §5).
//
//  - G1 each section in the spec's order and each anchor (#how, #zmanim, #plans, #start) in en, he and ru, with its words from
//    messages; the headline's two lines; no raw key; no emoji.
//  - G2 the start buttons, in the hero and in Start again: Telegram first, one class list for both, the honest line
//    right under them; Use in the browser third only while a new person can sign up (signup-open.ts).
//  - G3 the plan cards follow the plan table: the numbers, the Stars prices in the locale's digits, Pro's
//    "everything in Basic" and its features; a fake table with another number, another price and limits of Infinity
//    changes the cards, "unlimited" comes from messages and Infinity is never printed; no early access anywhere.
//  - G4 the live parts: the bot's card in the bot's own words (no emoji, no tags), the dentist's day and 24-hour time,
//    the calendar home's real Agenda twice (light and dark) with the sample week (the coming Thursday, the Hebrew
//    dates, the new event first, the birthday's count), the ping with Done and the three snoozes; the frame inert.
//  - G5 the sample family is made up per language: each language's own names, in its own script, on the page; the
//    other languages' names nowhere on it.
//  - G6 the truth list over the rendered page in every language, and the JSON-LD from messages.
//  - G7 the look: every text colour of the site's palette keeps 4.5:1 on what it sits on and every mark 3:1, in both
//    themes (the kit's contrast helper); nothing hangs on hover; every animation sits inside prefers-reduced-motion:
//    no-preference (so reduced motion stops it), and the site's sheet doesn't slide.
//  - G8 the page reads nothing on the server but messages, the plan table and the seller's details: no database, no
//    Redis, no early-access switch; it is static, rendered again once a day.
//  - G9 the plans end with a clearly labelled "Cancel a payment" link to the Terms' #cancel, the four ways to cancel
//    right next to it (the bot's /paysupport kept as plain text, the email linked, the postal address and the phone
//    from src/lib/seller.ts, or the "to be added" words while one is missing) (Consumer Protection Law s.14I(b), (e)(2)).
//  - G15 the day's circle, after How it works: its words, one link to /zman in the page's language that a screen reader gets (the
//    picture is the same link, hidden from it), the ring in the drawing's own colours by the hour, mirrored in Hebrew, a dot for
//    each zman, the four names on their sides, no time and no city; the sun's way is the page's scroll alone, and stands still
//    under reduced motion.
//  - G16 Questions: the question and its answer read as one chat, with the sample family's dentist on the card's own day and hours.
//  - G17 what the channel table says of typing, asking and the summaries on WhatsApp, and every row of it on the page.
//  - G18 an address that is no language draws without throwing, so the layout's 404 stands.
//  - G14 the Jewish calendar group's list ends with a row that links to the zmanim pages (/zmanim in the page's
//    language), in its own words, right before the Settings line (G11's anchor holds).
//
// The page runs as Next runs it on the server (the page as a function, next-intl's server API over the real messages,
// the plan table stood in for where a check changes it). No network, no DB.
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/run-smoke.sh scripts/smoke-site-landing.ts

import { createRequire } from 'node:module';
import { createElement as h, type ReactElement } from 'react';
import { contrast, type Rgb } from './lib/css-resolve';
import { assert, check, decodeEntities, EMOJI, finish, LOCALES, load, messages, OFF_SITE, readSource, render, show, signUpEnv, stub, stubNoRedis, strayLtrTokens, stubIntlServer, textOf, UNTRUE, type Locale, type Row } from './lib/site-harness';

const nodeRequire = createRequire(__filename);
const { NextIntlClientProvider } = nodeRequire('next-intl');
const { AppRouterContext } = nodeRequire('next/dist/shared/lib/app-router-context.shared-runtime');
const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} };

// The plan table, stood in for so a check can change it (the real values are restored after each change)
const REAL_PLANS = nodeRequire('../src/config/plans');
const plans: Row = structuredClone(REAL_PLANS.PLAN_CONFIGS);
const restorePlans = () => Object.assign(plans, structuredClone(REAL_PLANS.PLAN_CONFIGS));
stub('src/config/plans.ts', { ...REAL_PLANS, PLAN_CONFIGS: plans });

const hexRgb = (hex: string): Rgb => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const word = (locale: Locale, key: string): string => key.split('.').reduce<Row>((node, part) => node?.[part], messages[locale]) as unknown as string;
const bot = (text: string) => text.replace(/<[^>]+>/g, '').replace(/^\s*(?:\p{Extended_Pictographic}|️|‍)+\s*/u, '').trim();
const attrs = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'))].map((m) => m[1]);
const attr = (a: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(a)?.[1];

async function main() {
  stubIntlServer();
  // The page reads no Redis (it imports the client only through the sign-up switch's modules)
  stubNoRedis();
  const { default: LandingPage, revalidate } = await load('app/[locale]/(site)/page.tsx');
  const { SITE_CSS, SITE_PALETTE, BRAND } = await load('src/site/site-css.ts');
  const { APP_THEME_CSS } = await load('components/app-ui/theme.ts');
  const { buildSampleWeek, sampleWords, comingThursday } = await load('src/site/sample-week.ts');
  const { eventCardWhen } = await load('src/lib/event-card-when.ts');
  // The footer's Copernicus notice stays English on every page (src/site/data-sources.ts), so G1 does not read it as words
  const { camsNotice } = await load('src/site/data-sources.ts');

  const page = async (locale: Locale): Promise<string> => {
    const el = (await LandingPage({ params: Promise.resolve({ locale }) })) as ReactElement;
    const intl = h(NextIntlClientProvider, { locale, timeZone: 'Asia/Jerusalem', messages: { site: messages[locale].site } } as never, el) as unknown as ReactElement;
    return render(h(AppRouterContext.Provider, { value: router }, intl));
  };
  const pages = {} as Record<Locale, string>;
  for (const locale of LOCALES) pages[locale] = await page(locale);

  await check('G1 the sections in the spec\'s order with their anchors (#how, #zmanim, #plans, #start) in en, he and ru, the words from messages, the headline\'s two lines; no raw key, no emoji', () => {
    for (const locale of LOCALES) {
      const html = pages[locale];
      const text = textOf(html);
      const titles = ['landing.how.title', 'zmanimSite.link.title', 'landing.features.title', 'landing.channels.title', 'landing.plans.title', 'landing.founder.title', 'landing.final.title'].map((k) => word(locale, k));
      let at = -1;
      for (const title of titles) {
        const next = text.indexOf(title, at + 1);
        assert(next > at, `${locale}: "${title}" is missing or out of order`);
        at = next;
      }
      for (const id of ['how', 'zmanim', 'plans', 'start']) assert(html.includes(` id="${id}"`), `${locale}: no #${id}`);
      const [line1, line2] = word(locale, 'landing.hero.headline').replace(/ —/g, '\u00a0—').split('\n');
      assert(html.includes(`<span class="site-h1-line">${line1}</span><span class="site-h1-line">${line2}</span>`), `${locale}: the headline's lines`);
      for (const key of ['landing.hero.subtitle', 'landing.how.step1.body', 'landing.how.google', 'landing.features.jewish.pause', 'landing.channels.link', 'landing.plans.allPlans', 'landing.founder.quote', 'landing.final.body']) {
        assert(decodeEntities(html).includes(word(locale, key)), `${locale}: ${key} is not on the page`);
      }
      assert(!/\b(?:landing|site|bot)\.[a-z]+\.[a-zA-Z]/.test(text), `${locale}: a raw key in ${text.match(/\b(?:landing|site|bot)\.[a-z]+\.[a-zA-Z]\S*/)?.[0]}`);
      assert(!EMOJI.test(html.replace(/https:\/\/wa\.me\/[^"]+/g, '')), `${locale}: an emoji: ${html.match(EMOJI)?.[0]}`);
      // An email address and a bot command (the cancel line's ways) are not words
      const words = text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w/])\/[a-z]+/g, '');
      // The footer's data sources: the Copernicus notice in the licence's own English, and the sources' proper names
      const unlicensed = words.replace(camsNotice(new Date().getFullYear()), '');
      if (locale !== 'en') assert(!/[A-Za-z]{4,}/.test(unlicensed.replace(/zehayom\.app\/zman|ZeHayom|Telegram|WhatsApp|Google|Waze|Apple|Shabbat|Pro|PDF|English|Русский|Yom Tov|QR|MET Norway|Copernicus Atmosphere Monitoring Service|OpenStreetMap|Open-Meteo\.com|NLOD|CC BY|ODbL/g, '')) || locale === 'ru', `${locale}: English words in the page`);
    }
  });

  await check('G2 the start buttons in the hero and in Start again: Telegram, WhatsApp, then Use in the browser to the page language\'s /signin only while a new person can sign up (email codes with Turnstile, or Google with Resend); with sign-up off (nothing set, or Google with no Resend) the two alone and no browser button anywhere; one class list; the honest line right under them', async () => {
    try {
      for (const [state, open] of [['off', false], ['google-no-mail', false], ['email', true], ['google', true]] as const) {
        signUpEnv(state);
        for (const locale of LOCALES) {
          const html = await page(locale);
          const main = html.slice(html.indexOf('<main'));
          const pairs = [...main.matchAll(/<div class="site-starts">([\s\S]*?)<\/div><p class="site-honest">([^<]*)<\/p>/g)];
          assert(pairs.length === 2, `${state} ${locale}: ${pairs.length} button pairs with the honest line under them`);
          const want = open ? ['telegram', 'whatsapp', 'browser'] : ['telegram', 'whatsapp'];
          for (const [, buttons, honest] of pairs) {
            const anchors = attrs(buttons, 'a');
            assert(anchors.every((a) => attr(a, 'class') === 'site-start'), `${state} ${locale}: the class lists ${show(anchors.map((a) => attr(a, 'class')))}`);
            assert(show(anchors.map((a) => attr(a, 'data-channel'))) === show(want), `${state} ${locale}: the buttons ${show(anchors.map((a) => attr(a, 'data-channel')))}`);
            if (open) assert(attr(anchors[2], 'href') === `${locale === 'en' ? '' : `/${locale}`}/signin`, `${state} ${locale}: Use in the browser goes to ${attr(anchors[2], 'href')}`);
            const keys = open ? ['site.cta.telegram', 'site.cta.whatsapp', 'site.cta.browser'] : ['site.cta.telegram', 'site.cta.whatsapp'];
            assert(keys.every((key) => decodeEntities(textOf(buttons)).includes(word(locale, key))), `${state} ${locale}: the buttons' words`);
            assert(decodeEntities(honest) === word(locale, 'site.cta.honest'), `${state} ${locale}: the honest line ${honest}`);
          }
          if (!open) assert(!/data-channel="browser"/.test(html), `${state} ${locale}: a browser button with sign-up off`);
        }
      }
    } finally {
      signUpEnv('off');
    }
  });

  await check('G3 the plan cards follow the plan table: the numbers, the Stars prices in the locale\'s digits, Pro\'s "everything in Basic" and features; another number, another price and Infinity change them ("unlimited" from messages, never "Infinity"); no early access', async () => {
    const plansHtml = (html: string) => html.slice(html.indexOf('id="plans"'), html.indexOf('id="founder-title"'));
    const has = (html: string, s: string) => decodeEntities(plansHtml(html)).includes(s);
    const t = (locale: Locale) => nodeRequire('next-intl').createTranslator({ locale, messages: messages[locale] });
    for (const locale of LOCALES) {
      const tr = t(locale);
      const html = pages[locale];
      for (const s of [tr('landing.plans.bullets.textSummaries', { count: 10 }), tr('landing.plans.bullets.voiceSummaries', { count: 3 }), tr('landing.plans.bullets.calendars', { count: 3 }), tr('landing.plans.bullets.calendars', { count: 5 }), tr('landing.plans.bullets.summariesUnlimited'), tr('landing.plans.bullets.everythingInBasic'), tr('landing.plans.bullets.calendarsUnlimited'), tr('landing.plans.bullets.reminders'), tr('landing.plans.bullets.voiceEvents'), tr('landing.plans.bullets.googleCopy'), tr('landing.plans.free.price'), tr('landing.plans.subtitle', { days: 14 }), tr('landing.plans.notes.trial', { days: 14 })]) {
        assert(has(html, s), `${locale}: the plans lack "${s}"`);
      }
      const price = (n: number) => tr('landing.plans.price', { price: n });
      assert(has(html, price(2500)) && has(html, price(5000)), `${locale}: the prices`);
      // Grouped as the locale groups a number (Russian with a no-break space)
      assert(price(2500).replace(/[\u00a0\u202f]/g, ' ') === { en: '2,500 Stars a month', he: '2,500 כוכבים לחודש', ru: '2 500 звёзд в месяц' }[locale], `${locale}: the price reads ${show(price(2500))}`);
      assert(!/Infinity|NaN|undefined/.test(textOf(html)), `${locale}: Infinity or NaN printed`);
      // A number from the plan table reads right at any value: one, two (Hebrew), 21 and 22 (Russian)
      const plural = {
        en: [['calendars', 1, 'Up to 1 calendar'], ['calendars', 2, 'Up to 2 calendars'], ['price', 1, '1 Star a month'], ['priceA11y', 1, '1 Telegram Star a month']],
        he: [['calendars', 1, 'עד יומן אחד'], ['calendars', 2, 'עד שני יומנים'], ['calendars', 5, 'עד 5 יומנים'], ['price', 1, 'כוכב אחד לחודש'], ['price', 2, 'שני כוכבים לחודש'], ['priceA11y', 2, 'שני כוכבים של טלגרם לחודש']],
        ru: [['calendars', 1, 'До 1 календаря'], ['calendars', 3, 'До 3 календарей'], ['calendars', 21, 'До 21 календаря'], ['calendars', 22, 'До 22 календарей'], ['price', 21, '21 звезда в\u00a0месяц']],
      }[locale] as [string, number, string][];
      for (const [key, n, want] of plural) {
        const got = key === 'calendars' ? tr('landing.plans.bullets.calendars', { count: n }) : tr(`landing.plans.${key}`, { price: n });
        assert(got === want, `${locale}: ${key} at ${n} reads ${show(got)}, want ${show(want)}`);
      }
    }
    try {
      plans.FREE.limits.calendars = 4;
      plans.BASIC.priceStars = 3000;
      plans.FREE.limits.textSummaries = Infinity;
      plans.BASIC.limits.calendars = Infinity;
      for (const locale of LOCALES) {
        const tr = t(locale);
        const html = await page(locale);
        assert(has(html, tr('landing.plans.bullets.calendars', { count: 4 })), `${locale}: Free's 4 calendars`);
        assert(has(html, tr('landing.plans.price', { price: 3000 })) && !has(html, tr('landing.plans.price', { price: 2500 })), `${locale}: Basic's new price`);
        assert(has(html, tr('landing.plans.bullets.textUnlimited')) && has(html, tr('landing.plans.bullets.voiceSummaries', { count: 3 })), `${locale}: Free's unlimited text, 3 voice`);
        const basic = decodeEntities(plansHtml(html)).split('id="plan-BASIC"')[1].split('</li></ul></li>')[0];
        assert(basic.includes(tr('landing.plans.bullets.calendarsUnlimited')), `${locale}: Basic's unlimited calendars`);
        assert(!/Infinity/.test(html), `${locale}: Infinity printed`);
      }
    } finally {
      restorePlans();
    }
  });

  await check('G3b asking (Pro only, owner 2026-11-20): Pro\'s card shows both its bullets right after Copy to Google, questions about your calendar and then asking from another chat; Free\'s and Basic\'s show neither', async () => {
    const plansHtml = (html: string) => decodeEntities(html.slice(html.indexOf('id="plans"'), html.indexOf('id="founder-title"')));
    for (const locale of LOCALES) {
      const tr = nodeRequire('next-intl').createTranslator({ locale, messages: messages[locale] });
      const [copy, own, ask] = ['googleCopy', 'askCalendar', 'askInChat'].map((k) => tr(`landing.plans.bullets.${k}`));
      const html = plansHtml(pages[locale]);
      const [, free, basic, pro] = html.split(/id="plan-(?:FREE|BASIC|PRO)"/);
      assert(free && basic && pro, `${locale}: the three cards`);
      const bullets = [...pro.matchAll(/<li>[\s\S]*?<span>([^<]*)<\/span><\/li>/g)].map((x) => x[1]);
      const at = bullets.indexOf(copy);
      assert(at !== -1 && bullets[at + 1] === own && bullets[at + 2] === ask, `${locale}: Pro's bullets ${show(bullets)}`);
      for (const line of [own, ask]) assert(!free.includes(line) && !basic.includes(line), `${locale}: "${line}" is on Free or Basic`);
    }
  });

  await check('G4 the live parts: the bot\'s card in its own words, the dentist\'s day and 24-hour time; the real Agenda twice (light, dark) with the coming Thursday and Friday, their Hebrew dates, the new event first and the birthday\'s count; the ping with Done and the snoozes; the frame inert', () => {
    for (const locale of LOCALES) {
      const html = pages[locale];
      const b = messages[locale].bot;
      const week = buildSampleWeek(sampleWords(nodeRequire('next-intl').createTranslator({ locale, messages: messages[locale] })));
      const card = html.slice(html.indexOf('<div class="site-demo-card">'), html.indexOf('<div class="site-phone"'));
      const cardText = decodeEntities(textOf(card));
      for (const key of ['confirmTitle', 'createButton', 'cancelButton', 'fixTime', 'fixDay']) assert(cardText.includes(bot(b.voice[key])), `${locale}: the card lacks ${key}`);
      assert(cardText.includes(`${b.voice.from} "${word(locale, 'landing.sample.voiceNote')}"`), `${locale}: the From line`);
      assert(cardText.includes('16:00 - 17:00') && cardText.includes(word(locale, 'landing.sample.calendars.kids')), `${locale}: the card's time and calendar: ${cardText}`);
      assert(!EMOJI.test(card) && !/&lt;b&gt;|<b>/.test(card), `${locale}: emoji or tags in the card`);
      const apps = [...html.matchAll(/<div class="ch-app site-demo-app site-demo-(light|dark)" data-theme="(light|dark)"/g)].map((m) => `${m[1]}/${m[2]}`);
      assert(show(apps) === show(['light/light', 'dark/dark']), `${locale}: the Agenda's looks ${show(apps)}`);
      const frame = html.slice(html.indexOf('<div class="site-phone"'), html.indexOf('</figure>', html.indexOf('<div class="site-phone"')));
      assert(/<div class="site-phone-screen" inert="" aria-hidden="true">/.test(frame), `${locale}: the frame is not inert`);
      assert(frame.includes(`aria-label="${word(locale, 'landing.demo.calendarFrame')}"`), `${locale}: the frame's name`);
      const days = [...frame.matchAll(/<h2 class="ch-day-head" id="ch-day-(\d{4}-\d{2}-\d{2})">/g)].map((m) => m[1]);
      const thursday = week.thursday;
      const friday = week.agenda.entries[1].date;
      assert(show(days) === show([thursday, friday, thursday, friday]), `${locale}: the days ${show(days)}, want ${thursday} and ${friday} in each look`);
      assert(new Date(`${thursday}T12:00:00Z`).getUTCDay() === 4, `${locale}: ${thursday} is not a Thursday`);
      assert(/<span class="ch-day-hebrew">/.test(frame), `${locale}: no Hebrew date`);
      const firstRow = frame.slice(frame.indexOf('<li class="ch-row-li">'), frame.indexOf('</li>', frame.indexOf('<li class="ch-row-li">')));
      assert(decodeEntities(firstRow).includes(word(locale, 'landing.sample.events.dentist')) && firstRow.includes('16:00'), `${locale}: the first row is not the dentist at 16:00`);
      assert(/72/.test(textOf(frame)), `${locale}: no birthday count`);
      assert(decodeEntities(textOf(frame)).includes(word(locale, 'landing.sample.calendars.partner')), `${locale}: the partner's Done`);
      const ping = html.slice(html.indexOf('<figure class="site-ping">'), html.indexOf('</figure>', html.indexOf('<figure class="site-ping">')));
      const pingText = decodeEntities(textOf(ping));
      for (const key of ['done', 'snooze15', 'snooze60', 'snoozeTomorrow']) assert(pingText.includes(bot(b.nativeReminders.buttons[key])), `${locale}: the ping lacks ${key}`);
      assert(pingText.includes(bot(b.nativeReminders.ping.forBoth)) && pingText.includes(word(locale, 'landing.sample.reminder')) && pingText.includes(word(locale, 'landing.demo.pingCaption')), `${locale}: the ping's words`);
    }
    // The coming Thursday: never today, a week on when today is Thursday
    assert(comingThursday('2026-10-29') === '2026-11-05' && comingThursday('2026-10-28') === '2026-10-29' && comingThursday('2026-10-31') === '2026-11-05', 'comingThursday');
  });

  await check('G5 the sample family is made up per language: each language\'s names, in its own script, on its page, and no other language\'s names', () => {
    const names = (locale: Locale) => {
      const s = messages[locale].landing.sample;
      // The viewer's own name is a calendar's, which no row shows; the partner's shows in "Eli: done"
      return [s.calendars.partner, s.events.dentist, s.events.swimming, s.events.birthday];
    };
    const script: Record<Locale, RegExp> = { en: /^[A-Za-z’' ]+$/, he: /^[֐-׿ ]+$/, ru: /^[Ѐ-ӿ\u00a0 —]+$/ };
    for (const locale of LOCALES) {
      const text = decodeEntities(pages[locale]);
      for (const name of names(locale)) {
        assert(script[locale].test(name), `${locale}: "${name}" is not in ${locale}'s script`);
        assert(text.includes(name), `${locale}: "${name}" is not on the page`);
      }
      const own = [messages[locale].landing.sample.calendars.self, messages[locale].landing.sample.calendars.partner];
      for (const other of LOCALES.filter((l) => l !== locale)) {
        for (const name of [messages[other].landing.sample.calendars.self, messages[other].landing.sample.calendars.partner]) {
          assert(!own.includes(name) && !textOf(pages[locale]).includes(name), `${locale}: ${other}'s "${name}" is on the page`);
        }
      }
    }
  });

  await check('G6 the truth list over the rendered page in en, he and ru; the JSON-LD from messages (the description, the offer, the features), with the Organization block', () => {
    for (const locale of LOCALES) {
      const html = decodeEntities(pages[locale]);
      for (const [claim, pattern] of [...UNTRUE, ...OFF_SITE]) assert(!pattern.test(html), `${locale}: ${claim}: ${html.match(pattern)?.[0]}`);
      const ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(pages[locale])?.[1] ?? 'null');
      const site = messages[locale].site.jsonLd;
      assert(Array.isArray(ld) && ld[0].description === site.description && ld[0].offers.description === site.offer && show(ld[0].featureList) === show(site.features), `${locale}: the JSON-LD ${show(ld?.[0])?.slice(0, 200)}`);
      assert(ld[1]['@type'] === 'Organization' && ld[1].url === 'https://zehayom.app', `${locale}: the Organization block`);
      assert(ld[0].url === { en: 'https://zehayom.app', he: 'https://zehayom.app/he', ru: 'https://zehayom.app/ru' }[locale], `${locale}: the app's url ${ld[0].url}`);
    }
  });

  await check('G7 the look: the palette\'s text keeps 4.5:1 and its marks 3:1 in both themes; no hover; every animation only under prefers-reduced-motion: no-preference; the sheet doesn\'t slide', () => {
    const low: string[] = [];
    const TEXT: [string, string][] = [];
    for (const fg of ['--ch-text', '--ch-muted', '--ch-accent']) for (const bg of ['--ch-bg', '--ch-surface', '--ch-section', '--ch-card', '--ch-accent-soft']) TEXT.push([fg, bg]);
    TEXT.push(['--ch-button-text', '--ch-button']);
    for (const theme of ['light', 'dark'] as const) {
      const p = SITE_PALETTE[theme] as Record<string, string>;
      const ratio = (fg: string, bg: string) => contrast(hexRgb(fg), hexRgb(bg));
      for (const [fg, bg] of TEXT) if (ratio(p[fg], p[bg]) < 4.5) low.push(`${theme} ${fg} on ${bg}: ${ratio(p[fg], p[bg]).toFixed(2)}`);
      for (const brand of [BRAND.telegram, BRAND.whatsapp]) {
        if (ratio(BRAND.onBrand, brand) < 4.5) low.push(`${theme} the label on ${brand}: ${ratio(BRAND.onBrand, brand).toFixed(2)}`);
        if (ratio(brand, p['--ch-bg']) < 3) low.push(`${theme} ${brand} on the page: ${ratio(brand, p['--ch-bg']).toFixed(2)}`);
      }
      for (const mark of ['--ch-button', '--ch-accent']) for (const bg of ['--ch-bg', '--ch-surface', '--ch-section']) if (ratio(p[mark], p[bg]) < 3) low.push(`${theme} ${mark} on ${bg}`);
    }
    assert(low.length === 0, show(low));
    const own = SITE_CSS.slice(APP_THEME_CSS.length);
    assert(!/hover/.test(own), 'a hover rule');
    // Every animation of the site's own sheet is inside the no-preference block (or turns one off)
    const outside = own.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, '');
    const animations = [...outside.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1].trim()).filter((v) => v !== 'none');
    assert(animations.length === 0, `animations outside the no-preference block: ${show(animations)}`);
    assert(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*\.site-demo-card \{\s*animation: site-rise/.test(own), 'the hero\'s motion is not in the no-preference block');
    assert(/\.site \.ch-sheet \{[^}]*animation: none;/.test(own), 'the sheet slides');
  });

  await check('G8 the page reads nothing on the server beyond messages, the plan table and the seller\'s details (no Prisma, Redis or early-access switch, in its own files), and is static, rendered again once a day', () => {
    const files = ['app/[locale]/(site)/page.tsx', 'components/site/LandingSections.tsx', 'components/site/HeroDemo.tsx', 'components/site/DemoAgenda.tsx', 'components/site/ReminderPing.tsx', 'components/site/LegalInline.tsx', 'src/site/plans.ts', 'src/site/sample-week.ts', 'src/site/legal.ts', 'src/lib/seller.ts'];
    for (const file of files) {
      const src = readSource(file);
      assert(!/prisma|redis|earlyAdopt|early-adopt|feature-access|subscription-service|cookies\(|headers\(/i.test(src.replace(/^\s*\/\/.*$/gm, '')), `${file} reads the server`);
    }
    assert(revalidate === 86400, `revalidate ${revalidate}`);
  });

  await check('G9 the plans end with "Cancel a payment" linked to the Terms\' #cancel, with the four ways next to it: /paysupport as plain text, the email linked, the address and the phone (or "to be added" while missing)', async () => {
    const { SELLER } = await load('src/lib/seller.ts');
    const cancelHtml = (html: string) => {
      const plans = html.slice(html.indexOf('id="plans"'), html.indexOf('id="founder-title"'));
      return plans.slice(plans.indexOf('<div class="site-cancel">'));
    };
    for (const locale of LOCALES) {
      const m = messages[locale];
      const block = cancelHtml(pages[locale]);
      assert(block.startsWith('<div class="site-cancel">'), `${locale}: no cancel block in the plans`);
      const href = locale === 'en' ? '/terms#cancel' : `/${locale}/terms#cancel`;
      assert(block.includes(`<a class="site-cancel-link" href="${href}">${m.landing.plans.cancel.link}</a>`), `${locale}: the link ${block.slice(0, 200)}`);
      // Clearly labelled: the words name the cancelling, in the page's language
      assert({ en: /^Cancel a payment$/, he: /^ביטול /, ru: /^Отменить / }[locale].test(m.landing.plans.cancel.link) && m.site.footer.cancel === m.landing.plans.cancel.link, `${locale}: the label ${m.landing.plans.cancel.link}`);
      const ways = [...block.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => x[1]);
      assert(ways.length === 4, `${locale}: ${ways.length} ways`);
      assert(ways[0].includes('<bdi dir="ltr">/paysupport</bdi>') && !/<a[^>]*paysupport/.test(ways[0]), `${locale}: /paysupport ${ways[0]}`);
      // No command or @handle anywhere on the page (the cancel ways and the footer included) outside its isolate
      assert(strayLtrTokens(pages[locale]).length === 0, `${locale}: not kept left to right: ${show(strayLtrTokens(pages[locale]))}`);
      assert(ways[1].includes(`<a href="mailto:${SELLER.email}" dir="ltr">${SELLER.email}</a>`), `${locale}: the email ${ways[1]}`);
      for (const [i, field] of [[2, 'postalAddress'], [3, 'phone']] as const) {
        const words = decodeEntities(textOf(ways[i]));
        assert(SELLER[field] ? words.includes(SELLER[field]) : words.includes(m.legal.sellerMissing), `${locale}: the ${field} way reads ${words}`);
      }
    }
    const real = { postalAddress: SELLER.postalAddress, phone: SELLER.phone };
    try {
      Object.assign(SELLER, { postalAddress: 'רחוב הדוגמה 1, תל אביב', phone: '+972 50-000-0000' });
      for (const locale of LOCALES) {
        const block = cancelHtml(await page(locale));
        assert(block.includes('<bdi>רחוב הדוגמה 1, תל אביב</bdi>') && block.includes('<a href="tel:+972500000000" dir="ltr">+972 50-000-0000</a>') && !block.includes('site-legal-missing'), `${locale}: the ways once given ${block}`);
      }
    } finally {
      Object.assign(SELLER, real);
    }
  });

  await check('G10 a Pro feature says so: adding from the chat or a file, questions, reminders (reminders by zman too) carry the plan\'s tag from the plan table, and nothing else does; Send a copy and asking from another chat are tagged Telegram; How it works step 2 ends with Pro and the trial\'s days; the tag follows the table (Basic\'s name when Basic gets reminders, none when Free gets voice)', async () => {
    const tagged = (html: string) => {
      const features = html.slice(html.indexOf('id="features-title"'), html.indexOf('id="channels-title"'));
      const out: string[] = [];
      for (const m of features.matchAll(/<h3 id="features-(\w+)" class="site-group-title">([\s\S]*?)<\/h3>|<li class="site-list-row">([\s\S]*?)<\/li>/g)) {
        const tags = [...(m[2] ?? m[3]).matchAll(/<span class="site-tag">([^<]*)<\/span>/g)].map((x) => x[1]);
        const name = m[1] ? `group:${m[1]}` : decodeEntities(textOf(m[3])).slice(0, 24);
        if (tags.length) out.push(`${name}=${tags.join('+')}`);
      }
      return out;
    };
    for (const locale of LOCALES) {
      const m = messages[locale].landing;
      const tg = m.features.telegramTag;
      const pro = m.plans.pro.name;
      const zman = m.features.jewish.zmanReminders.slice(0, 24);
      const [photo, change] = ['photo', 'change'].map((k) => m.features.adding[k].slice(0, 24));
      const [notes, copy] = ['partnerNotes', 'sendCopy'].map((k) => m.features.calendar[k].slice(0, 24));
      const ask = m.features.asking.askInChat.slice(0, 24);
      assert(show(tagged(pages[locale])) === show([`${notes}=${tg}`, `${copy}=${tg}`, `${zman}=${tg}+${pro}`, `group:adding=${pro}`, `${change}=${tg}`, `${photo}=${tg}`, `group:asking=${pro}`, `${ask}=${tg}`, `group:reminders=${tg}+${pro}`]), `${locale}: the tags ${show(tagged(pages[locale]))}`);
      const step2 = nodeRequire('next-intl').createTranslator({ locale, messages: messages[locale] })('landing.how.step2.body', { days: 14 });
      assert(decodeEntities(pages[locale]).includes(`<p>${step2}</p>`) && step2.includes('Pro') && step2.includes('14'), `${locale}: step 2 ${step2}`);
    }
    try {
      plans.BASIC.limits.reminders = true;
      plans.FREE.limits.voiceEvents = true;
      for (const locale of LOCALES) {
        const m = messages[locale].landing;
        const got = tagged(await page(locale));
        assert(got.includes(`group:reminders=${m.features.telegramTag}+${m.plans.basic.name}`) && !got.some((x) => x.startsWith('group:adding')), `${locale}: the tags with another table ${show(got)}`);
      }
    } finally {
      restorePlans();
    }
  });

  await check('G11 the Jewish calendar group says what needs Settings: the line under its list names Settings\' own calendar setting and its Jewish choice (the zmanim button, holidays in the summaries, the pause), and the pause reads as optional', () => {
    for (const locale of LOCALES) {
      const m = messages[locale];
      const html = decodeEntities(pages[locale]);
      const group = html.slice(html.indexOf('<h3 id="features-jewish"'), html.indexOf('<h3 id="features-adding"'));
      const note = /<\/ul><p class="site-group-note">[\s\S]*?<span>([^<]*)<\/span><\/p><\/section>/.exec(group)?.[1];
      assert(note === m.landing.features.jewish.setting, `${locale}: the line under the Jewish calendar group ${show(note)}`);
      const lower = (note ?? '').toLowerCase();
      assert(lower.includes(m.settings.culture.label.toLowerCase()) && lower.includes(m.settings.culture.jewish.toLowerCase()), `${locale}: the line doesn't name Settings' "${m.settings.culture.label}" and "${m.settings.culture.jewish}": ${note}`);
      assert({ en: /optional/i, he: /^אפשר להפעיל/, ru: /^По желанию/ }[locale].test(m.landing.features.jewish.pause), `${locale}: the pause doesn't read as optional: ${m.landing.features.jewish.pause}`);
    }
  });

  await check('G12 the sample week is never on Yom Tov (Israel): a coming Thursday or Friday that is one moves the week on, as often as it takes; any other week is the coming one', () => {
    const words = sampleWords(nodeRequire('next-intl').createTranslator({ locale: 'en', messages: messages.en }));
    // [now (Israel noon), the Thursday the week must be on]: Pesach I on a Thursday; Shavuot on the Friday; Rosh
    // Hashana on Thursday and Friday; Sukkot I and then Shemini Atzeret on two Thursdays running; an ordinary week
    const cases: [string, string][] = [
      ['2027-04-18', '2027-04-29'],
      ['2027-06-07', '2027-06-17'],
      ['2028-09-18', '2028-09-28'],
      ['2028-10-02', '2028-10-19'],
      ['2026-10-29', '2026-11-05'],
    ];
    for (const [today, want] of cases) {
      const week = buildSampleWeek(words, new Date(`${today}T09:00:00Z`));
      const [thursday, friday] = week.agenda.entries.map((e: Row) => e.date);
      assert(week.thursday === want && thursday === want, `from ${today}: the week is on ${week.thursday}, want ${want}`);
      assert(new Date(`${friday}T12:00:00Z`).getTime() - new Date(`${thursday}T12:00:00Z`).getTime() === 86_400_000, `from ${today}: Friday ${friday}`);
      assert(week.agenda.today === today && week.agenda.end > friday, `from ${today}: today ${week.agenda.today}, end ${week.agenda.end}`);
      assert(week.dentist.start.startsWith(want), `from ${today}: the dentist on ${week.dentist.start}`);
    }
  });

  await check('G13 the reminder buttons the landing names in Hebrew and Russian are the ping\'s real ones (Done, and the 15-minute, hour and tomorrow snoozes): every quoted name in How it works, the features and the channel table', () => {
    for (const locale of ['he', 'ru'] as const) {
      const m = messages[locale];
      const real = Object.values(m.bot.nativeReminders.buttons as Record<string, string>).map(bot);
      const lines = [m.landing.how.step3.body, m.landing.features.reminders.doneSnooze, m.landing.channels.rows.reminders.telegram];
      for (const line of lines) {
        const quoted = [...line.matchAll(locale === 'he' ? /״([^״]+)״/g : /«([^»]+)»/g)].map((x) => x[1]);
        const buttons = quoted.filter((q) => !/תזכיר|напомни/.test(q) && q !== m.common.appName); // the brand's own name is quoted in Hebrew too
        assert(buttons.length >= 2 && buttons.every((b) => real.includes(b)), `${locale}: ${show(buttons)} are not all the ping's buttons ${show(real)}: ${line}`);
        assert(real.every((b) => buttons.includes(b)), `${locale}: not every button of the ping is named: ${line}`);
      }
    }
  });

  await check('G14 the Jewish calendar group\'s list ends with a row that links to the zmanim pages (/zmanim in the page\'s language) in its own words, right before the Settings line', () => {
    for (const locale of LOCALES) {
      const html = pages[locale];
      const group = html.slice(html.indexOf('<h3 id="features-jewish"'), html.indexOf('<h3 id="features-adding"'));
      const row = /<li class="site-list-row site-list-row-link">((?:(?!<\/li>)[\s\S])*)<\/li><\/ul><p class="site-group-note">/.exec(group)?.[1];
      assert(row !== undefined, `${locale}: no zmanim row at the end of the list`);
      const link = attrs(row, 'a').find((a) => attr(a, 'class') === 'site-list-link');
      const want = `${locale === 'en' ? '' : `/${locale}`}/zmanim`;
      assert(link && decodeEntities(attr(link, 'href') ?? '') === want, `${locale}: the row's link ${link}`);
      assert(textOf(row) === messages[locale].landing.features.jewish.zmanimPages, `${locale}: the row's words ${textOf(row)}`);
    }
  });

  await check('G15 the day\'s circle: between How it works and What it does, its title and words, one link to /zman for a screen reader and the picture as the same link, hidden from it; the ring in the drawing\'s colours by the hour, light and dark, mirrored in Hebrew only; the four names; no time, no city; the sun moves only with the page\'s scroll and only when motion is allowed', async () => {
    const { lineAt, hex } = await load('src/lib/zman-levels/colours.ts');
    const { ZMAN_DAY, ZMAN_DOTS } = await load('src/site/zman-day.ts');
    for (const locale of LOCALES) {
      const m = messages[locale];
      const all = pages[locale];
      const html = decodeEntities(all.slice(all.indexOf('<section id="zmanim"'), all.indexOf('id="features-title"')));
      assert(all.indexOf('id="how-title"') < all.indexOf('<section id="zmanim"') && html.length > 0, `${locale}: the circle is not after How it works`);
      for (const line of [m.zmanimSite.link.title, m.landing.circle.body, m.landing.circle.open]) assert(textOf(html).includes(line), `${locale}: no "${line}"`);
      const links = attrs(html, 'a');
      const want = `${locale === 'en' ? '' : `/${locale}`}/zman`;
      assert(links.length === 2 && links.every((a) => attr(a, 'href') === want), `${locale}: the links ${show(links)}`);
      const hidden = links.filter((a) => attr(a, 'aria-hidden') === 'true');
      assert(hidden.length === 1 && attr(hidden[0], 'tabindex') === '-1' && /site-zman-picture/.test(hidden[0]), `${locale}: the picture's link ${show(hidden)}`);
      const names = m.calendarHome.zmanim.levels.names;
      const labels = [...html.matchAll(/<span class="site-zman-name site-zman-(\w+)">([^<]*)<\/span>/g)].map((x) => `${x[1]}=${x[2]}`);
      assert(show(labels) === show([`top=${names.CHATZOT}`, `rise=${names.NETZ}`, `set=${names.SHKIA}`, `low=${names.CHATZOT_HALAYLA}`]), `${locale}: the names ${show(labels)}`);
      // A day like any other: a time or a city on it would be wrong for most who read it
      assert(!/\d{1,2}:\d{2}/.test(textOf(html)), `${locale}: a time in the picture: ${textOf(html)}`);
      const ring = (name: string) => new RegExp(`${name}:\\s*conic-gradient\\(([^)]*)\\)`).exec(html)?.[1] ?? '';
      for (const [name, dark] of [['--zman-ring', 0], ['--zman-ring-dark', 1]] as const) {
        const stops = new Map([...ring(name).matchAll(/(#[0-9a-f]{6}) ([\d.]+)deg/g)].map((x) => [Number(x[2]), x[1]]));
        for (const [deg, hour] of [[0, 0], [360, 0], [180, 12]]) assert(stops.get(deg) === hex(lineAt(hour * 3600, ZMAN_DAY, dark)) || (deg === 180 && !stops.has(180)), `${locale} ${name}: at ${deg} deg ${stops.get(deg)}`);
        assert(stops.size >= 20, `${locale} ${name}: ${stops.size} stops`);
      }
      assert((html.match(/<circle class="site-zman-dot"/g) ?? []).length === ZMAN_DOTS.length, `${locale}: the dots`);
      const dawnX = Number(/<circle class="site-zman-dot" cx="(-?[\d.]+)"/.exec(html)?.[1]);
      assert(locale === 'he' ? dawnX > 0 : dawnX < 0, `${locale}: the dawn's dot is on the wrong side (${dawnX})`);
      assert(/class="site-zman-dial( is-mirrored)?"/.exec(html)?.[1] === (locale === 'he' ? ' is-mirrored' : undefined), `${locale}: the mirror`);
      const now = Number(/--zman-now:\s*(-?[\d.]+)deg/.exec(html)?.[1]);
      const from = Number(/--zman-from:\s*(-?[\d.]+)deg/.exec(html)?.[1]);
      assert(locale === 'he' ? now < 0 && from > 0 : now > 0 && from < 0, `${locale}: the sun goes from ${from} to ${now} deg`);
    }
    const own = SITE_CSS.slice(APP_THEME_CSS.length);
    const still = /@media \(prefers-reduced-motion: no-preference\) \{\n  @supports \(animation-timeline: view\(\)\) \{[\s\S]*?animation: site-zman-day[\s\S]*?animation-timeline: view\(\);/.test(own);
    assert(/\.is-mirrored \.site-zman-ring \{\s*transform: scaleX\(-1\);/.test(own), 'the ring is not mirrored');
    // Seen in Chrome (2026-12-27): with overflow hidden the picture itself was the timeline's scroller, and the sun never moved
    const body = (selector: string) => new RegExp(`\\n\\.${selector} \\{([^}]*)\\}`).exec(own)?.[1] ?? '';
    assert(/overflow:\s*clip;/.test(body('site-zman-picture')), 'the picture is a scroll container: the sun\'s timeline follows it and not the page');
    for (const part of ['site-zman-dial', 'site-zman-arm']) assert(body(part) && !/overflow/.test(body(part)), `.${part} is a scroll container`);
    assert(still && (own.match(/site-zman-day/g) ?? []).length === 2, 'the sun\'s way is not tied to the scroll, inside the no-preference block');
  });

  await check('G16 Questions: the sample question and its answer as a chat, the answer naming the dentist\'s own day of the week and hours (the card\'s and the Agenda\'s), and its caption', () => {
    for (const locale of LOCALES) {
      const m = messages[locale];
      const all = decodeEntities(pages[locale]);
      const group = all.slice(all.indexOf('<h3 id="features-asking"'), all.indexOf('<h3 id="features-reminders"'));
      const chat = /<figure class="site-ask">([\s\S]*?)<\/figure>/.exec(group)?.[1] ?? '';
      const week = buildSampleWeek(sampleWords(nodeRequire('next-intl').createTranslator({ locale, messages: m })));
      // The day as the bot writes it: the weekday and the date
      const weekday = { en: 'Thursday', he: 'יום חמישי', ru: 'четверг' }[locale];
      const day = `${weekday}${locale === 'ru' ? ',' : ''} ${week.thursday.slice(8, 10)}.${week.thursday.slice(5, 7)}`;
      const [q, a, caption] = [m.landing.sample.question, m.landing.sample.answer.replace('{day}', day), m.landing.demo.askCaption];
      assert(chat.indexOf(q) !== -1 && chat.indexOf(q) < chat.indexOf(a) && chat.indexOf(a) < chat.indexOf(caption), `${locale}: the chat ${textOf(chat)}`);
      assert(/site-bubble-out[^>]*>[^<]*</.test(chat) && /site-bubble-in/.test(chat), `${locale}: the two bubbles`);
      const hours = eventCardWhen(new Date(week.dentist.start), new Date(week.dentist.end), locale, week.agenda.tz).time.match(/\d{2}:\d{2}/g) ?? [];
      assert(hours.length === 2 && hours.every((x: string) => a.includes(x)), `${locale}: the answer's hours, want ${show(hours)}: ${a}`);
      assert(a.includes(day) && new Date(`${week.thursday}T12:00:00Z`).getUTCDay() === 4, `${locale}: the answer's day: ${a}`);
    }
  });

  await check('G17 the channel table: every row\'s words on the page; typing and forwarding adds on both and changes on Telegram only, questions on both, and a WhatsApp summary comes in full within 24 hours of a message', () => {
    for (const locale of LOCALES) {
      const rows = messages[locale].landing.channels.rows as Record<string, Row>;
      const table = decodeEntities(pages[locale].slice(pages[locale].indexOf('<table class="site-table"'), pages[locale].indexOf('</table>')));
      const cells = Object.fromEntries(
        [...table.matchAll(/<tr role="row"><th scope="row" role="rowheader">([^<]*)<\/th>([\s\S]*?)<\/tr>/g)].map((x) => [x[1], [...x[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => textOf(c[1]).trim())]),
      );
      assert(show(Object.keys(cells).sort()) === show(Object.values(rows).map((r) => r.label).sort()), `${locale}: the rows ${show(Object.keys(cells))}`);
      const { yes, no } = messages[locale].landing.channels;
      assert(show(cells[rows.text.label]) === show([rows.voice.telegram, rows.voice.whatsapp]), `${locale}: typing ${show(cells[rows.text.label])}`);
      assert(show(cells[rows.ask.label]) === show([yes, yes]) && show(cells[rows.photo.label]) === show([yes, no]), `${locale}: asking and photos`);
      assert(rows.summaries.whatsapp.includes('24'), `${locale}: the summary on WhatsApp ${rows.summaries.whatsapp}`);
    }
  });

  await check('G18 an address that is no language (a scanner\'s /.env, /i.php: a path with a dot passes the language step by, so the page is drawn beside the layout that answers 404) draws without throwing, and so stays a 404 (it was a 500, 2026-12-27)', async () => {
    for (const asked of ['.env', 'i.php', 'wp-login.php', 'x_y']) {
      const el = (await LandingPage({ params: Promise.resolve({ locale: asked }) })) as ReactElement;
      const intl = h(NextIntlClientProvider, { locale: 'en', timeZone: 'Asia/Jerusalem', messages: { site: messages.en.site } } as never, el) as unknown as ReactElement;
      const html = await render(h(AppRouterContext.Provider, { value: router }, intl));
      assert(html.includes('id="features-asking"'), `${asked}: the page is not drawn whole`);
    }
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
