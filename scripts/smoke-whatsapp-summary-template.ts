// Smoke test for the summary's tap-to-open WhatsApp template (spec docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md §4).
//  - S1 the template is zehayom_summary_<en|he|ru> (Meta approved all three as Utility on 2026-12-21), its button the
//       summary command with the day it names ("summary 2026-12-22"), its one body parameter the day in the person's
//       words, set off by commas inside the sentence (Russian in the accusative after «на»: «на среду, 23 декабря,
//       готова»; Hebrew «לשבת, 26 בדצמבר, מוכן»); any other language is the English one
//  - S2 the day is the person's today on their zone's clock, the next day for "summary tmrw"
//  - S3 the adapter sends the parameter as the body's one text parameter beside the quick-reply button; a template
//       with neither (the notices) is sent as before
//  - S4 every other template stays famcal_notify_<lang>, with no body parameter
//  - S5 a tap on the button makes the day it names: tomorrow's summary when that day is the tap's tomorrow on the
//       person's clock, today's when it is today, or already past (an old message), or further ahead
//  - S6 the person's zone for both: the lookup's answer, or the default zone (logged) when the lookup throws
// Real: whatsapp-template.ts, the bot catalogue (messages/*.json), whatsapp-adapter.ts, fetch-retry.ts. Faked: fetch,
// error capture, the zone lookup. No network.
//
// Run: $RUN smoke-whatsapp-summary-template

import path from 'node:path';
import Module from 'node:module';

const ROOT = path.resolve(__dirname, '..');

