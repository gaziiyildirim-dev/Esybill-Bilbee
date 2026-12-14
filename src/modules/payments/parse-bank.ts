import { XMLParser } from "fast-xml-parser";
import { createHash } from "node:crypto";
import { AppError } from "../core/errors";

export interface BankEntry { bookedAt: Date; amountCents: number; payerName?: string; reference: string; fingerprint: string }

const fp = (e: Omit<BankEntry, "fingerprint">, extra: string) =>
  createHash("sha256").update([e.bookedAt.toISOString().slice(0, 10), e.amountCents, e.payerName ?? "", e.reference, extra].join("|")).digest("hex");

/** "1.234,56" | "-12,50" | "1234.56" → cent */
export function parseAmountToCents(raw: string): number {
  let s = raw.replace(/[€\s]/g, "");
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  const n = Number(s);
  if (!Number.isFinite(n)) throw new AppError("bank_parse");
  return Math.round(n * 100);
}

function parseDate(raw: string): Date {
  const m = raw.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (m) { const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]); return new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1]))); }
  const iso = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  throw new AppError("bank_parse");
}

export function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === sep && !q) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

const H = {
  date: ["buchungstag", "buchungsdatum", "valuta", "datum", "date", "booking date", "tarih", "fecha", "дата", "created (utc)"],
  amount: ["betrag", "umsatz", "amount", "tutar", "importe", "сумма", "gross", "brutto"],
  purpose: ["verwendungszweck", "buchungstext", "reference", "purpose", "details", "description", "açıklama", "concepto", "назначение", "beschreibung", "name/beschreibung", "rechnungsnummer", "invoice number", "artikelbezeichnung", "betreff", "hinweis", "item title", "note"],
  name: ["beguenstigter/zahlungspflichtiger", "begünstigter/zahlungspflichtiger", "auftraggeber", "zahlungspflichtiger", "name", "payer", "gönderen", "ordenante"],
};

