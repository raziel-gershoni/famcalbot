/** Redis's hashes in memory, for the smokes: the commands src/services/messaging/whatsapp-undelivered.ts uses. `until` is the field's own expiry. */
export type FakeHashes = Map<string, Map<string, { value: string; until: number }>>;

export function fakeHashCommands(hashes: FakeHashes, now: () => number = Date.now) {
  /** The key's fields that live now; the expired ones are dropped, and a hash with none left is gone, as in Redis. */
  const live = (key: string) => {
    const hash = hashes.get(key);
    for (const [field, { until }] of hash ?? []) if (until <= now()) hash!.delete(field);
    if (hash?.size === 0) hashes.delete(key);
    return hashes.get(key);
  };
  return {
    hset: async (key: string, fields: Record<string, unknown>) => {
      const hash = live(key) ?? hashes.set(key, new Map()).get(key)!;
      const added = Object.keys(fields).filter(field => !hash.has(field)).length;
      // Written again, a field loses its expiry
      for (const [field, value] of Object.entries(fields)) hash.set(field, { value: String(value), until: Infinity });
      return added;
    },
    hexpire: async (key: string, field: string, seconds: number) => {
      const row = live(key)?.get(field);
      if (!row) return [-2];
      row.until = now() + seconds * 1000;
      return [1];
    },
    hdel: async (key: string, ...fields: string[]) => {
      const gone = fields.filter(field => live(key)?.delete(field)).length;
      live(key);
      return gone;
    },
    /** Null for no hash, and a number comes back as one, as the client answers. Redis promises no order: the newest first here. */
    hgetall: async (key: string) => {
      const hash = live(key);
      return hash ? Object.fromEntries([...hash].reverse().map(([field, { value }]) => [field, /^\d+$/.test(value) ? Number(value) : value])) : null;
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
