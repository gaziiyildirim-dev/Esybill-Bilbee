import { getContext } from "@/lib/auth";
import { prismaBase, tenantDb } from "@/modules/core/tenant-db";
import { getSeries, SERIES_KEYS } from "@/modules/core/numbering";
import { formatNumber } from "@/modules/invoicing/format";
import { ssoRedirectUri } from "@/lib/origin";
import { invite, saveLayoutAction, saveSeriesAction, saveDhl, saveGls, saveDpd, saveSettings, saveShopify, saveWoo, saveEbay, saveAmazon, saveShopware, saveKaufland, saveSsoAction, saveOtto, saveEtsy, saveRoleAction, deleteRoleAction, setMemberRoleAction, setMemberWarehousesAction, revokeApiKeyAction, deleteWebhookAction, toggleWebhookAction, testWebhookAction, saveCustomStatusAction, deleteCustomStatusAction } from "@/app/actions";
import { Notice, getFmt } from "@/lib/ui";
import type { Key } from "@/i18n/dict/de";
import { ApiKeyForm } from "./ApiKeyForm";
import { WebhookForm } from "./WebhookForm";
import { COLORS as CS_COLORS } from "@/modules/orders/custom-status";
import { EVENTS as WH_EVENTS } from "@/modules/webhooks/service";
import { MCP_SCOPES } from "@/modules/api/api-keys";
import { DELEGABLE } from "@/modules/core/rbac";
import { LANGS, LANG_NAMES } from "@/i18n/config";

