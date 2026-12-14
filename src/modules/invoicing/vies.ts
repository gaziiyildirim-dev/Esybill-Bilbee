/**
 * AB KDV no doğrulaması (VIES REST). Ağ çağrısı → fatura transaction'ından ÖNCE yapılır.
 * TODO(sor): Uç noktayı ve yanıt alanlarını canlıda doğrula; geçici hatada "bilinmiyor" döner (B2C gibi davranılır).
 */
export type ViesResult = { valid: true; name?: string } | { valid: false } | { valid: null; error: string };

export async function checkVies(vatId: string, fetchImpl: typeof fetch = fetch): Promise<ViesResult> {
  const clean = vatId.replace(/[\s.-]/g, "").toUpperCase();
  const countryCode = clean.slice(0, 2);
  const vatNumber = clean.slice(2);
  if (!/^[A-Z]{2}$/.test(countryCode) || !vatNumber) return { valid: false };
  try {
    const res = await fetchImpl("https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ countryCode, vatNumber }),
    });
    if (!res.ok) return { valid: null, error: `VIES ${res.status}` };
    const j = (await res.json()) as { valid?: boolean; name?: string };
    return j.valid ? { valid: true, name: j.name } : { valid: false };
  } catch (e) {
    return { valid: null, error: String(e) };
  }
}
