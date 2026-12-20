# WhatsApp window sending Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scheduled WhatsApp sends go out directly while the person's 24-hour window is open, and summary templates move to the Utility `zehayom_summary_*` once Meta approves them.

**Architecture:** A small module records each inbound message's window in Redis and answers "direct or template" for a send kind. The scheduled senders branch on it and, when direct, run the same function a tap on the template's button runs.

**Tech Stack:** TypeScript, Upstash Redis (`src/utils/redis.ts`), the WhatsApp adapter, tsx smoke scripts.

**Spec:** docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md

## Global Constraints

- Window = Meta message `timestamp` (unix seconds) × 1000 + 24 h; direct only with ≥ 10 min (600 000 ms) left.
- Redis key `wa:window:<userId>` via `REDIS_KEYS.waWindow(userId)`, value the open-until epoch ms, `px` = open-until − now.
- Log only `[wa-window] user <id>: <kind> direct|template` (kinds: `summary`, `summary tmrw`, `weather`, `settings`); no address, no text.
- A Redis failure never fails a send: it is logged, sent to Sentry, and means "template".
- No retry with a template after a refused direct send.
- The 132001 lesson: the code names `zehayom_summary_*` only after Meta shows them Active.

## Review Focus

- A person on both apps with the window open: Telegram text once, WhatsApp text (no template), voice on Telegram only, usage counted once.
- A window with less than 10 minutes left, an expired key, or no key: the template, as before.
- A timestamp missing or not a number: the receipt time is used, never NaN stored.
- Redis down at send time: the template, one error line, the batch goes on.
- The tap path and the direct path stay one function each (settings link extracted, not copied).

---

### Task 1: The window module and its recording

**Files:**
- Create: `src/services/messaging/whatsapp-window.ts`
- Modify: `src/config/redis-keys.ts` (add `waWindow`), `src/services/webhook-handlers.ts` (record in the voice path and after the user lookup of the text path)
- Test: `scripts/smoke-whatsapp-window.ts` (new, added to `scripts/ci-smokes.sh` if it lists files)

**Interfaces:**
- Produces: `noteWhatsAppWindow(userId: number, metaTimestamp: unknown, now?: number): Promise<void>`;
  `whatsAppDirect(userId: number, kind: string, now?: number): Promise<boolean>` (logs the decision line);
  `WINDOW_MS`, `SPARE_MS`.

- [ ] Step 1: tests: a timestamp 1 h ago → stored open-until = ts+24h with px ≈ 23 h; `whatsAppDirect` true at now, false at open-until − 9 min; no key → false; a non-numeric timestamp → receipt time + 24 h; an old timestamp (> 24 h) stores nothing; a Redis `get` that throws → false and one error line; the log line exactly `[wa-window] user 7: summary direct`.
- [ ] Step 2: run, see them fail (module missing).
- [ ] Step 3: implement; record in the webhook (voice path where the user is found; text path right after the user is resolved, new users included).
- [ ] Step 4: a webhook test in `scripts/smoke-bug-batch-commands.ts`: a WhatsApp button tap stores `wa:window:<id>`.
- [ ] Step 5: run green, commit.

### Task 2: Direct sends

**Files:**
- Create: `src/services/whatsapp-settings-link.ts` (`sendWhatsAppSettingsLink(chatId: string, user: { id: number; language?: string | null }): Promise<void>`, moved from the webhook's settings branch; `sendWhatsAppSettingsNotice(user: UserConfig): Promise<void>` = direct link or the `settings` template)
- Modify: `src/services/webhook-handlers.ts` (settings branch calls the shared link), `src/services/telegram/summary.ts` (`deliverToUser`, `sendWeatherOnlyToUser`), `src/services/telegram/pair-handler.ts`, `src/services/google-sync/worker.ts`, `src/cron/handlers.ts` (use `sendWhatsAppSettingsNotice`), `scripts/smoke-pause.ts` (classify the new sender file)
- Test: `scripts/smoke-bug-batch-commands.ts` (fix 5 neighbours), the pairing/google-sync smokes keep passing

**Interfaces:**
- Consumes: `whatsAppDirect` from Task 1.

- [ ] Step 1: tests in smoke-bug-batch-commands: WhatsApp-only with an open window → the summary generated and sent as text, no template, usage counted, dedup marked, processed 1, log `summary direct`; same with 9 min left → template only; both apps with an open window → Telegram text once, WhatsApp text (no template), voice on Telegram only; tomorrow → `sendTomorrowSummaryToUser` path.
- [ ] Step 2: run, see them fail.
- [ ] Step 3: implement. In `deliverToUser`, decide once per WhatsApp-reaching user: direct → WhatsApp-only calls `sendDailySummaryToUser`/`sendTomorrowSummaryToUser(waChatId, WHATSAPP)`, both apps pass no `waButtonPayload` to `deliverSummary`. Weather-only: direct → `handleWeatherCommand(waChatId, waChatId, WHATSAPP)`. Settings notices → `sendWhatsAppSettingsNotice`.
- [ ] Step 4: full `bash scripts/ci-smokes.sh` green, tsc, lint; commit.

### Task 3: Summary templates with the day (only after Meta shows them Active)

**Files:**
- Modify: `src/services/messaging/whatsapp-template.ts` (`buildWhatsAppSummaryTemplate(language: string, payload: string, day: { y: number; m: number; d: number }): WhatsAppTemplate` → `zehayom_summary_<en|he>` with `bodyParams: [dayText]`, Russian `famcal_notify_ru` without params), `src/services/messaging/types.ts` (`bodyParams?: string[]`), `src/services/messaging/whatsapp-adapter.ts` (body component with text parameters), `src/services/telegram/summary.ts` (`sendWhatsAppSummaryTemplate` uses it; the day = the person's today, +1 for `summary tmrw`, from `instantToWallTime`)
- Test: `scripts/smoke-bug-batch-commands.ts` template expectations; a unit check of the day text ("Monday, December 21", "יום שני, 21 בדצמבר", Russian keeps the old name) and of the adapter body (`components` has a `body` with one text parameter and the quick-reply button).

- [ ] Steps: test → fail → implement (day text by `Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })` on the plain date) → green → commit. Push only after both templates are Active.
