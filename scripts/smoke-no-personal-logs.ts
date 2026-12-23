// Guard: no console line and no Sentry field holds a person's data (owner 2026-12-02: the logs printed WhatsApp phone
// numbers and event titles). Railway keeps every console line for about a week, and Sentry attaches recent console lines
// to each error report it keeps. What a log line says of a person is their FamCal id, a count, a length, a kind or a
// status; never:
//   - a phone number or a WhatsApp address (a number, Meta's recipient_id or wa_id, getWhatsAppChatId's answer);
//     whatsAppAddressKind (src/services/user-service.ts) says which kind it is,
//   - a WhatsApp message id (Meta's wamid, a send's answer or a status's id): it is a base64 protobuf whose first field is
//     the recipient's phone number, so a log shows it through waMessageForLog (src/lib/log-safe.ts), a short fingerprint
//     that still matches a send to its statuses (owner 2026-12-22),
//   - an event's text (its title, description or attendees),
//   - a person's name (a user's, a Telegram sender's, a contact's), anywhere Sentry sees it: Sentry's user is the id only
//     (setUserContext), and notifyAdminWarning's message and Sentry get no name (the subject's name and `chatOnly` go
//     to the admins' own Telegram chat only),
//   - what a person typed or said, or the model's words about it (a message's text, a caption, a transcript, a
//     command's arguments: /start's carries a token, /weather's a place),
//   - an email address, a Google calendar's id included: a person's calendar is named by their address, so a calendar
//     id is logged through calendarIdForLog (src/lib/log-safe.ts) and Sentry scrubs the Calendar API's paths
//     (src/lib/sentry-scrub.ts, scripts/smoke-sentry-scrub.ts #18).
//   - a Telegram id or a chat id in place of the FamCal id (a private Telegram chat's id is the person's Telegram id; owner
//     2026-12-22): a line names `user.id`, and before the account is read the caller goes through callerForLog
//     (src/lib/log-safe.ts). An id that is Telegram's is named so (`telegramId`, `chatId`; #9), or the scanner cannot see it.
// A place and its coordinates have their own guard (scripts/smoke-no-open-meteo.ts), on the same scanner
// (scripts/lib/console-calls.ts).
//
// Static: the scanner reads every console and Sentry call of src/, app/, components/, i18n/, instrumentation.ts and
// proxy.ts. Runtime: notifyAdminWarning, notifyAdminNotice and setUserContext with Sentry and the bot faked, the Redis lock,
// and Telegram updates through the real webhook handler. No network, no DB.
//
// Run with the fake env (never the real one), from the repo root:
//   bash scripts/ci-smokes.sh   (or the single-smoke runner)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { argsOf, callsIn, CONSOLE_CALL, maskCode, wordsOf, type MaskedCall } from './lib/console-calls';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);

const results: { name: string; ok: boolean; reason?: string }[] = [];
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
const show = (v: unknown) => JSON.stringify(v);
const files = (dir: string): string[] =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(rel);
    return [rel];
  });
const CODE_FILES = [...files('src'), ...files('app'), ...files('components'), ...files('i18n'), 'instrumentation.ts', 'proxy.ts']
  .filter(f => /\.(t|j)sx?$/.test(f));

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`network is blocked in this smoke test: ${String(input)}`);
}) as typeof fetch;

// ---- what a log line must not hold ----

/** A phone number or a WhatsApp address, by the names the code gives them. */
const PHONE = new Set(['phone', 'whatsappPhone', 'candidatePhone', 'contactPhone', 'normalizedPhone', 'rawPhone', 'fromId', 'recipient_id', 'wa_id', 'waId', 'waChatId', 'getWhatsAppChatId']);
/**
 * A WhatsApp message id (a wamid) by the names the code gives it: a send's answer (`tplId`), the webhook's message and
 * status ids (`waMessageId`, `status.id`, `message.id`), and the wa-prefixed names. Shown only through waMessageForLog.
 * A bare `messageId` or `msgId` is not here: Telegram's are plain numbers and share the names, so a WhatsApp id is named as
 * above (or `message_id:` in a Sentry extra, below) wherever one is logged.
 */
const WA_MESSAGE_ID = new Set(['wamid', 'waMessageId', 'waMsgId', 'tplId', 'wa_message_id']);
/** The owners whose `.id` is a WhatsApp message's or status's id (webhook-handlers.ts: `status.id`, `message.id`). */
const WA_ID_OWNERS = new Set(['status', 'message', 'msg', 'waMessage']);
/** A log field named for a message id (`message_id: …` in a Sentry extra): its value is shown only through waMessageForLog. */
const UNSAFE_MESSAGE_ID_ENTRY = /\b(?:wa_)?(?:message|msg)_id\s*:(?!\s*(?:waMessageForLog\(\)\s*[,}]|string\b|number\b))/g;
/** An event's or a message's text, a transcript, the model's words, an email address. */
const TEXT = new Set(['summary', 'title', 'description', 'attendees', 'organizer', 'text', 'caption', 'transcript', 'transcription', 'email', 'emailAddress']);
/** A person's name. */
const NAME = new Set(['name', 'first_name', 'firstName', 'last_name', 'lastName', 'username', 'userName', 'personName', 'contactName', 'displayName']);
/** A calendar's id: a person's Google calendar is named by their email address (calendarIdForLog shows it as <address>). */
// A FamCal calendar's id (nativeCalendarId) is no address and stays as it is
const CALENDAR_ID = /^(?:(?!native)\w*calendar_?id|onCalendar|moveTo)$/i;
/**
 * A Telegram id or a chat id, by the names the code gives them (and the webhook's `<kind>UserId`s, which are the sender's
 * Telegram id; `callerId` is a command's caller, `requestedId` a request's user_id). The console and Sentry show it only through callerForLog, and only where no account was read.
 */
