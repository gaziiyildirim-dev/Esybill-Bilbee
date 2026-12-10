"use client";
import { useActionState } from "react";
import { createApiKeyAction, type ApiKeyState } from "@/app/actions";

export function ApiKeyForm({ scopes, labels }: { scopes: { value: string; label: string }[]; labels: { name: string; create: string; shown: string; expires: string; mcp: string } }) {
  const [state, action, pending] = useActionState<ApiKeyState, FormData>(createApiKeyAction, {});
  return (
    <form action={action} className="card">
      {state.key && <div className="notice"><div>{labels.shown}</div><code style={{ wordBreak: "break-all", userSelect: "all" }}>{state.key}</code></div>}
      {state.error && <div className="notice error">{state.error}</div>}
      <label>{labels.name}</label>
      <input name="name" required minLength={2} maxLength={60} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(220px,1fr))", gap: 4, margin: "8px 0" }}>
        {scopes.map((s) => <label key={s.value} className="small"><input type="checkbox" name="scope" value={s.value} /> {s.label}</label>)}
      </div>
      <label className="small"><input type="checkbox" name="mcp" /> {labels.mcp}</label>
      <label>{labels.expires}</label>
      <input type="date" name="expires" />
      <div style={{ marginTop: 8 }}><button disabled={pending}>{labels.create}</button></div>
    </form>
  );
}
