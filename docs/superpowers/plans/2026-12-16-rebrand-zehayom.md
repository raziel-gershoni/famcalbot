# Rebrand FamCal → ZeHayom Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every user-facing place says ZeHayom (זה היום) and the app lives at https://zehayom.app, with famcal.bot redirecting, built on a branch that merges at one cutover together with the new logo.

**Architecture:** One brand module (`src/config/brand.ts`) holds the name and the origin; `SITE_URL` and `getBaseUrl()` read it, so production needs no env change at the cutover. A host redirect in `next.config.js` sends famcal.bot to zehayom.app (three paths exempt). One-time work after the deploy (menu buttons, the rename notice, the bot's profile, the Google copy calendars' names) runs from the existing scheduler with guards, so restarts and the deploy overlap never repeat it.

**Tech Stack:** Next.js 16.4.6 (`next/experimental/testing/server` for the redirect test), Prisma 7 + Neon, Upstash Redis, node-telegram-bot-api 2.x (`getBot()`), next-intl messages, tsx smokes (`scripts/ci-smokes.sh`).

**Spec:** `docs/superpowers/specs/2026-12-16-rebrand-zehayom-design.md`

## Global Constraints

- Name: English and Russian `ZeHayom` (capital H, Latin, undeclined in Russian, today's NBSP rules); Hebrew `זה היום`, written ״זה היום״ (U+05F4 both sides, the catalogue's existing quote style) wherever a sentence would read it as the plain words, reworded where even that reads badly. Native Hebrew and formal Russian, gender-neutral Hebrew (`scripts/smoke-he-neutral.ts` must pass).
- Origin `https://zehayom.app`; old host `famcal.bot`. Email sender `ZeHayom <signin@zehayom.app>`, privacy address `privacy@zehayom.app`, MET User-Agent `ZeHayom/1.0 (+https://zehayom.app)`.
- Internal names stay: cookies (`__Host-famcal_session`, `famcal_signin`, `famcalbot_oauth_pending`), localStorage keys, Redis keys, the `'famcal'` source value, `[famcal:<linkId>]`, `famcalSync`, `famcal_notify_*`, the package name, `fcj_`, migrations, code identifiers and message key names (`backToFamcal` etc.), comments' internal sense of "FamCal" as the built-in calendar store.
- famcal.bot redirect: same path and query on zehayom.app; exempt `/api/webhook`, `/sw.js`, `/api/v1/*`; 307 now, 308 seven days after the cutover (a one-line follow-up commit).
- Legal texts: only the name, the domain and the privacy address change, plus a new `LEGAL_UPDATED` (the cutover day).
- No secret or personal data in logs: log user ids, counts and kinds only. Every Telegram call through `getBot()`, every failure read through `telegramErrorInfo` / `isUnreachableError`.
- Never `npm run build`; gates are `npx tsc --noEmit`, `npm run lint`, `bash scripts/ci-smokes.sh`, `npx next build`, then the CI mirror on a fresh clone.
- Work in the worktree `/Users/razielgershoni/development/famcalbot-rebrand` on branch `rebrand-zehayom`; it merges to main only at the cutover.

## Rulings from the inventory

- Web push needs no origin mechanism: Railway has no `VAPID_*` keys, so push was never on in prod and no device row exists. When the owner turns it on, devices subscribe at zehayom.app only. Cost if wrong: an account with an old device gets a notification twice (checked: the variable names, read-only).
- No PWA reinstall hint: web sign-in (Telegram Login, Turnstile, Resend) was never switched on in prod either, so no installed web app holds a session. The Turnstile, BotFather Login and Resend owner steps become README setup values on zehayom.app.
- Production ignores `NEXT_PUBLIC_APP_URL` (Task 1), so the cutover needs no Railway variable change and no deploy ordering between a variable and the merge.
- Existing copy calendars are renamed through a new `pushedBrand` field rather than by clearing `pushedName`, so the old container during the deploy overlap cannot rename one back (Task 6).

