"use client";
export function PrintButton({ label }: { label: string }) {
  return <button type="button" className="sec" onClick={() => window.print()}>{label}</button>;
}
