# Rebrand: FamCal → ZeHayom (זה היום), famcal.bot → zehayom.app

Status: draft for the owner's approval, 2026-12-16.

## Why

Appxy's "FamCal: Shared Family Calendar" (App Store since 2016, Android `com.appxy.famcal`) has our name and a similar logo. That blocks store work (the Play app, the Chrome extension) and any trademark. The owner picked **ZeHayom** (Hebrew זה היום) on 2026-12-16. The free trademark search found no ZEHAYOM, ZE HAYOM or live זה היום mark (Israel, WIPO). zehayom.app (Cloudflare) and zehayom.co.il (LiveDNS) were bought the same day.

## Goals

- Every user-facing place says ZeHayom instead of FamCal: bot, Mini App, website, emails, push, images, Google copy calendars, legal texts.
- The site and app live at **https://zehayom.app**. Every old famcal.bot link keeps working through a permanent redirect for at least 180 days.
- Nothing a person set up stops working: Telegram, WhatsApp, Google Calendar connections, reminders, alerts, the Jewish times API keys.
- The cutover is one event: users see the new name, the new logo and the new address together.

## Non-goals

- The logo design itself. It is its own brainstorm and spec, done before the cutover (decision 5).
- The bot's username `family_calendar_telegram_bot` stays. Only its display name, descriptions and photo change.
- Internal names stay: cookie names (`__Host-famcal_session`, `famcal_signin`, `famcalbot_oauth_pending`), localStorage keys, Redis keys, the `'famcal'` calendar source value, the Google copy token `[famcal:<linkId>]` and the `famcalSync` property (existing Google data is matched by them), WhatsApp template names `famcal_notify_*`, the package name, the API key prefix `fcj_`, migrations and code identifiers. Nobody sees them.
- No session handoff across domains. A web session cannot move from famcal.bot to zehayom.app (`__Host-` cookies are bound to one host), so people signed in on the website sign in once more. Telegram Mini App users are not affected (initData, no cookie).
- Payments (parked), marketing (paused), the Play app and the extension (after this).

## Decisions (owner to confirm; recommendation first)

1. **How the name is written.** English: ZeHayom (capital H, owner 2026-12-16). Hebrew: זה היום in Hebrew script, written as ״זה היום״ where a sentence would otherwise read as the plain words, and reworded where even that reads badly. The Hebrew text must read as native Hebrew, not a word swap. Russian: Latin "ZeHayom", undeclined, with the NBSP rules FamCal has now. This avoids a Cyrillic spelling (Зехайом echoes хаять; Зеайом is unclear).
2. **Addresses.** zehayom.app is the one canonical address. www.zehayom.app → zehayom.app. zehayom.co.il and www.zehayom.co.il → https://zehayom.app/he. All of these are Cloudflare redirect rules: Railway holds only famcal.bot and zehayom.app.
3. **The old domain.** From the cutover, famcal.bot answers every request with a redirect to the same path and query on zehayom.app. The redirect is set in code, in next.config.js, matched on the host. Three paths are exempt and keep being served on famcal.bot:
   - `/api/webhook`: Telegram and Meta do not follow redirects. They move later (see After the cutover).
   - `/sw.js`: existing browser notifications keep arriving through the famcal.bot service worker.
   - `/api/v1/*`: the Jewish times API, for apps not yet moved to the new base URL.

   The redirect is temporary (307) for the first 7 days, then permanent (308). Browsers and Google cache a permanent redirect, so a rollback during the first week stays possible. Search Console's Change of Address waits for the permanent switch. (Permanent since 2026-12-31, owner's yes; as a 301 and not a 308, because 301 is the status the Change of Address tool names. The exempt paths did not change.) No other path is exempt. A sign-in or Google consent that was in progress on famcal.bot at the cutover minute fails once and the person starts again: its cookie belongs to the old host.

   famcal.bot expires 2027-02-02. It must be renewed in January for a year (owner) and kept at least one year.