## Review Focus

1. A Hebrew line where ״זה היום״ reads as the plain words "this is the day", or a prefix sits wrong (ב״זה היום״, ל״זה היום״, מ״זה היום״): every changed he.json line is read by a person, not only by the guard.
2. An old Mini App button (`https://famcal.bot/he/dashboard?user_id=123`) must reach `https://zehayom.app/he/dashboard?user_id=123` with its query; a POST to `famcal.bot/api/webhook` must not be redirected (Telegram and Meta don't follow redirects). Pinned in Task 2.
3. A Telegram user who joins after the cutover must get no rename notice, and one who was paused (Shabbat) at the cutover gets it once after the pause, also across a restart. Pinned in Task 8.
4. A Google copy whose access is dead at the cutover (state `token`) must be renamed once it works again, and a copy already renamed must not be patched again on every pass. Pinned in Task 6.
5. The old container and the new one overlap during the deploy: the old code must not undo the copy-calendar rename or send a notice. The design keeps all new state in fields and keys the old code never reads or writes (pinned by Task 6's `pushedBrand` and Task 8's 10-minute uptime wait).

---

### Task 0: Worktree

- [ ] **Step 1:** `git worktree add -b rebrand-zehayom ../famcalbot-rebrand main && cd ../famcalbot-rebrand && npm ci && npx prisma generate`. Expected: clean `git status`, install succeeds.

### Task 1: Brand module and the one origin

**Files:**
- Create: `src/config/brand.ts`
- Modify: `src/site/config.ts:1-6`, `src/config/urls.ts:6-17`
- Test: `scripts/smoke-brand-origin.ts`

**Interfaces:**
- Produces: `BRAND_NAME = 'ZeHayom'`, `APP_HOST = 'zehayom.app'`, `APP_ORIGIN = 'https://zehayom.app'`, `OLD_HOST = 'famcal.bot'` (all `as const`, no imports in the file, client-safe). `SITE_URL === APP_ORIGIN`. `getBaseUrl()` returns `APP_ORIGIN` when `process.env.NODE_ENV === 'production'`, else `NEXT_PUBLIC_APP_URL` or `http://localhost:3000`.

- [ ] **Step 1: Write the failing smoke** `scripts/smoke-brand-origin.ts` (style of the other smokes: numbered `check(...)` lines, exit 1 on failure):
  - `#1 SITE_URL === 'https://zehayom.app'` and `APP_ORIGIN === SITE_URL`.
  - `#2` with `NODE_ENV='production'` and `NEXT_PUBLIC_APP_URL='https://famcal.bot'`: `getBaseUrl() === 'https://zehayom.app'` and `buildUrl('/he/dashboard') === 'https://zehayom.app/he/dashboard'`.
  - `#3` with `NODE_ENV='development'` and `NEXT_PUBLIC_APP_URL='http://localhost:4000'`: `getBaseUrl() === 'http://localhost:4000'`; with it unset, `'http://localhost:3000'`.
- [ ] **Step 2:** `bash <scratchpad>/repro/run-env.sh scripts/smoke-brand-origin.ts` → FAIL (module missing).
- [ ] **Step 3:** Create `brand.ts`; `SITE_URL = APP_ORIGIN` (update the file's "no import" comment: it imports only brand.ts, which imports nothing); `getBaseUrl()` as in Interfaces, its doc comment saying Railway's `NEXT_PUBLIC_APP_URL` is no longer read in production.
- [ ] **Step 4:** Run the smoke → PASS.
- [ ] **Step 5:** Commit `feat(rebrand): one brand module; production builds every link from https://zehayom.app`.

### Task 2: famcal.bot redirects to zehayom.app

**Files:**
- Modify: `next.config.js` (`redirects()`)
- Test: `scripts/smoke-host-redirect.ts`

**Interfaces:**
- Consumes: nothing at run time (next.config.js is CommonJS: write the two hosts as literals there, with a comment naming `src/config/brand.ts`; the smoke checks they match).
- Produces: the first entry of `redirects()`: `{ source: '/:path((?!api/webhook(?:/|$)|api/v1/|sw\\.js$).*)', has: [{ type: 'host', value: 'famcal.bot' }], destination: 'https://zehayom.app/:path', permanent: false }`. If the test shows Next encodes `/` in `:path`, use the form that passes; the assertions decide.

- [ ] **Step 1: Write the failing smoke** using `unstable_getResponseFromNextConfig({ url, nextConfig: require('../next.config.js'), method? })` from `next/experimental/testing/server`:
  - `#1` `https://famcal.bot/he/zmanim?x=1` → status 307, `Location: https://zehayom.app/he/zmanim?x=1`.
  - `#2` `https://famcal.bot/` → 307 to `https://zehayom.app/`.
  - `#3` `https://famcal.bot/he/dashboard?user_id=123` → 307 to `https://zehayom.app/he/dashboard?user_id=123`.
  - `#4` no redirect for `https://famcal.bot/api/webhook` (GET and POST), `https://famcal.bot/api/v1/shabbat?city=jerusalem`, `https://famcal.bot/sw.js`.
  - `#5` `https://famcal.bot/api/webhookx` and `https://famcal.bot/api/v1` (no slash) redirect.
  - `#6` no redirect for `https://zehayom.app/he/zmanim`; `https://zehayom.app/how-it-works` still 308 to `/#how`.
  - `#7` the literals in next.config.js equal `APP_ORIGIN` and `OLD_HOST`.
- [ ] **Step 2:** Run it → FAIL on #1.
- [ ] **Step 3:** Add the redirect first in `redirects()`, with a comment: spec decision 3, why each path is exempt, and that `permanent: false` turns `true` seven days after the cutover.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(rebrand): famcal.bot redirects to zehayom.app, webhook, sw.js and the API exempt`.

### Task 3: The brand guard

**Files:**
- Create: `scripts/smoke-brand.ts`

**Interfaces:**
- Produces: `brandHits(input: { messages: Record<string, unknown>; files: { path: string; text: string }[] }): string[]` (exported from the smoke file for its own plant checks): every string value in messages matching `/FamCal/` or `/famcal\.bot/`, except the allow-listed key paths `bot.rebrandNotice` (all three catalogues: it names the old name on purpose); and every string literal, template part or JSX text (walked with `ts.createSourceFile`, so comments never count) in `src/`, `app/`, `components/`, `i18n/`, `public/` (`.ts`, `.tsx`, `.js`) containing `famcal.bot`, except `src/config/brand.ts`.

- [ ] **Step 1:** Write the smoke: `#1` plants: `{ a: 'Hi FamCal' }` → 1 hit; `{ bot: { rebrandNotice: 'FamCal is now ZeHayom' } }` → 0; a file `const u = 'https://famcal.bot/x'` → 1; `// famcal.bot` → 0; `<p>famcal.bot</p>` in a .tsx → 1. `#2` the repo: `brandHits(real messages × 3, real files)` is `[]`, printing every hit.
- [ ] **Step 2:** Run → #1 PASS, #2 FAIL listing today's hits (this list is the work list for Tasks 4-5).
- [ ] **Step 3:** Commit `test(rebrand): brand guard (fails until the copy moves)`. Its #2 turns green at Task 5.

### Task 4: The copy, three catalogues

**Files:**
- Modify: `messages/en.json`, `messages/he.json`, `messages/ru.json`, `src/site/legal.ts` (`LEGAL_UPDATED`)

**Interfaces:**
- Produces new keys (same paths in all three):
  - `brand.name`: `ZeHayom` / `זה היום` / `ZeHayom`.
  - `bot.rebrandNotice`: en `FamCal is now called ZeHayom (זה היום). Nothing else changes: your calendars, reminders and settings stay as they are.`; he `FamCal נקרא מעכשיו ״זה היום״. שום דבר אחר לא משתנה: היומנים, התזכורות וההגדרות נשארים כמו שהם.`; ru `FamCal теперь называется ZeHayom (זה היום). Больше ничего не меняется: календари, напоминания и настройки остаются прежними.` (NBSP per the Russian rules).
  - `botProfile.name` (≤ 64 chars), `botProfile.shortDescription` (≤ 120), `botProfile.description` (≤ 512): ZeHayom's Telegram profile per language, written fresh from the landing's own pitch (`landing.meta.description` and the hero), naming the product ZeHayom / זה היום.
  - `googleSync.calendarName`: `ZeHayom · {name}` / `זה היום · {name}` / `ZeHayom · {name}`.
- Every other value: `FamCal` → the name per Global Constraints, `famcal.bot` → `zehayom.app`, `privacy@famcal.bot` → `privacy@zehayom.app`, `FamCalBot` → the name. Legal keys: those substitutions only. Blog text: the name only.

- [ ] **Step 1:** English and Russian by a script in the worktree's `scripts/tmp-rebrand-copy.ts` (deleted after): substitute, then print every changed line; read them all and hand-fix any that read wrong (articles, a sentence starting with the name, Russian NBSP before the name kept).
- [ ] **Step 2:** Hebrew by hand (a subagent on the most capable model with this task's rules, then every changed line read by the controller): unquoted זה היום only as a standalone label (a title, the bot's name, a button that is just the name); in a sentence ״זה היום״ with the prefix outside the quotes (ב״זה היום״, ל״זה היום״, מ״זה היום״, ש״זה היום״), masculine agreement (״זה היום״ שולח), reworded when even that is awkward; never "this day" meanings by accident; gender-neutral plural address kept.
- [ ] **Step 3:** Add the new keys; set `LEGAL_UPDATED` to today (re-set to the cutover day in the merge commit, Cutover step 3).
- [ ] **Step 4:** Run `smoke-brand.ts` (messages half of #2 now clean), `smoke-he-neutral.ts`, the i18n parity smoke and `smoke-terms-plans.ts`, `smoke-join.ts`, `smoke-push-devices.ts` (they pin `privacy@…`: move their expectations to `privacy@zehayom.app`). Expected: PASS except the code half of the brand guard.
- [ ] **Step 5:** Commit `feat(rebrand): the copy says ZeHayom (זה היום) in all three languages`.

### Task 5: Names and addresses in code, images and prompts

**Files (each line: the change):**
- `src/site/seo.ts:46` siteName → `t('brand.name')` (or `BRAND_NAME` where no locale); `app/[locale]/(site)/layout.tsx:37-44` title template `%s | <brand.name>`, authors, creator, siteName per locale; `app/[locale]/(app)/layout.tsx:33` title `BRAND_NAME`; `app/[locale]/(site)/page.tsx:55,65` JSON-LD names; `app/[locale]/(app)/invite/[token]/page.tsx:52` siteName; `components/site/SiteHeader.tsx:23` the wordmark text from `brand.name`.
- `app/manifest.ts:20-21` name/short_name `BRAND_NAME`; `public/sw.js:18` `FALLBACK_TITLE = 'ZeHayom'`.
- `src/services/summary-card.tsx:136` draws `APP_HOST`; `app/[locale]/(app)/share-story/page.tsx:75` `{ url: APP_ORIGIN, name: BRAND_NAME }`; `app/[locale]/(site)/share/page.tsx:70-72` filenames `zehayom-qr-telegram.png`, `zehayom-qr-whatsapp.png`, `zehayom-qr-website.png`.
- `src/services/weather/forecast.ts:35` `MET_USER_AGENT = 'ZeHayom/1.0 (+https://zehayom.app)'` (built from the brand constants); `src/services/web-signin/email-send.ts:27-28` `SIGNIN_FROM = 'ZeHayom <signin@zehayom.app>'`, `SIGNIN_REPLY_TO = 'privacy@zehayom.app'`; `src/lib/seller.ts:27` `privacy@zehayom.app`; the VAPID subject wherever it reads the privacy address.
- Inline copy: `src/config/plans.ts:88`, `src/services/subscription-reminders.ts:194,337` fallbacks, `src/services/google-connect.ts:344-365` (all three languages, Hebrew by Task 4's rules), `src/services/webhook-handlers.ts:913` fallback, `src/services/google-disconnect.ts:229` fallback `BRAND_NAME`.
- Prompts: `src/prompts/ask-in-chat.ts:78,112` and `src/services/voice/gemini-voice.ts` (the six reminder-rule lines, 388-442): the word FamCal → ZeHayom only. Not the voice show prompts (golden-pinned, brand-free).
- [ ] **Step 1:** Make the changes; then `smoke-brand.ts` → #2 PASS (all hits gone).
- [ ] **Step 2:** Run `smoke-met-weather.ts`, `smoke-no-open-meteo.ts`, `smoke-share-story.ts`, `smoke-site-seo.ts`, `smoke-site-pages.ts`, `smoke-voice-calm.ts` (golden unchanged), and every smoke that imports gemini-voice or ask-in-chat (`grep -l` them): move expectations that pin the old strings; any other failure is a bug to fix.
- [ ] **Step 3:** Commit `feat(rebrand): names, addresses, images and prompts say ZeHayom`.

### Task 6: Google copy calendars take the new name

**Files:**
- Create: `prisma/migrations/20261216000000_google_sync_pushed_brand/migration.sql` (`ALTER TABLE "GoogleSyncLink" ADD COLUMN "pushedBrand" TEXT;`)
- Modify: `prisma/schema.prisma` (GoogleSyncLink: `pushedBrand String? // The copy name's brand last sent to Google (COPY_BRAND); null on links named before the rebrand`), `src/services/google-sync/calendars.ts` (`COPY_BRAND`, `copyName`), `src/services/google-sync/worker.ts:98,238-239,903,909,920`, `src/services/google-sync/links.ts:181`
- Test: `scripts/smoke-google-sync-worker.ts` (new checks), `scripts/smoke-google-copy-name.ts` (new)

**Interfaces:**
- Produces: `export const COPY_BRAND = 'zehayom'` (calendars.ts). `copyName(language, name)` isolates the name (U+2068 … U+2069) when the name or the language's prefix is right-to-left. The worker treats `link.pushedBrand !== COPY_BRAND` like a changed name: `hasWork` includes it, the rename branch runs on it, and the create and rename writes set `pushedBrand: COPY_BRAND`; the reset in links.ts sets it null with `pushedName`.

- [ ] **Step 1: Failing tests.** `smoke-google-copy-name.ts`: `copyName('en','Family') === 'ZeHayom · Family'`; `copyName('he','משפחה') === 'זה היום · ⁨משפחה⁩'`; `copyName('he','Family') === 'זה היום · ⁨Family⁩'`; `copyName('en','משפחה') === 'ZeHayom · ⁨משפחה⁩'`; `copyName('ru','Семья') === 'ZeHayom · Семья'`. In `smoke-google-sync-worker.ts`: (a) a working link with `pushedName === cal.name`, `pushedSeq === dirtySeq`, `pushedBrand: null` → one `calendars.patch` with summary `ZeHayom · <name>` and the update writes `pushedBrand: 'zehayom'`; (b) the same link with `pushedBrand: 'zehayom'` → no patch; (c) a link in state `token` is not picked; after the reconnect sets it `ok` (pushedBrand still null) → patched once.
- [ ] **Step 2:** Run both → FAIL.
- [ ] **Step 3:** Implement (schema, migration, calendars.ts, worker, links.ts); `npx prisma generate`.
- [ ] **Step 4:** Run both, plus `smoke-prisma-client.ts`, `smoke-google-disconnect*` → PASS.
- [ ] **Step 5:** Commit `feat(rebrand): every Google copy calendar is renamed to ZeHayom once, dead ones when they work again`.

### Task 7: The bot's Telegram profile follows the catalogue

**Files:**
- Create: `src/services/telegram/profile.ts`
- Modify: `src/cron/scheduler.ts` (call once at start), `src/services/telegram/bot.ts` (export `menuButtonFor`, Task 8)
- Test: `scripts/smoke-bot-profile.ts`

**Interfaces:**
- Produces: `syncBotProfile(api?: Pick<Api, 'getMyName'|'setMyName'|'getMyShortDescription'|'setMyShortDescription'|'getMyDescription'|'setMyDescription'>): Promise<void>`. For `en`, `he`, `ru` (with `language_code`) and the default (no `language_code`, the English values): reads each field, sets it only when different; never throws; logs `[bot-profile] <field> <lang|default>: set|same|failed`; a failure goes to `captureError` and the other fields go on.

- [ ] **Step 1: Failing smoke** with a fake api: getters return `FamCal…` → 12 setter calls with the catalogue's values and the right `language_code` (none for default); getters return the catalogue's values → 0 setters; one getter throws → that field logged as failed, the other 11 still checked; the catalogue's lengths are within 64/120/512 in every language.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; the scheduler calls it once at start (`void syncBotProfile()` after the handlers' import, errors logged).
- [ ] **Step 4:** Run → PASS; `smoke-telegram-wire.ts` still PASS.
- [ ] **Step 5:** Commit `feat(rebrand): the bot's name and descriptions per language come from the catalogue`.

### Task 8: The rollout pass: menu buttons and the rename notice

**Files:**
- Create: `src/services/rebrand/rollout.ts`
- Modify: `src/services/telegram/bot.ts` (extract `menuButtonFor(telegramId: number, locale: string): Promise<{ type: 'web_app'; text: string; web_app: { url: string } }>`, used by `setUserMenuButton`), `src/cron/scheduler.ts` (`*/10 * * * *` → `runRebrandRollout()`), `scripts/smoke-pause.ts` (`PAUSED`: `src/services/rebrand/rollout.ts` — the rename notice nobody asked for), `src/config/redis-keys` file where `REDIS_KEYS` lives (the keys below)
- Test: `scripts/smoke-rebrand-rollout.ts`

**Interfaces:**
- Produces: `runRebrandRollout(now?: Date): Promise<void>`. Redis keys: `rebrand:v1:at` (the cutover instant, `SET NX` on the first run), `rebrand:v1:global` (the default menu button done), `rebrand:v1:menu` and `rebrand:v1:notice` (sets of `user.id`), `rebrand:v1:done`, `rebrand:v1:lock` (`SET NX PX 300000`).
- Rules:
  - Does nothing in the first 10 minutes of process uptime (the old container may still serve, as the key sweep does), nor once this process saw `done` (a module flag: no Redis, no DB after that), nor before `nextRunAt` (set an hour ahead when the only users left are paused).
  - Once: the default menu button, `setChatMenuButton({ menu_button: { type: 'web_app', text: 'Dashboard', web_app: { url: buildUrl('/en/dashboard') } } })` (the same as `app/api/set-menu-button`).
  - Users: `telegramId` not null, `createdAt < at`, `suspendedAt` null, not in both sets; up to 100 per run, by id; the select carries the `PauseUser` fields as `subscription-reminders.ts` selects them.
  - Per user, menu first: `getBot().setChatMenuButton({ chat_id: Number(user.telegramId), menu_button: await menuButtonFor(Number(user.telegramId), user.language) })` (the chat is the telegramId, never `user.id`); then the notice: `isPaused(user, now, 'rename-notice')` → leave it for a later run; else `getMessagingService().sendMessage(String(user.telegramId), t.bot.rebrandNotice)`.
  - Failures: a 429 (`telegramErrorInfo`) ends the run at once, nothing marked for that user; unreachable (`isUnreachableError`) marks both and logs `[rebrand] user <id>: unreachable; skipped`; any other failure is logged and sent to `captureError` and marked (no retry: a lost notice beats a doubled one; the old menu URL still works through the redirect).
  - When no user is left unmarked: `SET rebrand:v1:done 1` and the module flag. One summary line per run: `[rebrand] menus N, notices N, paused N, unreachable N, failed N`.

- [ ] **Step 1: Failing smoke** (fake prisma, redis, bot and messaging the way `scripts/smoke-key-sweep.ts` does with `module.registerHooks`):
  - `#1` uptime under 10 minutes → no Redis, no DB call.
  - `#2` first run: `rebrand:v1:at` set, global button set once, two users → two `setChatMenuButton` with `chat_id` = their telegramId and URL `…/he/dashboard?user_id=<telegramId>` for a Hebrew user, two notices with the catalogue's text, both in both sets.
  - `#3` a user created after `at` → no button call, no notice.
  - `#4` a paused user → button set, no notice, not in the notice set; a later run outside the pause → one notice; a third run → none (also with a fresh module, i.e. a restart, the sets decide).
  - `#5` a 429 on the second user → the run stops, the second user is unmarked; unreachable → marked, no capture; another error → captured and marked.
  - `#6` all marked → `done` set; the next run makes no Redis or DB call.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; add the file to `smoke-pause.ts`'s `PAUSED`.
- [ ] **Step 4:** Run it, `smoke-pause.ts`, `smoke-no-personal-logs.ts`, `smoke-telegram-wire.ts` → PASS.
- [ ] **Step 5:** Commit `feat(rebrand): after the cutover every Telegram user's button points at zehayom.app and hears the new name once`.

### Task 9: Fixtures, docs and the gate

**Files:**
- Modify: the ~58 `scripts/smoke-*.ts` that pin `famcal.bot` (fixtures → `zehayom.app`), `README.md`, `CLAUDE.md` (MET User-Agent text; "an account made on famcal.bot" → "made on the website"), `docs/api/jewish-times-v1.md` (base URL `https://zehayom.app/api/v1/`)
- [ ] **Step 1:** `sed` `famcal.bot` → `zehayom.app` across the smokes, then run `bash scripts/ci-smokes.sh > <workspace>/smokes.log 2>&1; tail -40` and fix each failure at its cause (a smoke that tests the old host on purpose, such as the redirect smoke, keeps it).
- [ ] **Step 2:** README: the site's address, the BotFather Login (redirect `https://zehayom.app/api/auth/telegram/callback`, origin `https://zehayom.app`), Resend/Turnstile/Search Console values, and that `NEXT_PUBLIC_APP_URL` is read only outside production. CLAUDE.md and the API doc as listed.
- [ ] **Step 3:** Gate: `npx tsc --noEmit`, `npm run lint`, `bash scripts/ci-smokes.sh`, `npx next build`, then commit and run the CI mirror on a fresh clone of the branch. All green.
- [ ] **Step 4:** Commit `docs(rebrand): README, CLAUDE.md and the API reference at zehayom.app`; push the branch (`git push -u origin rebrand-zehayom`; Railway deploys main only).
- [ ] **Step 5:** Final whole-branch review (most capable model), fix valid findings, push again.

### Task 10 (after the logo brainstorm): the logo

Out of this plan, then done on this branch 2026-12-16: the logo had its own brainstorm and mockups (the owner's pick V: a light sun with long and short rays, fading over a soft glow, on a sky from sunrise to sunset); `docs/brand/zehayom-mark.svg` is the source of `public/icon*.png` and `app/apple-icon.png` (the site header, the share images and the summary card read `public/icon.png`), and `app/favicon.ico` holds `zehayom-16/32/48.svg`.

---

## Cutover runbook (when the logo is on the branch)

Owner, before (from the merge the Privacy Policy, the Terms, the seller's email, the sign-in email's Reply-To and the push contact all say privacy@zehayom.app):
- Cloudflare for zehayom.app: Email Routing privacy@zehayom.app → the owner's inbox (done 2026-12-16), the `www` → apex redirect rule (done 2026-12-16), Search Console verification (done 2026-12-16).
- zehayom.co.il: the LiveDNS name-server change to Cloudflare (done 2026-12-16; `curl -sI https://zehayom.co.il`, `www` and `http` → 301 to `https://zehayom.app/he`).
- Gmail "Send mail as" privacy@zehayom.app through Resend's SMTP (as privacy@famcal.bot today), so replies to data requests come from the new address (done 2026-12-16, with its own Resend key "Gmail send as zehayom.app": sending only, zehayom.app only).
- Resend: add and verify the domain zehayom.app (its `send`, `rsend` and DKIM records in Cloudflare, DNS only; done 2026-12-16, eu-west-1, Verified) before `RESEND_API_KEY` is set; when Turnstile and Telegram sign-in are turned on, the widget's hostname and the BotFather Login redirect are zehayom.app's (README, Web sign-in).
- Name.com auto-renew for famcal.bot (done: the owner checked 2026-12-16 that it renews for one more year; the owner turns auto-renew off after that).
- Google Auth Platform (authorized domain `zehayom.app`; JavaScript origin `https://zehayom.app`; redirect URIs `https://zehayom.app/api/refresh-token`, `https://zehayom.app/api/auth/google/callback`, `https://zehayom.app/oauth-callback`, `https://zehayom.app/oauth-complete`, plus any other listed today on famcal.bot, old ones kept), then the gate test sign-in.

1. On the owner's OK: `railway domain zehayom.app` and the Cloudflare CNAME `@` → the target Railway prints (DNS only) plus its `_railway-verify` TXT; wait for the certificate. (Done 2026-12-16, domain id 4a69af4c-5aac-44d8-9144-78be0d7d9c51, port 8080: until the merge zehayom.app serves today's site, whose canonical URLs still name famcal.bot.)
2. Rebase the branch on main, re-run the gate and the CI mirror.
3. Set `LEGAL_UPDATED` to the day; merge to main; push; `<scratchpad>/revamp/wait-deploy.sh <SHA>`.
4. Post-deploy checks (spec Verification): famcal.bot/he/zmanim → zehayom.app/he/zmanim; Telegram deliveries arrive; an old Mini App button opens signed in; one Google copy calendar renamed; `[rebrand]` and `[bot-profile]` log lines.
5. Owner: BotFather photo and Main Mini App URL: the same path on zehayom.app (famcal.bot swapped for zehayom.app, the dashboard path kept; the bare `https://zehayom.app` is the website, not the app); Meta display name request and template texts; Google branding submit; Railway's `NEXT_PUBLIC_APP_URL` may be deleted.
Rollback: going back to the old code does not undo what the new one already did outside the app: the bot's Telegram name and descriptions (set them back in BotFather or with the old catalogue), the Google copy calendars already renamed, the menu buttons already pointed at zehayom.app (they keep working while the domain serves) and the notices already sent. The rollout's `rebrand:v1:*` keys stay in Redis, so a later cutover does not tell anyone twice.

6. Seven days later: `permanent: true` commit, Search Console Change of Address; within 180 days the Telegram webhook and Meta callback to `https://zehayom.app/api/webhook`, the owner's apps to `https://zehayom.app/api/v1/`. famcal.bot renewed in January, kept 1+ year.
