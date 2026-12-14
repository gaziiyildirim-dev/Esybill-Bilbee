"use client";
import { useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";

export function PasskeyAdd({ label, namePlaceholder, failed }: { label: string; namePlaceholder: string; failed: string }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function add(fd: FormData) {
    setErr(null); setBusy(true);
    try {
      const post = async (b: unknown) => (await fetch("/api/auth/passkey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
      const o = await post({ op: "register-options" });
      if (o.error) throw new Error(o.error);
      const response = await startRegistration({ optionsJSON: o.options });
      const v = await post({ op: "register-verify", ticket: o.ticket, response, name: String(fd.get("name") ?? "") });
      if (v.error) throw new Error(v.error);
      window.location.assign("/account");
    } catch { setErr(failed); setBusy(false); }
  }
  return (
    <form action={add} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      <input name="name" placeholder={namePlaceholder} maxLength={60} aria-label={namePlaceholder} />
      <button disabled={busy}>{label}</button>
      {err && <div className="small" role="alert" style={{ color: "var(--err, #b00020)", flexBasis: "100%" }}>{err}</div>}
    </form>
  );
}
