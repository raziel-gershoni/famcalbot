// The rebrand's one-time rollout (rebrand spec 2026-12-16, decision 6 and "Menu buttons"): after the cutover every
// Telegram user's menu button points at the new address, and each one who was there before it hears the new name once.
// Runs from the scheduler every 10 minutes and stops for good once everyone is marked:
//  - nothing in the first 10 minutes of uptime (during a deploy the old container may still serve, as the key sweep);
//  - one run at a time across containers (a Redis lock);
//  - the cutover instant is the first run's (SET NX): an account made after it already met the new name;
//  - each user is marked per step (the menu button, the notice) in a Redis set, so a restart never sends twice;
//  - the notice is a send nobody asked for, so it waits out Shabbat and Yom Tov (isPaused); the button does not;
//  - a 429 ends the run (the rest waits 10 minutes); an unreachable chat is marked and skipped; any other failure is
//    logged, reported and marked: a lost notice beats a doubled one, and the old menu URL still works (it redirects).
// Once nobody is left, `done` is stored and this process makes no Redis or database call again; a new process makes one
// Redis read per tick. When the only ones left are paused, the next run is an hour later.

import { randomUUID } from 'node:crypto';
import { REDIS_KEYS } from '../../config/redis-keys';
import { getBotMessages } from '../../lib/bot-messages';
import { isUnreachableError } from '../../lib/delivery-errors';
import { captureError } from '../../lib/error-capture';
import { telegramErrorInfo } from '../../lib/telegram-errors';
import { defaultMenuButton, menuButtonFor, type WebAppMenuButton } from '../telegram/menu-button';
import type { PauseUser } from '../zmanim/pause';

const GATE_UPTIME_S = 10 * 60;
const BATCH = 100;
const PAGE = 100;
const LOCK_TTL_MS = 5 * 60 * 1000;
const PAUSED_WAIT_MS = 60 * 60 * 1000;

/** A user the rollout reaches: the chat, the language and what the Shabbat and Yom Tov pause reads. */
export type RolloutUser = PauseUser & { telegramId: bigint | null; language: string };

export interface RolloutDeps {
  redis: {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown, opts?: { nx?: boolean; px?: number }): Promise<unknown>;
    del(key: string): Promise<number>;
    sadd(key: string, member: number): Promise<number>;
    smembers(key: string): Promise<unknown[]>;
  };
  /** Up to `take` Telegram users made before `at`, not suspended, not in `exclude` and past `afterId`, by id. */
  candidates(at: Date, exclude: number[], afterId: number, take: number): Promise<RolloutUser[]>;
  setMenuButton(params: { chat_id?: number; menu_button: WebAppMenuButton }): Promise<unknown>;
  send(chatId: string, text: string): Promise<unknown>;
  paused(user: RolloutUser, at: Date): Promise<boolean>;
  capture(error: unknown, context: string, extra?: Record<string, unknown>): void;
}

export interface RolloutReport {
  menus: number;
  notices: number;
  paused: number;
  unreachable: number;
  failed: number;
}

/** This process's view: done once seen, when the next run may read anything, and a run in progress. */
const state = { done: false, nextRunAt: 0, running: false };

function realDeps(): RolloutDeps {
  return {
    redis: {
      get: async <T>(key: string) => (await import('../../utils/redis')).redis.get<T>(key),
      set: async (key, value, opts) => {
        const { redis } = await import('../../utils/redis');
        if (opts?.nx && opts.px) return redis.set(key, value, { nx: true, px: opts.px });
        if (opts?.nx) return redis.set(key, value, { nx: true });
        return redis.set(key, value);
      },
      del: async (key) => (await import('../../utils/redis')).redis.del(key),
      sadd: async (key, member) => (await import('../../utils/redis')).redis.sadd(key, member),
      smembers: async (key) => (await import('../../utils/redis')).redis.smembers(key),
    },
    candidates: async (at, exclude, afterId, take) => {
      const { prisma } = await import('../../utils/prisma');
      return prisma.user.findMany({
        where: { telegramId: { not: null }, createdAt: { lt: at }, suspendedAt: null, id: { notIn: exclude, gt: afterId } },
        orderBy: { id: 'asc' },
        take,
        // The Shabbat and Yom Tov pause (isPaused): the switch, the place and community its windows are counted at, and with no place the Google token (the zone)
        select: { id: true, telegramId: true, language: true, location: true, pauseOnShabbat: true, zmanimCommunity: true, latitude: true, longitude: true, elevationM: true, googleRefreshToken: true },
      });
    },
    setMenuButton: async (params) => (await import('../telegram/bot')).getBot().setChatMenuButton(params),
    send: async (chatId, text) => (await import('../telegram/bot')).getMessagingService().sendMessage(chatId, text),
    paused: async (user, at) => (await import('../zmanim/pause')).isPaused(user, at, 'rename notice'),
    capture: (error, context, extra) => captureError(error, context, extra as Record<string, string | number | boolean>),
  };
}

