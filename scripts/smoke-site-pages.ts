// Smoke test for the public site's other pages (plan docs/superpowers/plans/2026-10-29-public-website.md, Task 5; spec
// 2026-10-28-public-website §3.3, §7).
//
//  - P1 /how-it-works is gone: a permanent redirect to the landing's #how in the visitor's language, in one hop (English
//    unprefixed, /en/how-it-works too, Hebrew and Russian to their own landing), for every locale of i18n/routing.ts;
//    the page and its messages (howItWorksPage) are gone.
//  - P2 the blog's index and post in en, he and ru: the site's chrome, the post's title, the byline from messages, the
//    way back to the blog, and at the end the two start buttons (one class list, Telegram first) with the honest line;
//    no emoji, no early access, no inline start links left in the post.
//  - P3 Privacy and Terms in en, he and ru: the title, a real "last updated" date in the page's language, and the
//    approved text's sections (its `##` headings), in its order, each with its id and heading; the same sections and
//    the same shape of blocks (paragraphs, lists, nested lists, sub-headings) in every language; the anchors other pages
//    link to (/terms#cancel on an h3, /privacy#google); every mark drawn (bold, code, links), none left raw; addresses
//    and "Privacy Policy" linked, the bot's /paysupport and /feedback plain text kept left to right; the seller's
//    details from src/lib/seller.ts (the same arguments in every language, the "to be added" words for a missing one,
//    the value, linked where it is an email or a phone, once given).
//  - P4 the share page in en, he and ru: the site's chrome, its words from messages (the Copy label too), the three
//    messages, the QR codes and the three links; kept out of search.
//  - P5 a page that doesn't exist under the site (a blog post) gets the site's own 404, in the page's language, with the
//    way home.
//  - P6 the share page's Copy in real React on the fake DOM: Copied when the copy works, and the failure words from
//    messages (logged) when there is no clipboard or it refuses.
//  - P7 the Privacy Policy and the Terms cover the public zmanim pages (spec 2026-10-30-public-zmanim §7), in en, he and
//    ru: the age and account rules are for the bots and the web app, and anyone may use the public pages; a city page's
//    times are for the city's centre; a page's address (its city, day and custom) reaches the host with the IP address,
//    the server counts each address's requests for a minute in memory, and a visit makes no account or profile; the
//    nearest city is found on the device and only that city's page is requested; the Privacy Policy's age rule names
//    the bots and the web app too.
//
// The pages run as Next runs them on the server (the page as a function, next-intl's server API over the real
// messages). No network, no DB.
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/run-smoke.sh scripts/smoke-site-pages.ts

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createElement as h, type ReactElement } from 'react';
import { assert, check, decodeEntities, EMOJI, finish, LOCALES, load, messages, OFF_SITE, RAW_KEY, request, render, ROOT, show, signUpEnv, stub, stubNoRedis, stubIntlServer, stubMdx, strayLtrTokens, textOf, UNTRUE, type Locale, type Row } from './lib/site-harness';

const nodeRequire = createRequire(__filename);
const { NextIntlClientProvider } = nodeRequire('next-intl');
const { AppRouterContext } = nodeRequire('next/dist/shared/lib/app-router-context.shared-runtime');
const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} };

const PRIVACY_SECTIONS = ['who', 'required', 'keep', 'notKeep', 'sensitive', 'use', 'google', 'processors', 'partner', 'cookies', 'retention', 'rights', 'euUk', 'children', 'security', 'changes', 'contact'];
const TERMS_SECTIONS = ['about', 'operator', 'service', 'eligibility', 'account', 'plans', 'ai', 'delivery', 'fairUse', 'suspension', 'changes', 'liability', 'law', 'contact'];
const POST = 'why-i-built-famcal';

