# Model-written calendar answers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a question about one's own calendar is answered by the model in words, from the items the code found, with every clock time and date filled in by code.

**Architecture:** the reader and finder stay; the finder adds each item's end and place. A new answer call (`reply.ts`, prompt `calendar-answer.ts`) returns `{answer, show, times}` with `{start:n}` / `{end:n}` / `{day:n}` tokens; code checks it, asks once more after a rejection, and falls back to today's list. `answerText` stays the only writer and renders either form.

**Tech Stack:** TypeScript, Gemini through `generateAICompletion` (admin model + thinking, `withGeminiRetry`), smoke scripts run by `npx tsx`.

**Spec:** `docs/superpowers/specs/2026-12-17-calendar-questions-design.md` §14 (owner "go", 2026-12-18).

## Global Constraints

- Every clock time and date in a reply comes from code; a model answer holding a digit pair joined by `:`, `.`, `/` or `-` outside a token is refused.
- `ANSWER_ITEMS_MAX = 200`, `ANSWER_MAX_CHARS = 400`, 2 attempts; `show` is 1-based from the model, 0-based in code.
- No console line or Sentry field holds the question, the answer, a title, a place or a name (`scripts/smoke-no-personal-logs.ts`).
- Strings in `messages/` only; Hebrew gender-neutral; Russian NBSP after one-letter words and before a dash in the legal edits.
- The Gemini model and thinking level are unchanged; no timeout or loop of our own around the call.
- Smokes run with a fake env (`scripts/ci-smokes.sh`); no smoke reaches Gemini.

## Review Focus

1. A Hebrew answer: tokens inside RTL text stay LTR-isolated, and the answer line leads right to left.
2. An item with no start (began on an earlier day) or no end (all-day, reminder): its tokens are refused, its span line reads "until 13:00" or plain.
3. The model returning `show` items in a non-chronological order across several days: day lines repeat at each change, never wrongly merged.
4. The answer call failing on an existing smoke path that injects no `reply`: no smoke may reach the real model.
5. Prompt injection through an event title or the question: the output can only be the three checked fields.

---

### Task 1: The finder carries each item's end and place

**Files:** Modify `src/services/calendar-questions/find.ts`; Test `scripts/smoke-calendar-question-find.ts`; fix item helpers in `scripts/smoke-calendar-question-text.ts`.