type Outcome = 'ok' | 'stop' | 'unreachable' | 'failed';

/**
 * One Telegram call, its failure read by kind (CLAUDE.md: never by the error's class or message). `userId` null is the
 * default menu button. A 429 stops the run; so does no answer on a menu button (setting it again is harmless), while no
 * answer on a notice is marked like any other failure (it may have arrived: a lost notice beats a doubled one).
 */
async function attempt(step: 'menu' | 'notice', userId: number | null, deps: RolloutDeps, call: () => Promise<unknown>): Promise<Outcome> {
  const who = userId === null ? 'the default menu button' : `user ${userId}`;
  try {
    await call();
    return 'ok';
  } catch (error) {
    const info = telegramErrorInfo(error);
    if (info?.kind === 'refused' && info.status === 429) {
      console.warn(`[rebrand] ${who}: Telegram answered 429 on the ${step} (retry after ${info.retryAfterMs ?? '?'} ms); the rest waits for the next run`);
      return 'stop';
    }
    if (step === 'menu' && info?.kind === 'no-answer') {
      console.warn(`[rebrand] ${who}: no answer from Telegram on the menu button (${info.code}); the rest waits for the next run`);
      return 'stop';
    }
    if (userId !== null && isUnreachableError(error)) {
      console.log(`[rebrand] ${who}: unreachable; skipped`);
      return 'unreachable';
    }
    console.error(`[rebrand] ${who}: the ${step} failed; marked, not retried:`, error);
    deps.capture(error, `rebrand-${step}`, userId === null ? {} : { user_id: userId });
    return 'failed';
  }
}

