/**
 * Secrets never reach the server's logs. A failed Bot API call's error can name the request URL, which holds
 * `/bot<token>/<method>` (a network failure's cause), so a `console.error('...', error)` of one could print the bot token
 * in the Railway logs; a Prisma error can carry the database URL. Rather than trust every catch in the codebase, the
 * server installs this once at startup (instrumentation.ts): each console line is formatted as Node formats it, then
 * every secret value of the environment is replaced, an HTTP client's error loses the request and response it carries
 * (withoutHttpResponse), a Google calendar's id leaves the Calendar API's URLs (scrubGoogleCalendarIds: a person's
 * calendar is named by their address), a WhatsApp message id leaves every line (scrubWhatsAppIds), and so do the key and
 * the value a Redis error quotes (scrubRedisCommands). Sentry has its own scrubber (sentry-scrub.ts).
 */

import { formatWithOptions } from 'util';
import { scrubGoogleCalendarIds, scrubRedisCommands, scrubWhatsAppIds } from './sentry-scrub';

const REDACTED = '[redacted]';

/**
 * Environment names whose values are secrets: tokens, keys, passwords and the database URLs. A new secret must be named
 * to match (…_TOKEN, …_SECRET, …_API_KEY, …), or its value is not scrubbed from the logs.
 */
const SECRET_NAME = /TOKEN(?!S)|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|ENCRYPTION_KEY|CREDENTIALS|DATABASE_URL|DIRECT_URL|REDIS_URL/i;

/** The secret values of an environment, longest first (so one that contains another is replaced whole). Short values are left: they would match ordinary text. */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
  const values = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && typeof value === 'string' && value.length >= 12)
    .map(([, value]) => value as string);
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

/** `text` with every secret value replaced. */
export function scrubText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  return out;
}

/**
 * An HTTP client's error that keeps the whole response (a `.response` object, as some HTTP clients attach) also keeps the
 * request, whose body is what was sent: a message's text with its events, a guest query's id. One that got no answer
 * keeps the request alone (Google's, gaxios: a `.config` with the URL, a calendar id in its path, and the body, an
 * event's title). Such an error is logged as its name, code, HTTP status, message and stack only. node-telegram-bot-api
 * 2.x's errors carry neither; this stays as a shield for any other client's that does.
 */
export function withoutHttpResponse(arg: unknown): unknown {
  if (!(arg instanceof Error)) return arg;
  const response = (arg as { response?: unknown }).response;
  const request = (arg as { config?: unknown }).config;
  const hasResponse = typeof response === 'object' && response !== null;
  if (!hasResponse && (typeof request !== 'object' || request === null)) return arg;
  const code = (arg as { code?: unknown }).code;
  const status = hasResponse
    ? ((response as { statusCode?: unknown }).statusCode ?? (response as { status?: unknown }).status)
    : (arg as { status?: unknown }).status;
  const head = `${arg.name}${typeof code === 'string' ? ` [${code}]` : ''}${typeof status === 'number' ? ` (HTTP ${status})` : ''}: ${arg.message}`;
  const clean = new Error(arg.message);
  clean.name = arg.name;
  clean.stack = [head, ...(arg.stack ?? '').split('\n').slice(1)].join('\n');
  return clean;
}

type ConsoleLike = Pick<Console, 'log' | 'info' | 'warn' | 'error' | 'debug'>;

const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/**
 * Wraps the console's methods so each line is written with the secrets taken out. Installed once per process; a second
 * call does nothing. With no secrets in the environment it still wraps: an HTTP client's request and a calendar's
 * address, a WhatsApp message id (a wamid holds the recipient's number) and a refused Redis command's key are kept out
 * either way.
 */
export function installConsoleScrub(env: NodeJS.ProcessEnv = process.env, target: ConsoleLike = console): void {
  const marked = target as ConsoleLike & { __secretsScrubbed?: boolean };
  if (marked.__secretsScrubbed) return;
  const secrets = secretValues(env);
  // Names only, never values: which secrets the logs are kept clear of, and any too short to scrub safely
  const named = Object.keys(env).filter((name) => SECRET_NAME.test(name) && typeof env[name] === 'string' && env[name] !== '');
  const short = named.filter((name) => (env[name] as string).length < 12);
  target.info(`[console-scrub] ${secrets.length ? 'scrubbing' : 'nothing to scrub:'} ${named.filter((n) => !short.includes(n)).join(', ') || 'no secret-named variables'}${short.length ? `; too short to scrub: ${short.join(', ')}` : ''}`);
  for (const level of LEVELS) {
    const write = target[level].bind(target);
    target[level] = (...args: unknown[]) => write(scrubRedisCommands(scrubWhatsAppIds(scrubGoogleCalendarIds(scrubText(formatWithOptions({ colors: false }, ...args.map(withoutHttpResponse)), secrets)))));
  }
  marked.__secretsScrubbed = true;
}