**Interfaces:** Produces `AnswerItem.endTime: string | null` (HH:mm on the person's clock from `localSpan`; null for all-day, reminder, holiday and an item whose end is not after its start) and `AnswerItem.place: string | null` (`event.location` trimmed, else null).

- [ ] Write checks: a timed event 07:30–13:00 → `endTime '13:00'`; all-day and birthday → null; a reminder → null; an item that began yesterday → `startTime null`, `endTime` set; an overnight 22:00–02:00 → `endTime '02:00'`; `location ' Clinic '` → `place 'Clinic'`, none → null.
- [ ] Run `npx tsx scripts/smoke-calendar-question-find.ts`: the new checks fail.
- [ ] Add both fields in the `items` map of `findAnswer`.
- [ ] Run the find and text smokes: pass. `npx tsc --noEmit`: clean.
- [ ] Commit `feat(ask-calendar): items carry their end and place`.

### Task 2: The reader's `what` rule

**Files:** Modify `src/prompts/calendar-question.ts`; Test `scripts/smoke-calendar-question-read.ts`.

- [ ] Check: the built prompt says a question about the items of some days (when they start or end, how long, which comes first, whether free) has `what` null, with "when do the kids finish today?" and "מתי הילדים מסיימים היום?" as examples.
- [ ] Run the read smoke: fails. Edit the `what` rule. Run: passes.
- [ ] Commit `fix(ask-calendar): end-time questions read as the day's items`.

### Task 3: The answer call

**Files:** Create `src/prompts/calendar-answer.ts`, `src/services/calendar-questions/reply.ts`, `scripts/smoke-calendar-question-reply.ts`.

**Interfaces:**
- `CALENDAR_ANSWER_SCHEMA`; `buildCalendarAnswerPrompt(input: { today: string; weekday: string; time: string; tz: string; language: 'en' | 'he' | 'ru'; question: string; items: string[] }): string` — question and items between BEGIN/END markers, markers stripped from the data.
- `type ReplyTimes = 'start' | 'span'`; `interface ModelReply { answer: string; show: number[]; times: ReplyTimes }` (show 0-based); `class ModelReplyError`.
- `parseModelReply(text: string, items: AnswerItem[]): ModelReply` — throws `ModelReplyError` naming the rule, never a value.
- `itemForModel(item: AnswerItem, n: number, whoseWord: (p: Person) => string): string`.
- `writeReply(question: string, items: AnswerItem[], o: { now: Date; tz: string; language: Locale; whoseWord: (p: Person) => string; complete?: CompletionFn }): Promise<{ reply: ModelReply | null; attempts: number }>` — null with no call over `ANSWER_ITEMS_MAX`; a rejection is asked again once with the reason; throws the second `ModelReplyError` or the model's own error.

- [ ] Write the smoke: good answer accepted (whitespace collapsed, show 1-based→0-based); refused: not JSON, empty or >400 chars, "13:00", "13.00", "17/12", "2026-12-18" typed, `{start:9}` with 3 items, `{end:2}` on an all-day item, `{start:n}` on a began-earlier item, `{foo:1}`, show 0 or 4 or a repeat, times "end"; retry passes the reason; second rejection throws; model error throws; 201 items → no call; the prompt holds the markers once each and strips them from a title.
- [ ] Run: fails (no module). Implement. Run: passes.
- [ ] Commit `feat(ask-calendar): the model words the answer`.

### Task 4: The text renders the model's answer

**Files:** Modify `src/services/calendar-questions/text.ts`; Test `scripts/smoke-calendar-question-text.ts`.

**Interfaces:** `answerText(found, question, w, reply?: ModelReply | null): AnswerText`; exported `personWord(p: Person, w: AnswerWords): string` (today's `nameOf`).

- [ ] Checks: tokens filled in en/he/ru (`{day:n}` as Ask in a chat's short day; times isolated in Hebrew); the answer bold and escaped; `show` order kept; span lines "07:30–13:00 Kindergarten (Avi)"; a began-earlier item "until 13:00 …" (the `until` key); day lines when shown items span days, repeated at each change; 25-line cap with "and N more"; empty `show` → the answer alone; spoken = answer + 3 lines + "and N more"; the Google note; no reply → today's output byte for byte.
- [ ] Run: fails. Implement. Run: passes.
- [ ] Commit `feat(ask-calendar): the answer's text from the model's reply`.

### Task 5: Wiring, fallback and the log

**Files:** Modify `src/services/calendar-questions/answer.ts`; Test `scripts/smoke-calendar-question-answer.ts`.

**Interfaces:** `AnswerDeps.reply?: (text: string, items: AnswerItem[], ctx: { now: Date; tz: string; words: AnswerWords }) => Promise<{ reply: ModelReply | null; attempts: number }>`.

- [ ] Checks: `fakes()` injects a reply fake (no smoke reaches the model); no reply call when nothing is found, an unknown person, too many days, out of range; a reply used in the sent HTML and the spoken form; a reply throw → today's list sent, reported with stage `reply`, `answer=fallback`; null (over the cap) → `answer=fallback`; the log line has `answer=model|fallback|none ai2=`; no log holds the question, answer, title, place or name.
- [ ] Run: fails. Implement. Run all `smoke-calendar-question-*` and `smoke-no-personal-logs`: pass.
- [ ] Commit `feat(ask-calendar): answers through the model, the list as fallback`.

### Task 6: Legal texts and the rules

**Files:** `messages/{en,he,ru}.json` (Terms `ai.blocks.1.1`, Privacy `processors.blocks.1.0.items.1`), `scripts/lib/legal-questions.ts` (Q8 new text, old Q8 into REPLACED, Q9 the Terms line), `scripts/smoke-calendar-question-legal.ts` (day 2026-12-18), `src/site/legal.ts` (`LEGAL_UPDATED` 2026-12-18), `CLAUDE.md` (the calendar-questions rule), the spec's status line.

- [ ] Update the table first; run the legal smoke: fails. Edit the messages (ru NBSP); run: passes, with `smoke-terms-plans`.
- [ ] Commit `docs(ask-calendar): the model writes answers: Terms, Privacy Policy, CLAUDE.md`.

### Task 7: Paid live check (owner OK'd: ~20 calls, < 20 US cents)

- [ ] A temp script `scripts/tmp-live-answer.ts` (not `smoke-*`): ~10 made-up questions in he/en/ru (the two from 2026-12-18 among them) on made-up items through the real `readCalendarQuestion` and `writeReply`; prints only the parsed fields and the rendered text. Stop on the first error. Delete it after; nothing committed.