4. **Google copy calendars.** Every existing "FamCal · <name>" calendar in people's Google accounts is renamed to "ZeHayom · <name>" (Hebrew users: "זה היום · <name>"), with its description, through the existing `renameCopyCalendar` (`calendars.patch`). The `[famcal:<linkId>]` token stays. The rename reaches every link, including one whose Google access is dead today, as soon as that link works again. Whether it runs as one pass or lazily from the copy worker is the builder's call.
5. **Order.** The new logo comes first, as its own brainstorm with mockups. Then the one cutover with name, logo and address together. Google's brand check covers the name, the logo and the links in one review, and the bot photo, icons and Google's consent screen change once.
6. **Telling people.** Each Telegram user gets one short message after the cutover: FamCal is now ZeHayom (זה היום), nothing else changes. Without it, the bot's new display name would appear in their chat list unexplained.
   - It goes to every user with a Telegram chat. A blocked or unreachable chat is handled like every other send.
   - A per-user marker makes sure it is sent once, even across restarts. It is paced within Telegram's limits and asks `isPaused(user, at, 'rename-notice')`.
   - It is skipped for WhatsApp (proactive sends must be templates) and for push-only accounts.

## Accepted side effects

- **Google during its review.** If Google accepts the new redirect URIs only after a review (the gate below fails), the cutover still goes ahead. New Google Calendar connections and Google sign-ins then don't work for Google's 2-3 business days. Existing connections keep syncing, because their tokens don't depend on the address. Waiting would not help: Google's review checks the new homepage, which only exists after the cutover.
- **WhatsApp lags.** The display name and any template text that names FamCal change on Meta's review schedule, so WhatsApp can say FamCal for a few days. Its in-chat replies come from messages and switch at the cutover.
- **Per-device preferences reset.** localStorage is per address, so the Mini App and the site forget their remembered home view and a dismissed connect banner once. They reset silently.

## What changes in the product

### Name (user-facing copy, all three languages)

