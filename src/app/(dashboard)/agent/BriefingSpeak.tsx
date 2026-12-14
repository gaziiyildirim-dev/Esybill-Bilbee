"use client";
export function BriefingSpeak({ text, lang, label }: { text: string; lang: string; label: string }) {
  return (
    <button type="button" className="sec" onClick={() => {
      if (!("speechSynthesis" in window)) return;
      const u = new SpeechSynthesisUtterance(text); u.lang = lang; window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
    }}>🔊 {label}</button>
  );
}
