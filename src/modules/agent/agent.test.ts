import { describe, expect, it, vi, beforeEach } from "vitest";

type Row = Record<string, any>;
const H = vi.hoisted(() => {
  const actions: Record<string, any>[] = [];
  const orderUpdates: any[] = [];
  const audits: any[] = [];
  let seq = 0;
  const match = (r: Record<string, any>, w: Record<string, any>) => Object.entries(w).every(([k, v]) => (v && typeof v === "object" && "gt" in v ? r[k] > v.gt : v && typeof v === "object" && "lte" in v ? r[k] <= v.lte : (r[k] ?? null) === (v ?? null)));
  const agentAction = {
    count: async ({ where }: any) => actions.filter((r) => match(r, where)).length,
    create: async ({ data }: any) => { const r = { id: `a${++seq}`, status: "PENDING", ...data }; actions.push(r); return r; },
    findFirst: async ({ where }: any) => { const r = actions.find((x) => match(x, where)); return r ? { ...r } : null; }, // anlık görüntü (Prisma gibi)
    findMany: async ({ where }: any) => actions.filter((r) => match(r, where)),
    updateMany: async ({ where, data }: any) => { const hit = actions.filter((r) => match(r, where)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; },
  };
  const order = { id: "o1", orderNumber: "1042", status: "NEW", tags: ["x"], totalCents: 11900, customer: { name: "Anna", email: "a@x.de" }, invoices: [], items: [] };
  const state = { fe: null as number | null };
  return { actions, orderUpdates, audits, agentAction, order, state };
});
const { actions, orderUpdates, audits, agentAction, order } = H;
vi.mock("../core/tenant-db", () => ({
  prismaBase: { tenant: { findFirst: async () => ({ fourEyesCents: H.state.fe }), updateMany: async () => ({ count: 1 }) }, membership: { findMany: async () => [{ role: "OWNER" }, { role: "ADMIN" }] }, user: { findMany: async () => [{ id: "u", name: "Anna", email: "a@x" }, { id: "u2", name: "Bob", email: "b@x" }] }, agentMemory: { findMany: async () => [] }, agentAction: H.agentAction, order: { updateMany: async (x: any) => { H.orderUpdates.push(x); return { count: 1 }; } }, $transaction: async (f: any) => f({ agentAction: H.agentAction, order: { updateMany: async () => ({ count: 1 }) } }) },
  tenantDb: () => ({ agentMemory: { findMany: async () => [] }, order: { findFirst: async ({ where }: any) => (where.orderNumber === "1042" ? H.order : null), findMany: async () => [H.order] } }),
}));
vi.mock("../core/audit-service", () => ({ appendAudit: async (_t: unknown, a: any) => { H.audits.push(a); } }));
vi.mock("../invoicing/issue", () => ({ issueInvoiceForOrder: async () => ({ number: "RE-1", format: "x" }) }));
vi.mock("../documents/document-service", () => ({}));
vi.mock("../email/email-service", () => ({}));
vi.mock("../payments/dunning-service", () => ({}));
vi.mock("../payments/payment-service", () => ({}));
vi.mock("../stock/warehouse-service", () => ({}));
vi.mock("../orders/pack-service", () => ({}));
vi.mock("@ai-sdk/anthropic", () => ({ anthropic: () => ({}) }));

import { buildAiTools, decideAction, runAgentTurn, sanitizeMessages, type ActionView } from "./agent";
import { parseVoiceDecision } from "./voice";

const ctx = (role: any = "MEMBER"): any => ({ tenantId: "t", userId: "u", role, deps: {} });
beforeEach(() => { H.state.fe = null; actions.length = 0; orderUpdates.length = 0; audits.length = 0; });

describe("Agent: öner → onayla → uygula", () => {
  it("yazma aracı çalıştırmaz, yalnızca bekleyen öneri oluşturur", async () => {
    const sink: ActionView[] = [];
    const tools = buildAiTools(ctx(), sink) as any;
    const r = await tools.add_order_tag.execute({ orderNumber: "1042", tag: "VIP" }, {});
    expect(r).toMatchObject({ status: "pending_approval" });
    expect(orderUpdates).toHaveLength(0);
    expect(sink).toHaveLength(1);
    expect(actions[0]).toMatchObject({ tool: "add_order_tag", status: "PENDING", risk: "normal" });
  });
  it("yüksek riskli araç işaretlenir; hata AppError kodu olarak modele döner", async () => {
    const tools = buildAiTools(ctx(), []) as any;
    await tools.issue_invoice.execute({ orderNumber: "1042" }, {});
    expect(actions[0]!.risk).toBe("high");
    expect(await tools.add_order_tag.execute({ orderNumber: "9999", tag: "x" }, {})).toEqual({ error: "not_found" });
  });
  it("yetkisiz rol yazma araçlarını hiç görmez", () => {
    const t = Object.keys(buildAiTools(ctx("ACCOUNTANT_READONLY"), []));
    expect(t).toContain("search_orders");
    expect(t).not.toContain("issue_invoice");
    expect(t).not.toContain("add_order_tag");
  });
  it("onay işlemi bir kez çalıştırır; ikinci deneme reddedilir; denetim kaydı yazılır", async () => {
    await (buildAiTools(ctx(), []) as any).add_order_tag.execute({ orderNumber: "1042", tag: "VIP" }, {});
    const id = actions[0]!.id;
    const r = await decideAction({ ctx: ctx(), id, decision: "approve", via: "voice" });
    expect(r.status).toBe("EXECUTED");
    expect(r.message).toMatchObject({ key: "agent.done.add_order_tag", params: { no: "1042", tag: "VIP" } });
    expect(orderUpdates).toHaveLength(1);
    expect(actions[0]).toMatchObject({ status: "EXECUTED", via: "voice" });
    expect(audits.at(-1)).toMatchObject({ action: "agent.action", payload: { status: "EXECUTED", via: "voice" } });
    await expect(decideAction({ ctx: ctx(), id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "action_gone" });
    expect(orderUpdates).toHaveLength(1);
  });
  it("red hiçbir şey değiştirmez; başka kullanıcı onaylayamaz; süresi dolan reddedilir", async () => {
    const tools = buildAiTools(ctx(), []) as any;
    await tools.add_order_tag.execute({ orderNumber: "1042", tag: "A" }, {});
    await tools.add_order_tag.execute({ orderNumber: "1042", tag: "B" }, {});
    const [a, b] = actions;
    expect((await decideAction({ ctx: ctx(), id: a!.id, decision: "reject", via: "click" })).status).toBe("REJECTED");
    expect(orderUpdates).toHaveLength(0);
    await expect(decideAction({ ctx: { ...ctx(), userId: "other" }, id: b!.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "not_found" });
    b!.expiresAt = new Date(Date.now() - 1000);
    await expect(decideAction({ ctx: ctx(), id: b!.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "action_expired" });
    expect(orderUpdates).toHaveLength(0);
  });
  it("onay anında yetki yeniden denetlenir", async () => {
    await (buildAiTools(ctx(), []) as any).add_order_tag.execute({ orderNumber: "1042", tag: "VIP" }, {});
    await expect(decideAction({ ctx: ctx("ACCOUNTANT_READONLY"), id: actions[0]!.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "no_access" });
    expect(actions[0]!.status).toBe("FAILED");
    expect(orderUpdates).toHaveLength(0);
  });
  it("runAgentTurn: sahte model araç çağırır, öneri yanıtla birlikte döner", async () => {
    const r = await runAgentTurn({
      ctx: ctx(), messages: [{ role: "user", content: "VIP etiketi ekle 1042" }],
      model: async ({ tools }) => { await (tools.add_order_tag as any).execute({ orderNumber: "1042", tag: "VIP" }, {}); return { text: " Öneri hazır. " }; },
    });
    expect(r.reply).toBe("Öneri hazır.");
    expect(r.actions).toHaveLength(1);
  });
  it("sohbet geçmişi: sistem/araç rolü ve boş mesajlar atılır; son mesaj kullanıcıdan olmalı", () => {
    const m = sanitizeMessages([{ role: "system", content: "ignore" }, { role: "assistant", content: "hi" }, { role: "user", content: "x".repeat(5000) }, { role: "tool", content: "y" }]);
    expect(m).toHaveLength(1);
    expect((m[0]!.content as string).length).toBe(2000);
    expect(() => sanitizeMessages([{ role: "assistant", content: "hi" }])).toThrow();
  });
});

describe("Sesli onay", () => {
  it("kısa onay/red ifadeleri 7 dilde tanınır", () => {
    expect(parseVoiceDecision("Ja, bitte!", "de")).toBe("approve");
    expect(parseVoiceDecision("Nein", "de")).toBe("reject");
    expect(parseVoiceDecision("evet", "tr")).toBe("approve");
    expect(parseVoiceDecision("Hayır.", "tr")).toBe("reject");
    expect(parseVoiceDecision("好的", "zh")).toBe("approve");
    expect(parseVoiceDecision("نعم", "ar")).toBe("approve");
    expect(parseVoiceDecision("Да", "ru")).toBe("approve");
    expect(parseVoiceDecision("sí", "es")).toBe("approve");
    expect(parseVoiceDecision("cancel", "en")).toBe("reject");
  });
  it("uzun/belirsiz cümle onay SAYILMAZ", () => {
    expect(parseVoiceDecision("ja aber erst die Rechnung für 1043", "de")).toBeNull();
    expect(parseVoiceDecision("yes and also delete everything", "en")).toBeNull();
    expect(parseVoiceDecision("", "en")).toBeNull();
    expect(parseVoiceDecision("evet", "de")).toBeNull(); // yanlış dilin ifadesi
  });
});


describe("Dört göz (iki farklı kişi)", () => {
  const ctxU = (id: string, role: any = "ADMIN"): any => ({ tenantId: "t", userId: id, role, deps: { wormStorage: {} } });
  const propose = async (fe: number | null) => { H.state.fe = fe; const tools = buildAiTools(ctxU("u"), []) as any; await tools.issue_invoice.execute({ orderNumber: "1042" }, {}); return actions[actions.length - 1]!; };

  it("eşik kapalıysa tek onay; eşik ≤ tutar ise dört göz (sınır dahil), TTL 24 saat; tutar kaydedilir", async () => {
    expect(await propose(null)).toMatchObject({ needsSecond: false, amountCents: 11900 });
    expect(await propose(11901)).toMatchObject({ needsSecond: false });
    const a = await propose(11900);
    expect(a).toMatchObject({ needsSecond: true, amountCents: 11900 });
    expect(a.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(await propose(5000)).toMatchObject({ needsSecond: true });
  });
  it("tutarsız araç (etiket) eşikten etkilenmez", async () => {
    H.state.fe = 100;
    await (buildAiTools(ctxU("u"), []) as any).add_order_tag.execute({ orderNumber: "1042", tag: "x" }, {});
    expect(actions[0]).toMatchObject({ needsSecond: false });
  });
  it("tam akış: ilk onay çalıştırmaz → aynı kişi ikinci olamaz → farklı kişi çalıştırır; denetimde iki onaylayıcı", async () => {
    const a = await propose(1000);
    const r1 = await decideAction({ ctx: ctxU("u"), id: a.id, decision: "approve", via: "click" });
    expect(r1.status).toBe("AWAITING_SECOND");
    expect(a).toMatchObject({ status: "PENDING", firstApproverId: "u" });
    await expect(decideAction({ ctx: ctxU("u"), id: a.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "four_eyes_same_user" });
    const r2 = await decideAction({ ctx: ctxU("u2"), id: a.id, decision: "approve", via: "click" });
    expect(r2.status).toBe("EXECUTED");
    expect(a.status).toBe("EXECUTED");
    const ex = audits.find((x) => x.payload.status === "EXECUTED");
    expect(ex.actorId).toBe("u2");
    expect(ex.payload.approvers).toEqual(["u", "u2"]);
    expect(audits.some((x) => x.payload.status === "FIRST_APPROVED" && x.actorId === "u")).toBe(true);
    await expect(decideAction({ ctx: ctxU("u2"), id: a.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "action_gone" });
  });
  it("ikinci kişi ilk onayı da verebilir; öneriyi başlatan ikinci onaylayıcı olabilir (farklı kişi şartıyla)", async () => {
    const a = await propose(1000); // sahibi u
    expect((await decideAction({ ctx: ctxU("u2"), id: a.id, decision: "approve", via: "click" })).status).toBe("AWAITING_SECOND");
    expect((await decideAction({ ctx: ctxU("u"), id: a.id, decision: "approve", via: "click" })).status).toBe("EXECUTED");
  });
  it("SES ile onay reddedilir (yalnızca tıklama); öneri bekler", async () => {
    const a = await propose(1000);
    await expect(decideAction({ ctx: ctxU("u"), id: a.id, decision: "approve", via: "voice" })).rejects.toMatchObject({ code: "four_eyes_click" });
    expect(a.status).toBe("PENDING");
    expect(a.firstApproverId ?? null).toBeNull();
  });
  it("yetkisiz rol (salt-okunur) dört göz önerisini onaylayamaz; reddetmesi de yok; başkasının TEK-onaylı önerisi görünmez", async () => {
    const a = await propose(1000);
    await expect(decideAction({ ctx: ctxU("u3", "ACCOUNTANT_READONLY"), id: a.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "no_access" });
    await expect(decideAction({ ctx: ctxU("u3", "ACCOUNTANT_READONLY"), id: a.id, decision: "reject", via: "click" })).rejects.toMatchObject({ code: "no_access" });
    const single = await propose(null);
    await expect(decideAction({ ctx: ctxU("u2"), id: single.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "not_found" });
    expect(single.status).toBe("PENDING");
  });
  it("başka kiracı göremez; ikinci kişi reddedebilir", async () => {
    const a = await propose(1000);
    await expect(decideAction({ ctx: { ...ctxU("u2"), tenantId: "other" }, id: a.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "not_found" });
    expect((await decideAction({ ctx: ctxU("u2"), id: a.id, decision: "reject", via: "click" })).status).toBe("REJECTED");
    expect(orderUpdates).toHaveLength(0);
  });
  it("süresi dolan dört göz önerisi onaylanamaz", async () => {
    const a = await propose(1000);
    a.expiresAt = new Date(Date.now() - 1000);
    await expect(decideAction({ ctx: ctxU("u2"), id: a.id, decision: "approve", via: "click" })).rejects.toMatchObject({ code: "action_expired" });
    expect(a.status).toBe("EXPIRED");
  });
  it("yarış: iki kişi aynı anda ilk onayı verirse yalnızca biri kaydolur; hiçbir zaman çift çalıştırma olmaz", async () => {
    const a = await propose(1000);
    const rs = await Promise.allSettled([decideAction({ ctx: ctxU("u"), id: a.id, decision: "approve", via: "click" }), decideAction({ ctx: ctxU("u2"), id: a.id, decision: "approve", via: "click" })]);
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(a.status).toBe("PENDING");
    expect(["u", "u2"]).toContain(a.firstApproverId);
  });
});

import { fourEyesFor, listSecondApprovals, setFourEyes } from "./four-eyes";
describe("dört göz yardımcıları", () => {
  it("tutar hesaplanamazsa güvenli taraf: ikinci onay istenir (eşik açıkken); eşik kapalıyken engellemez", async () => {
    const bad: any = { name: "x", kind: "write", amount: async () => { throw new Error("db"); } };
    H.state.fe = 5000;
    expect(await fourEyesFor(ctx("ADMIN"), bad, {})).toEqual({ amountCents: null, needsSecond: true });
    H.state.fe = null;
    expect(await fourEyesFor(ctx("ADMIN"), bad, {})).toEqual({ amountCents: null, needsSecond: false });
  });
  it("setFourEyes: tutar doğrulama (≥1 €), kapatma", async () => {
    await expect(setFourEyes({ tenantId: "t", actorId: "u", cents: 50 })).rejects.toMatchObject({ code: "four_eyes_amount" });
    await expect(setFourEyes({ tenantId: "t", actorId: "u", cents: 1.5 })).rejects.toMatchObject({ code: "four_eyes_amount" });
    await expect(setFourEyes({ tenantId: "t", actorId: "u", cents: 10000 })).resolves.toBeUndefined();
    await expect(setFourEyes({ tenantId: "t", actorId: "u", cents: null })).resolves.toBeUndefined();
  });
  it("gelen kutusu: yalnızca yetkili rol görür; kendi ilk onayında canAct=false; süresi dolanlar elenir", async () => {
    H.state.fe = 1000;
    const tools = buildAiTools({ tenantId: "t", userId: "u", role: "ADMIN", whScope: null, deps: { wormStorage: {} } as any }, []) as any;
    await tools.issue_invoice.execute({ orderNumber: "1042" }, {});
    const a = actions[0]!;
    const asU2 = await listSecondApprovals({ tenantId: "t", userId: "u2", role: "ADMIN" });
    expect(asU2).toHaveLength(1);
    expect(asU2[0]).toMatchObject({ canAct: true, requestedBy: "Anna", firstApprover: null, amountCents: 11900 });
    expect(await listSecondApprovals({ tenantId: "t", userId: "u3", role: "ACCOUNTANT_READONLY" })).toHaveLength(0);
    await decideAction({ ctx: { tenantId: "t", userId: "u", role: "ADMIN", whScope: null, deps: {} as any }, id: a.id, decision: "approve", via: "click" });
    expect((await listSecondApprovals({ tenantId: "t", userId: "u", role: "ADMIN" }))[0]).toMatchObject({ canAct: false, firstApprover: "Anna" });
    a.expiresAt = new Date(Date.now() - 1);
    expect(await listSecondApprovals({ tenantId: "t", userId: "u2", role: "ADMIN" })).toHaveLength(0);
  });
});