const captured: string[] = [];
let zoneLookup: () => Promise<string> = async () => 'Asia/Jerusalem';
/** A module served to require() from its cache, before anything loads the real one. */
function fake(relative: string, exports: Record<string, unknown>): void {
  const filename = path.join(ROOT, relative);
  const ModuleClass = Module as unknown as new (id: string) => Record<string, unknown>;
  const mod = new ModuleClass(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  (Module as unknown as { _cache: Record<string, unknown> })._cache[filename] = mod;
}
fake('src/lib/error-capture.ts', { captureError: (_e: unknown, context: string) => void captured.push(context), captureWarning: () => undefined, captureInfo: () => undefined });
fake('src/lib/timezone.ts', { resolveUserTimezone: () => zoneLookup() });
/* eslint-disable @typescript-eslint/no-require-imports */
const tpl = require('../src/services/messaging/whatsapp-template') as typeof import('../src/services/messaging/whatsapp-template');
const { WhatsAppAdapter } = require('../src/services/messaging/whatsapp-adapter') as typeof import('../src/services/messaging/whatsapp-adapter');
/* eslint-enable @typescript-eslint/no-require-imports */

const results: { name: string; ok: boolean; reason?: string }[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
const show = (v: unknown) => JSON.stringify(v);
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function assertSame(got: unknown, want: unknown, what: string): void {
  if (show(got) !== show(want)) throw new Error(`${what}: got ${show(got)}, want ${show(want)}`);
}

const bodies: unknown[] = [];
globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
  bodies.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ messages: [{ id: 'wamid.SMOKE' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

async function main() {
  await check('S1 the summary template: zehayom_summary_<lang>, the day on its button, the day in the person\'s words', async () => {
    const cases: [string, string, string][] = [
      ['en', '2026-12-21', 'Monday, December 21,'],
      ['en', '2026-12-27', 'Sunday, December 27,'],
      ['he', '2026-12-21', 'יום שני, 21 בדצמבר,'],
      ['he', '2026-12-26', 'שבת, 26 בדצמבר,'],
      ['ru', '2026-12-21', 'понедельник, 21 декабря,'],
      ['ru', '2026-12-23', 'среду, 23 декабря,'],
      ['ru', '2026-12-25', 'пятницу, 25 декабря,'],
      ['ru', '2026-12-26', 'субботу, 26 декабря,'],
      ['ru', '2027-01-03', 'воскресенье, 3 января,'],
    ];
    for (const [language, day, words] of cases) {
      assertSame(await tpl.buildWhatsAppSummaryTemplate(language, day), { name: `zehayom_summary_${language}`, language, buttonPayload: `summary ${day}`, bodyParams: [words] }, `${language} ${day}`);
    }
    assertSame(await tpl.buildWhatsAppSummaryTemplate('fr', '2026-12-22'), { name: 'zehayom_summary_en', language: 'en', buttonPayload: 'summary 2026-12-22', bodyParams: ['Tuesday, December 22,'] }, 'another language');
    // The filled sentences, as people read them
    const filled = async (language: string, day: string, body: string) => body.replace('{{1}}', (await tpl.buildWhatsAppSummaryTemplate(language, day)).bodyParams![0]);
    assertSame(await filled('ru', '2026-12-23', 'сводка событий на {{1}} готова.'), 'сводка событий на среду, 23 декабря, готова.', 'the Russian sentence');
    assertSame(await filled('he', '2026-12-26', 'סיכום היומן שלכם ל{{1}} מוכן.'), 'סיכום היומן שלכם לשבת, 26 בדצמבר, מוכן.', 'the Hebrew sentence');
    assertSame(await filled('en', '2026-12-21', 'Your calendar summary for {{1}} is ready.'), 'Your calendar summary for Monday, December 21, is ready.', 'the English sentence');
  });

  await check('S2 the day is the person\'s today on their zone\'s clock, the next day for "summary tmrw"', () => {
    const lateEvening = new Date('2026-12-20T22:30:00Z'); // 00:30 on the 21st in Jerusalem, 17:30 on the 20th in New York
    assertSame(tpl.summaryTemplateDay('summary', lateEvening, 'Asia/Jerusalem'), '2026-12-21', 'today in Jerusalem');
    assertSame(tpl.summaryTemplateDay('summary tmrw', lateEvening, 'Asia/Jerusalem'), '2026-12-22', 'tomorrow in Jerusalem');
    assertSame(tpl.summaryTemplateDay('summary', lateEvening, 'America/New_York'), '2026-12-20', 'today in New York');
    assertSame(tpl.summaryTemplateDay('summary tmrw', new Date('2026-12-31T20:00:00Z'), 'Asia/Jerusalem'), '2027-01-01', 'tomorrow across the year');
  });

  await check('S3 the adapter: the day as the body\'s one text parameter beside the quick-reply button; a notice as before', async () => {
    const wa = new WhatsAppAdapter('wa-token-smoke', '1234567890');
    bodies.length = 0;
    await wa.sendMessage('972500000077', '', { whatsappTemplate: { name: 'zehayom_summary_ru', language: 'ru', buttonPayload: 'summary', bodyParams: ['среду, 23 декабря'] } });
    await wa.sendMessage('972500000077', '', { whatsappTemplate: { name: 'famcal_notify_en', language: 'en', buttonPayload: 'settings' } });
    await wa.sendMessage('972500000077', '', { whatsappTemplate: { name: 'famcal_notify_he', language: 'he' } });
    assertSame(bodies.map(b => (b as { template: unknown }).template), [
      {
        name: 'zehayom_summary_ru',
        language: { code: 'ru' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: 'среду, 23 декабря' }] },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'summary' }] },
        ],
      },
      { name: 'famcal_notify_en', language: { code: 'en' }, components: [{ type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'settings' }] }] },
      { name: 'famcal_notify_he', language: { code: 'he' } },
    ], 'the templates sent');
  });

  await check('S4 every other template stays famcal_notify_<lang>, with no body parameter', () => {
    assertSame(tpl.buildWhatsAppTemplate('ru', 'weather'), { name: 'famcal_notify_ru', language: 'ru', buttonPayload: 'weather' }, 'the weather template');
    assertSame(tpl.buildWhatsAppTemplate('de'), { name: 'famcal_notify_en', language: 'en' }, 'a notice in another language');
  });

  await check('S5 a tap makes the day its button names: tomorrow\'s summary when that is the tap\'s tomorrow, today\'s otherwise', () => {
    const lateEvening = new Date('2026-12-20T22:30:00Z'); // 00:30 on the 21st in Jerusalem, 17:30 on the 20th in New York
    const cases: [string, string, boolean][] = [
      ['2026-12-22', 'Asia/Jerusalem', true], // the evening's "for Tuesday", tapped after midnight: still Tuesday
      ['2026-12-21', 'Asia/Jerusalem', false], // the day itself: today's
      ['2026-12-20', 'Asia/Jerusalem', false], // an old message: today's
      ['2026-12-23', 'Asia/Jerusalem', false], // further ahead (never sent): today's
      ['2026-12-21', 'America/New_York', true], // the same moment is the 20th in New York
      ['2027-01-01', 'Asia/Jerusalem', false],
    ];
    for (const [day, zone, tomorrow] of cases) assertSame(tpl.summaryDayIsTomorrow(day, lateEvening, zone), tomorrow, `${day} in ${zone}`);
    assertSame(tpl.summaryDayIsTomorrow('2027-01-01', new Date('2026-12-31T08:00:00Z'), 'Asia/Jerusalem'), true, 'tomorrow across the year');
  });

  await check('S6 the person\'s zone: the lookup\'s answer, or the default zone with one logged warning when it throws', async () => {
    zoneLookup = async () => 'America/New_York';
    assertSame(await tpl.summaryZone({ id: 77, location: '' }), 'America/New_York', 'the answer');
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
    zoneLookup = async () => { throw new Error('redis down (smoke)'); };
    captured.length = 0;
    try {
      assertSame(await tpl.summaryZone({ id: 77, location: '' }), 'Asia/Jerusalem', 'the default zone');
    } finally {
      console.warn = warn;
      zoneLookup = async () => 'Asia/Jerusalem';
    }
    assert(lines.length === 1 && lines[0].includes('user 77'), `the warning: ${show(lines)}`);
    assertSame(captured, ['whatsapp-summary-zone'], 'the report');
  });

  const failed = results.filter((r) => !r.ok);
  for (const r of results) process.stdout.write(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}\n`);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} passed\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
