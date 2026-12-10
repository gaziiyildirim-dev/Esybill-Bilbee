/** IBAN mod-97 kontrolü (XRechnung ödeme bilgisi için hatalı IBAN'ı kayıtta yakala). */
export function isValidIban(raw: string): boolean {
  const s = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

export const isVatId = (s: string) => /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(s.replace(/\s/g, "").toUpperCase());
export const isShopDomain = (s: string) => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s);
