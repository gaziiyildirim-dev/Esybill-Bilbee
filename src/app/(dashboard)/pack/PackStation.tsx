"use client";
import { useRef, useState } from "react";
import { applyScan, isComplete, type PackItem } from "@/modules/orders/pack";

interface Labels { scan: string; unknown: string; extra: string; done: string; confirm: string; qty: string }
export function PackStation({ orderId, items, labels, action }: { orderId: string; items: PackItem[]; labels: Labels; action: (fd: FormData) => Promise<void> }) {
  const [packed, setPacked] = useState<number[]>(() => items.map(() => 0));
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const complete = isComplete(items, packed);

  function scan(code: string) {
    const r = applyScan(items, packed, code);
    if (r.kind === "ok") { setPacked((p) => p.map((n, i) => (i === r.index ? n + 1 : n))); setMsg(null); }
    else setMsg({ text: r.kind === "unknown" ? `${labels.unknown}: ${code}` : labels.extra, bad: true });
    if (input.current) { input.current.value = ""; input.current.focus(); }
  }
  return (
    <div>
      <input ref={input} autoFocus placeholder={labels.scan} style={{ fontSize: 20, width: 360 }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); scan((e.target as HTMLInputElement).value); } }} />
      {msg && <div className={`notice ${msg.bad ? "error" : "info"}`}>{msg.text}</div>}
      <table>
        <tbody>
          {items.map((it, i) => (
            <tr key={i} style={{ background: (packed[i] ?? 0) >= it.quantity ? "#ecfdf3" : undefined }}>
              <td>{it.sku}</td><td>{it.name}</td><td className="r"><b>{packed[i] ?? 0}</b> / {it.quantity}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {complete && (
        <form action={action}>
          <input type="hidden" name="orderId" value={orderId} />
          <div className="notice info">{labels.done}</div>
          <button type="submit">{labels.confirm}</button>
        </form>
      )}
    </div>
  );
}
