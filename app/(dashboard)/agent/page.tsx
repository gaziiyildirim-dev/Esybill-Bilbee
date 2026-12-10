import { getContext } from "@/lib/auth";
import { getT } from "@/i18n/server";
import { pendingActions } from "@/modules/agent/agent";
import { TOOLS } from "@/modules/agent/tools";
import { can } from "@/modules/core/rbac";
import { SPEECH_LANG } from "@/modules/agent/voice";
import { AgentChat } from "./AgentChat";
import { BriefingSpeak } from "./BriefingSpeak";
import { buildBriefing } from "@/modules/agent/briefing";
import { proposeFromBriefingAction } from "@/app/actions";
import { Notice } from "@/lib/ui";
import { emailSender, wormStorage } from "@/lib/deps";
import Link from "next/link";
import type { Key } from "@/i18n/dict/de";

export default async function AgentPage({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t, lang } = await getT();
  const ctx = await getContext();
  const pending = await pendingActions(ctx);
  const brief = await buildBriefing({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, ctx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, perms: ctx.perms, whScope: ctx.whScope, deps: { wormStorage, emailSender } } });
  const briefText = brief.map((b) => t(b.key, b.params)).join(" ");
  const labelKeys: Key[] = ["agent.needsSecond", "agent.f.order", "agent.f.tag", "agent.f.doc", "agent.f.customer", "agent.f.amount", "agent.f.invoice", "agent.f.email", "agent.f.sku", "agent.f.qty", "agent.f.from", "agent.f.to", "agent.f.count", "agent.f.noEmail"];
  const dict: Record<string, string> = {};
  for (const k of labelKeys) dict[k] = t(k);
  for (const tool of TOOLS) if (tool.kind === "write" && can(ctx, tool.perm)) dict[`agent.tool.${tool.name}`] = t(`agent.tool.${tool.name}` as Key);
  const L = (k: Key) => t(k);
  return (
    <>
      <h1>{t("agent.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <div className="card">
        <b>{t("brief.title")}</b>
        <ul>{brief.map((b, i) => (
          <li key={i}>{t(b.key, b.params)}{b.propose && (
            <form action={proposeFromBriefingAction} style={{ display: "inline", marginLeft: 8 }}><input type="hidden" name="tool" value={b.propose.tool} /><button className="sec">{t("brief.propose")}</button></form>
          )}</li>
        ))}</ul>
        <BriefingSpeak text={briefText} lang={SPEECH_LANG[lang]} label={t("brief.read")} /> <Link href="/agent/autopilot">{t("ap.title")} →</Link>
      </div>
      <div className="mute small">{t("agent.hint")}</div>
      <div className="mute small" style={{ marginBottom: 12 }}>{t("agent.examples")}</div>
      <AgentChat
        lang={lang} speechLang={SPEECH_LANG[lang]} initialPending={pending} dict={dict}
        ui={{ placeholder: L("agent.placeholder"), send: L("agent.send"), mic: L("agent.mic"), micStop: L("agent.micStop"), listening: L("agent.listening"), speak: L("agent.speak"), thinking: L("agent.thinking"), approve: L("agent.approve"), reject: L("agent.reject"), pending: L("agent.pending"), high: L("agent.high"), voiceHigh: L("agent.voiceHigh"), sayYes: L("agent.sayYes"), noVoice: L("agent.noVoice"), approveAll: L("agent.approveAll") }}
      />
    </>
  );
}