export default async function Settings({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const { t: tr } = await getFmt();
  const ctx = await getContext();
  const t = await prismaBase.tenant.findFirstOrThrow({ where: { id: ctx.tenantId } });
  const db = tenantDb(ctx.tenantId);
  const [members, channels, carriers, croles, whList, apiKeys, webhooks, customStatuses] = await Promise.all([
    prismaBase.membership.findMany({ where: { tenantId: ctx.tenantId }, include: { user: { select: { email: true } }, customRole: { select: { name: true } } } }),
    db.channel.findMany(),
    db.carrierAccount.findMany({ select: { id: true, carrier: true, active: true } }),
    prismaBase.customRole.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: "asc" }, take: 100 }),
    prismaBase.warehouse.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: "asc" }, select: { id: true, name: true }, take: 100 }),
    prismaBase.apiKey.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prismaBase.webhookEndpoint.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: "desc" }, take: 20 }),
    prismaBase.customStatus.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: "asc" }, take: 20 }),
  ]);
  const sso = await prismaBase.ssoConfig.findFirst({ where: { tenantId: ctx.tenantId } });
  const ssoUri = await ssoRedirectUri();
  const year = new Date().getUTCFullYear();
  const series = await getSeries(ctx.tenantId, year);
  const a = (t.address ?? {}) as { line1?: string; postalCode?: string; city?: string };
  const incomplete = !t.vatId && !t.taxNumber ? tr("se.warnTax") : !a.line1 ? tr("se.warnAddr") : null;

  return (
    <>
      <h1>{tr("se.title")}</h1>
      <Notice msg={sp.msg} />
      <Notice msg={sp.err} kind="error" />
      <Notice msg={incomplete ?? undefined} kind="error" />

      <h2>{tr("se.numbering")}</h2>
      <form action={saveSeriesAction} className="card">
        <div className="mute small">{tr("se.numberingHint")}</div>
        <table>
          <thead><tr><th></th><th>{tr("se.prefix")}</th><th>{tr("se.nextNo")}</th><th>{tr("se.preview")}</th></tr></thead>
          <tbody>
            {SERIES_KEYS.map((k) => (
              <tr key={k}>
                <td>{tr(`se.series.${k}` as Key)}</td>
                <td><input name={`prefix_${k}`} defaultValue={series[k].prefix} maxLength={12} style={{ width: 90 }} /></td>
                <td><input name={`next_${k}`} type="number" min={series[k].nextNumber} defaultValue={series[k].nextNumber} style={{ width: 110 }} /></td>
                <td className="mute">{formatNumber(series[k].prefix, year, series[k].nextNumber)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="submit">{tr("c.save")}</button>
      </form>

      <h2>{tr("se.layout")}</h2>
      <form action={saveLayoutAction} className="card">
        <div className="row">
          <div><label>{tr("se.logo")}</label><input type="file" name="logo" accept="image/png,image/jpeg" /></div>
          {t.pdfLogo && <label><input type="checkbox" name="removeLogo" /> {tr("se.logoRemove")}</label>}
          <div><label>{tr("se.accent")}</label><input type="color" name="pdfAccent" defaultValue={t.pdfAccent ?? "#000000"} /></div>
        </div>
        <label>{tr("se.footer")}</label>
        <textarea name="pdfFooter" maxLength={300} rows={3} defaultValue={t.pdfFooter ?? ""} style={{ width: "100%" }} />
        <div className="mute small">{tr("se.layoutHint")}</div>
        <button type="submit">{tr("c.save")}</button>
      </form>

      <h2>{tr("se.company")}</h2>
      <form action={saveSettings} className="card">
        <div className="grid2">
          <div><label>{tr("se.legalName")}</label><input name="legalName" defaultValue={t.legalName ?? t.name} /></div>
          <div><label>{tr("se.vatId")}</label><input name="vatId" defaultValue={t.vatId ?? ""} placeholder="DE123456789" /></div>
          <div><label>{tr("se.taxNo")}</label><input name="taxNumber" defaultValue={t.taxNumber ?? ""} /></div>
          <div><label>{tr("se.terms")}</label><input name="paymentTermsDays" type="number" defaultValue={t.paymentTermsDays} /></div>
          <div><label>{tr("se.street")}</label><input name="line1" defaultValue={a.line1 ?? ""} /></div>
          <div><label>{tr("se.zip")}</label><input name="postalCode" defaultValue={a.postalCode ?? ""} /></div>
          <div><label>{tr("se.city")}</label><input name="city" defaultValue={a.city ?? ""} /></div>
          <div><label>{tr("se.iban")}</label><input name="iban" defaultValue={t.iban ?? ""} /></div>
          <div><label>{tr("se.bic")}</label><input name="bic" defaultValue={t.bic ?? ""} /></div>
          <div><label>{tr("se.contact")}</label><input name="contactName" defaultValue={t.contactName ?? ""} /></div>
          <div><label>{tr("se.phone")}</label><input name="contactPhone" defaultValue={t.contactPhone ?? ""} /></div>
          <div><label>{tr("se.email")}</label><input name="contactEmail" type="email" defaultValue={t.contactEmail ?? ""} /></div>
          <div><label>{tr("se.datevConsultant")}</label><input name="datevConsultantNo" type="number" defaultValue={t.datevConsultantNo ?? ""} /></div>
          <div><label>{tr("se.datevClient")}</label><input name="datevClientNo" type="number" defaultValue={t.datevClientNo ?? ""} /></div>
        </div>
        <label><input type="checkbox" name="smallBusiness" defaultChecked={t.smallBusiness} /> {tr("se.small")}</label>
        <label>{tr("se.language")}</label>
        <select name="language" defaultValue={t.language}>{LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}</select>
        <h3>{tr("se.dunning")}</h3>
        <label><input type="checkbox" name="dunningAuto" defaultChecked={t.dunningAuto} /> {tr("se.dunningAuto")}</label>
        <div className="row">
          <div><label>{tr("se.dunningFirst")}</label><input name="dunningFirstAfterDays" type="number" min={0} defaultValue={t.dunningFirstAfterDays} /></div>
          <div><label>{tr("se.dunningStep")}</label><input name="dunningStepDays" type="number" min={0} defaultValue={t.dunningStepDays} /></div>
        </div>
        <div className="row">
          {[1, 2, 3].map((n) => <div key={n}><label>{tr("se.fee", { n })}</label><input name={`fee${n}`} defaultValue={((t.dunningFeesCents[n - 1] ?? 0) / 100).toFixed(2)} /></div>)}
        </div>
        <label>{tr("se.baseRate")}</label><input name="baseRate" defaultValue={t.baseRateBp != null ? (t.baseRateBp / 100).toFixed(2) : ""} />
        <div className="mute small">{tr("se.baseRateHint")}</div>
        <label><input type="checkbox" name="ossEnabled" defaultChecked={t.ossEnabled} /> {tr("se.oss")}</label>
        <p><button type="submit">{tr("c.save")}</button></p>
      </form>

      <h2>{tr("se.channels")}</h2>
      <div className="grid2">
        <form action={saveShopify} className="card">
          <b>Shopify</b>
          <label>{tr("se.shopDomain")}</label><input name="shop" placeholder="mein-shop.myshopify.com" />
          <label>{tr("se.accessToken")}</label><input name="accessToken" type="password" autoComplete="off" />
          <label>{tr("se.locationId")}</label><input name="locationId" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.connected", { v: channels.map((c) => c.name).join(", ") || "–" })}</div>
        </form>
        <form action={saveWoo} className="card">
          <b>{tr("se.woo")}</b>
          <label>{tr("se.shopDomain")}</label><input name="shop" placeholder="shop.example.com" />
          <label>{tr("se.wooSecret")}</label><input name="secret" type="password" autoComplete="off" />
          <label>{tr("se.consumerKey")}</label><input name="consumerKey" type="password" autoComplete="off" />
          <label>{tr("se.consumerSecret")}</label><input name="consumerSecret" type="password" autoComplete="off" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.wooHint")} {tr("se.wbHint")}</div>
        </form>
        <form action={saveKaufland} className="card">
          <b>Kaufland</b>
          <label>{tr("se.kfClient")}</label><input name="clientKey" autoComplete="off" />
          <label>{tr("se.kfSecret")}</label><input name="secretKey" type="password" autoComplete="off" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.mpUnverified")}</div>
        </form>
        <form action={saveOtto} className="card">
          <b>OTTO Market</b>
          <label>{tr("se.ottoUser")}</label><input name="username" autoComplete="off" />
          <label>{tr("se.gkpPass")}</label><input name="password" type="password" autoComplete="new-password" />
          <label><input type="checkbox" name="sandbox" /> {tr("se.sandbox")}</label>
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.mpUnverified")}</div>
        </form>
        <form action={saveEtsy} className="card">
          <b>Etsy</b>
          <label>{tr("se.etsyKey")}</label><input name="apiKey" autoComplete="off" />
          <label>{tr("se.etsyRefresh")}</label><input name="refreshToken" type="password" autoComplete="off" />
          <label>{tr("se.etsyShop")}</label><input name="shopId" inputMode="numeric" />
          <label>{tr("se.etsyTax")}</label><select name="defaultTaxBp" defaultValue="1900"><option value="1900">19 %</option><option value="700">7 %</option><option value="0">0 %</option></select>
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.etsyHint")} {tr("se.mpUnverified")}</div>
        </form>
        <form action={saveShopware} className="card">
          <b>{tr("se.shopware")}</b>
          <label>{tr("se.shopUrl")}</label><input name="baseUrl" placeholder="https://shop.example.com" autoComplete="off" />
          <label>{tr("se.clientId")}</label><input name="clientId" autoComplete="off" />
          <label>{tr("se.clientSecret")}</label><input name="clientSecret" type="password" autoComplete="off" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.pollHint")}</div>
        </form>
        <form action={saveEbay} className="card">
          <b>{tr("se.ebay")}</b>
          <label>{tr("se.clientId")}</label><input name="clientId" autoComplete="off" />
          <label>{tr("se.clientSecret")}</label><input name="clientSecret" type="password" autoComplete="off" />
          <label>{tr("se.refreshToken")}</label><input name="refreshToken" type="password" autoComplete="off" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.pollHint")}</div>
        </form>
        <form action={saveAmazon} className="card">
          <b>{tr("se.amazon")}</b>
          <label>{tr("se.clientId")}</label><input name="clientId" autoComplete="off" />
          <label>{tr("se.clientSecret")}</label><input name="clientSecret" type="password" autoComplete="off" />
          <label>{tr("se.refreshToken")}</label><input name="refreshToken" type="password" autoComplete="off" />
          <label>{tr("se.marketplaces")}</label><input name="marketplaces" defaultValue="A1PA6795UKMFR9" />
          <p><button type="submit">{tr("c.connect")}</button></p>
          <div className="mute small">{tr("se.pollHint")}</div>
        </form>
        <form action={saveDhl} className="card">
          <b>{tr("se.dhl")}</b> <span className="mute small">({carriers.some((c) => c.carrier === "DHL" && c.active) ? tr("se.dhlOk") : tr("se.dhlNo")})</span>
          <div className="grid2">
            <div><label>{tr("se.gkpUser")}</label><input name="username" autoComplete="off" /></div>
            <div><label>{tr("se.gkpPass")}</label><input name="password" type="password" autoComplete="new-password" /></div>
            <div><label>{tr("se.apiKey")}</label><input name="apiKey" autoComplete="off" /></div>
            <div><label>{tr("se.billing")}</label><input name="billingNumber" /></div>
          </div>
          <label><input type="checkbox" name="sandbox" /> {tr("se.sandbox")}</label>
          <p><button type="submit">{tr("c.save")}</button></p>
        </form>
        <form action={saveGls} className="card">
          <b>GLS</b> <span className="mute small">({carriers.some((c) => c.carrier === "GLS" && c.active) ? tr("se.dhlOk") : tr("se.dhlNo")})</span>
          <div className="grid2">
            <div><label>{tr("se.glsUser")}</label><input name="username" autoComplete="off" /></div>
            <div><label>{tr("se.gkpPass")}</label><input name="password" type="password" autoComplete="new-password" /></div>
            <div><label>{tr("se.glsEndpoint")}</label><input name="endpoint" placeholder="https://….gls-group.eu/backend" /></div>
            <div><label>{tr("se.glsContact")}</label><input name="contactId" /></div>
          </div>
          <p><button type="submit">{tr("c.save")}</button></p>
          <div className="mute small">{tr("se.carrierUnverified")}</div>
        </form>
        <form action={saveDpd} className="card">
          <b>DPD</b> <span className="mute small">({carriers.some((c) => c.carrier === "DPD" && c.active) ? tr("se.dhlOk") : tr("se.dhlNo")})</span>
          <div className="grid2">
            <div><label>{tr("se.dpdId")}</label><input name="delisId" autoComplete="off" /></div>
            <div><label>{tr("se.gkpPass")}</label><input name="password" type="password" autoComplete="new-password" /></div>
            <div><label>{tr("se.dpdDepot")}</label><input name="depot" placeholder="0176" /></div>
          </div>
          <label><input type="checkbox" name="sandbox" /> {tr("se.sandbox")}</label>
          <p><button type="submit">{tr("c.save")}</button></p>
          <div className="mute small">{tr("se.carrierUnverified")}</div>
        </form>
      </div>

      <h2>{tr("se.sso")}</h2>
      <form action={saveSsoAction} className="card" style={{ marginBottom: 14 }}>
        <div className="small mute">{tr("se.ssoHint", { uri: ssoUri })}</div>
        <div className="grid2">
          <div><label>{tr("se.ssoIssuer")}</label><input name="issuer" defaultValue={sso?.issuer ?? ""} placeholder="https://login.example.com" /></div>
          <div><label>{tr("se.ssoClient")}</label><input name="clientId" defaultValue={sso?.clientId ?? ""} autoComplete="off" /></div>
          <div><label>{tr("se.ssoSecret")}</label><input name="clientSecret" type="password" autoComplete="off" placeholder={sso ? "••••••••" : ""} /></div>
          <div><label>{tr("se.ssoDomains")}</label><input name="domains" defaultValue={sso?.domains.join(", ") ?? ""} placeholder="example.com" /></div>
        </div>
        <label><input type="checkbox" name="enabled" defaultChecked={sso?.enabled ?? true} /> {tr("se.ssoEnabled")}</label>
        <label><input type="checkbox" name="jit" defaultChecked={sso?.jit ?? false} /> {tr("se.ssoJit")}</label>
        <p><button type="submit">{tr("c.save")}</button></p>
        <div className="mute small">{tr("se.ssoWarn")}</div>
      </form>

      <h2>{tr("se.team")}</h2>
      <table>
        <tbody>{members.map((m) => (
          <tr key={m.id}>
            <td>{m.user.email}</td>
            <td>{m.role === "CUSTOM" ? m.customRole?.name ?? tr("role.CUSTOM") : tr(`role.${m.role}` as Key)}</td>
            <td>
              {m.role !== "OWNER" && m.userId !== ctx.userId && (
                <form action={setMemberRoleAction} style={{ display: "flex", gap: 6 }}>
                  <input type="hidden" name="userId" value={m.userId} />
                  <select name="role" defaultValue={m.customRoleId ? `custom:${m.customRoleId}` : m.role} aria-label={tr("se.memberRole")}>
                    <option value="MEMBER">{tr("role.MEMBER")}</option><option value="ADMIN">{tr("role.ADMIN")}</option><option value="ACCOUNTANT_READONLY">{tr("se.roleAcc")}</option>
                    {croles.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}
                  </select>
                  <button className="sec">{tr("se.memberRole")}</button>
                </form>
              )}
              {m.role !== "OWNER" && whList.length > 1 && (
                <details>
                  <summary className="small">{tr("se.whScope")}: {m.warehouseIds.length ? m.warehouseIds.map((id) => whList.find((w) => w.id === id)?.name ?? "?").join(", ") : tr("se.whScopeAll")}</summary>
                  <form action={setMemberWarehousesAction}>
                    <input type="hidden" name="userId" value={m.userId} />
                    {whList.map((w) => <label key={w.id} className="small"><input type="checkbox" name="wh" value={w.id} defaultChecked={m.warehouseIds.includes(w.id)} /> {w.name}</label>)}
                    <div className="mute small">{tr("se.whScopeHint")}</div>
                    <button className="sec">{tr("c.save")}</button>
                  </form>
                </details>
              )}
            </td>
          </tr>
        ))}</tbody>
      </table>

      <h2>{tr("se.apiKeys")}</h2>
      <div className="mute small">{tr("se.apiHint")}</div>
      <ApiKeyForm scopes={MCP_SCOPES.map((p) => ({ value: p, label: tr(`perm.${p}` as Key) }))} labels={{ name: tr("se.roleName"), create: tr("se.keyCreate"), shown: tr("se.keyShown"), expires: tr("se.keyExpires"), mcp: tr("se.keyMcp") }} />
      {apiKeys.length > 0 && (
        <div className="card" style={{ overflowX: "auto" }}>
          <table><tbody>
            {apiKeys.map((k) => (
              <tr key={k.id}>
                <td>{k.name} <code className="small">{k.prefix}…</code>{k.mcp && <> <b className="small">{tr("se.keyMcpBadge")}</b></>}{k.revokedAt && <> <b className="warn">{tr("se.keyRevoked")}</b></>}</td>
                <td className="small">{k.scopes.map((s) => tr(`perm.${s}` as Key)).join(", ")}</td>
                <td className="small">{tr("se.keyLastUsed")}: {k.lastUsedAt ? k.lastUsedAt.toISOString().slice(0, 10) : tr("se.keyNever")}</td>
                <td>{!k.revokedAt && <form action={revokeApiKeyAction}><input type="hidden" name="id" value={k.id} /><button className="sec">{tr("se.keyRevoke")}</button></form>}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}

      <h2>{tr("se.statuses")}</h2>
      <div className="mute small">{tr("se.statusHint")}</div>
      <form action={saveCustomStatusAction} className="card row">
        <div><label>{tr("se.statusName")}</label><input name="name" required minLength={2} maxLength={40} /></div>
        <div><label>{tr("se.statusColor")}</label><select name="color">{CS_COLORS.map((c) => <option key={c} value={c}>{tr(`col.${c}` as Key)}</option>)}</select></div>
        <button>{tr("se.statusAdd")}</button>
      </form>
      {customStatuses.length > 0 && (
        <div className="card"><table><tbody>
          {customStatuses.map((c) => (
            <tr key={c.id}><td><span className={`badge ${c.color}`}>{c.name}</span></td><td><form action={deleteCustomStatusAction}><input type="hidden" name="id" value={c.id} /><button className="sec">{tr("pg.delete")}</button></form></td></tr>
          ))}
        </tbody></table></div>
      )}

      <h2>{tr("se.webhooks")}</h2>
      <div className="mute small">{tr("se.whHint")}</div>
      <WebhookForm events={WH_EVENTS.map((e) => ({ value: e, label: tr(`se.whEvent.${e}` as Key) }))} labels={{ url: tr("se.whUrl"), create: tr("se.whCreate"), shown: tr("se.whSecretShown") }} />
      {webhooks.length > 0 && (
        <div className="card" style={{ overflowX: "auto" }}>
          <table><tbody>
            {webhooks.map((w) => (
              <tr key={w.id}>
                <td className="small" style={{ wordBreak: "break-all" }}>{w.url}{!w.active && <> <b className="warn">{tr("se.whOff")}</b></>}</td>
                <td className="small">{w.events.map((e) => tr(`se.whEvent.${e}` as Key)).join(", ")}{w.failures > 0 && <><br />{tr("se.whFailures", { n: w.failures })}</>}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <form action={testWebhookAction} style={{ display: "inline" }}><input type="hidden" name="id" value={w.id} /><button className="sec">{tr("se.whTest")}</button></form>{" "}
                  <form action={toggleWebhookAction} style={{ display: "inline" }}><input type="hidden" name="id" value={w.id} /><input type="hidden" name="active" value={w.active ? "0" : "1"} /><button className="sec">{w.active ? tr("se.whDisable") : tr("se.whEnable")}</button></form>{" "}
                  <form action={deleteWebhookAction} style={{ display: "inline" }}><input type="hidden" name="id" value={w.id} /><button className="sec">{tr("se.whDelete")}</button></form>
                </td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}

      <h2>{tr("se.roles")}</h2>
      <div className="mute small">{tr("se.rolesHint")}</div>
      {[...croles, null].map((r) => (
        <form key={r?.id ?? "new"} action={saveRoleAction} className="card">
          {r && <input type="hidden" name="id" value={r.id} />}
          <label>{tr("se.roleName")}</label>
          <input name="name" defaultValue={r?.name ?? ""} required minLength={2} maxLength={40} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(230px,1fr))", gap: 4, margin: "8px 0" }}>
            {DELEGABLE.map((p) => <label key={p} className="small"><input type="checkbox" name="perm" value={p} defaultChecked={r?.permissions.includes(p)} /> {tr(`perm.${p}` as Key)}</label>)}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button>{tr("se.roleSave")}</button>
            {r && <button className="sec" formAction={deleteRoleAction}>{tr("se.roleDelete")}</button>}
          </div>
        </form>
      ))}
      <form action={invite} className="card row" style={{ marginTop: 12 }}>
        <div><label>{tr("se.inviteEmail")}</label><input name="email" type="email" required /></div>
        <div><label>{tr("se.inviteRole")}</label>
          <select name="role" defaultValue="MEMBER">
            <option value="MEMBER">{tr("role.MEMBER")}</option><option value="ADMIN">{tr("role.ADMIN")}</option>
            <option value="ACCOUNTANT_READONLY">{tr("se.roleAcc")}</option>
          </select>
        </div>
        <button type="submit">{tr("se.invite")}</button>
      </form>
    </>
  );
}