async function rollout(now: Date, uptimeSeconds: number, deps: RolloutDeps): Promise<RolloutReport> {
  const { redis } = deps;
  const report: RolloutReport = { menus: 0, notices: 0, paused: 0, unreachable: 0, failed: 0 };
  const summary = () => console.log(`[rebrand] menus ${report.menus}, notices ${report.notices}, paused ${report.paused}, unreachable ${report.unreachable}, failed ${report.failed}`);

  // The cutover is this process's start: an account made after it met the new name (set once, by the first run)
  await redis.set(REDIS_KEYS.REBRAND_AT, now.getTime() - Math.round(uptimeSeconds * 1000), { nx: true });
  const atMs = Number(await redis.get<number>(REDIS_KEYS.REBRAND_AT));
  if (!Number.isFinite(atMs)) throw new Error('[rebrand] the cutover instant is unreadable');

  if ((await redis.get(REDIS_KEYS.REBRAND_GLOBAL_MENU)) === null) {
    const outcome = await attempt('menu', null, deps, () => deps.setMenuButton({ menu_button: defaultMenuButton() }));
    if (outcome === 'stop') return (summary(), report);
    await redis.set(REDIS_KEYS.REBRAND_GLOBAL_MENU, 1);
    if (outcome === 'ok') console.log('[rebrand] the default menu button is set');
  }

  const [menuIds, noticeIds] = await Promise.all([redis.smembers(REDIS_KEYS.REBRAND_MENU), redis.smembers(REDIS_KEYS.REBRAND_NOTICE)]);
  const menu = new Set(menuIds.map(Number));
  const notice = new Set(noticeIds.map(Number));
  const exclude = [...menu].filter((id) => notice.has(id));

  // Pages by id past the users left waiting (paused): up to BATCH users reached by Telegram per run
  let afterId = 0;
  let reached = 0;
  let end = false;
  while (!end && reached < BATCH) {
    const users = await deps.candidates(new Date(atMs), exclude, afterId, PAGE);
    end = users.length < PAGE;
    for (const user of users) {
      afterId = user.id;
      if (user.telegramId === null) continue;
      const chat = Number(user.telegramId);
      const before = reached;
      if (!menu.has(user.id)) {
        reached++;
        const outcome = await attempt('menu', user.id, deps, async () => deps.setMenuButton({ chat_id: chat, menu_button: await menuButtonFor(chat, user.language) }));
        if (outcome === 'stop') return (summary(), report);
        if (outcome === 'unreachable') {
          report.unreachable++;
          await redis.sadd(REDIS_KEYS.REBRAND_MENU, user.id);
          await redis.sadd(REDIS_KEYS.REBRAND_NOTICE, user.id);
          if (reached >= BATCH) break;
          continue;
        }
        if (outcome === 'ok') report.menus++;
        else report.failed++;
        await redis.sadd(REDIS_KEYS.REBRAND_MENU, user.id);
      }
      if (notice.has(user.id)) {
        if (reached >= BATCH) break;
        continue;
      }
      if (await deps.paused(user, now)) {
        report.paused++;
        if (reached >= BATCH) break;
        continue;
      }
      if (reached === before) reached++;
      const text = (await getBotMessages(user.language)).rebrandNotice as string;
      const outcome = await attempt('notice', user.id, deps, () => deps.send(String(chat), text));
      if (outcome === 'stop') return (summary(), report);
      if (outcome === 'ok') report.notices++;
      else if (outcome === 'unreachable') report.unreachable++;
      else report.failed++;
      await redis.sadd(REDIS_KEYS.REBRAND_NOTICE, user.id);
      if (reached >= BATCH) break;
    }
  }

  if (end) {
    if (report.paused === 0) {
      await redis.set(REDIS_KEYS.REBRAND_DONE, 1);
      state.done = true;
      console.log('[rebrand] done: every user has the new menu button and heard the new name');
    } else {
      state.nextRunAt = now.getTime() + PAUSED_WAIT_MS;
    }
  }
  summary();
  return report;
}

/** One rollout tick (the scheduler's every 10 minutes). Null when gated, done, waiting, or the lock is held elsewhere. */
export async function runRebrandRollout(opts: { now?: Date; uptimeSeconds?: number; deps?: RolloutDeps } = {}): Promise<RolloutReport | null> {
  const now = opts.now ?? new Date();
  const uptime = opts.uptimeSeconds ?? process.uptime();
  // Production only: a local run uses the dev bot and must never stamp or mark the shared keys
  if (process.env.NODE_ENV !== 'production') return null;
  // A run still in a Telegram call (no timeout of ours) past the lock's 5 minutes: never a second one beside it
  if (uptime < GATE_UPTIME_S || state.done || state.running || now.getTime() < state.nextRunAt) return null;

  state.running = true;
  try {
    return await tick(now, uptime, opts.deps ?? realDeps());
  } finally {
    state.running = false;
  }
}

/** The tick past the process's own gates: done in Redis, then the lock across containers, then the run. */
async function tick(now: Date, uptime: number, deps: RolloutDeps): Promise<RolloutReport | null> {
  const { redis } = deps;
  if ((await redis.get(REDIS_KEYS.REBRAND_DONE)) !== null) {
    state.done = true;
    return null;
  }
  const token = randomUUID();
  if ((await redis.set(REDIS_KEYS.REBRAND_LOCK, token, { nx: true, px: LOCK_TTL_MS })) !== 'OK') return null;
  try {
    return await rollout(now, uptime, deps);
  } finally {
    // Only the lock this run took; it expires on its own within 5 minutes anyway
    try {
      if ((await redis.get<string>(REDIS_KEYS.REBRAND_LOCK)) === token) await redis.del(REDIS_KEYS.REBRAND_LOCK);
    } catch (error) {
      console.warn('[rebrand] releasing the lock failed:', error);
      deps.capture(error, 'rebrand-unlock');
    }
  }
}
