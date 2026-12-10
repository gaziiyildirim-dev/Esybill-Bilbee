"use client";
import { useActionState } from "react";
import { createWebhookAction, type WebhookState } from "@/app/actions";

export function WebhookForm({ events, labels }: { events: { value: string; label: string }[]; labels: { url: string; create: string; shown: string } }) {
  const [state, action, pending] = useActionState<WebhookState, FormData>(createWebhookAction, {});
  return (
    <form action={action} className="card">
      {state.secret && <div className="notice"><div>{labels.shown}</div><code style={{ wordBreak: "break-all", userSelect: "all" }}>{state.secret}</code></div>}
      {state.error && <div className="notice error">{state.error}</div>}
      <label>{labels.url}</label>
      <input name="url" type="url" required maxLength={500} placeholder="https://hook.eu1.make.com/…" />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(220px,1fr))", gap: 4, margin: "8px 0" }}>
        {events.map((e) => <label key={e.value} className="small"><input type="checkbox" name="event" value={e.value} defaultChecked /> {e.label}</label>)}
      </div>
      <div style={{ marginTop: 8 }}><button disabled={pending}>{labels.create}</button></div>
    </form>
  );
}
