// Smoke test for the summary's tap-to-open WhatsApp template (spec docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md §4).
//  - S1 the template is zehayom_summary_<en|he|ru> (Meta approved all three as Utility on 2026-12-21), its button the
//       command the tap runs, its one body parameter the day in the person's words (Russian in the accusative after
//       «на»: «на среду, 23 декабря»; Hebrew «לשבת, 26 בדצמבר»); any other language is the English one
//  - S2 the day is the person's today on their zone's clock, the next day for "summary tmrw"
//  - S3 the adapter sends the parameter as the body's one text parameter beside the quick-reply button; a template
//       with neither (the notices) is sent as before
//  - S4 every other template stays famcal_notify_<lang>, with no body parameter
// Real: whatsapp-template.ts, the bot catalogue (messages/*.json), whatsapp-adapter.ts, fetch-retry.ts. Faked: fetch,
// error capture. No network.
//
// Run: $RUN smoke-whatsapp-summary-template

import path from 'node:path';
import Module from 'node:module';

const ROOT = path.resolve(__dirname, '..');

{
  const filename = path.join(ROOT, 'src/lib/error-capture.ts');
  const ModuleClass = Module as unknown as new (id: string) => Record<string, unknown>;
  const mod = new ModuleClass(filename);
  Object.assign(mod, { filename, loaded: true, exports: { captureError: () => undefined, captureWarning: () => undefined, captureInfo: () => undefined } });
  (Module as unknown as { _cache: Record<string, unknown> })._cache[filename] = mod;
}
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
function assertSame(got: unknown, want: unknown, what: string): void {
  if (show(got) !== show(want)) throw new Error(`${what}: got ${show(got)}, want ${show(want)}`);
}

const bodies: unknown[] = [];
globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
  bodies.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ messages: [{ id: 'wamid.SMOKE' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

async function main() {
  await check('S1 the summary template: zehayom_summary_<lang>, the tap\'s command on its button, the day in the person\'s words', async () => {
    const cases: [string, string, string, string][] = [
      ['en', 'summary', '2026-12-21', 'Monday, December 21'],
      ['en', 'summary tmrw', '2026-12-27', 'Sunday, December 27'],
      ['he', 'summary', '2026-12-21', 'יום שני, 21 בדצמבר'],
      ['he', 'summary tmrw', '2026-12-26', 'שבת, 26 בדצמבר'],
      ['ru', 'summary', '2026-12-21', 'понедельник, 21 декабря'],
      ['ru', 'summary', '2026-12-23', 'среду, 23 декабря'],
      ['ru', 'summary tmrw', '2026-12-25', 'пятницу, 25 декабря'],
      ['ru', 'summary', '2026-12-26', 'субботу, 26 декабря'],
      ['ru', 'summary', '2027-01-03', 'воскресенье, 3 января'],
    ];
    for (const [language, payload, day, words] of cases) {
      assertSame(await tpl.buildWhatsAppSummaryTemplate(language, payload, day), { name: `zehayom_summary_${language}`, language, buttonPayload: payload, bodyParams: [words] }, `${language} ${day}`);
    }
    assertSame(await tpl.buildWhatsAppSummaryTemplate('fr', 'summary', '2026-12-22'), { name: 'zehayom_summary_en', language: 'en', buttonPayload: 'summary', bodyParams: ['Tuesday, December 22'] }, 'another language');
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

  const failed = results.filter((r) => !r.ok);
  for (const r of results) process.stdout.write(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}\n`);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} passed\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
