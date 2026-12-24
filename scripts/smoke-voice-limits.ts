// Smoke test for the voice limit: src/services/telegram/voice.ts. The weekly show
// (/lookahead and /nextweek) is a voice summary like the daily one, so it is checked against the
// same limit (checkFeatureAccess 'voice_summary': out of voice summaries it is not made) and
// counts toward it (incrementUsage 'voiceSummaries', once, only when the voice reached the user).
// The daily voice keeps counting once. The real voice.ts runs; the show, the TTS, the messaging
// services, the plan checks and analytics are faked. No network, no DB.
// A daily note that fails with no text above it (onFailure): what the caller sends in its place, or the line that points at
// no text; the failure of that send is reported, and the admin is warned all the same.
//
// Run: TZ=Asia/Jerusalem npx tsx scripts/smoke-voice-limits.ts

import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessagingPlatform } from '../src/services/messaging/types';
import type { UserConfig } from '../src/types';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
function assert(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`network is blocked in this smoke test: ${String(input)}`);
}) as typeof fetch;

// ---- Fakes ----

let voiceAllowed = true;
let accessThrows = false;
const captured: string[] = [];
let produceFails = false;
const featureChecks: string[] = [];
const usage: string[] = [];
const produced: string[] = [];
const voicesSent: string[] = [];
const rows: string[] = [];
const cleaned: string[] = [];
const producedFor: string[] = [];
let caption = '';
let messageFails = false;
let voiceSendFails = false;
let voiceBlocked = false;
const messages: string[] = [];
const warnings: string[] = [];
const captureDetails: string[] = [];
const events: string[] = [];
const errorLines: string[] = [];

const service = {
  sendMessage: async (_chatId: number | string, text: string) => {
    messages.push(text);
    events.push('message');
    if (messageFails) throw new Error('message refused');
    return 1;
  },
  sendVoice: async (chatId: number | string, file: string) => {
    if (voiceBlocked) throw new Error('403: Forbidden: bot was blocked by the user');
    if (voiceSendFails) throw new Error('voice refused');
    voicesSent.push(`${chatId} ${file}`);
    events.push('voice');
  },
  sendTypingIndicator: async () => undefined,
};

