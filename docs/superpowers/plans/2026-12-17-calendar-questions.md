# Calendar Questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a person can ask the bot about their own calendar ("what do I have Thursday?", "when is the dentist?"), typed or by voice, on Telegram and WhatsApp. The answer is an exact list that code writes.

**Architecture:**
- A new small question reader is built on Ask in a chat's window parser. Its date, Hebrew-date, time and `who` rules are shared through one exported parser.
- `findAnswer` reads the summary's calendars (and hebcal holidays) over the asked window. For "when is X" it uses the event finder's AI matcher in a new all-matches mode.
- `answerCalendarQuestion` is the one entry point. It is called from Telegram typed text, WhatsApp typed text and both voice flows.

**Tech Stack:** TypeScript, Next.js 16 server code, Gemini through `generateAICompletion` (`withGeminiRetry` inside), Prisma, node-telegram-bot-api via `getBot()`, smokes run with `npx tsx`.

**Spec:** `docs/superpowers/specs/2026-12-17-calendar-questions-design.md` (owner approved 2026-12-17, legal changes included; early-adopter mode is OFF in prod).

## Global Constraints

- **Gate.** Plan right `ask_in_chat` (`checkFeatureAccess(user.id, 'ask_in_chat')`). An account that isn't allowed causes no model call.
- **Windows.**
  - No date: 366 days ahead, 92 days back.
  - A named range: at most 31 days.
  - No date and no thing: today and the next 6 days.
- **Matcher.** At most 1,500 candidates go to it: the nearest to now. A cut is logged with its counts.
- **Answer.** At most 25 lines, then "and N more". The spoken form is the heading, the first 3 lines, then "and N more".
- **Language.** The answer is in the person's bot language (`user.language`). Times are 24 h in the person's zone. Wall times use the `src/utils/wall-time.ts` resolvers only.
- **Logs.** No console line or Sentry field holds the question, a transcript, a title, a name or the answer. Lines are `[ask-calendar] user <id>: …` with kinds, counts and ms only.
- **Strings.** Every string goes in `messages/{he,en,ru}.json` under `bot.calendarQuestion`, natively written; Hebrew is gender-neutral. No emoji.
- **No loops of our own.** No timeout, retry loop or sleep of our own. Gemini goes through `generateAICompletion`. The reader's one re-ask after a rejected answer is the `readAskWindow` pattern (2 attempts).
- **Sends.** Telegram goes through `getBot()` / the messaging service. WhatsApp answers carry `telegramCta` (`TELEGRAM_CTA_LABELS`), as summaries do.
- **Untouched.** The big reader's forward, photo, PDF, typed-reminder and Fill-from-text modes. The move/delete finder's 7/14-day window and single-match behaviour. Ask in a chat's answers.
- **Checks.** `npx tsc --noEmit`, `npm run lint`, `bash scripts/ci-smokes.sh`, `npx next build`; never `npm run build`.

## Review Focus

1. **"Remind me to call mom at 5"** from an allowed account. The reader says it isn't a question, and the reminder route runs exactly as before. Pinned in Task 5.
2. **A Hebrew answer** whose titles are Latin and whose times are digits reads right-to-left: it starts with the RTL lead, as Ask in a chat's lines do. Pinned in Task 4.
3. **A multi-day all-day event** that started before the asked day (a camp from yesterday to tomorrow) is listed on today's question, as the summary shows it. Pinned in Task 3.
4. **A zone other than Israel, across a DST change** (America/New_York, 2026-03-08). The asked day's events come from that zone's day. Pinned in Task 3.
5. **Google failing** while FamCal answers. The FamCal items are listed and the "couldn't read Google" note is added. Pinned in Task 3 (data) and Task 4 (text).

---

### Task 1: The question reader (shared window parser, prompt, read)

