import { describe, expect, it } from "vitest";
import { GENESIS_HASH, computeHash, verifyChain } from "./audit";
import { computeTotals } from "../invoicing/money";
import { buildCreditNoteDraft } from "../invoicing/storno";
import { determineScheme } from "../invoicing/tax";

describe("audit hash chain", () => {
  it("geçerli zinciri doğrular, bozulanı yakalar", () => {
    const p1 = { a: 1 }, p2 = { b: 2 };
    const h1 = computeHash(GENESIS_HASH, p1);
    const h2 = computeHash(h1, p2);
    const chain = [
      { prevHash: GENESIS_HASH, hash: h1, payload: p1 },
      { prevHash: h1, hash: h2, payload: p2 },
    ];
    expect(verifyChain(chain)).toEqual({ ok: true });
    chain[0]!.payload = { a: 999 };
    expect(verifyChain(chain)).toEqual({ ok: false, brokenAt: 0 });
  });
});

describe("money", () => {
  it("satır başı half-up yuvarlar", () => {
    const t = computeTotals([{ quantity: 3, unitNetCents: 333, taxRateBp: 1900 }]);
    expect(t).toEqual({ netCents: 999, taxCents: 190, grossCents: 1189 });
  });
});

describe("storno", () => {
  it("tutarları ters çevirir", () => {
    const cn = buildCreditNoteDraft({
      id: "i1", number: "RE-1", netCents: 1000, taxCents: 190, grossCents: 1190,
      lines: [{ position: 1, description: "x", quantity: 1, unitNetCents: 1000, taxRateBp: 1900, netCents: 1000, taxCents: 190 }],
    });
    expect(cn.grossCents).toBe(-1190);
    expect(cn.lines[0]!.quantity).toBe(-1);
  });
});

describe("tax scheme", () => {
  const base = { sellerCountry: "DE", buyerCountry: "DE", buyerIsBusiness: false, buyerVatIdValid: false, ossEnabled: true, smallBusiness: false };
  it("B2B AB içi → reverse charge", () =>
    expect(determineScheme({ ...base, buyerCountry: "FR", buyerIsBusiness: true, buyerVatIdValid: true })).toBe("REVERSE_CHARGE"));
  it("B2C AB içi → OSS", () => expect(determineScheme({ ...base, buyerCountry: "FR" })).toBe("OSS"));
  it("İsviçre → ihracat", () => expect(determineScheme({ ...base, buyerCountry: "CH" })).toBe("EXPORT_ZERO"));
});
