"use client";
import { useActionState } from "react";
import { confirmMfaAction, type MfaConfirmState } from "@/app/auth-actions";

export function MfaSetup({ qrSvg, secret, labels }: { qrSvg: string; secret: string; labels: { scan: string; code: string; confirm: string; codes: string } }) {
  const [state, action, pending] = useActionState<MfaConfirmState, FormData>(confirmMfaAction, {});
  if (state.codes) {
    return (
      <div>
        <div className="notice">{labels.codes}</div>
        <div className="codes">{state.codes.map((c) => <div key={c}>{c}</div>)}</div>
        <a className="btn" href="/account" style={{ marginTop: 10 }}>OK</a>
      </div>
    );
  }
  return (
    <form action={action} style={{ display: "grid", gap: 10 }}>
      <div className="mute small">{labels.scan}</div>
      <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
      <code style={{ wordBreak: "break-all" }}>{secret}</code>
      {state.error && <div className="notice error">{state.error}</div>}
      <input name="code" inputMode="numeric" autoComplete="one-time-code" placeholder={labels.code} required maxLength={7} />
      <button disabled={pending}>{labels.confirm}</button>
    </form>
  );
}
