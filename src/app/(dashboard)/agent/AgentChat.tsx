"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { parseVoiceDecision } from "@/modules/agent/voice";
import type { Lang } from "@/i18n/config";

interface Line { label: string; value: string }
interface Action { id: string; tool: string; risk: "normal" | "high"; preview: Line[]; expiresAt: string; needsSecond?: boolean }
interface Msg { role: "user" | "assistant"; content: string; error?: boolean }
interface UI { placeholder: string; send: string; mic: string; micStop: string; listening: string; speak: string; thinking: string; approve: string; reject: string; pending: string; high: string; voiceHigh: string; sayYes: string; noVoice: string; approveAll: string }

// Web Speech API (Chrome/Edge/Safari); tipler lib.dom'da yok
type Rec = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };
const getRec = (): (new () => Rec) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* yok say */ } },
};

export function AgentChat({ lang, speechLang, initialPending, dict, ui }: { lang: Lang; speechLang: string; initialPending: Action[]; dict: Record<string, string>; ui: UI }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [pending, setPending] = useState<Action[]>(initialPending);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakOn, setSpeakOn] = useState(false);
  const [voiceHigh, setVoiceHigh] = useState(false);
  const [voiceOk, setVoiceOk] = useState(true);
  const rec = useRef<Rec | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(pending); pendingRef.current = pending;
  const voiceHighRef = useRef(voiceHigh); voiceHighRef.current = voiceHigh;
  const msgsRef = useRef(msgs); msgsRef.current = msgs;
  const busyRef = useRef(busy); busyRef.current = busy;

  useEffect(() => { setSpeakOn(store.get("agent.speak") === "1"); setVoiceHigh(store.get("agent.voiceHigh") === "1"); setVoiceOk(!!getRec()); }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, pending]);

  const say = useCallback((s: string) => {
    if (store.get("agent.speak") !== "1" || !("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(s); u.lang = speechLang; window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
  }, [speechLang]);

  const decide = useCallback(async (a: Action, decision: "approve" | "reject", via: "click" | "voice") => {
    setPending((p) => p.filter((x) => x.id !== a.id));
    try {
      const r = await fetch("/api/agent/decide", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: a.id, decision, via }) });
      const j = (await r.json()) as { text?: string; error?: string };
      const content = j.text ?? j.error ?? "?";
      setMsgs((m) => [...m, { role: "assistant", content, error: !r.ok }]);
      say(content);
    } catch { setMsgs((m) => [...m, { role: "assistant", content: "Network error", error: true }]); }
  }, [say]);

  const send = useCallback(async (raw: string) => {
    const content = raw.trim();
    if (!content || busyRef.current) return;
    const next: Msg[] = [...msgsRef.current, { role: "user", content }];
    setMsgs(next); setText(""); setBusy(true);
    try {
      const r = await fetch("/api/agent/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: next.filter((m) => !m.error).map(({ role, content: c }) => ({ role, content: c })) }) });
      const j = (await r.json()) as { reply?: string; actions?: Action[]; error?: string };
      if (!r.ok) setMsgs((m) => [...m, { role: "assistant", content: j.error ?? "?", error: true }]);
      else {
        const reply = j.reply || "…";
        setMsgs((m) => [...m, { role: "assistant", content: reply }]);
        if (j.actions?.length) setPending((p) => [...p, ...j.actions!]);
        say(reply);
      }
    } catch { setMsgs((m) => [...m, { role: "assistant", content: "Network error", error: true }]); }
    finally { setBusy(false); }
  }, [say]);

  /** Mikrofon: tek söz → (bekleyen tek öneri varsa) onay/red; yoksa komut olarak gönder. */
  function toggleMic() {
    if (listening) { rec.current?.stop(); return; }
    const R = getRec(); if (!R) return;
    const r = new R(); r.lang = speechLang; r.interimResults = false; r.continuous = false;
    r.onresult = (e) => {
      const said = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim();
      const p = pendingRef.current;
      const d = p.length ? parseVoiceDecision(said, lang) : null;
      if (d && p.length === 1) {
        const a = p[0]!;
        if (a.needsSecond && d === "approve") { setMsgs((m) => [...m, { role: "assistant", content: `${dict["agent.needsSecond"] ?? ""}: ${ui.approve} ↓`, error: true }]); return; }
        if (a.risk === "high" && d === "approve" && !voiceHighRef.current) { setMsgs((m) => [...m, { role: "assistant", content: `${ui.high}: ${ui.approve} ↓`, error: true }]); return; }
        void decide(a, d, "voice");
      } else if (d && p.length > 1) { setMsgs((m) => [...m, { role: "assistant", content: ui.pending + " ↓", error: true }]); }
      else void send(said);
    };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    rec.current = r; setListening(true); r.start();
  }

  const title = (a: Action) => dict[`agent.tool.${a.tool}`] ?? a.tool;
  const bubble = (m: Msg): React.CSSProperties => ({ alignSelf: m.role === "user" ? "flex-end" : "flex-start", background: m.error ? "#fef3f2" : m.role === "user" ? "#eef4ff" : "#f4f4f5", padding: "8px 12px", borderRadius: 10, maxWidth: "85%", whiteSpace: "pre-wrap" });

  return (
    <div style={{ maxWidth: 760 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minHeight: 200, marginBottom: 12 }}>
        {msgs.map((m, i) => <div key={i} style={bubble(m)}>{m.content}</div>)}
        {busy && <div className="mute">{ui.thinking}</div>}
        {pending.map((a) => (
          <div key={a.id} className="card" style={{ border: `2px solid ${a.risk === "high" ? "#b42318" : "#1f6feb"}` }}>
            <b>{title(a)}</b> {a.risk === "high" && <span className="badge" style={{ background: "#fef3f2", color: "#b42318" }}>{ui.high}</span>} {a.needsSecond && <span className="badge" style={{ background: "#fffaeb", color: "#b54708" }}>{dict["agent.needsSecond"]}</span>}
            <table><tbody>{a.preview.map((l, i) => <tr key={i}><td className="mute">{dict[l.label] ?? l.label}</td><td>{l.value}</td></tr>)}</tbody></table>
            <div className="row">
              <button onClick={() => void decide(a, "approve", "click")}>{ui.approve}</button>
              <button className="sec" onClick={() => void decide(a, "reject", "click")}>{ui.reject}</button>
              <span className="mute small">{ui.sayYes}</span>
            </div>
          </div>
        ))}
        {pending.length > 1 && (
          <div><button onClick={async () => { for (const a of [...pending]) await decide(a, "approve", "click"); }}>{ui.approveAll} ({pending.length})</button></div>
        )}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(text); }} className="row">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={ui.placeholder} maxLength={2000} style={{ flex: 1, minWidth: 220, fontSize: 16 }} />
        <button type="submit" disabled={busy || !text.trim()}>{ui.send}</button>
        <button type="button" className={listening ? "" : "sec"} onClick={toggleMic} disabled={!voiceOk} title={voiceOk ? "" : ui.noVoice}>{listening ? `● ${ui.micStop}` : `🎤 ${ui.mic}`}</button>
      </form>
      {listening && <div className="mute small">{ui.listening}</div>}
      {!voiceOk && <div className="mute small">{ui.noVoice}</div>}
      <div style={{ marginTop: 8 }}>
        <label><input type="checkbox" checked={speakOn} onChange={(e) => { setSpeakOn(e.target.checked); store.set("agent.speak", e.target.checked ? "1" : "0"); }} /> {ui.speak}</label><br />
        <label><input type="checkbox" checked={voiceHigh} onChange={(e) => { setVoiceHigh(e.target.checked); store.set("agent.voiceHigh", e.target.checked ? "1" : "0"); }} /> {ui.voiceHigh}</label>
      </div>
    </div>
  );
}
