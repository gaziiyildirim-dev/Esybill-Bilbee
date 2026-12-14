import { AppError } from "../core/errors";
/** "19.99" → 1999. Float kullanmadan, string üzerinden (CLAUDE.md kural 3). */
export function decimalToCents(s: string | number | null | undefined): number {
  if (s === null || s === undefined || s === "") return 0;
  const str = String(s).trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) throw new AppError("upload_amount");
  const [, sign, whole, frac = ""] = m;
  const f = (frac + "00").slice(0, 2);
  const roundUp = frac.length > 2 && Number(frac[2]) >= 5 ? 1 : 0;
  const cents = Number(whole) * 100 + Number(f) + roundUp;
  return sign === "-" ? -cents : cents;
}