const SRC = path.resolve(__dirname, '../src');
const stubs: Record<string, Record<string, unknown>> = {
  [`${SRC}/services/subscription-service.ts`]: {
    checkFeatureAccess: async (userId: number, feature: string) => { featureChecks.push(`${userId}:${feature}`); if (accessThrows) throw new Error('redis down'); return { allowed: voiceAllowed }; },
    incrementUsage: async (userId: number, kind: string) => { usage.push(`${userId}:${kind}`); events.push('usage'); },
  },
  [`${SRC}/services/analytics-service.ts`]: {
    trackActivityAsync: (_u: number, action: string) => { rows.push(action); },
    addBreadcrumb: () => undefined,
  },
  [`${SRC}/lib/error-capture.ts`]: { captureError: (_e: unknown, context: string, extra?: { user_id?: number }, level?: string) => { captured.push(context); captureDetails.push(`${context}|${extra?.user_id}|${level}`); }, captureWarning: () => undefined, captureInfo: () => undefined },
  [`${SRC}/services/telegram/bot.ts`]: { getMessagingService: () => service },
  [`${SRC}/services/messaging/index.ts`]: { MessagingPlatform, MessageFormat: { HTML: 'html' }, getMessagingService: () => service },
  [`${SRC}/services/voice-show/produce.ts`]: {
    isShowLanguage: () => true,
    produceShowVoice: async (_s: string, u: unknown, kind: string) => {
      produced.push(kind);
      producedFor.push(String((u as { voiceFormat?: string }).voiceFormat ?? 'none'));
      if (produceFails) throw new Error('TTS failed');
      return { filePath: `/tmp/${kind}.ogg`, caption, durationSeconds: 30 };
    },
  },
  [`${SRC}/services/voice-generator.ts`]: { cleanupVoiceFile: async (file: string) => { cleaned.push(file); } },
  [`${SRC}/utils/error-notifier.ts`]: { notifyAdminWarning: async (title: string) => { warnings.push(title); }, notifyAdminError: async () => undefined },
  [`${SRC}/utils/prisma.ts`]: { prisma: { user: { updateMany: async () => ({ count: 1 }) } } },
  [`${SRC}/utils/redis.ts`]: { redis: { get: async () => null } },
};
const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {}
  return stubs[resolved] ?? realLoad.call(this, request, parent, isMain);
};
(globalThis as { voiceSmokeStubs?: typeof stubs }).voiceSmokeStubs = stubs;
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    const stub = stubs[file];
    if (!stub) return nextLoad(url, context);
    const names = Object.keys(stub).map((n) => `export const ${n} = fake[${JSON.stringify(n)}];`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.voiceSmokeStubs[${JSON.stringify(file)}];\n${names}\n` };
  },
});

const user = { id: 31, telegramId: 7031, name: 'Dana', language: 'he', isAdmin: false } as unknown as UserConfig;

function reset() {
  voiceAllowed = true;
  produceFails = false;
  accessThrows = false;
  caption = '';
  messageFails = false;
  voiceSendFails = false;
  voiceBlocked = false;
  for (const list of [captured, featureChecks, usage, produced, voicesSent, rows, cleaned, producedFor, messages, warnings, captureDetails, events, errorLines]) list.length = 0;
}

async function main() {
  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
    const { log, error, warn } = console;
    console.log = console.warn = () => undefined;
    console.error = (...args: unknown[]) => { errorLines.push(args.map(String).join(' ')); };
    try {
      return await fn();
    } finally {
      Object.assign(console, { log, error, warn });
    }
  };
  const { sendVoiceMessage, sendWeeklyVoiceMessage } = await import('../src/services/telegram/voice');
  const settle = () => new Promise((r) => setTimeout(r, 10));

  for (const [label, isNextWeek] of [['/lookahead', false], ['/nextweek', true]] as const) {
    await check(`${label}: the weekly voice is checked against the voice limit, made when allowed, and counted once`, async () => {
      reset();
      await quiet(() => sendWeeklyVoiceMessage(7031, 'the week', user, isNextWeek));
      await settle();
      assert(featureChecks.join() === '31:voice_summary', `checks ${featureChecks.join()}`);
      assert(produced.join() === 'weekly' && voicesSent.length === 1, `produced ${produced.join()} sent ${voicesSent.join()}`);
      assert(usage.join() === '31:voiceSummaries', `usage ${usage.join() || '(none)'}`);
      assert(rows.join() === 'voice_summary_generated' && cleaned.length === 1, `rows ${rows.join()} cleaned ${cleaned.join()}`);
    });
  }

  await check('the weekly voice, out of voice summaries: not made, not sent, not counted', async () => {
    reset();
    voiceAllowed = false;
    await quiet(() => sendWeeklyVoiceMessage(7031, 'the week', user, false));
    await settle();
    assert(featureChecks.join() === '31:voice_summary' && produced.length === 0 && voicesSent.length === 0 && usage.length === 0, `checks ${featureChecks.join()} produced ${produced.length} sent ${voicesSent.length} usage ${usage.length}`);
  });

  await check('a failing plan check on the weekly voice is reported to Sentry, makes no voice and throws nothing', async () => {
    reset();
    accessThrows = true;
    await quiet(() => sendWeeklyVoiceMessage(7031, 'the week', user, false));
    assert(captured.join() === 'voice-weekly-access' && produced.length === 0 && voicesSent.length === 0, `captured ${captured.join()} produced ${produced.length}`);
  });

  await check('a weekly voice that failed to make is not counted', async () => {
    reset();
    produceFails = true;
    await quiet(() => sendWeeklyVoiceMessage(7031, 'the week', user, false));
    await settle();
    assert(produced.length === 1 && voicesSent.length === 0 && usage.length === 0, `produced ${produced.length} sent ${voicesSent.length} usage ${usage.length}`);
  });

  await check('the daily voice still counts once (its limit check is the caller\'s, in summary.ts)', async () => {
    reset();
    await quiet(() => sendVoiceMessage(7031, 'the day', user, undefined, false));
    await settle();
    assert(voicesSent.length === 1 && usage.join() === '31:voiceSummaries' && featureChecks.length === 0, `sent ${voicesSent.length} usage ${usage.join()} checks ${featureChecks.join()}`);
  });

  await check('a calm voice is a voice summary like the show: the daily (Telegram and WhatsApp) and the weekly each go through the one producer with the calm user, are sent and count once', async () => {
    reset();
    const calmUser = { ...user, voiceFormat: 'calm' } as unknown as UserConfig;
    await quiet(() => sendVoiceMessage(7031, 'the day', calmUser, undefined, false));
    await quiet(() => sendVoiceMessage('972500000031', 'the day', calmUser, undefined, false, MessagingPlatform.WHATSAPP));
    await quiet(() => sendWeeklyVoiceMessage(7031, 'the week', calmUser, false));
    await settle();
    assert(produced.join() === 'daily,daily,weekly' && producedFor.join() === 'calm,calm,calm', `produced ${produced.join()} for ${producedFor.join()}`);
    assert(voicesSent.length === 3 && usage.join() === '31:voiceSummaries,31:voiceSummaries,31:voiceSummaries', `sent ${voicesSent.length} usage ${usage.join()}`);
  });
  // The admin's caption is a second send after the note. Its failure says nothing about the note.
  const admin = { ...user, isAdmin: true } as unknown as UserConfig;
  const runners: Array<[string, (u: UserConfig) => Promise<void>]> = [
    ['daily', (u) => sendVoiceMessage(7031, 'the day', u, undefined, false)],
    ['weekly', (u) => sendWeeklyVoiceMessage(7031, 'the week', u, false)],
  ];
  for (const [label, run] of runners) {
    await check(`${label}: an admin's caption that fails after the note went out leaves the note counted, tells no one the voice failed, and is reported once as a warning`, async () => {
      reset();
      caption = '<b>admin caption</b>';
      messageFails = true;
      await quiet(() => run(admin));
      await settle();
      assert(voicesSent.length === 1, `notes ${voicesSent.length}`);
      assert(usage.join() === '31:voiceSummaries', `usage ${usage.join() || '(none)'}`);
      assert(rows.join() === 'voice_summary_generated', `rows ${rows.join()}`);
      assert(messages.length === 1 && messages[0] === caption, `messages ${messages.join(' / ')}`);
      assert(warnings.length === 0, `admin warnings ${warnings.join()}`);
      assert(captureDetails.length === 1 && captureDetails[0].endsWith('|31|warning'), `captured ${captureDetails.join()}`);
      assert(errorLines.length === 1 && errorLines[0].includes('user 31') && errorLines[0].includes('message refused') && !errorLines[0].includes(caption), `error lines ${errorLines.join(' / ') || '(none)'}`);
      assert(cleaned.length === 1, `cleaned ${cleaned.length}`);
    });

    await check(`${label}: a note that fails to send behaves as before (nothing counted, the apology, the admin warning)`, async () => {
      reset();
      caption = '<b>admin caption</b>';
      voiceSendFails = true;
      await quiet(() => run(admin));
      await settle();
      assert(usage.length === 0 && !rows.includes('voice_summary_generated'), `usage ${usage.length} rows ${rows.join()}`);
      assert(messages.length === 1 && messages[0] !== caption, `messages ${messages.join(' / ')}`);
      assert(rows.includes('user_error_shown'), `rows ${rows.join()}`);
      assert(warnings.length === 1, `admin warnings ${warnings.length}`);
      assert(cleaned.length === 1, `cleaned ${cleaned.length}`);
    });

    await check(`${label}: all well, the admin's caption goes out after the note and the use is counted before it`, async () => {
      reset();
      caption = '<b>admin caption</b>';
      await quiet(() => run(admin));
      await settle();
      assert(events.join() === 'voice,usage,message', `order ${events.join()}`);
      assert(messages.join() === caption && captured.length === 0 && warnings.length === 0, `messages ${messages.join()} captured ${captured.join()}`);
    });

    await check(`${label}: a person who is not an admin gets no caption`, async () => {
      reset();
      caption = '<b>admin caption</b>';
      await quiet(() => run(user));
      await settle();
      assert(voicesSent.length === 1 && messages.length === 0, `notes ${voicesSent.length} messages ${messages.length}`);
    });
  }

  // ---- A note that fails with no text above it (spec 2026-12-24-block-suspends-design.md §1) ----

  const failing = (onFailure?: 'say-unavailable' | (() => Promise<void>)) =>
    sendVoiceMessage(7031, 'the day', user, undefined, false, MessagingPlatform.TELEGRAM, undefined, 'daily', onFailure ? { onFailure } : undefined);

  await check('the caller\'s own answer goes in place of the apology, once, with no error row and no voice use; the admin is warned', async () => {
    reset();
    produceFails = true;
    let instead = 0;
    await quiet(() => failing(async () => { instead++; }));
    assert(instead === 1 && messages.length === 0 && rows.length === 0 && usage.length === 0, `instead ${instead} messages ${messages.join()} rows ${rows.join()} usage ${usage.join()}`);
    assert(warnings.join() === 'Voice Generation' && captured.length === 0, `warnings ${warnings.join()} captured ${captured.join()}`);
  });

  await check('the caller\'s own answer fails: one line with the user id, one report, no apology after it, and the admin is still warned', async () => {
    reset();
    produceFails = true;
    await quiet(() => failing(async () => { throw new Error('the text failed'); }));
    assert(captureDetails.join() === 'voice-failure-answer|31|warning', `captured ${captureDetails.join() || '(none)'}`);
    assert(errorLines.filter(l => l.includes('the text failed') && l.includes('user 31')).length === 1, `error lines ${errorLines.join(' / ')}`);
    assert(messages.length === 0 && warnings.join() === 'Voice Generation', `messages ${messages.join()} warnings ${warnings.join()}`);
  });

  await check('a note refused by a chat that blocked the bot: the caller\'s answer is not asked for, and nothing else is sent', async () => {
    reset();
    voiceBlocked = true;
    let instead = 0;
    await quiet(() => failing(async () => { instead++; }));
    assert(instead === 0 && messages.length === 0 && warnings.length === 0, `instead ${instead} messages ${messages.join()} warnings ${warnings.join()}`);
  });
}

main().then(() => {
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name}${r.reason ? ` — ${r.reason}` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed.length ? 1 : 0);
}, (err) => {
  console.error(err);
  process.exit(1);
});