/** Genel CSV (Sparkasse/Volksbank/N26/PayPal vb.): başlık satırından sütunları otomatik bulur. Yalnızca GELEN (pozitif) tutarlar alınır. */
export function parseBankCsv(text: string): BankEntry[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new AppError("bank_parse");
  const sep = [";", ",", "\t"].map((s) => [s, (lines[0]!.match(new RegExp(s === "\t" ? "\\t" : `\\${s}`, "g")) ?? []).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const head = splitCsvLine(lines[0]!, sep).map((h) => h.toLowerCase().replace(/"/g, ""));
  const idx = (names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.includes(n)));
  const iD = idx(H.date), iA = idx(H.amount), iP = idx(H.purpose), iN = idx(H.name);
  const iS = head.findIndex((h) => h === "status");
  const purposeCols = head.map((h, i) => (H.purpose.some((n) => h === n || h.includes(n)) ? i : -1)).filter((i) => i >= 0);
  if (iD < 0 || iA < 0) throw new AppError("bank_parse");
  const out: BankEntry[] = [];
  lines.slice(1).forEach((line, n) => {
    const c = splitCsvLine(line, sep);
    if (!c[iD] || !c[iA]) return;
    if (iS >= 0 && !/^(abgeschlossen|completed|erfolgreich|paid|succeeded)$/i.test(c[iS] ?? "")) return; // PayPal/Stripe: nur abgeschlossene Zahlungen
    const amountCents = parseAmountToCents(c[iA]!);
    if (amountCents <= 0) return;
    const reference = (purposeCols.length ? purposeCols.map((i) => c[i] ?? "").filter(Boolean).join(" ") : "");
    const e = { bookedAt: parseDate(c[iD]!), amountCents, payerName: iN >= 0 ? c[iN] || undefined : undefined, reference };
    out.push({ ...e, fingerprint: fp(e, String(n)) });
  });
  return out;
}

/** CAMT.053 / CAMT.052 XML: yalnızca alacak (CRDT) kayıtları. */
export function parseCamt(xml: string): BankEntry[] {
  const doc = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true }).parse(xml) as Record<string, unknown>;
  const stmts = (doc as { Document?: { BkToCstmrStmt?: { Stmt?: unknown } } }).Document?.BkToCstmrStmt?.Stmt;
  if (!stmts) throw new AppError("bank_parse");
  const arr = <T,>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
  const out: BankEntry[] = [];
  for (const st of arr(stmts as Record<string, unknown>)) {
    for (const ntry of arr((st as { Ntry?: Record<string, unknown> | Record<string, unknown>[] }).Ntry)) {
      if (ntry.CdtDbtInd !== "CRDT") continue;
      const amt = ntry.Amt as { "#text"?: string | number } | string | number;
      const amountCents = parseAmountToCents(String(typeof amt === "object" ? amt["#text"] : amt).replace(".", ","));
      const booked = (ntry.BookgDt as { Dt?: string; DtTm?: string } | undefined);
      const bookedAt = parseDate(String(booked?.Dt ?? booked?.DtTm ?? ""));
      const dtls = arr(((ntry.NtryDtls as { TxDtls?: unknown } | undefined)?.TxDtls) as Record<string, unknown> | Record<string, unknown>[] | undefined);
      const d0 = dtls[0] as { RmtInf?: { Ustrd?: string | string[] }; RltdPties?: { Dbtr?: { Nm?: string } }; Refs?: { EndToEndId?: string } } | undefined;
      const reference = arr(d0?.RmtInf?.Ustrd).join(" ") || String(ntry.AddtlNtryInf ?? "");
      const e = { bookedAt, amountCents, payerName: d0?.RltdPties?.Dbtr?.Nm, reference };
      out.push({ ...e, fingerprint: fp(e, String(d0?.Refs?.EndToEndId ?? ntry.AcctSvcrRef ?? "")) });
    }
  }
  return out;
}

/** MT940 (SWIFT): :61: işlem satırı + :86: ayrıntı. Yalnızca alacak (C/RC… hariç RD) kayıtları; D ve RC (iptal edilen alacak) atlanır. */
export function parseMt940(text: string): BankEntry[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const out: BankEntry[] = [];
  let cur: { head: string; detail: string[] } | null = null;
  const blocks: { head: string; detail: string[] }[] = [];
  let inDetail = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (line.startsWith(":61:")) { cur = { head: line.slice(4), detail: [] }; blocks.push(cur); inDetail = false; }
    else if (line.startsWith(":86:")) { if (cur) { cur.detail.push(line.slice(4)); inDetail = true; } }
    else if (/^:\d{2}[A-Z]?:/.test(line) || line.startsWith("-}") || line === "-") inDetail = false;
    else if (inDetail && cur) cur.detail.push(line);
  }
  if (!blocks.length) throw new AppError("bank_parse");
  blocks.forEach((b, n) => {
    const m = b.head.match(/^(\d{2})(\d{2})(\d{2})(?:\d{4})?(RC|RD|C|D)[A-Z]?(\d+(?:,\d{0,2})?)/);
    if (!m) throw new AppError("bank_parse");
    if (m[4] !== "C") return; // yalnızca gelen ödeme
    const amountCents = parseAmountToCents(m[5]!);
    if (amountCents <= 0) return;
    const bookedAt = new Date(Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const detail = b.detail.join("");
    // Alman yapılandırılmış biçim: ?20-?29 Verwendungszweck, ?32/?33 Name
    const sub = (k: string) => [...detail.matchAll(new RegExp(`\\?${k}([^?]*)`, "g"))].map((x) => x[1]!).join("");
    const structured = /\?\d{2}/.test(detail);
    const reference = structured ? ["20", "21", "22", "23", "24", "25", "26", "27", "28", "29"].map(sub).join(" ").replace(/\s+/g, " ").trim() : detail.replace(/\s+/g, " ").trim();
    const payerName = structured ? (sub("32") + sub("33")).trim() || undefined : undefined;
    const e = { bookedAt, amountCents, payerName, reference };
    out.push({ ...e, fingerprint: fp(e, `mt940:${n}`) });
  });
  return out;
}

export const parseBankFile = (name: string, text: string) =>
  /^\s*<\?xml|<Document/i.test(text) || /\.xml$/i.test(name) ? parseCamt(text)
  : /(^|\n):61:/.test(text) || /\.(sta|mt940|940)$/i.test(name) ? parseMt940(text)
  : parseBankCsv(text);