**Files:**
- Modify: `src/services/ask-in-chat/window.ts` (export a shared field parser; `parseAskWindow` keeps its behaviour)
- Modify: `src/prompts/ask-in-chat.ts` (export the window fields' schema properties; prompt text byte-identical)
- Create: `src/prompts/calendar-question.ts`
- Create: `src/services/calendar-questions/types.ts`
- Create: `src/services/calendar-questions/read.ts`
- Test: `scripts/smoke-calendar-question-read.ts`; `scripts/smoke-ask-in-chat-window.ts` must stay green unchanged

**Interfaces:**
- Produces in `window.ts`:
  - `export type WindowLimits = { maxDays: number; daysBack: number; daysAhead: number }`
  - `export function readObject(text: string): Record<string, unknown>` (now exported)
  - `export function parseWindowFields(raw: Record<string, unknown>, today: DayKey, limits: WindowLimits): AskWindow | { kind: 'outOfRange' }`, where `noDate` now means only "no date was given".
  - `parseAskWindow` = `readObject` + `parseWindowFields` with `{ MAX_DAYS, DAYS_BACK, DAYS_AHEAD }`, mapping `outOfRange` → `noDate`.
- Produces in `ask-in-chat.ts`: `export const WINDOW_FIELD_PROPERTIES` (the date, lastDate, hebrewDate, time, until, partOfDay and who properties). `ASK_WINDOW_SCHEMA` spreads it.
- Produces in `types.ts`:
  ```ts
  export type QuestionDirection = 'next' | 'last' | 'all';
  export type QuestionWindow =
    | { kind: 'days'; days: DayKey[]; range: AskRange }
    | { kind: 'open' }
    | { kind: 'tooManyDays' }
    | { kind: 'outOfRange' };
  export type CalendarQuestion =
    | { kind: 'notQuestion' }
    | { kind: 'question'; window: QuestionWindow; what: string | null; direction: QuestionDirection; who: AskWho | null };
  export const QUESTION_LIMITS: WindowLimits = { maxDays: 31, daysBack: 92, daysAhead: 366 };
  export const OPEN_DAYS_NO_THING = 7; // today + 6
  export const WHAT_MAX_CHARS = 80;
  ```
- Produces in `read.ts`:
  - `export function parseCalendarQuestion(text: string, today: DayKey): CalendarQuestion`. It throws `AskWindowError`, whose message names a field and never a value.
  - `export async function readCalendarQuestion(text: string, opts: { now: Date; tz: string; language: 'en' | 'he' | 'ru'; complete?: CompletionFn }): Promise<{ question: CalendarQuestion; aiMs: number; attempts: number }>`
- Produces in `calendar-question.ts`: `CALENDAR_QUESTION_SCHEMA` (`isQuestion` boolean, the shared window fields, `what` string|null, `direction` enum) and `buildCalendarQuestionPrompt(input: { today: string; time: string; tz: string; dates: { day: string; weekday: string }[]; language: 'en'|'he'|'ru'; text: string }): string`.
  - The prompt writes the date rules from the person's own side ("my wife", "אשתי", "мой муж" → partner).
  - `isQuestion` is true only for asking what is on their calendar or when something is. It is false for greetings, thanks, statements, and requests to add, move, delete or remind.
  - The text is data between BEGIN/END markers that the text can't forge (the `unmark` pattern).

- [ ] **Step 1: Pin Ask in a chat's prompt bytes.** A throwaway script `scripts/tmp-ask-prompt.ts` prints `buildAskWindowPrompt(<fixed input>)` and `JSON.stringify(ASK_WINDOW_SCHEMA)` into the scratchpad file `ask-before.txt`.
  Run: `npx tsx scripts/tmp-ask-prompt.ts > <scratchpad>/ask-before.txt`
  Expected: the file is written.
- [ ] **Step 2: Write the failing smoke** `scripts/smoke-calendar-question-read.ts`, in the same style as `smoke-ask-in-chat-window.ts` (a fake `complete`, `TODAY = '2026-12-17'`). Checks:
  - `isQuestion:false` gives `{kind:'notQuestion'}`, whatever the other fields say.
  - Thursday: `date:'2026-12-18'` gives `window.kind==='days'`, `days==['2026-12-18']`, `range.kind==='day'`.
  - A range: `date:'2026-12-20', lastDate:'2027-01-19'` (31 days) is `days`. `lastDate:'2027-01-20'` (32 days) is `tooManyDays`.
  - No date with `what:'dentist'` gives `window.kind==='open'`, `what==='dentist'`, `direction==='next'`.
  - `date:'2026-09-15'` (93 days back) is `outOfRange`. `'2026-09-17'` (91 back) is `days`. `'2027-12-19'` (367 ahead) is `outOfRange`.
  - `what` is trimmed. An empty `what` is null. Over `WHAT_MAX_CHARS` → `AskWindowError` whose message holds no part of the value.
  - A bad `direction` → `AskWindowError('"direction" …')`. Null or missing direction → `'next'`.
  - `who` reads as `parseAskWho` does (person with spellings; a group).
  - `hebrewDate {day:15, month:"Sh'vat"}` resolves to the next 15 Shvat.
  - `readCalendarQuestion`:
    - one call with `responseJsonSchema === CALENDAR_QUESTION_SCHEMA`;
    - a rejected answer is asked again once, with the reason in the prompt; two rejections throw `AskWindowError`;
    - the prompt holds the 21-day table, the zone, and the text between markers, and the text's own `END QUESTION` is removed.
- [ ] **Step 3: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-read.ts`
  Expected: FAIL (module not found).
- [ ] **Step 4: Implement** the window.ts export and refactor, `WINDOW_FIELD_PROPERTIES`, the types, the prompt and `read.ts`.
  - The parser is `readObject` → `isQuestion` → `parseWindowFields(…, QUESTION_LIMITS)`.
  - `noDate` maps to `open`; `noDate` from a Hebrew date that doesn't exist maps to `outOfRange`.
  - Then `what`, `direction`, and `parseAskWho`.
- [ ] **Step 5: Run the smokes.**
  Run: `npx tsx scripts/smoke-calendar-question-read.ts && npx tsx scripts/smoke-ask-in-chat-window.ts && npx tsx scripts/tmp-ask-prompt.ts | diff - <scratchpad>/ask-before.txt`
  Expected: both smokes PASS, and the diff is empty.
- [ ] **Step 6: Clean up and commit.** Delete `scripts/tmp-ask-prompt.ts`, then commit with the message `feat(ask-calendar): the question reader on Ask in a chat's window parser`.

### Task 2: All-matches matcher and the series rule

**Files:**
- Modify: `src/services/voice/event-resolution.ts`
- Test: `scripts/smoke-calendar-question-match.ts`

**Interfaces:**
- Produces:
  - `export function buildAllMatchesPrompt(description: string, language: string, eventList: string, now: Date, timezone: string): string`
  - `export async function matchAll(description: string, candidates: CalendarEvent[], language: string, now: Date, timezone: string, complete?: CompletionFn): Promise<number[]>` (0-based indexes into `candidates`).
    - It uses `describeEventForMatching` for the list, and `generateAICompletion` with `responseJsonSchema {matchedIndexes: integer[]}`.
    - Indexes outside `1..n` are dropped and logged with their count.
    - Unparseable JSON throws `MatchAllError`.
  - `export function collapseSeries(events: CalendarEvent[], pick: 'first' | 'last'): CalendarEvent[]`. One occurrence per series, using the same series key `collapseReminderSeries` uses. Every other item is kept.
- `findMatchingEvent`, `buildMatchPrompt` and `collapseReminderSeries` don't change.

- [ ] **Step 1: Write the failing smoke.** Checks:
  - `matchAll` sends one call whose prompt lists the candidates numbered from 1 and holds the description.
  - It returns `[0,2]` for `{"matchedIndexes":[1,3]}`.
  - `[0, 9]` with 3 candidates gives `[]`, plus a log line with the dropped count.
  - Non-JSON throws `MatchAllError`.
  - `collapseSeries` keeps the first or the last occurrence of a 3-occurrence weekly series, and keeps one-off events and a different series.
- [ ] **Step 2: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-match.ts`
  Expected: FAIL (`matchAll` is not exported).
- [ ] **Step 3: Implement** the three exports.
- [ ] **Step 4: Run the smokes.**
  Run: `npx tsx scripts/smoke-calendar-question-match.ts && bash scripts/ci-smokes.sh 2>&1 | tail -3`
  Expected: PASS; the smoke suite stays green.
- [ ] **Step 5: Commit** with the message `feat(ask-calendar): all-matches mode for the event matcher`.

### Task 3: Finding the answer

**Files:**
- Create: `src/services/calendar-questions/find.ts`
- Test: `scripts/smoke-calendar-question-find.ts`

**Interfaces:**
- Consumes: Task 1's `CalendarQuestion` and limits; Task 2's `matchAll` and `collapseSeries`. Also `getCalendarsWithOwners`, `getActivePartnerSummary`, `peopleOf`, `askedLines`, `readLookaheadEvents(…, DEFAULT_ON_DEMAND_READ)`, `holidaysInRange`, and `windowOf` (busy.ts).
- Produces:
  ```ts
  export interface AnswerItem { day: DayKey; startTime: string | null; title: string; whose: string | null; kind: 'event' | 'reminder' | 'birthday' | 'holiday'; age?: number; lastDay?: DayKey }
  export interface FoundAnswer { from: DayKey; to: DayKey; items: AnswerItem[]; googleGap: boolean; unknownPerson: boolean; candidatesCut: number }
  export interface FindDeps { calendarsOf?; partnerOf?; reader?; holidays?; match?; now?: Date }
  export async function findAnswer(user: UserConfig, question: Extract<CalendarQuestion, { kind: 'question' }>, tz: string, locale: Locale, deps?: FindDeps): Promise<FoundAnswer>
  ```
- **Rules:**
  - **Window:**
    - `days` covers its days.
    - `open` + `next`/`all` covers today..today+366.
    - `open` + `last` covers today−92..today, with items starting before `now`.
    - `open` + no `what` covers today..today+6.
  - **People:** `whose` is the person's display name when the item's calendar isn't the asker's own. The asker's own items get `whose` null.
  - **Holidays:** only when the summary would add them (the same culture condition as `src/services/claude.ts` around line 326, and the same `il`).
  - **Time range:** a `range` other than `day` keeps only items overlapping `windowOf(range, day, tz)`.
  - **Series:** on `open`, `collapseSeries(…, last ? 'last' : 'first')`.
  - **With `what`:** candidates are the nearest `1500` to `now`, and the cut is counted. `matchAll` runs over them. `next` keeps the earliest match (a match in progress counts), `last` the latest one before now, `all` every match.
  - **Birthdays:** `age` is computed by the summary's own birthday helper (export it if it's private).
  - **Multi-day items:** listed on their first day inside the window, with `lastDay`.
  - **A name that matches nobody** (per `askedLines`): `unknownPerson: true` and no read.

- [ ] **Step 1: Write the failing smoke**, all with fake deps. Checks:
  - Thursday's question lists the asker's and the partner's items with `whose` set for the partner only.
  - `who: {kind:'person', name:'Dana'}` keeps only Dana's calendars.
  - An unknown name gives `unknownPerson` and makes no reader call.
  - **A camp from yesterday to tomorrow, asked today:** listed, with `lastDay` (Review Focus 3).
  - **America/New_York on 2026-03-08:** an event at 23:30 local is on the 8th, not the 9th (Review Focus 4).
  - `range at 17:00` keeps a 16:30–17:30 event and drops a 10:00 one.
  - **`open` + `what:'dentist'`:** reads today..+366. `matchAll` is called with collapsed candidates. `next` returns the earliest match.
  - `last` reads the 92 days back and returns the latest past match.
  - 1,600 candidates are cut to 1,500, with `candidatesCut: 100`.
  - **Google failing:** `googleGap: true`, and the FamCal items are kept (Review Focus 5).
  - Holidays appear for a Jewish-culture account and not for another.
- [ ] **Step 2: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-find.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `findAnswer`.**
- [ ] **Step 4: Run the smoke.**
  Run: `npx tsx scripts/smoke-calendar-question-find.ts`
  Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(ask-calendar): find what a question asks for`.

### Task 4: The answer's text and its strings

**Files:**
- Create: `src/services/calendar-questions/text.ts`
- Modify: `messages/en.json`, `messages/he.json`, `messages/ru.json` (`bot.calendarQuestion`)
- Test: `scripts/smoke-calendar-question-text.ts`

**Interfaces:**
- Produces: `export function answerText(found: FoundAnswer, question: Extract<CalendarQuestion, {kind:'question'}>, w: { t: CalendarQuestionWords; locale: Locale; tz: string; culture?: string }): { html: string; spoken: string; lines: number }`.
  - Day headers come from `formatDateHeader`. A line is `HH:mm Title`, plus ` (whose)` when it isn't the asker's. All-day items have no time. Birthdays carry the summary's "(Birthday)" and age, and holidays their name.
  - At most 25 lines, then `moreLines` with N.
  - `googleGap` adds `googleGap`, and `unknownPerson` gives `unknownPerson`.
  - An empty `days` window gives `nothingOn` with the window. An empty thing search gives `notFound` with the thing and the window. `tooManyDays` and `outOfRange` give their own lines.
  - Hebrew text starts with `leadRtl` (ask-in-chat/text.ts). Titles are HTML-escaped.
- **Keys:** `bot.calendarQuestion.{heading, headingThing, nothingOn, notFound, moreLines, googleGap, unknownPerson, tooManyDays, outOfRange, couldNotRead, proOnly, plansButton}`. `proOnly` reads "Asking ZeHayom about your calendar comes with the Pro plan." (he/ru written natively).

- [ ] **Step 1: Write the failing smoke.** Checks:
  - Two days with three items give two headers in order, 24 h times, and `(Dana)` on the partner's line only.
  - An all-day birthday shows the age.
  - 30 items give 25 lines plus "and 5 more".
  - `spoken` holds the heading, 3 lines and "and N more".
  - **Hebrew:** the text starts with the RTL lead (Review Focus 2).
  - A title `<b>x</b>` is escaped.
  - `googleGap` adds its note while keeping the items.
  - `nothingOn`, `notFound`, `unknownPerson`, `tooManyDays` and `outOfRange` each produce their key's text.
  - Every `bot.calendarQuestion` key exists in he, en and ru, and none is empty.
- [ ] **Step 2: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-text.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement** the text and the strings in three languages.
- [ ] **Step 4: Run the smoke.**
  Run: `npx tsx scripts/smoke-calendar-question-text.ts`
  Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(ask-calendar): the answer's text`.

### Task 5: One entry point and the typed routes

**Files:**
- Create: `src/services/calendar-questions/answer.ts`
- Modify: `src/services/webhook-handlers.ts` (Telegram `routeTypedReminderText` call site, gets `chat.type`; the WhatsApp unknown-text branch)
- Modify: `scripts/smoke-pause.ts` (`answer.ts` in `NOT_PAUSED`: a reply to the person's own message)
- Test: `scripts/smoke-calendar-question-answer.ts`

**Interfaces:**
- Produces:
  ```ts
  export type QuestionOutcome = 'answered' | 'notQuestion' | 'notAllowed';
  export interface AnswerInput { user: UserConfig; text: string; platform: MessagingPlatform; chatId: number | string; source: 'typed' | 'voice' }
  export async function answerCalendarQuestion(input: AnswerInput, deps?: AnswerDeps): Promise<QuestionOutcome>
  export async function routeTypedTelegramText(chatId: number, telegramUserId: number, text: string, messageId: number, chatType: string, deps?: RouteDeps): Promise<void>
  ```
- **The answer's order:**
  1. `access` (`ask_in_chat`). Not allowed: return `notAllowed`, with no model call.
  2. The zone (`resolveUserTimezone`).
  3. `readCalendarQuestion` with the person's language. Not a question: return `notQuestion`.
  4. `findAnswer` → `answerText` → send.
     - **Telegram:** HTML, plus the Open button `web_app` to `buildUrl('/<lang>/dashboard?user_id=<telegramId>')` with `menuButtonLabel(menuButton.open)` (the partner-notes button).
     - **WhatsApp:** `{ format: HTML, telegramCta }`.
  5. `source === 'voice'`: `speakOutcome(chatId, spoken, user, service)`.
  6. Log one `[ask-calendar] user <id>: source=… platform=… kind=<day|thing> window=<kind> found=<n> lines=<n> cut=<n> ai=<ms>` line.
  7. `AskWindowError` after retries: send `couldNotRead` and return `answered`. Any other error: `captureError(error, 'ask-calendar')`, send `errors.generic` (or the existing generic key), and return `answered`.
- **Telegram typed** (`routeTypedTelegramText`, replacing the call to `routeTypedReminderText`; that function stays as the reminder step):
  - Not `chatType === 'private'`: the reminder step only, as today.
  - No account: as today.
  - `answerCalendarQuestion` returns:
    - `answered`: stop.
    - `notQuestion`: the reminder step, as today.
    - `notAllowed`: with a reminder keyword, the reminder step; otherwise send `proOnly` with the plans button (`<home>#plans`, as Ask in a chat builds it).
- **WhatsApp typed:** in the `!isNewUser && !lowerText.startsWith('link ')` branch, before the menu, look up the account by the existing commandUserId lookup. When `answerCalendarQuestion` returns `answered`, stop; otherwise send the menu as today.

- [ ] **Step 1: Write the failing smoke** with fake deps (no network, no DB). Checks:
  - **Not allowed:** no reader call; the outcome is `notAllowed`.
  - **Allowed, `notQuestion`:** nothing is sent.
  - **Allowed question on Telegram:** one send with `reply_markup.inline_keyboard[0][0].web_app.url` containing `/dashboard?user_id=`.
  - **WhatsApp:** the send has `telegramCta`.
  - **Voice:** `speakOutcome` is called with the spoken text. Typed: it isn't.
  - **Logs:** the captured console holds no question text, title or name. Feed a question with a distinct marker word and a title marker, then assert neither marker is in any log line.
  - **Routes:**
    - Private Telegram "remind me to call mom at 5" with the reader faked to `notQuestion`: the reminder step is called once (Review Focus 1).
    - Not allowed with "hi": `proOnly` is sent. Not allowed with a reminder keyword: the reminder step is called.
    - A group chat: the reader is never called.
- [ ] **Step 2: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-answer.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement** `answer.ts`, the Telegram route, the WhatsApp branch and the smoke-pause entry.
- [ ] **Step 4: Run the smokes.**
  Run: `npx tsx scripts/smoke-calendar-question-answer.ts && npx tsx scripts/smoke-pause.ts && npx tsx scripts/smoke-no-personal-logs.ts && npx tsx scripts/smoke-native-reminder-typed.ts`
  Expected: all PASS.
- [ ] **Step 5: Commit** with the message `feat(ask-calendar): answer typed questions on Telegram and WhatsApp`.

### Task 6: Voice questions

**Files:**
- Modify: `src/services/voice/gemini-voice.ts` (voice mode only: a top-level `"question"` field and `"none"` allowed; a non-voice mode ignores both)
- Modify: `src/services/voice/handler.ts` (Telegram) and the WhatsApp voice flow in `src/services/webhook-handlers.ts`
- Test: `scripts/smoke-calendar-question-voice.ts`

**Interfaces:**
- Produces in `gemini-voice.ts`:
  - `export const QUESTION_ONLY = 'question_only'`.
  - `processVoiceWithGemini` also returns `question: string | null`. This is the question's own words as said, trimmed, with at most `WHAT_MAX_CHARS * 4` characters kept.
  - In voice mode, `intent: "none"` with a non-empty `question` gives `intentResult = { intent: 'create', confidence: 'low', error: QUESTION_ONLY }` and no `intentResults`.
- **The handlers:**
  - When `intentResult.error === QUESTION_ONLY` and there are no valid action intents: call `answerCalendarQuestion({ …, text: question, source: 'voice' })` and return. There is no "not understood" reply, no anchor question and no audio stash.
  - When `question` is set alongside actions: run the actions exactly as today, then call `answerCalendarQuestion`. On `notAllowed`, Telegram gets `proOnly` once.

- [ ] **Step 1: Write the failing smoke.** Checks:
  - The voice prompt mentions `"question"` and allows `"none"`. The text and image prompts are unchanged: compare `buildEventExtractionPrompt` output for text and image mode before and after, as Task 1 Step 1 does.
  - `{"transcription":"…","intent":"none","question":"when is the dentist?"}` parses to `QUESTION_ONLY` with `question` set.
  - A create plus a question keeps the create and the question.
  - A text-mode `"question"` field is ignored.
  - A handler-level check with the handler's deps faked: QUESTION_ONLY calls the answerer once and sends no not-understood text.
- [ ] **Step 2: Run it to see it fail.**
  Run: `npx tsx scripts/smoke-calendar-question-voice.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement** the reader change and both handler branches.
- [ ] **Step 4: Run the smokes.**
  Run: `npx tsx scripts/smoke-calendar-question-voice.ts && bash scripts/ci-smokes.sh 2>&1 | tail -3`
  Expected: PASS; the suite stays green.
- [ ] **Step 5: Commit** with the message `feat(ask-calendar): voice questions`.

### Task 7: Plan line, welcome line, legal texts, docs

**Files:**
- Modify: `messages/{en,he,ru}.json`:
  - `subscription.screen.proAskCalendar`;
  - the Telegram start/welcome and the WhatsApp welcome get one line each;
  - the `legal.*` lines in spec §8.
- Modify: `app/[locale]/(app)/subscription/SubscriptionClient.tsx:178` (the PRO list gets `t('proAskCalendar')`)
- Modify: `src/site/legal.ts` (`LEGAL_UPDATED` → `'2026-12-17'` for both)
- Modify: `scripts/smoke-terms-plans.ts` (the `askInChat` flag's Terms line now reads the merged sentence)
- Modify: `CLAUDE.md` (one rule paragraph), `README.md` (one feature line)
- Test: `scripts/smoke-terms-plans.ts`, `scripts/smoke-brand.ts`, `scripts/smoke-ask-in-chat-legal.ts`

- [ ] **Step 1: Update `smoke-terms-plans.ts`** to expect the merged plan sentences (spec §8) in en, he and ru.
  Run: `npx tsx scripts/smoke-terms-plans.ts`
  Expected: FAIL (the Terms still have the old line).
- [ ] **Step 2: Write the texts.**
  - The legal lines exactly as spec §8 (en), with he and ru to the same meaning in natural language.
  - The plan-screen line: "Asking ZeHayom about your calendar". The welcome lines say you can ask about your calendar, typed or by voice.
  - The `CLAUDE.md` rule names:
    - the reader (`readCalendarQuestion` on `parseWindowFields`);
    - the finder (`findAnswer`, the summary's calendars, `matchAll`);
    - the one entry (`answerCalendarQuestion`), its gate (`ask_in_chat`, no model call when refused) and its log rule.
- [ ] **Step 3: Run the smokes.**
  Run: `npx tsx scripts/smoke-terms-plans.ts && npx tsx scripts/smoke-ask-in-chat-legal.ts && npx tsx scripts/smoke-brand.ts`
  Expected: PASS.
- [ ] **Step 4: Commit** with the message `docs(ask-calendar): plan line, welcome line, Terms and Privacy Policy`.

### Finish

- **The checks:** `npx tsc --noEmit`, `npm run lint`, `bash scripts/ci-smokes.sh`, `npx next build`.
- **The final review:** one whole-branch review on the most capable model. Fix every valid finding.
- **Shipping:**
  1. The CI mirror on a fresh clone: `bash <scratchpad>/ci-mirror.sh <out>`.
  2. Fast-forward main, push, and run `wait-deploy.sh <sha>` in the background.
  3. Delete this plan file once shipped, and send a push notification.