const TELEGRAM_ID = /^(?:\w*telegram_?(?:user_?)?id|tg_?(?:user_?)?id|\w*chat_?id|(?:voice|callback|reply|photo|fwd|text|caller|query)UserId|callerId|requestedId)$/i;
/** The owners whose `.id` is a Telegram sender's: `from.id`, `query.from.id`, `albumFrom.id`. */
const TELEGRAM_SENDER = /^(?:\w*From|from|tgUser)$/;
/**
 * callerForLog given an id read from an account (`user.telegramId`, `account.whatsappPhone`, an admin's): the account is in
 * hand, so the line has its `user.id` to name. Scanned in the whole file: the answer is often put in a variable first.
 */
const CALLER_OF_AN_ACCOUNT = /\bcallerForLog\s*\([^,)]*?(?:\.\s*(?:telegramId|whatsappPhone|whatsappBsuid)\b|\badmin\w*(?:telegram|chat)Id\b)/gi;
/** A log field named for a Telegram or chat id (`telegram_id: …`, `chat_id: …`) with any value but callerForLog(...). */
const UNSAFE_TELEGRAM_ENTRY = /\b(?:telegram_?id|chat_?id)\s*:(?!\s*(?:callerForLog\(\)\s*[,}]|string\b|number\b|bigint\b))/gi;
/** The same field anywhere in a file (`telegram_id` is the codebase's name for a log field only): an extras object is often built before its call. */
const UNSAFE_TELEGRAM_FIELD = /\btelegram_id\s*\??\s*:(?!\s*callerForLog\(\))/g;
/**
 * A pending card's id: `<chat id>:<time>`, or `wa:<phone number>:<time>` on WhatsApp. Shown only through keyForLog. A
 * button's callback data can hold one, so a log gives the button's kind (`button: data.split(':')[0]`), never the data.
 */
const PENDING_ID = new Set(['pendingId', 'fullPendingId', 'pending_id', 'callback_data']);
/** `x.telegramId ? 'set' : 'missing'` (not `??`, not `?.`) and `typeof chatId` say whether there is one or its type, never the id. */
const TELEGRAM_ID_TEST = /\btypeof\s+[\w$.]+|[\w$.?!]*telegramId\s*\?(?![?.])/g;
/**
 * What a TEXT or NAME word may be read from: an error's, a status's or our own fixed thing's, never a person's. `error.name`,
 * `errorInfo.title` (Meta's error title), `template.name` (our WhatsApp template), `provider.name` (FamCal or Google).
 */
const NOT_A_PERSON = new Set(['error', 'err', 'errorInfo', 'problem', 'provider', 'template', 'config', 'MODEL_CONFIG', 'constructor']);

/** The Sentry calls (and the admin notifier, which sends to Sentry): every argument but notifyAdminWarning's 3rd and 4th, which go to the admins' Telegram chat only. */
const SENTRY_CALL = /\b(?:captureError|captureWarning|captureInfo|captureException|captureMessage|captureSignInFailure|addBreadcrumb|setUser|setUserContext|setExtra|setExtras|setTag|setTags|setContext|notifyAdminError|trackActivity|trackActivityAsync|googleWriteFailure|googleFailure)\s*\(/g;
const ADMIN_WARNING_CALL = /\bnotifyAdminWarning\s*\(/g;

/** The arguments with every calendarIdForLog(...), waMessageForLog(...), callerForLog(...) and keyForLog(...) emptied: what they are given is shown safely. */
const withoutSafeIds = (args: string) =>
  args
    .replace(/\bcalendarIdForLog\s*\((?:[^()]|\([^()]*\))*\)/g, 'calendarIdForLog()')
    .replace(/\bwaMessageForLog\s*\((?:[^()]|\([^()]*\))*\)/g, 'waMessageForLog()')
    .replace(/\bcallerForLog\s*\((?:[^()]|\([^()]*\))*\)/g, 'callerForLog()')
    .replace(/\bkeyForLog\s*\((?:[^()]|\([^()]*\))*\)/g, 'keyForLog()');

/** A calendar id's entry (`calendar_id:`, `to_calendar_id:`, `calendarId:`) whose value is anything but calendarIdForLog(...), whatever the value is called. */
const UNSAFE_CALENDAR_ENTRY = /\b(?!native)\w*calendar_?id\s*:(?!\s*(?:calendarIdForLog\(\)\s*[,}]|string\b))/gi;
/**
 * A log field named in snake case (`calendar_id`, `to_calendar_id`: the codebase's name for a Sentry extra or an analytics
 * field), anywhere in a file: an extras object is often built before the call that sends it (`const ids = { ... }`).
 */
const UNSAFE_CALENDAR_FIELD = /\b(?!native)[a-z_]*calendar_id\s*:(?!\s*(?:calendarIdForLog\(\)\s*[,}]|string\b))/g;

/**
 * What a plain initializer (no template, no object) gives its variable: a choice's condition, the arguments of every call but
 * a cast (`String(chatId)` is the id, `await getUserByTelegramId(telegramId)` is not) and a cast's type left out; empty for
 * a comparison, which is true or false.
 */
function valueOf(init: string): string {
  let text = init.replace(TELEGRAM_ID_TEST, '').replace(/^[^?]*?[^?]\?(?![?.])/, '');
  for (let before = ''; before !== text; ) {
    before = text;
    text = text.replace(/\b(?:String|Number|BigInt|parseInt)\s*\(([^()]*)\)/g, ' $1 ').replace(/[\w$.]+\s*\([^()]*\)/g, '');
  }
  return /[=!]==?|[<>]/.test(text) ? '' : text.replace(/\bas\s+\w+/g, '');
}

