import iconv from "iconv-lite";

/**
 * DATEV-Format Buchungsstapel (EXTF, Header v700, Kategorie 21, Formatversion 13).
 * Başlık yapısı resmi örnekle (developer.datev.de) karşılaştırıldı. Veri satırında ilk 14 alan yazılır.
 * TODO(sor): Steuerberater ile gerçek bir test içe aktarımı yapın; gerekirse ek sütunlar eklenir.
 */
export interface DatevEntry {
  amountCents: number | bigint; // pozitif
  debitCredit: "S" | "H";
  account: string;
  counterAccount: string;
  taxKey?: string | null;
  bookingDate: Date;
  documentRef: string; // Belegfeld 1
  text: string;
  currency?: string;
}

export interface DatevOptions {
  consultantNo: number;
  clientNo: number;
  fiscalYearStart: Date; // WJ-Beginn
  accountLength: 4 | 5 | 6 | 7 | 8;
  from: Date;
  to: Date;
  chart: "03" | "04";
  label?: string;
  initials?: string;
  now?: Date;
}

const pad = (n: number, l = 2) => String(n).padStart(l, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const amount = (c: number | bigint) => {
  const n = Number(c);
  return `${Math.floor(n / 100)},${pad(n % 100)}`;
};
/** Belegfeld 1: yalnızca harf/rakam ve $ & % * + - / ; en fazla 36 karakter. */
const beleg = (s: string) => s.replace(/[^A-Za-z0-9$&%*+\-/]/g, "").slice(0, 36);

const COLUMNS = [
  "Umsatz (ohne Soll/Haben-Kz)", "Soll/Haben-Kennzeichen", "WKZ Umsatz", "Kurs", "Basis-Umsatz", "WKZ Basis-Umsatz",
  "Konto", "Gegenkonto (ohne BU-Schlüssel)", "BU-Schlüssel", "Belegdatum", "Belegfeld 1", "Belegfeld 2", "Skonto", "Buchungstext",
];

export function buildDatevCsv(entries: DatevEntry[], o: DatevOptions): Buffer {
  const now = o.now ?? new Date();
  const ts = `${ymd(now)}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}${pad(now.getUTCMilliseconds(), 3)}`;
  const header = [
    q("EXTF"), 700, 21, q("Buchungsstapel"), 13, ts, "", q("RE"), q(""), q(""),
    o.consultantNo, o.clientNo, ymd(o.fiscalYearStart), o.accountLength, ymd(o.from), ymd(o.to),
    q(o.label ?? "Buchungsstapel"), q(o.initials ?? "SE"), 1, 0, 0, q("EUR"), "", q(""), "", "", q(o.chart), "", "", q(""), q(""),
  ].join(";");

  const rows = entries.map((e) =>
    [
      amount(e.amountCents), q(e.debitCredit), q(e.currency ?? "EUR"), "", "", "",
      e.account, e.counterAccount, e.taxKey ?? "",
      `${pad(e.bookingDate.getUTCDate())}${pad(e.bookingDate.getUTCMonth() + 1)}`,
      q(beleg(e.documentRef)), "", "", q(e.text.slice(0, 60)),
    ].join(";"),
  );

  const text = [header, COLUMNS.join(";"), ...rows].join("\r\n") + "\r\n";
  return iconv.encode(text, "win1252");
}

export const datevFileName = (from: Date, to: Date, now = new Date()) =>
  `EXTF_Buchungsstapel_${ymd(from)}_${ymd(to)}_${ymd(now)}.csv`;