const attrs = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'))].map((m) => m[1]);
const attr = (a: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(a)?.[1];
const prefix = (l: Locale) => (l === 'en' ? '' : `/${l}`);

async function main() {
  stubIntlServer();
  // The page reads no Redis (it imports the client only through the sign-up switch's modules)
  stubNoRedis();
  // notFound() as Next throws it; the page's own call is what the check sees
  class NotFound extends Error {}
  stub(nodeRequire.resolve('next/navigation'), { ...nodeRequire('next/navigation'), notFound: () => { throw new NotFound('NEXT_NOT_FOUND'); } });
  stubMdx();

  const wrap = (locale: Locale, el: ReactElement) =>
    render(h(AppRouterContext.Provider, { value: router }, h(NextIntlClientProvider, { locale, timeZone: 'Asia/Jerusalem', messages: { site: messages[locale].site } } as never, el) as unknown as ReactElement));
  const page = async (rel: string, locale: Locale, extra: Row = {}) => {
    request.locale = locale;
    const { default: Page } = await load(rel);
    const el = (await Page({ params: Promise.resolve({ locale, ...extra }) })) as ReactElement;
    return wrap(locale, el);
  };
  const common = (locale: Locale, html: string, where: string) => {
    assert(html.includes('class="site-header"') && html.includes('class="site-footer"'), `${where} ${locale}: not in the site's chrome`);
    assert(!EMOJI.test(html.replace(/https:\/\/wa\.me\/[^"\s]+/g, '')), `${where} ${locale}: an emoji: ${html.match(EMOJI)?.[0]}`);
    const text = decodeEntities(html);
    // The legal texts may name what the site's own copy never offers (OFF_SITE)
    const legal = where === 'privacy' || where === 'terms';
    for (const [claim, pattern] of [...UNTRUE, ...(legal ? [] : OFF_SITE)]) assert(!pattern.test(text), `${where} ${locale}: ${claim}: ${text.match(pattern)?.[0]}`);
    assert(!RAW_KEY.test(textOf(html).replace(/famcal\.bot|t\.me\/\S+|wa\.me\/\S+/g, '')), `${where} ${locale}: a raw key`);
  };

  await check('P1 /how-it-works: a permanent redirect to the landing\'s #how per language in one hop (English unprefixed, /en too), for every locale; the page and its messages are gone', async () => {
    const config = nodeRequire(path.join(ROOT, 'next.config.js'));
    const redirects: Row[] = await config.redirects();
    const { routing } = await load('i18n/routing.ts');
    const want = (from: string) => {
      for (const r of redirects) {
        const pattern = new RegExp(`^${r.source.replace(/:locale\(([^)]+)\)/, '(?<locale>$1)')}$`);
        const m = pattern.exec(from);
        if (m) return { to: r.destination.replace(':locale', m.groups?.locale ?? ''), permanent: r.permanent };
      }
      return null;
    };
    for (const locale of routing.locales as Locale[]) {
      const paths = locale === 'en' ? ['/how-it-works', '/en/how-it-works'] : [`/${locale}/how-it-works`];
      for (const from of paths) {
        const r = want(from);
        const to = locale === 'en' ? '/#how' : `/${locale}#how`;
        assert(r && r.to === to && r.permanent === true, `${from} → ${show(r)}, want ${to} (permanent)`);
      }
    }
    assert(!fs.existsSync(path.join(ROOT, 'app/[locale]/(site)/how-it-works')), 'the page is still there');
    for (const locale of LOCALES) assert(!('howItWorksPage' in messages[locale]), `${locale}: howItWorksPage is still in messages`);
  });

  await check('P2 the blog in en, he and ru: the index lists the post; the post has its title, the byline from messages, the way back, and ends with the start buttons (one class list: Telegram, WhatsApp, then Use in the browser to the page language\'s /signin only while a new person can sign up) and the honest line; no inline start links', async () => {
    const { getPostBySlug } = await load('src/lib/blog.ts');
    signUpEnv('off');
    for (const locale of LOCALES) {
      const post = getPostBySlug(POST, locale);
      const index = await page('app/[locale]/(site)/blog/page.tsx', locale);
      common(locale, index, 'blog');
      assert(decodeEntities(index).includes(post.title) && attrs(index, 'a').some((a) => attr(a, 'href') === `${prefix(locale)}/blog/${POST}`), `${locale}: the index has no link to the post`);
      const html = await page('app/[locale]/(site)/blog/[slug]/page.tsx', locale, { slug: POST });
      common(locale, html, 'post');
      const text = decodeEntities(textOf(html));
      const b = messages[locale].blog;
      assert(text.includes(post.title) && text.includes(b.byline.replace('{author}', post.author)), `${locale}: the title and byline`);
      assert(attrs(html, 'a').some((a) => attr(a, 'href') === `${prefix(locale)}/blog`) && text.includes(b.backToBlog), `${locale}: the way back`);
      const cta = html.slice(html.indexOf('<aside class="site-cta"'));
      // Sign-up off: the two start buttons alone, and no browser button on the page
      const closed = attrs(cta, 'a').filter((a) => attr(a, 'class') === 'site-start');
      assert(show(closed.map((a) => attr(a, 'data-channel'))) === show(['telegram', 'whatsapp']) && !/data-channel="browser"/.test(html), `${locale}: the post's start buttons with sign-up off ${show(closed)}`);
      // Google with no Resend opens no sign-up either (web sign-up spec §2.10); email codes with Turnstile, or Google with Resend, do
      for (const [state, open] of [['google-no-mail', false], ['email', true], ['google', true]] as const) {
        signUpEnv(state);
        try {
          const end = (await page('app/[locale]/(site)/blog/[slug]/page.tsx', locale, { slug: POST })).split('<aside class="site-cta"')[1] ?? '';
          const starts = attrs(end, 'a').filter((a) => attr(a, 'class') === 'site-start');
          assert(show(starts.map((a) => attr(a, 'data-channel'))) === show(open ? ['telegram', 'whatsapp', 'browser'] : ['telegram', 'whatsapp']), `${state} ${locale}: the post's start buttons ${show(starts)}`);
          if (open) assert(attr(starts[2], 'href') === `${prefix(locale)}/signin` && decodeEntities(end).includes(messages[locale].site.cta.browser), `${state} ${locale}: Use in the browser ${starts[2]}`);
        } finally {
          signUpEnv('off');
        }
      }
      assert(decodeEntities(cta).includes(messages[locale].site.cta.honest) && decodeEntities(cta).includes(b.tryFamcal) && decodeEntities(cta).includes(b.ctaText), `${locale}: the post's end`);
      const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
      assert(!/t\.me\/family_calendar_telegram_bot|wa\.me\//.test(article), `${locale}: a start link left in the post`);
    }
  });

  await check('P3 Privacy and Terms in en, he and ru: the title, the date, the approved sections in order (ids and headings), the same block shapes in every language, the #cancel and #google anchors, every mark drawn, links and plain commands, the seller\'s details', async () => {
    const { LEGAL_UPDATED, linkParts, inlineParts, SELLER_ARGS } = await load('src/site/legal.ts');
    const { SELLER } = await load('src/lib/seller.ts');
    // A block's shape: p (a paragraph), h or h:<id> (a sub-heading), or a list of items (s, or [its items, paragraphs after])
    const item = (i: unknown): unknown => (typeof i === 'string' ? 's' : [(i as Row).items.map(item), ((i as Row).after ?? []).length]);
    const block = (b: unknown): unknown => (typeof b === 'string' ? 'p' : Array.isArray(b) ? b.map(item) : `h${(b as Row).id ? `:${(b as Row).id}` : ''}`);
    const shape = (locale: Locale, doc: string) => JSON.stringify(Object.entries(messages[locale].legal[doc].sections).map(([id, s]) => [id, (s as Row).blocks.map(block)]));
    const strings = (node: unknown, at: string): [string, string][] =>
      typeof node === 'string' ? [[at, node]] : node && typeof node === 'object' ? Object.entries(node).flatMap(([k, v]) => strings(v, `${at}.${k}`)) : [];
    const args = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(' ');
    const article = (html: string) => html.slice(html.indexOf('<article'), html.indexOf('</article>'));
    for (const [doc, ids] of [['privacy', PRIVACY_SECTIONS], ['terms', TERMS_SECTIONS]] as const) {
      assert(/^\d{4}-\d{2}-\d{2}$/.test(LEGAL_UPDATED[doc]) && !Number.isNaN(Date.parse(LEGAL_UPDATED[doc])), `${doc}: the date ${LEGAL_UPDATED[doc]}`);
      const en = Object.fromEntries(strings(messages.en.legal[doc], doc));
      for (const locale of LOCALES) {
        const html = await page(`app/[locale]/(site)/${doc}/page.tsx`, locale);
        common(locale, html, doc);
        const site = messages[locale].site.meta[doc];
        const legal = messages[locale].legal;
        assert(html.includes(`<h1 class="site-h1 site-page-title">${site.title}</h1>`), `${doc} ${locale}: the title`);
        const date = new Date(`${LEGAL_UPDATED[doc]}T12:00:00Z`).toLocaleDateString({ en: 'en-GB', he: 'he-IL', ru: 'ru-RU' }[locale], { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
        assert(decodeEntities(textOf(html)).includes(legal.lastUpdated.replace('{date}', date)), `${doc} ${locale}: the date line`);
        const found = [...html.matchAll(/<section id="([^"]+)" class="site-legal-section"/g)].map((m) => m[1]);
        assert(show(found) === show(ids), `${doc} ${locale}: the sections ${show(found)}, the approved text's ${show(ids)}`);
        for (const id of found) assert(html.includes(`<h2 id="${id}-title" class="site-h3">`), `${doc} ${locale}: ${id} has no heading`);
        assert(shape(locale, doc) === shape('en', doc), `${doc} ${locale}: its sections differ from English's`);
        // The seller's arguments: only SELLER_ARGS, and the same in every string as English's
        for (const [at, text] of strings(legal[doc], doc)) {
          for (const name of args(text).split(' ').filter(Boolean)) assert(SELLER_ARGS.includes(name), `${locale} ${at}: {${name}} is not a seller argument`);
          assert(args(text) === args(en[at] ?? ''), `${locale} ${at}: the arguments [${args(text)}], English has [${args(en[at] ?? '')}]`);
        }
        const body = article(html);
        const text = decodeEntities(textOf(body));
        assert(!/\*\*|`|\]\(|[{}]/.test(text), `${doc} ${locale}: a mark left raw: ${text.match(/.{0,30}(?:\*\*|`|\]\(|[{}]).{0,30}/)?.[0]}`);
        assert(/<li>(?:(?!<\/li>).)*?<ul class="site-legal-list">/.test(body) && body.includes('<strong>'), `${doc} ${locale}: no nested list or no bold`);
        for (const command of ['/feedback', ...(doc === 'terms' ? ['/paysupport'] : [])]) assert(body.includes(`<bdi dir="ltr">${command}</bdi>`), `${doc} ${locale}: ${command} is not plain text kept left to right`);
        // Every command and @handle, each time it appears: inside its isolate, so its slash or @ stays on its own side in Hebrew
        assert(strayLtrTokens(body).length === 0, `${doc} ${locale}: not kept left to right: ${show(strayLtrTokens(body))}`);
        assert(!attrs(body, 'a').some((a) => /paysupport|feedback/.test(attr(a, 'href') ?? '')), `${doc} ${locale}: a bot command became a link`);
        const hrefs = attrs(body, 'a').map((a) => decodeEntities(attr(a, 'href') ?? ''));
        assert(hrefs.includes(`mailto:${SELLER.email}`), `${doc} ${locale}: the email isn't linked`);
        if (doc === 'privacy') {
          assert(hrefs.includes('https://developers.google.com/terms/api-services-user-data-policy'), `privacy ${locale}: the Google policy isn't linked`);
          assert(html.includes('<section id="google" class="site-legal-section"'), `privacy ${locale}: no #google`);
          assert(/<code dir="ltr">__Host-famcal_session<\/code>/.test(body) && /<code dir="ltr">famcal_signin<\/code>/.test(body), `privacy ${locale}: the cookies' names aren't code`);
        } else {
          assert(hrefs.filter((h) => h === `${prefix(locale)}/privacy`).length === 2, `terms ${locale}: "Privacy Policy" is not linked twice to ${prefix(locale)}/privacy: ${show(hrefs)}`);
          const cancel = html.indexOf('<h3 id="cancel" class="site-legal-h3">');
          assert(cancel > html.indexOf('<section id="plans"') && cancel < html.indexOf('<section id="ai"'), `terms ${locale}: no h3#cancel inside the plans`);
          assert(text.includes(SELLER.name[locale]), `terms ${locale}: no seller's name`);
          for (const field of ['postalAddress', 'phone'] as const) {
            if (!SELLER[field]) assert(body.includes(`<span class="site-legal-missing">${legal.sellerMissing}</span>`), `terms ${locale}: no "${legal.sellerMissing}" for the missing ${field}`);
          }
        }
      }
    }
    // Once the owner gives the details: the values on the page, the phone a tap to call, an address isolated; the ID
    // number never (the owner keeps it off the website: the bot shows it where a plan is bought)
    assert(!(SELLER_ARGS as string[]).includes('idNumber'), 'the ID number is a legal text argument: it would reach the website')
    const real = { idNumber: SELLER.idNumber, postalAddress: SELLER.postalAddress, phone: SELLER.phone };
    try {
      Object.assign(SELLER, { idNumber: '012345678', postalAddress: 'רחוב הדוגמה 1, תל אביב', phone: '+972 50-000-0000' });
      for (const locale of LOCALES) {
        const body = article(await page('app/[locale]/(site)/terms/page.tsx', locale));
        assert(body.includes('<bdi>רחוב הדוגמה 1, תל אביב</bdi>'), `terms ${locale}: the address once given`);
        assert(!body.includes('012345678'), `terms ${locale}: the ID number is on the website`);
        assert(body.includes('<a href="tel:+972500000000" dir="ltr">+972 50-000-0000</a>'), `terms ${locale}: the phone once given`);
        assert(!body.includes('site-legal-missing'), `terms ${locale}: "to be added" with every detail given`);
      }
    } finally {
      Object.assign(SELLER, real);
    }
    // Hebrew names the zmanim setting with Settings' own word (its label), in the Privacy Policy and the Terms alike
    const heLegal = JSON.stringify(messages.he.legal);
    const setting = `הגדרת ״${messages.he.settings.zmanim.label}״`;
    assert(!/שיט[הת]/.test(heLegal) && heLegal.split(setting).length - 1 === 4, `he: the zmanim setting is not named "${setting}" in all four places`);
    const parts = linkParts('Write to privacy@zehayom.app or https://zehayom.app/privacy, or t.me/family_calendar_telegram_bot?start=feedback.');
    assert(show(parts.filter((p: Row) => p.href).map((p: Row) => p.href)) === show(['mailto:privacy@zehayom.app', 'https://zehayom.app/privacy', 'https://t.me/family_calendar_telegram_bot?start=feedback']), `the links ${show(parts)}`);
    const kinds = inlineParts('**Email:** {email}, see [Privacy Policy](/privacy), send /paysupport over HTTPS/TLS, `NEXT_LOCALE`.').map((p: Row) => p.kind + (p.name ? `:${p.name}` : ''));
    assert(show(kinds) === show(['strong', 'text', 'arg:email', 'text', 'link', 'text', 'command', 'text', 'code', 'text']), `the marks ${show(kinds)}`);
    const handle = inlineParts('the name (@username), not privacy@zehayom.app').map((p: Row) => `${p.kind}:${p.text}`);
    assert(show(handle) === show(['text:the name (', 'handle:@username', 'text:), not ', 'link:privacy@zehayom.app']), `an @handle ${show(handle)}`);
    let thrown = false;
    try {
      inlineParts('call {nobody}');
    } catch {
      thrown = true;
    }
    assert(thrown, 'an argument that is not the seller\'s passes');
  });

  await check('P4 the share page in en, he and ru: the site\'s chrome, its words from messages, the three messages with a Copy button each, the QR codes and the three links; noindex', async () => {
    const { generateMetadata } = await load('app/[locale]/(site)/share/page.tsx');
    for (const locale of LOCALES) {
      const html = await page('app/[locale]/(site)/share/page.tsx', locale);
      common(locale, html, 'share');
      const s = messages[locale].share;
      const text = decodeEntities(textOf(html));
      for (const key of ['pageTitle', 'pageSubtitle', 'messagesTitle', 'msgShort', 'msgMedium', 'msgParent', 'qrTitle', 'downloadQr', 'botLinkTitle', 'whatsappLinkTitle', 'siteLinkTitle']) assert(text.includes(s[key]), `${locale}: no share.${key}`);
      assert((html.match(new RegExp(`<span aria-live="polite">${s.copy}</span>`, 'g')) ?? []).length === 6, `${locale}: the Copy buttons`);
      assert(html.includes('https://zehayom.app') && html.includes('https://t.me/family_calendar_telegram_bot'), `${locale}: the links`);
      const meta = await generateMetadata({ params: Promise.resolve({ locale }) });
      assert(meta.robots?.index === false && meta.title === messages[locale].site.meta.share.title, `${locale}: the metadata ${show(meta)}`);
      // Kept out of search, so it names no canonical page and no other languages to index
      assert(meta.alternates === undefined, `${locale}: a noindex page with alternates ${show(meta.alternates)}`);
    }
  });

  await check('P5 a post that doesn\'t exist: the page calls notFound(), and the site\'s 404 shows "Page not found" in the page\'s language with the way home', async () => {
    const { default: Post } = await load('app/[locale]/(site)/blog/[slug]/page.tsx');
    const { default: SiteNotFound } = await load('app/[locale]/(site)/not-found.tsx');
    for (const locale of LOCALES) {
      let thrown: unknown = null;
      try {
        await Post({ params: Promise.resolve({ locale, slug: 'no-such-post' }) });
      } catch (err) {
        thrown = err;
      }
      assert(thrown instanceof NotFound, `${locale}: no notFound() for a missing post`);
      request.locale = locale;
      const html = await wrap(locale, (await SiteNotFound()) as ReactElement);
      common(locale, html, '404');
      const text = decodeEntities(textOf(html));
      assert(text.includes(messages[locale].ui.notFound.title) && text.includes(messages[locale].site.notFound.home), `${locale}: the 404's words`);
      const more = html.slice(html.indexOf('<p class="site-more">'));
      assert(attrs(more, 'a').some((a) => attr(a, 'href') === (prefix(locale) || '/')), `${locale}: the way home`);
    }
  });

  await check('P6 the share page\'s Copy (real React, fake DOM): a copy that works says Copied; one that fails (no clipboard, or a refusal) says so, from messages, and logs why', async () => {
    const { installWindow, mount, elements } = await import('./lib/fake-dom');
    // The fake DOM's window and document are global: put back what was there before, so no later page renders in them
    const globals = globalThis as unknown as Row;
    const before = { window: globals.window, document: globals.document, act: globals.IS_REACT_ACT_ENVIRONMENT };
    installWindow();
    const React = nodeRequire('react');
    const { CopyButton } = await load('app/[locale]/(site)/share/ShareClient.tsx');
    assert(/failedLabel: t\('share\.copyFailed'\)/.test(fs.readFileSync(path.join(ROOT, 'app/[locale]/(site)/share/page.tsx'), 'utf8')), 'the page does not pass the failure words');
    const nav = globalThis.navigator as unknown as Row;
    const setClipboard = (value: unknown) => Object.defineProperty(nav, 'clipboard', { value, configurable: true, writable: true });
    const warned: string[] = [];
    const warn = console.warn;
    try {
      console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(' '));
      for (const locale of LOCALES) {
        const s = messages[locale].share;
        for (const [how, clipboard, want] of [
          ['works', { writeText: async () => undefined }, s.copied],
          ['no clipboard', undefined, s.copyFailed],
          ['refused', { writeText: async () => { throw new Error('NotAllowedError (smoke)'); } }, s.copyFailed],
        ] as [string, unknown, string][]) {
          setClipboard(clipboard);
          warned.length = 0;
          const m = mount(h(CopyButton, { text: 'hello', copyLabel: s.copy, copiedLabel: s.copied, failedLabel: s.copyFailed }));
          const button = elements(m.container).find((e) => e.localName === 'button');
          assert(button && button.textContent === s.copy, `${locale} ${how}: the button at first reads ${button?.textContent}`);
          m.click(button);
          await React.act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
          const live = elements(m.container).find((e) => e.getAttribute('aria-live') === 'polite');
          assert(live?.textContent === want, `${locale} ${how}: reads ${show(live?.textContent)}, want ${show(want)}`);
          if (want === s.copyFailed) assert(warned.some((line) => line.includes('[share]')), `${locale} ${how}: the failure is not logged`);
          m.unmount();
        }
      }
    } finally {
      console.warn = warn;
      setClipboard(undefined);
      Object.assign(globals, { window: before.window, document: before.document, IS_REACT_ACT_ENVIRONMENT: before.act });
    }
  });

  await check('P7 the Privacy Policy and the Terms cover the public zmanim pages in en, he and ru: the age and account rules are for the bots and the web app and anyone may use the public pages; a city page\'s times are for its centre; a page\'s address reaches the host with the IP address, the counting is said, and a visit makes no profile; the nearest city is found on the device; the zmanim screen without an account is in each of these, and what opening it in Telegram uses', () => {
    const all = (node: unknown): string[] => (typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(all) : []);
    // Russian binds its one-letter words with a no-break space (smoke-site-truth T6): read here as a plain one
    const read = (locale: Locale, doc: 'privacy' | 'terms', section: string) => all(messages[locale].legal[doc].sections[section]).join(' ').replace(/\u00a0/g, ' ');
    const want: Record<Locale, ['privacy' | 'terms', string, string][]> = {
      en: [
        ['terms', 'eligibility', 'To use the bots or the web app, you must be 18 or older'],
        ['terms', 'eligibility', 'Anyone may use zehayom.app’s public pages, such as the zmanim pages, and the zmanim screen, without an account.'],
        ['terms', 'ai', 'On zehayom.app’s zmanim pages, and on the zmanim screen without an account, they are computed for the centre of each city, so they can differ from the times where you are. **For a halachic time that matters, check a reliable source.**'],
        ['privacy', 'keep', 'The request includes the page’s address: on the zmanim pages, and on the zmanim screen without an account, that is the city, and any day or custom you pick there. To keep automated overuse off the site, our server counts these requests from each IP address, in memory only and for one minute. Visiting the site creates no account or profile. If you open the web app in Telegram without an account, we use your Telegram user id only to check whether you have one, and we don’t keep it.'],
        ['privacy', 'notKeep', 'On the zmanim pages, and on the zmanim screen without an account, the city nearest you is found on your device, and your device’s position isn’t sent to us. We receive only the request for that city.'],
        ['privacy', 'children', 'You must be 18 or older to use the bots or the web app.'],
      ],
      he: [
        ['terms', 'eligibility', 'כדי להשתמש בבוטים או באפליקציית הרשת צריך להיות בגיל 18 ומעלה'],
        ['terms', 'eligibility', 'הדפים הציבוריים של zehayom.app, כמו דפי זמני היום, וגם מסך זמני היום, פתוחים לכולם, גם בלי חשבון.'],
        ['terms', 'ai', 'בדפי זמני היום ב־zehayom.app, ובמסך זמני היום כשאין חשבון, הם מחושבים לפי מרכז העיר, ולכן הם עלולים להיות שונים מהזמנים במקום שבו אתם נמצאים. **זמן הלכתי שחשוב לכם, בדקו מול מקור אמין.**'],
        ['privacy', 'keep', 'הבקשה כוללת את כתובת הדף: בדפי זמני היום, ובמסך זמני היום כשאין חשבון, זו העיר, וגם היום או המנהג שבחרתם שם. כדי להגן על האתר מעומס אוטומטי, השרת שלנו סופר את הבקשות האלה מכל כתובת IP, בזיכרון בלבד ולמשך דקה. ביקור באתר לא יוצר חשבון או פרופיל. אם פותחים את אפליקציית הרשת בטלגרם בלי חשבון, אנחנו משתמשים במזהה המשתמש שלכם בטלגרם רק כדי לבדוק אם יש לכם חשבון, ולא שומרים אותו.'],
        ['privacy', 'notKeep', 'בדפי זמני היום, ובמסך זמני היום כשאין חשבון, העיר הקרובה אליכם מחושבת במכשיר שלכם, והמיקום של המכשיר לא נשלח אלינו. אלינו מגיעה רק הבקשה לזמנים של העיר הזו.'],
        ['privacy', 'children', 'השימוש בבוטים או באפליקציית הרשת מותר רק מגיל 18 ומעלה.'],
      ],
      ru: [
        ['terms', 'eligibility', 'Чтобы пользоваться ботами или веб-приложением, вам должно быть не меньше 18 лет'],
        ['terms', 'eligibility', 'Публичные страницы zehayom.app, например страницы зманим, а также экран зманим открыты для всех, и аккаунт для них не нужен.'],
        ['terms', 'ai', 'На страницах зманим сайта zehayom.app, а без аккаунта и на экране зманим, они рассчитываются для центра каждого города, поэтому могут отличаться от времени там, где вы находитесь. **Важное галахическое время проверяйте по надёжному источнику.**'],
        ['privacy', 'keep', 'В запросе есть адрес страницы: на страницах зманим, а без аккаунта и на экране зманим, это город, а также день или обычай, если вы их выбрали. Чтобы защитить сайт от автоматической перегрузки, наш сервер считает такие запросы с каждого IP-адреса, только в памяти и в течение минуты. Посещение сайта не создаёт ни аккаунта, ни профиля. Если вы открываете веб-приложение в Telegram без аккаунта, мы используем ваш идентификатор пользователя Telegram только для проверки, есть ли у вас аккаунт, и не храним его.'],
        ['privacy', 'notKeep', 'На страницах зманим, а без аккаунта и на экране зманим, ближайший к вам город определяется на вашем устройстве, и координаты устройства нам не отправляются. К нам приходит только запрос для этого города.'],
        ['privacy', 'children', 'Пользоваться ботами или веб-приложением можно только с 18 лет.'],
      ],
    };
    for (const locale of LOCALES) {
      for (const [doc, section, sentence] of want[locale]) assert(read(locale, doc, section).includes(sentence), `${locale} ${doc}.${section}: no "${sentence}"`);
    }
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