- messages/*.json: about 230-260 lines each, including the "Ask FamCal" feature, the built-in calendar kind ("FamCal calendar" / יומן FamCal), the Stars invoice title, share texts, the sign-in email (subject, body, footer "FamCal · famcal.bot") and the welcome texts.
- Site metadata: `siteName`, title template `%s | FamCal`, authors and creator (`src/site/seo.ts`, `app/[locale]/(site)/layout.tsx`). OG images are rebuilt.
- `app/manifest.ts`: name and short_name are ZeHayom. `public/sw.js`: `FALLBACK_TITLE`.
- Images: the summary card draws `famcal.bot` (`src/services/summary-card.tsx:136`), which becomes zehayom.app. The share-story widget link is `app/[locale]/(app)/share-story/page.tsx:75`. QR download filenames become `zehayom-qr-*.png`.
- Model prompts that name the product: `src/prompts/ask-in-chat.ts` (2) and `src/services/voice/gemini-voice.ts` (6, the reminder rules). This is a word swap with no change of meaning. The voice show's golden is unaffected: it has no brand.
- Email sender: `ZeHayom <signin@zehayom.app>`. Reply-To and the privacy address are `privacy@zehayom.app` (`src/lib/seller.ts`, `src/services/web-signin/email-send.ts`).
- MET Norway User-Agent: `ZeHayom/1.0 (+https://zehayom.app)`. CLAUDE.md's rule text changes with it.
- Legal texts (Terms, Privacy, three languages): only the name, the domain and the privacy address change, nothing else. There is a new `LEGAL_UPDATED`. The owner's approval of this spec is the owner's word for exactly these substitutions.
- Blog: the post's text names the product as ZeHayom, and its slug `why-i-built-famcal` stays.
- Docs: README, CLAUDE.md, `docs/api/jewish-times-v1.md` (base URL https://zehayom.app/api/v1/).
- Bot identity: the display name, short description and description for each language live in messages. The deploy applies them through the Bot API (`setMyName` / `setMyShortDescription` / `setMyDescription` with `language_code`). This happens only when Telegram's current value differs (read first), so a restart sets nothing twice. The photo and the Main Mini App URL are BotFather steps.

### Address

- One setting for the origin. `SITE_URL` (`src/site/config.ts`, hardcoded today) and `NEXT_PUBLIC_APP_URL` (env) must both say zehayom.app. How the two meet is the builder's call. Canonical URLs, sitemap, robots and every built link use zehayom.app.
- Telegram menu buttons store an absolute URL per user (`setUserMenuButton`). After the cutover every Telegram user's button is set once to the new URL, plus the global default. This runs once, guarded so a restart does not repeat it, within Telegram's rate limits.
- Web push: an existing device keeps receiving notifications through famcal.bot's service worker (decision 3). Requirement: no account loses notifications at the cutover, and none gets each one twice after turning them on at zehayom.app. The mechanism is the builder's call, for example recording the origin on new device rows and dropping an account's origin-less rows once it has a zehayom.app device.
- An installed web app (PWA) from famcal.bot opens and is redirected. The sign-in screen at zehayom.app suggests installing again; the builder decides where the hint goes, if anywhere.

### Guard

- A new smoke fails on "FamCal" in messages/*.json, or on "famcal.bot" in `src/`, `app/`, `components/` and `public/`, outside an allow-list: the redirect config, the exempt paths and code comments. Existing smokes that pin `https://famcal.bot` fixtures move to the new host.

## Outside the code (owner steps; the plan gives exact values)

Before the cutover:
1. Cloudflare:
   - zehayom.app DNS → Railway.
   - www redirect.
   - Add zehayom.co.il as a zone and switch its name servers at LiveDNS. .co.il checks that the new servers answer first.
   - Redirect rules per decision 2.
2. Railway: add the custom domain zehayom.app shortly before the cutover. I can do it with the CLI on the owner's OK. Until the deploy it serves today's site, whose canonical links still say famcal.bot, so nothing gets indexed twice.
3. Search Console: verify zehayom.app. Google's authorized domains need it.
4. Google Auth Platform:
   - Add the authorized domain zehayom.app and the new JavaScript origins.
   - Add the new redirect URIs `/api/refresh-token`, `/api/auth/google/callback` and the other existing ones on the new host. Keep the old ones.
   - **Gate:** a test authorization with the new redirect URI should reach Google's normal consent screen, with no error and no "unverified app" warning. Google shows that screen before it sends anyone back to the address, so the host doesn't need to be live for the test. If the test fails, see "Google during its review" under Accepted side effects.
5. Resend: add zehayom.app and its DNS records. Cloudflare Email Routing: privacy@zehayom.app to the owner's inbox. Gmail Send-as for privacy@zehayom.app.
6. Turnstile: add the hostname zehayom.app.
7. BotFather Web Login: add the new callback URL, keeping the old one.
8. Renew famcal.bot (expires 2027-02-02).

At the cutover:
- Railway `NEXT_PUBLIC_APP_URL=https://zehayom.app`, then deploy the branch.
- BotFather: photo and Main Mini App URL.
- Meta: request the WhatsApp display name "ZeHayom". After approval, re-register the number within 14 days. Edit the template texts if they name FamCal (that means a new review).

After the cutover:
- Google branding: name ZeHayom, the logo, and homepage, privacy and terms on zehayom.app. Submit for brand verification, which takes 2-3 business days. The old name shows on Google's consent screen until it passes.
- Search Console: Change of Address famcal.bot → zehayom.app.
- Move the Telegram webhook (setWebhook) and Meta's callback URL to zehayom.app, and the owner's other apps to the new API base URL, well within the 180 days.

## Left to the builder

The copy itself (native in each language), the guard's allow-list, how the two origin settings meet, the push duplicate rule, the one-time jobs' guards, and the bidi isolation in `copyName` for a Hebrew prefix.

## Verification

- `npx tsc --noEmit`, lint, all smokes (`scripts/ci-smokes.sh`), i18n parity and `npx next build` pass. The CI mirror runs on a fresh clone.
- The new guard smoke fails on a planted "FamCal" and on a planted "famcal.bot".
- A smoke pins the redirect: a famcal.bot request redirects with its path and query, the three exempt paths answer 200, and zehayom.app does not redirect.
- After the deploy, check that:
  - famcal.bot/he/zmanim goes to zehayom.app/he/zmanim;
  - Telegram webhook deliveries still arrive;
  - an old message's Mini App button (a famcal.bot address) opens signed in through the redirect;
  - one Google copy calendar shows the new name.
