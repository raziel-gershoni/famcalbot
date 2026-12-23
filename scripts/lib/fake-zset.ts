/** Redis's sorted sets in memory, for the smokes: the commands src/services/messaging/whatsapp-undelivered.ts uses. */
export type FakeZsets = Map<string, Map<string, number>>;

export function fakeZsetCommands(sets: FakeZsets) {
  return {
    zadd: async (key: string, ...items: { score: number; member: string }[]) => {
      const set = sets.get(key) ?? sets.set(key, new Map()).get(key)!;
      let added = 0;
      for (const { score, member } of items) {
        if (!set.has(member)) added++;
        set.set(member, score);
      }
      return added;
    },
    zrem: async (key: string, ...members: string[]) => members.filter(m => sets.get(key)?.delete(m)).length,
    zremrangebyscore: async (key: string, min: number, max: number) => {
      const gone = [...(sets.get(key) ?? [])].filter(([, score]) => score >= min && score <= max);
      for (const [member] of gone) sets.get(key)!.delete(member);
      return gone.length;
    },
    /** The whole set with its scores: a flat [member, score, …], lowest score first, as the client answers. */
    zrange: async (key: string, from: number, to: number, options: { withScores: true }) => {
      if (from !== 0 || to !== -1 || !options?.withScores) throw new Error('fake zrange: the whole set with its scores only');
      return [...(sets.get(key) ?? [])].sort((a, b) => a[1] - b[1]).flat();
    },
  };
}

/** `redis.multi()`: the commands are queued, and `exec` hands them all to `request`, one request as at Upstash. */
export function fakeMulti(request: (queued: [command: string, ...args: unknown[]][]) => Promise<unknown[]>) {
  return () => {
    const queued: [string, ...unknown[]][] = [];
    const transaction: unknown = new Proxy({}, {
      get: (_, p) => typeof p !== 'string' || p === 'then' ? undefined
        : p === 'exec' ? () => request(queued)
        : (...args: unknown[]) => { queued.push([p, ...args]); return transaction; },
    });
    return transaction;
  };
}
