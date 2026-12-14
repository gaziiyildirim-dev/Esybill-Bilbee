"use client";
import { useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";

/** Kullanıcı adsız passkey girişi. Metinler sunucudan gelir (i18n). */
export function PasskeyLogin({ label, failed }: { label: string; failed: string }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(null); setBusy(true);
    try {
      const o = await (await fetch("/api/auth/passkey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "login-options" }) })).json();
      if (o.error) throw new Error(o.error);
      const response = await startAuthentication({ optionsJSON: o.options });
      const v = await (await fetch("/api/auth/passkey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "login-verify", ticket: o.ticket, response }) })).json();
      if (v.error) throw new Error(v.error);
      window.location.assign("/");
    } catch { setErr(failed); setBusy(false); }
  }
  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" className="sec" onClick={go} disabled={busy}>{label}</button>
      {err && <div className="small" role="alert" style={{ color: "var(--err, #b00020)" }}>{err}</div>}
    </div>
  );
}
