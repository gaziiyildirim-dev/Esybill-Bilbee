import { afterEach, describe, expect, it } from "vitest";
import { __setRedisForTest, allow, allowShared } from "./rate-limit";

afterEach(() => __setRedisForTest(undefined));
describe("rate-limit", () => {
  it("bellek: pencere dolunca reddeder, süre geçince sıfırlanır", () => {
    expect([1, 2, 3, 4].map((i) => allow("m", 3, 1000, 100 + i))).toEqual([true, true, true, false]);
    expect(allow("m", 3, 1000, 5000)).toBe(true);
  });
  it("Redis sayacı paylaşılır: limit aşılınca false; pencere ms ve anahtar öneki geçilir", async () => {
    const store = new Map<string, number>(); const seen: unknown[][] = [];
    __setRedisForTest({ eval: async (_s, _n, ...a) => { seen.push(a); const k = String(a[0]); store.set(k, (store.get(k) ?? 0) + 1); return store.get(k)!; } });
    const r = []; for (let i = 0; i < 4; i++) r.push(await allowShared("login:1.2.3.4", 3, 60000));
    expect(r).toEqual([true, true, true, false]);
    expect(seen[0]).toEqual(["rl:login:1.2.3.4", 60000]);
  });
  it("Redis hata verirse bellek yedeğine düşer (sınır sürer)", async () => {
    __setRedisForTest({ eval: async () => { throw new Error("down"); } });
    expect([await allowShared("f", 2, 1000), await allowShared("f", 2, 1000), await allowShared("f", 2, 1000)]).toEqual([true, true, false]);
  });
  it("REDIS_URL yoksa bellek", async () => {
    __setRedisForTest(null);
    expect(await allowShared("n", 1, 1000)).toBe(true); expect(await allowShared("n", 1, 1000)).toBe(false);
  });
});