/**
 * The variables of a file (its text masked) written from a Telegram or chat id: `const key = \`album:${chatId}:…\``, a plain
 * alias (`const who = chatId`, `String(from.id)`), and one written from such a variable. A log line that prints one prints
 * the id.
 */
function telegramTexts(masked: string): Set<string> {
  const names = new Set<string>();
  const safe = withoutSafeIds(masked);
  const written: [string, string][] = [
    ...[...safe.matchAll(/\b(?:const|let)\s+(\w+)\s*(?::[^=;]+)?=([^;]*\$\{[^;]*);/g)].map((m): [string, string] =>
      [m[1], [...m[2].matchAll(/\$\{([^}]*)\}/g)].map(t => `(${t[1]})`).join(',').replace(TELEGRAM_ID_TEST, '')]),
    ...[...safe.matchAll(/\b(?:const|let)\s+(\w+)\s*(?::[^=;{}]+)?=(?![=>])([^;{}`]*);/g)].map((m): [string, string] => [m[1], `(${valueOf(m[2])})`]),
  ];
  const isId = (w: ReturnType<typeof wordsOf>[number]) =>
    TELEGRAM_ID.test(w.word) || (w.word === 'id' && w.owner !== null && TELEGRAM_SENDER.test(w.owner)) || (!w.owner && !w.afterDot && names.has(w.word));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, value] of written) {
      if (names.has(name) || !wordsOf(value).some(w => w.isValue && !w.isKey && isId(w))) continue;
      names.add(name);
      grew = true;
    }
  }
  return names;
}

/** What a call's masked arguments hold that a log must not: '<word> (<kind>)' per hit. `telegramNames` are the file's telegramTexts. */
function personalIn(args: string, telegramNames: ReadonlySet<string> = new Set()): string[] {
  const hits: string[] = [];
  const telegram = withoutSafeIds(args).replace(TELEGRAM_ID_TEST, '');
  for (const m of telegram.matchAll(UNSAFE_TELEGRAM_ENTRY)) hits.push(`${m[0].replace(/\s*:.*$/, '')}: not through callerForLog (Telegram id)`);
  for (const w of wordsOf(telegram)) {
    if (PENDING_ID.has(w.word) && (w.word === 'callback_data' || (w.isValue && !w.isKey))) hits.push(`${w.word} (a chat id or a phone number inside: not through keyForLog)`);
    if (!w.isValue || w.isKey) continue;
    if (TELEGRAM_ID.test(w.word) || (w.word === 'id' && w.owner !== null && TELEGRAM_SENDER.test(w.owner)) || (!w.owner && !w.afterDot && telegramNames.has(w.word))) {
      hits.push(`${w.owner ? `${w.owner}.` : ''}${w.word} (Telegram id: log user.id, or callerForLog before the account is read)`);
    }
  }
  for (const m of withoutSafeIds(args).matchAll(UNSAFE_CALENDAR_ENTRY)) hits.push(`${m[0].replace(/\s*:.*$/, '')}: not through calendarIdForLog (calendar id)`);
  for (const m of withoutSafeIds(args).matchAll(UNSAFE_MESSAGE_ID_ENTRY)) hits.push(`${m[0].replace(/\s*:.*$/, '')}: not through waMessageForLog (WhatsApp message id)`);
  for (const w of wordsOf(withoutSafeIds(args))) {
    if (!w.isValue || w.isKey) continue;
    if (WA_MESSAGE_ID.has(w.word) || (w.word === 'id' && w.owner !== null && WA_ID_OWNERS.has(w.owner))) {
      hits.push(`${w.owner ? `${w.owner}.` : ''}${w.word} (WhatsApp message id: not through waMessageForLog)`);
    } else if (PHONE.has(w.word)) hits.push(`${w.owner ? `${w.owner}.` : ''}${w.word} (phone)`);
    else if (CALENDAR_ID.test(w.word)) hits.push(`${w.owner ? `${w.owner}.` : ''}${w.word} (calendar id)`);
    else if ((TEXT.has(w.word) || NAME.has(w.word)) && !(w.owner && NOT_A_PERSON.has(w.owner))) {
      // A bare `name` is a variable of the code (a step's, an error's, a route's); a person's name is read from someone
      if (w.word === 'name' && !w.afterDot) continue;
      hits.push(`${w.owner ? `${w.owner}.` : ''}${w.word} (${NAME.has(w.word) ? 'name' : 'text'})`);
    }
  }
  return hits;
}

/** Every console and Sentry call of a text that holds a person's data, as 'line N: what' (each once). */
function personalCalls(text: string): string[] {
  const out = new Set<string>();
  const telegramNames = telegramTexts(maskCode(text));
  const report = (calls: MaskedCall[], pick: (call: MaskedCall) => string) => {
    for (const call of calls) {
      const hits = personalIn(pick(call), telegramNames);
      for (const hit of hits) out.add(`line ${call.line}: ${hit}`);
    }
  };
  report(callsIn(text, CONSOLE_CALL), c => c.args);
  report(callsIn(text, SENTRY_CALL), c => c.args);
  report(callsIn(text, ADMIN_WARNING_CALL), c => `(${argsOf(c.args).slice(0, 2).join(',')})`);
  const masked = withoutSafeIds(maskCode(text));
  for (const m of masked.matchAll(UNSAFE_CALENDAR_FIELD)) {
    out.add(`line ${masked.slice(0, m.index).split('\n').length}: ${m[0].replace(/\s*:.*$/, '')}: not through calendarIdForLog (calendar id)`);
  }
  const raw = maskCode(text);
  for (const m of raw.matchAll(CALLER_OF_AN_ACCOUNT)) {
    out.add(`line ${raw.slice(0, m.index).split('\n').length}: ${m[0]}…: the account is read, so log its user.id`);
  }
  for (const m of masked.matchAll(UNSAFE_TELEGRAM_FIELD)) {
    out.add(`line ${masked.slice(0, m.index).split('\n').length}: telegram_id: not through callerForLog (Telegram id)`);
  }
  return [...out];
}

async function main() {
  await check('#1 the scanner finds each shape: a template, an object (shorthand, value), an argument, a call over lines, a Sentry extra, a breadcrumb, Sentry\'s user, an admin warning\'s message, a calendar id', () => {
    for (const probe of [
      'console.log(`[Reminders] Sent to user ${user.id} for event: ${reminder.event.summary}`)',
      'console.error(`[WhatsApp Status] FAILED msg=${status.id} to=${status.recipient_id}`, summary)',
      "console.log('[Moderation] Dropped', { candidatePhone })",
      "console.warn('x', { who: user.name })",
      'console.log(`[WhatsApp] Processing from user: "${text}"`)',
      "console.info(\n  'linked',\n  whatsappPhone,\n)",
      "captureError(e, 'wa-voice-error-send', { phone }, 'warning')",
      "captureError(e, 'x', { recipient_id: status.recipient_id })",
      "addBreadcrumb('command_started', { command: '/weather', args: message.text })",
      'Sentry.setUser({ id: String(userId), username: from.first_name })',
      'setUserContext(userId, from.first_name)',
      'notifyAdminWarning(\'Token\', `User ${user.id} (${user.name}) needs to refresh`)',
      'console.log(`[Delivery] Sending WA template to user ${user.id} (${getWhatsAppChatId(user)})`)',
      "captureError(error, 'calendar-fetch-range', { calendarId }, 'warning')",
      "trackActivityAsync(user.id, 'voice_event_created', { calendar_id: target, source: 'app' })",
      'console.warn(`calendar ${log.calendarId} failed`)',
      'console.warn(`[VoiceShow] dropped ${JSON.stringify(t.text)}`)',
      "console.log('[x] created', cmd.title)",
      "console.log('[x] titles', events.map(e => e.summary))",
      'console.log(`[x] for ${user!.name}`)',
      'console.log(`[x] for ${users[0].name}`)',
      "captureError(e, 'x', { from_calendar_id: key.calendarId, to_calendar_id: to })",
      "captureError(e, 'x', { calendar_id })",
      "const ids = { user_id: user.id, to_calendar_id: to };",
      "return googleWriteFailure(error, 'calendar-create-event', { who: user.name });",
      'console.log(`[WhatsApp Status] ${status.status} msg=${status.id}`)',
      "captureError(e, 'whatsapp-status-failed', { message_id: statusId })",
      "captureError(e, 'whatsapp-status-recipient', { message_id: status.id }, 'warning')",
      'console.log(`[Delivery] WA template sent (msgId=${tplId})`)',
      'console.log(`[WhatsApp] Skipping duplicate message: ${waMessageId}`)',
      'console.log(`sent ${wamid}`)',
      'console.warn(`[wa] ${message.id}`)',
      'console.log(`[Summary Timing] user=${user.telegramId} type=today`)',
      'console.log(`[Webhook] Voice message received from user ${voiceUserId}`)',
      'console.log(`[Voice] Starting typing indicator for chat ${chatId}`)',
      'console.log(`[Webhook] Document received from user ${from.id}`)',
      'console.error(`for user ${user.telegramId ?? `#${user.id}`}:`, error)',
      "captureError(error, 'x', { telegramId: String(telegramId) }, 'warning')",
      "captureError(error, 'x', { telegram_id: userId, charge_id: chargeId })",
      "captureError(error, 'x', { chat_id: ping.chatId }, 'warning')",
      'setUserContext(query.from.id)',
      "addBreadcrumb('x', { user_id: telegramUserId }, 'user_action')",
      'const key = `album:${chatId}:${groupId}`; const label = `${key} message ${n}`; console.log(`[Album] ${label}: stored`)',
      'console.warn(`[Voice] pending event ${pendingId} was taken by another tap`)',
      "captureError(error, 'voice-confirmations', { pending_id: pendingId }, 'warning')",
      "addBreadcrumb('callback_received', { callback_data: data }, 'user_action')",
      "await replyAfterClaim(() => send(), { telegram_id: telegramId });",
      // A command's caller and a request's user_id before the account is read, by the names the code gives them
      'console.error(`User with ID ${callerId} not found`)',
      'console.warn(`[${endpointName}] Unauthorized access attempt for user ${requestedId}`)',
      // callerForLog with the account in hand: the line has user.id to name
      'console.log(`[Summary Timing] user=${callerForLog(user.telegramId!, MessagingPlatform.TELEGRAM)} type=today`)',
      "captureError(e, 'deploy-notify-send', { admin: callerForLog(adminTelegramId, MessagingPlatform.TELEGRAM) })",
      // An id under a plain alias, a cast or one side of a choice
      'const who = chatId; console.log(`[x] for ${who}`)',
      'const who = String(from.id); console.log(`[x] for ${who}`)',
      "const target = platform === 'telegram' ? chatId : null; console.warn('x', target)",
      'const run = async () => { const who = user.telegramId as number; const it = who; console.log(it); };',
      "const why = !user ? `no user has Telegram id ${telegramId}` : 'none'; console.error(`can't be credited: ${why}`)",
    ]) assert(personalCalls(probe).length >= 1, `the scanner misses ${show(probe)}: ${show(personalCalls(probe))}`);
  });

  await check('#2 and lets the right ones be: ids, counts, lengths, kinds, keys, an error\'s or our own thing\'s name, a calendar id through calendarIdForLog, an admin warning\'s chat-only name, a word in a string or a comment', () => {
    for (const fine of [
      'console.log(`[Reminders] Sent to user ${user.id} for event ${reminder.event.eventId}`)',
      'console.log(`[WhatsApp] Processing a message of ${text.length} chars from user ${user.id}`)',
      "console.log(`[Delivery] Sending WA text to user ${user.id} (${whatsAppAddressKind(user)})`)",
      "captureError(e, 'x', { user_id: user.id, has_args: Boolean(args) })",
      "console.error(`[x] failed: ${error.name}`, error)",
      'console.error(`[WhatsApp Status] code=${errorInfo.code} title=${errorInfo.title}`)',
      "console.log(`tpl=${template.name}`)",
      "console.error(`the after-connect step ${name} failed`)",
      "captureError(error, 'x', { calendar_id: calendarIdForLog(calendarId), event_id: eventId })",
      "trackActivityAsync(user.id, 'voice_event_created', { calendar_id: calendarIdForLog(placed ?? `native:${cuid}`), source: 'app' })",
      'console.warn(`calendar ${calendarIdForLog(log.calendarId)} failed`)',
      "notifyAdminWarning('Token', `User ${user.id} needs to refresh`, { userId: user.id, name: user.name })",
      "notifyAdminWarning('Setup', `Sent ${n}`, undefined, list(r => `${escapeHtml(r.name)}`))",
      "console.log('the user name and phone are not logged') // user.name",
      "/* console.log(phone) */ console.log('x')",
      'const phone = 1; foo(phone)',
      'console.log(`${summary.length} chars`)',
      "const ids = { user_id: user.id, to_calendar_id: calendarIdForLog(to), from_calendar_id: calendarIdForLog(`native:${id}`) };",
      'await calendar.events.insert({ calendarId, requestBody })',
      "console.warn(`[google-sync] link for calendar ${request.nativeCalendarId}`)",
      'function f(ids: { user_id: number; calendar_id: string }) {}',
      'console.log(`[WhatsApp Status] ${status.status} msg=${waMessageForLog(status.id)}`)',
      "captureError(e, 'whatsapp-status-recipient', { message_id: waMessageForLog(status.id) }, 'warning')",
      'console.log(`[Delivery] WA template sent user=${user.id} msg=${waMessageForLog(tplId)}`)',
      'console.log(`[WhatsApp] Skipping duplicate message: ${waMessageForLog(waMessageId)}`)',
      "captureError(e, 'x', { message_id: number })",
      'console.log(`[WhatsApp Status] ${status.status} from user ${user.id}`)',
      'console.log(`[ask] ${callerForLog(telegramId, MessagingPlatform.TELEGRAM)}: no account`)',
      "captureError(e, 'x', { chat_id: callerForLog(Number(chatId), MessagingPlatform.TELEGRAM) }, 'warning')",
      "console.warn(`no payment (Telegram id ${user.telegramId ? 'set' : 'missing'})`)",
      "setUserContext(user.id)",
      'console.warn(`[Voice] pending event ${keyForLog(pendingId)} was taken by another tap`)',
      "captureError(error, 'voice-confirmations', { pending_id: keyForLog(pendingId) }, 'warning')",
      "addBreadcrumb('callback_received', { button: data?.split(':')[0], user_id: caller }, 'user_action')",
      'const who = `user ${user.id}`; await sendMessage(chatId, text); console.log(`${who}: sent`)',
      'const key = `album:${chatId}:${groupId}`; await redis.del(key); console.log(`[Album] ${groupId}: read`)',
      'const caller = user?.id ?? callerForLog(telegramId, MessagingPlatform.TELEGRAM); console.log(`user ${caller}`)',
      'const same = a.telegramId === b.telegramId; console.log(`same ${same}`)',
      'const user = await getUserByTelegramId(telegramId); console.log(`user ${user}`)',
      "const kind = typeof chatId === 'number' ? 'telegram' : 'whatsapp'; console.log(kind)",
    ]) assert(personalCalls(fine).length === 0, `the scanner flags ${show(fine)}: ${show(personalCalls(fine))}`);
  });

  await check('#3 no console call, Sentry call or admin warning message of the app holds a phone number, an event\'s or a message\'s text, a person\'s name, an email address, a calendar id outside calendarIdForLog, or a Telegram or chat id outside callerForLog', () => {
    let calls = 0;
    const hits = CODE_FILES.flatMap(f => {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      calls += callsIn(text, CONSOLE_CALL).length + callsIn(text, SENTRY_CALL).length;
      return personalCalls(text).map(h => `${f}:${h}`);
    });
    assert(calls > 1500, `the scanner read only ${calls} calls: it is broken`);
    assert(hits.length === 0, `calls holding a person's data:\n  ${hits.join('\n  ')}`);
  });

  await check('#4 calendarIdForLog: a person\'s Google calendar (an address) is <address>; FamCal\'s ids, Google\'s group, holiday and imported calendars and "primary" are shown as they are', async () => {
    const { calendarIdForLog } = (await import(path.join(ROOT, 'src/lib/log-safe.ts'))) as Row;
    const want: [string | null | undefined, string][] = [
      ['dana.levi@gmail.com', '<address>'],
      ['dana.levi%40gmail.com', '<address>'],
      ['someone@company.co.il', '<address>'],
      ['c_8f2a1b3c4d5e6f@group.calendar.google.com', 'c_8f2a1b3c4d5e6f@group.calendar.google.com'],
      ['he.jewish#holiday@group.v.calendar.google.com', 'he.jewish#holiday@group.v.calendar.google.com'],
      ['abc123@import.calendar.google.com', 'abc123@import.calendar.google.com'],
      ['cmf9x2k1a0000qz7l3v8w2b1c', 'cmf9x2k1a0000qz7l3v8w2b1c'],
      ['primary', 'primary'],
      [null, 'null'],
      [undefined, 'undefined'],
    ];
    for (const [id, out] of want) assert(calendarIdForLog(id) === out, `${show(id)} → ${show(calendarIdForLog(id))}, want ${show(out)}`);
  });

  await check('#4b waMessageForLog: a WhatsApp message id (a wamid holds the recipient\'s number) is a stable "#" and 8 hex characters, never a run of the id\'s own characters; no id is "#none"', async () => {
    const { waMessageForLog } = (await import(path.join(ROOT, 'src/lib/log-safe.ts'))) as Row;
    // wamid.<base64 of a protobuf>: the first field is the recipient's number (here 15550123456, a made-up one)
    const number = '15550123456';
    const wamid = `wamid.${Buffer.concat([Buffer.from([0x1c, 0x18, number.length]), Buffer.from(number), Buffer.from([0x15, 0x02, 0x00, 0x12, 0x18, 0x14]), Buffer.from('3A198A4C2AFE4041E516')]).toString('base64')}`;
    assert(Buffer.from(wamid.slice(6), 'base64').toString('latin1').includes(number), 'the fixture should hold the number');
    const fp = waMessageForLog(wamid);
    assert(/^#[0-9a-f]{8}$/.test(fp) && fp.length === 9, `fingerprint ${show(fp)}`);
    assert(waMessageForLog(wamid) === fp, 'not stable');
    assert(waMessageForLog(`${wamid}x`) !== fp, 'two ids share a fingerprint');
    assert(!fp.includes(number) && !wamid.includes(fp.slice(1)) && !fp.includes(wamid.slice(6, 12)), `the fingerprint repeats the id: ${fp}`);
    for (const none of [null, undefined, '']) assert(waMessageForLog(none) === '#none', `${show(none)} → ${waMessageForLog(none)}`);
  });

  await check('#9 an id given to a function that takes a Telegram id (or a WhatsApp number) is named as one (telegramId, chatId, callerId, requestedId, <kind>UserId, from.id), so the scanner sees it wherever it is logged; a request\'s user_id, proved or not, is the one other name; and no parameter or field of the server code is a `userId` that may be a string, which is a chat\'s or a request\'s id, not an account\'s', () => {
    const TAKES_TELEGRAM_ID = /\b(?:getUserByTelegramId|getUserByIdentifier|isUserAuthorized|getBotMessagesForTelegramUser|setUserMenuButton)\s*\(/g;
    const NOT_AN_ACCOUNT_ID = /\buserId\??\s*:\s*(?:number\s*\|\s*(?:bigint\s*\|\s*)?string|string)\b/g;
    const SERVER_CODE = [...files('src/services'), ...files('src/cron'), 'src/lib/api-auth.ts', 'src/lib/admin-auth.ts'].filter(f => /\.ts$/.test(f));
    const hits: string[] = [];
    let calls = 0;
    for (const f of CODE_FILES) {
      for (const call of callsIn(fs.readFileSync(path.join(ROOT, f), 'utf8'), TAKES_TELEGRAM_ID)) {
        calls++;
        const id = wordsOf(argsOf(call.args)[0] ?? '').filter(w => w.isValue && !['Number', 'parseInt', 'number', 'string', 'bigint', 'BigInt'].includes(w.word));
        if (f === 'src/services/user-service.ts') continue; // where the lookups are written
        const named = id.length > 0 && id.every(w => TELEGRAM_ID.test(w.word) || w.word === 'user_id' || (w.word === 'id' && w.owner !== null && TELEGRAM_SENDER.test(w.owner)));
        if (!named) hits.push(`${f}:${call.line}: ${argsOf(call.args)[0]}`);
      }
    }
    for (const f of SERVER_CODE) {
      const masked = maskCode(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      for (const m of masked.matchAll(NOT_AN_ACCOUNT_ID)) hits.push(`${f}:${masked.slice(0, m.index).split('\n').length}: ${m[0]}`);
    }
    assert(calls > 25, `only ${calls} calls found: the scanner is broken`);
    assert(hits.length === 0, `a Telegram id under another name:\n  ${hits.join('\n  ')}`);
  });

  // ---- runtime: Sentry's user and the admin warning ----
  const Module = (await import('module')).default as unknown as {
    new (id: string): { filename: string; loaded: boolean; exports: unknown };
    _cache: Record<string, unknown>;
  };
  const stub = (file: string, exports: Record<string, unknown>) => {
    const filename = path.join(ROOT, file);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    Module._cache[filename] = mod;
  };
  const sent: { chatId: number; text: string }[] = [];
  stub('src/utils/prisma.ts', { prisma: { user: { findMany: async () => [{ telegramId: BigInt(900) }] } } });
  stub('src/services/telegram/index.ts', {
    getBot: () => ({ sendMessage: async ({ chat_id: chatId, text }: { chat_id: number; text: string }) => { sent.push({ chatId, text }); return {}; } }),
    getMessagingService: () => ({ sendMessage: async (chatId: number, text: string) => { sent.push({ chatId, text }); return 1; } }),
  });
  // #10's world: Redis with its keys recorded, and the account of one Telegram id
  const redisKeys: string[] = [];
  let pendingReply: string | null = null;
  const redisStub = {
    set: async (key: string) => { redisKeys.push(key); return 'OK'; },
    get: async (key: string) => (key.startsWith('pending:reply:') ? pendingReply : null),
    del: async (key: string) => { redisKeys.push(key); return 1; },
    expire: async () => 1,
  };
  stub('src/utils/redis.ts', { redis: redisStub });
  let account: Row | null = null;
  stub('src/services/user-service.ts', { getUserByTelegramId: async () => account });
  stub('src/lib/user-moderation.ts', { isIdentifierBlocked: async ({ telegramId }: { telegramId: number }) => telegramId === 555000999, isUserSuspended: () => false });
  // @hebcal/core ships ESM only and tsx compiles the smokes to CommonJS (scripts/lib/site-harness.ts does the same)
  const loader = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
  const resolveFilename = loader._resolveFilename;
  loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
    return resolveFilename.call(this, request, ...rest);
  };
  const sentry = nodeRequire('@sentry/nextjs') as Row;
  const seen: Row[] = [];
  const scope = {
    setTag: (k: string, v: unknown) => seen.push({ tag: [k, v] }),
    setLevel: (l: unknown) => seen.push({ level: l }),
    setUser: (u: unknown) => seen.push({ scopeUser: u }),
    setExtra: (k: string, v: unknown) => seen.push({ extra: [k, v] }),
  };
  const real = { withScope: sentry.withScope, captureMessage: sentry.captureMessage, setUser: sentry.setUser, addBreadcrumb: sentry.addBreadcrumb };
  sentry.addBreadcrumb = (b: unknown) => { seen.push({ breadcrumb: b }); };
  sentry.withScope = (fn: (s: typeof scope) => void) => fn(scope);
  sentry.captureMessage = (m: string) => { seen.push({ message: m }); return ''; };
  sentry.setUser = (u: unknown) => { seen.push({ user: u }); };
  try {
    await check('#5 notifyAdminWarning: Sentry gets the message and the user id only, never the name; the admins\' chat gets the name escaped and the chat-only lines', async () => {
      const { notifyAdminWarning } = (await import(path.join(ROOT, 'src/utils/error-notifier.ts'))) as Row;
      seen.length = 0;
      sent.length = 0;
      const NAME = '<b>Dana</b> & Co';
      await notifyAdminWarning('Token Expired', 'User 41 needs to refresh their Google Calendar token', { userId: 41, name: NAME }, '• Noa (attempt 1)');
      assert(!show(seen).includes('Dana') && !show(seen).includes('Noa'), `Sentry saw a name: ${show(seen)}`);
      assert(seen.some(s => s.message === 'User 41 needs to refresh their Google Calendar token'), `Sentry's message: ${show(seen)}`);
      assert(seen.some(s => show(s.scopeUser) === show({ id: '41' })), `Sentry's user: ${show(seen)}`);
      assert(sent.length === 1 && sent[0].chatId === 900, `chat sends: ${show(sent)}`);
      const text = sent[0].text;
      assert(text.includes('User 41 (&lt;b&gt;Dana&lt;/b&gt; &amp; Co)') && !text.includes('<b>Dana'), `the name in the chat: ${show(text)}`);
      assert(text.includes('needs to refresh') && text.includes('• Noa (attempt 1)'), `the chat's text: ${show(text)}`);
    });

    await check('#5b notifyAdminNotice (a routine pass\'s note, e.g. the setup reminders sent): the admins\' chat only, the same text a warning has there; nothing goes to Sentry', async () => {
      const { notifyAdminNotice } = (await import(path.join(ROOT, 'src/utils/error-notifier.ts'))) as Row;
      seen.length = 0;
      sent.length = 0;
      await notifyAdminNotice('Setup Reminders Sent', 'Sent 1 setup reminder(s).', '• user 41 Noa (attempt 1)');
      assert(sent.length === 1 && sent[0].chatId === 900 && sent[0].text.startsWith('⚠️ <b>Warning: Setup Reminders Sent</b>\n\nSent 1 setup reminder(s).\n\n• user 41 Noa (attempt 1)'), `chat sends: ${show(sent)}`);
      assert(seen.length === 0, `Sentry got ${show(seen)}`);
    });

    await check('#6 setUserContext: Sentry\'s user is the id, with no name', async () => {
      const analytics = (await import(path.join(ROOT, 'src/services/analytics-service.ts'))) as Row;
      seen.length = 0;
      (analytics.setUserContext as (...a: unknown[]) => void)(77, 'Dana');
      assert(show(seen) === show([{ user: { id: '77' } }]), `Sentry's user: ${show(seen)}`);
    });

    await check('#10 Telegram updates (a voice note, a forward, a document, a reply to a card, a button) through the real webhook and handlers: every console line, breadcrumb and Sentry user names the account\'s id, never the Telegram or chat id; a sender with no account, or a blocked one, is named by callerForLog; the lock\'s key is unchanged and its line shows a fingerprint', async () => {
      const TG = 555000111;
      const { handleTelegramWebhook } = (await import(path.join(ROOT, 'src/services/webhook-handlers.ts'))) as Row;
      const { acquireVoiceLock, releaseVoiceLock } = (await import(path.join(ROOT, 'src/utils/redis-lock.ts'))) as Row;
      const lines: string[] = [];
      const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error };
      const record = (...args: unknown[]) => { lines.push(args.map(a => (a instanceof Error ? `${a.message}` : typeof a === 'string' ? a : show(a) ?? String(a))).join(' ')); };
      const from = { id: TG, first_name: 'Noa' };
      const chat = { id: TG, type: 'private' };
      const send = async (body: Row) => {
        lines.length = 0;
        seen.length = 0;
        Object.assign(console, { log: record, info: record, warn: record, error: record });
        try {
          await handleTelegramWebhook({ body: { update_id: 1, ...body } }, { status: () => ({ json: () => undefined }) });
        } finally {
          Object.assign(console, saved);
        }
        return `${lines.join('\n')}\n${show(seen)}`;
      };
      const updates: [string, Row][] = [
        ['voice', { message: { message_id: 5, from, chat, voice: { file_id: 'f', file_unique_id: 'uniq', duration: 3 } } }],
        ['forward', { message: { message_id: 6, from, chat, text: 'party', forward_date: 1 } }],
        ['document', { message: { message_id: 7, from, chat, document: { file_id: 'd', file_unique_id: 'du', mime_type: 'text/plain' } } }],
        ['photo', { message: { message_id: 8, from, chat, photo: [{ file_id: 'p', file_unique_id: 'pu', width: 1, height: 1 }] } }],
        ['button', { callback_query: { id: 'q', from, message: { message_id: 9, chat }, data: `retired:${TG}:17` } }],
      ];
      account = { id: 41, telegramId: TG, language: 'en', voiceInputEnabled: false };
      for (const [what, body] of updates) {
        const out = await send(body);
        assert(!out.includes(String(TG)), `${what}: the Telegram id in ${out}`);
        assert(show(seen.filter(s => 'user' in s).slice(0, 1)) === show([{ user: { id: '41' } }]), `${what}: Sentry's user ${show(seen)}`);
        if (what !== 'button') assert(/user 41\b/.test(lines.join('\n')), `${what}: no line names user 41: ${show(lines)}`);
      }
      // A reply to a card that has expired: its id holds the chat's
      pendingReply = `${TG}:1766000000000`;
      const reply = await send({ message: { message_id: 10, from, chat, text: 'at five', reply_to_message: { message_id: 9 } } });
      pendingReply = null;
      assert(!reply.includes(String(TG)) && reply.includes('Reply correction from user 41'), `reply: ${reply}`);
      // No account: the Telegram id is all there is, and Sentry gets no user
      account = null;
      const stranger = await send(updates[0][1]);
      assert(stranger.includes(`User ${TG} not found`) && !seen.some(s => 'user' in s), `a sender with no account: ${stranger}`);
      const blocked = await send({ message: { message_id: 11, from: { ...from, id: 555000999 }, chat, text: 'hi' } });
      assert(blocked.includes('blocked id 555000999'), `blocked: ${blocked}`);
      // The lock a chat's message is claimed by
      redisKeys.length = 0;
      lines.length = 0;
      Object.assign(console, { log: record });
      try {
        await acquireVoiceLock(`ask:${TG}:42`);
        await releaseVoiceLock(`ask:${TG}:42`);
      } finally {
        Object.assign(console, saved);
      }
      assert(show(redisKeys) === show([`voice:lock:ask:${TG}:42`, `voice:lock:ask:${TG}:42`]), `the keys: ${show(redisKeys)}`);
      const marks = lines.map(l => /#[0-9a-f]{8}/.exec(l)?.[0]);
      assert(lines.length === 2 && marks[0] !== undefined && marks[0] === marks[1] && !lines.join().includes(String(TG)), `the lock's lines: ${show(lines)}`);
    });
  } finally {
    Object.assign(sentry, real);
  }

  // A file that masks to nothing is no file: the scanner reads code (a sanity check on maskCode for a large file)
  await check('#7 the scanner reads the biggest senders as code (their console calls are found)', () => {
    for (const f of ['src/services/webhook-handlers.ts', 'src/services/telegram/summary.ts', 'src/services/reminders.ts']) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert(maskCode(text).split('\n').length === text.split('\n').length, `${f}: masking moved the lines`);
      assert(callsIn(text, CONSOLE_CALL).length > 10, `${f}: only ${callsIn(text, CONSOLE_CALL).length} console calls found`);
    }
  });

  await check('#8 errorKindForLog: an error\'s class name, with a short library code or an HTTP status, never its message or a number that could be a phone', async () => {
    const { errorKindForLog } = (await import(path.join(ROOT, 'src/lib/log-safe.ts'))) as { errorKindForLog: (e: unknown) => string };
    const coded = (name: string, more: Record<string, unknown>) => Object.assign(Object.assign(new Error('Noa +972501234567 said hi'), { name }), more);
    const want: [unknown, string][] = [
      [new Error('Noa said hi'), 'Error'],
      [coded('PrismaClientKnownRequestError', { code: 'P2002' }), 'PrismaClientKnownRequestError P2002'],
      [coded('Error', { code: 'ECONNRESET' }), 'Error ECONNRESET'],
      [coded('ApiError', { status: 503 }), 'ApiError 503'],
      [coded('GaxiosError', { code: '403' }), 'GaxiosError 403'],
      [coded('Error', { code: '972501234567' }), 'Error'],
      [coded('Error', { status: 972501234567 }), 'Error'],
      [coded('Error', { code: 'noa@example.com' }), 'Error'],
      [coded('Error', { code: 'Noa' }), 'Error'],
      ['a string thrown', 'string'],
    ];
    for (const [error, expected] of want) assert(errorKindForLog(error) === expected, `${errorKindForLog(error)}, wanted ${expected}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
