import { describe, expect, it, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => {
  type R = Record<string, any>;
  const T: Record<string, R[]> = { customRole: [], membership: [], tenant: [], warehouse: [], audit: [] };
  let seq = 0;
  const ok = (r: R, w: R) => Object.entries(w).every(([k, v]) => r[k] === v);
  const table = (n: string) => ({
    findFirst: async ({ where = {} }: R = {}) => { const r = T[n]!.find((x) => ok(x, where)); return r ? { ...r } : null; },
    findMany: async ({ where = {} }: R = {}) => T[n]!.filter((x) => ok(x, where)).map((r) => (n === "membership" ? { ...r, customRole: T.customRole!.find((c) => c.id === r.customRoleId) ?? null } : { ...r })),
    create: async ({ data }: R) => { const r = { id: `${n}${++seq}`, ...data }; T[n]!.push(r); return { ...r }; },
    updateMany: async ({ where = {}, data }: R) => { const h = T[n]!.filter((x) => ok(x, where)); h.forEach((x) => Object.assign(x, data)); return { count: h.length }; },
    deleteMany: async ({ where = {} }: R) => { const h = T[n]!.filter((x) => ok(x, where)); T[n] = T[n]!.filter((x) => !h.includes(x)); return { count: h.length }; },
  });
  const db: R = {}; for (const n of Object.keys(T)) db[n] = table(n);
  // transaction: hata olursa durum geri alınır (gerçek DB davranışı)
  db.$transaction = async (f: (tx: R) => unknown) => { const snap = JSON.parse(JSON.stringify(T)); try { return await f(db); } catch (e) { for (const k of Object.keys(T)) T[k] = snap[k]; throw e; } };
  return { T, db };
});
vi.mock("./tenant-db", () => ({ prismaBase: H.db }));
vi.mock("./audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.T.audit!.push(a); } }));

import { actorOf, can, ROLE_PERMISSIONS, DELEGABLE } from "./rbac";
import { deleteCustomRole, saveCustomRole, setMemberRole, setMemberWarehouses } from "./roles-service";
import { assertWarehouse, levelScopeWhere, scopeOf, warehouseAllowed } from "./scope";

const owner = { role: "OWNER" as const }, admin = { role: "ADMIN" as const };
const base = { tenantId: "t", actorId: "own" };
beforeEach(() => {
  for (const k of Object.keys(H.T)) H.T[k] = [];
  H.T.membership!.push({ id: "m1", tenantId: "t", userId: "own", role: "OWNER", customRoleId: null }, { id: "m2", tenantId: "t", userId: "u2", role: "MEMBER", customRoleId: null }, { id: "m3", tenantId: "t", userId: "u3", role: "ADMIN", customRoleId: null });
  H.T.tenant!.push({ id: "t", fourEyesCents: null });
  H.T.warehouse!.push({ id: "w1", tenantId: "t" }, { id: "w2", tenantId: "t" }, { id: "wx", tenantId: "other" });
});

describe("rbac: özel rol = fail-closed", () => {
  it("CUSTOM rolünün sabit yetkisi yok; perms yoksa hiçbir şey yapamaz", () => {
    expect(ROLE_PERMISSIONS.CUSTOM.size).toBe(0);
    expect(can("CUSTOM", "orders:read")).toBe(false);
    expect(can({ role: "CUSTOM" }, "orders:read")).toBe(false);
  });
  it("actorOf: rol kaydı yoksa boş; devredilemez/bilinmeyen yetkiler elenir", () => {
    expect(can(actorOf({ role: "CUSTOM", customRole: null }), "orders:read")).toBe(false);
    const a = actorOf({ role: "CUSTOM", customRole: { permissions: ["stock:read", "team:manage", "billing:manage", "uydurma"] } });
    expect(can(a, "stock:read")).toBe(true); expect(can(a, "team:manage")).toBe(false); expect(can(a, "billing:manage")).toBe(false);
    expect(can(actorOf({ role: "MEMBER" }), "orders:write")).toBe(true);
  });
  it("devredilebilir küme team/billing içermez", () => { expect(DELEGABLE).not.toContain("team:manage"); expect(DELEGABLE).not.toContain("billing:manage"); expect(DELEGABLE.length).toBeGreaterThan(10); });
});

describe("rol oluşturma", () => {
  it("doğrulama: ad, boş/devredilemez/bilinmeyen yetki, yetki yok (MEMBER yönetemez)", async () => {
    await expect(saveCustomRole({ ...base, actor: owner, name: "x", permissions: ["stock:read"] })).rejects.toMatchObject({ code: "role_name" });
    await expect(saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: [] })).rejects.toMatchObject({ code: "role_perms" });
    await expect(saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: ["team:manage"] })).rejects.toMatchObject({ code: "role_perms" });
    await expect(saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: ["foo"] })).rejects.toMatchObject({ code: "role_perms" });
    await expect(saveCustomRole({ ...base, actor: { role: "MEMBER" }, name: "Lager", permissions: ["stock:read"] })).rejects.toThrow("Yetki yok");
  });
  it("yükseltme koruması: kendinde olmayan yetkiyi veremez (özel rollü yönetici-benzeri bile)", async () => {
    const lim = actorOf({ role: "CUSTOM", customRole: { permissions: ["stock:read"] } });
    await expect(saveCustomRole({ ...base, actor: lim, name: "Lager", permissions: ["stock:read"] })).rejects.toThrow("Yetki yok"); // team:manage zaten yok
    const adm = { role: "ADMIN" as const };
    await expect(saveCustomRole({ ...base, actor: adm, name: "Lager", permissions: ["stock:read"] })).resolves.toBeTruthy();
  });
  it("oluştur, ad çakışması, güncelle, sil (kullanımdaysa silinmez)", async () => {
    const { id } = await saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: ["stock:read", "stock:write", "stock:read"] });
    expect(H.T.customRole![0]!.permissions).toEqual(["stock:read", "stock:write"]);
    await expect(saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: ["stock:read"] })).rejects.toMatchObject({ code: "role_exists" });
    await saveCustomRole({ ...base, actor: owner, id, name: "Lager", permissions: ["stock:read"] });
    expect(H.T.customRole![0]!.permissions).toEqual(["stock:read"]);
    await setMemberRole({ ...base, actor: owner, userId: "u2", to: { customRoleId: id } });
    await expect(deleteCustomRole({ ...base, actor: owner, id })).rejects.toMatchObject({ code: "role_in_use" });
    await setMemberRole({ ...base, actor: owner, userId: "u2", to: { system: "MEMBER" } });
    await deleteCustomRole({ ...base, actor: owner, id });
    expect(H.T.customRole).toHaveLength(0);
    expect(H.T.audit!.map((a) => a.action)).toEqual(expect.arrayContaining(["role.create", "role.update", "role.delete", "member.role"]));
  });
  it("başka kiracının rolü atanamaz/silinemez", async () => {
    H.T.customRole!.push({ id: "foreign", tenantId: "other", name: "X", permissions: ["stock:read"] });
    await expect(setMemberRole({ ...base, actor: owner, userId: "u2", to: { customRoleId: "foreign" } })).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteCustomRole({ ...base, actor: owner, id: "foreign" })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("üye rolü atama", () => {
  it("OWNER ve kendine dokunulamaz; ADMIN'e dokunmak yalnızca OWNER'a ait", async () => {
    await expect(setMemberRole({ ...base, actor: owner, userId: "own", to: { system: "MEMBER" } })).rejects.toMatchObject({ code: "role_self" });
    await expect(setMemberRole({ ...base, actorId: "u3", actor: admin, userId: "own", to: { system: "MEMBER" } })).rejects.toMatchObject({ code: "role_owner" });
    await expect(setMemberRole({ ...base, actorId: "x", actor: admin, userId: "u2", to: { system: "ADMIN" } })).rejects.toMatchObject({ code: "role_admin_owner_only" });
    await expect(setMemberRole({ ...base, actorId: "x", actor: admin, userId: "u3", to: { system: "MEMBER" } })).rejects.toMatchObject({ code: "role_admin_owner_only" });
    await setMemberRole({ ...base, actor: owner, userId: "u3", to: { system: "MEMBER" } });
    expect(H.T.membership!.find((m) => m.userId === "u3")!.role).toBe("MEMBER");
  });
  it("geçersiz sistem rolü (OWNER vb.) reddedilir; sistem rolü customRoleId'yi temizler", async () => {
    await expect(setMemberRole({ ...base, actor: owner, userId: "u2", to: { system: "OWNER" as never } })).rejects.toMatchObject({ code: "role_invalid" });
    const { id } = await saveCustomRole({ ...base, actor: owner, name: "Lager", permissions: ["stock:read"] });
    await setMemberRole({ ...base, actor: owner, userId: "u2", to: { customRoleId: id } });
    expect(H.T.membership!.find((m) => m.userId === "u2")).toMatchObject({ role: "CUSTOM", customRoleId: id });
    await setMemberRole({ ...base, actor: owner, userId: "u2", to: { system: "ACCOUNTANT_READONLY" } });
    expect(H.T.membership!.find((m) => m.userId === "u2")).toMatchObject({ role: "ACCOUNTANT_READONLY", customRoleId: null });
  });
  it("dört-göz açıkken onaylayıcı sayısı 2'nin altına düşüren değişiklik geri alınır", async () => {
    H.T.tenant![0]!.fourEyesCents = 100000; // owner + u2(MEMBER) + u3(ADMIN) = 3 yetkili
    await setMemberRole({ ...base, actor: owner, userId: "u3", to: { system: "ACCOUNTANT_READONLY" } }); // 2 kalır: ok
    await expect(setMemberRole({ ...base, actor: owner, userId: "u2", to: { system: "ACCOUNTANT_READONLY" } })).rejects.toMatchObject({ code: "four_eyes_need_two" });
    expect(H.T.membership!.find((m) => m.userId === "u2")!.role).toBe("MEMBER"); // geri alındı
  });
});

describe("depo kapsamı", () => {
  it("saf kurallar: boş = kısıtsız; kapsam dışı reddedilir", () => {
    expect(scopeOf([])).toBeNull(); expect(scopeOf(null)).toBeNull(); expect(scopeOf(["a"])).toEqual(["a"]);
    expect(warehouseAllowed(null, "x")).toBe(true); expect(warehouseAllowed(["a"], "b")).toBe(false);
    expect(() => assertWarehouse(["a"], "b")).toThrow(); expect(() => assertWarehouse(["a"], "a")).not.toThrow();
  });
  it("okuma süzgeci: kısıtsız = boş; kısıtlı = in listesi", () => {
    expect(levelScopeWhere(null)).toEqual({});
    expect(levelScopeWhere(["a", "b"])).toEqual({ warehouseId: { in: ["a", "b"] } });
  });
  it("atama: kendi kiracısının depoları; yabancı depo/OWNER reddedilir; boş liste kısıtı kaldırır; denetim yazılır", async () => {
    await setMemberWarehouses({ ...base, actor: owner, userId: "u2", warehouseIds: ["w1", "w1"] });
    expect(H.T.membership!.find((m) => m.userId === "u2")!.warehouseIds).toEqual(["w1"]);
    await expect(setMemberWarehouses({ ...base, actor: owner, userId: "u2", warehouseIds: ["wx"] })).rejects.toMatchObject({ code: "not_found" });
    await expect(setMemberWarehouses({ ...base, actor: owner, userId: "own", warehouseIds: ["w1"] })).rejects.toMatchObject({ code: "role_owner" });
    await expect(setMemberWarehouses({ ...base, actorId: "x", actor: admin, userId: "u3", warehouseIds: ["w1"] })).rejects.toMatchObject({ code: "role_admin_owner_only" });
    await expect(setMemberWarehouses({ ...base, actor: { role: "MEMBER" }, userId: "u2", warehouseIds: [] })).rejects.toThrow("Yetki yok");
    await setMemberWarehouses({ ...base, actor: owner, userId: "u2", warehouseIds: [] });
    expect(H.T.membership!.find((m) => m.userId === "u2")!.warehouseIds).toEqual([]);
    expect(H.T.audit!.filter((a) => a.action === "member.warehouses")).toHaveLength(2);
  });
});
