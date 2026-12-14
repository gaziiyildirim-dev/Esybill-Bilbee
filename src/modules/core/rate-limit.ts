/** Basit sabit-pencere sınırlayıcı (bellek içi, instance başına). KI maliyetini ve kötüye kullanımı sınırlar; çok instance'ta Redis gerekir. */
const hits = new Map<string, { n: number; reset: number }>();
export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const h = hits.get(key);
  if (!h || h.reset <= now) {
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    hits.set(key, { n: 1, reset: now + windowMs });
    return true;
  }
  if (h.n >= max) return false;
  h.n++;
  return true;
}

// ───────── Paylaşımlı (Redis) sınırlayıcı ─────────
/** Atomik sabit pencere: INCR + ilk artışta PEXPIRE. Redis yoksa/erişilemezse bellek içi sayaca düşer (fail-open DEĞİL, instance başına sınır sürer). */
type RedisLike = { eval: (script: string, n: number, ...args: (string | number)[]) => Promise<unknown> };
const SCRIPT = `local c=redis.call('INCR',KEYS[1]) if c==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end return c`;
let client: RedisLike | null | undefined;
let override: RedisLike | null | undefined; // test için
export function __setRedisForTest(r: RedisLike | null | undefined) { override = r; client = undefined; }
async function redis(): Promise<RedisLike | null> {
  if (override !== undefined) return override;
  if (client !== undefined) return client;
  const url = process.env.REDIS_URL;
  if (!url) return (client = null);
  try {
    const { default: IORedis } = await import("ioredis");
    const r = new IORedis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 1500, lazyConnect: false });
    r.on("error", () => { /* bağlantı hatası allowShared içinde bellek yedeğine düşer */ });
    client = r as unknown as RedisLike;
  } catch { client = null; }
  return client;
}
export async function allowShared(key: string, max: number, windowMs: number): Promise<boolean> {
  const r = await redis();
  if (r) {
    try {
      const n = Number(await r.eval(SCRIPT, 1, `rl:${key}`, windowMs));
      if (Number.isFinite(n)) return n <= max;
    } catch { /* düş */ }
  }
  return allow(key, max, windowMs);
}
