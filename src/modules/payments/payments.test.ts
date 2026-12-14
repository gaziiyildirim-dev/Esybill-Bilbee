import { describe, expect, it } from "vitest";
import { parseAmountToCents, parseBankCsv, parseCamt } from "./parse-bank";
import { extractInvoiceNumbers, matchPayment, openAmount } from "./match";
import { nextDunningLevel } from "./dunning";

describe("banka ayrıştırma", () => {
  it("tutar biçimleri", () => {
    expect(parseAmountToCents("1.234,56")).toBe(123456);
    expect(parseAmountToCents("-12,50")).toBe(-1250);
    expect(parseAmountToCents("1,234.56")).toBe(123456);
    expect(parseAmountToCents("19.99")).toBe(1999);
  });
  it("Sparkasse tarzı CSV: yalnız gelenler, tekrar eden satırlar farklı parmak izi", () => {
    const csv = `Buchungstag;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Betrag\n02.12.2026;Rechnung RE-2026-00007;Max Muster;23,98\n02.12.2026;Miete;Vermieter;-500,00\n02.12.2026;Rechnung RE-2026-00007;Max Muster;23,98`;
    const e = parseBankCsv(csv);
    expect(e).toHaveLength(2);
    expect(e[0]!.amountCents).toBe(2398);
    expect(e[0]!.fingerprint).not.toBe(e[1]!.fingerprint);
    expect(parseBankCsv(csv)[0]!.fingerprint).toBe(e[0]!.fingerprint); // yeniden içe aktarma aynı parmak izi
  });
  it("CAMT.053: yalnız CRDT", () => {
    const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
      <Ntry><Amt Ccy="EUR">119.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-12-02</Dt></BookgDt>
        <NtryDtls><TxDtls><Refs><EndToEndId>E1</EndToEndId></Refs><RltdPties><Dbtr><Nm>Muster AG</Nm></Dbtr></RltdPties><RmtInf><Ustrd>RE-2026-00003</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
      <Ntry><Amt Ccy="EUR">5.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-12-02</Dt></BookgDt></Ntry>
    </Stmt></BkToCstmrStmt></Document>`;
    const e = parseCamt(xml);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ amountCents: 11900, payerName: "Muster AG", reference: "RE-2026-00003" });
  });
  it("geçersiz dosya hata verir", () => {
    expect(() => parseBankCsv("abc")).toThrow(/bank_parse/);
    expect(() => parseBankCsv("foo;bar\n1;2")).toThrow(/bank_parse/);
  });
});

const open = [
  { id: "a", number: "RE-2026-00007", openCents: 2398, buyerName: "Max Muster" },
  { id: "b", number: "RE-2026-00008", openCents: 5000, buyerName: "Erika Beispiel GmbH" },
];
describe("eşleştirme", () => {
  it("fatura no. farklı yazımlarla bulunur", () => {
    expect(extractInvoiceNumbers("Zahlung re 2026 7 danke")).toEqual(["RE-2026-00007"]);
    expect(extractInvoiceNumbers("RE-2026-00007 und RE-2026-00008")).toHaveLength(2);
  });
  it("referans + tam/kısmi/fazla", () => {
    expect(matchPayment({ amountCents: 2398, reference: "RE-2026-00007" }, open)).toEqual({ invoiceId: "a", status: "MATCHED", note: "exact" });
    expect(matchPayment({ amountCents: 1000, reference: "RE-2026-00007" }, open).note).toBe("partial");
    expect(matchPayment({ amountCents: 9999, reference: "RE-2026-00007" }, open).note).toBe("over");
  });
  it("referanssız: tutar + isim tek adayda eşler, belirsizse eşlemez", () => {
    expect(matchPayment({ amountCents: 5000, reference: "Danke", payerName: "Erika Beispiel" }, open).invoiceId).toBe("b");
    expect(matchPayment({ amountCents: 5000, reference: "Danke", payerName: "Unbekannt" }, open).status).toBe("UNMATCHED");
    expect(matchPayment({ amountCents: 777, reference: "x", payerName: "Max Muster" }, open).status).toBe("UNMATCHED");
    expect(matchPayment({ amountCents: 1, reference: "RE-2026-00007 RE-2026-00008" }, open).status).toBe("UNMATCHED"); // belirsiz
  });
  it("açık tutar", () => expect(openAmount({ grossCents: 10000, paidCents: 1000 }, 3000, 2000)).toBe(4000));
});

describe("Mahnwesen kademeleri", () => {
  const due = new Date("2026-11-01T00:00:00Z");
  const at = (d: number) => new Date(due.getTime() + d * 86400000);
  it("vade + 3 gün → 1; +17 → 2; +31 → 3; sonra yok", () => {
    expect(nextDunningLevel({ dueDate: due, now: at(2), openCents: 100, sentLevel: 0 })).toBeNull();
    expect(nextDunningLevel({ dueDate: due, now: at(3), openCents: 100, sentLevel: 0 })).toBe(1);
    expect(nextDunningLevel({ dueDate: due, now: at(10), openCents: 100, sentLevel: 1 })).toBeNull();
    expect(nextDunningLevel({ dueDate: due, now: at(17), openCents: 100, sentLevel: 1 })).toBe(2);
    expect(nextDunningLevel({ dueDate: due, now: at(31), openCents: 100, sentLevel: 2 })).toBe(3);
    expect(nextDunningLevel({ dueDate: due, now: at(90), openCents: 100, sentLevel: 3 })).toBeNull();
  });
  it("kademe atlanmaz, ödenmişe gönderilmez", () => {
    expect(nextDunningLevel({ dueDate: due, now: at(60), openCents: 100, sentLevel: 0 })).toBe(1);
    expect(nextDunningLevel({ dueDate: due, now: at(60), openCents: 0, sentLevel: 0 })).toBeNull();
  });
});

import { interestCents } from "./dunning";
describe("PayPal CSV", () => {
  it("yalnız tamamlanan gelen ödemeler; fatura no. birden çok sütundan", () => {
    const csv = `"Datum","Name","Typ","Status","Brutto","Entgelt","Rechnungsnummer","Artikelbezeichnung"\n"02.12.2026","Max Muster","Zahlung","Abgeschlossen","23,98","-0,70","RE-2026-00007","Tasse"\n"02.12.2026","X","Zahlung","Ausstehend","10,00","0","RE-2026-00008",""\n"02.12.2026","Y","Rückerstattung","Abgeschlossen","-5,00","0","",""`;
    const e = parseBankCsv(csv);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ amountCents: 2398, payerName: "Max Muster" });
    expect(e[0]!.reference).toContain("RE-2026-00007");
  });
});
describe("Verzugszinsen §288 BGB", () => {
  it("B2C +5pp, B2B +9pp, tagesgenau; Basiszins fehlt → 0", () => {
    // 100,00 €, Basiszins 1,27 % (127 bp), 30 Tage
    expect(interestCents(10000, 30, 127, false)).toBe(Math.round((10000 * 627 * 30) / (10000 * 365)));
    expect(interestCents(10000, 30, 127, true)).toBe(Math.round((10000 * 1027 * 30) / (10000 * 365)));
    expect(interestCents(10000, 30, null, true)).toBe(0);
    expect(interestCents(0, 30, 127, true)).toBe(0);
    expect(interestCents(10000, 0, 127, true)).toBe(0);
  });
});

import { parseBankFile, parseMt940 } from "./parse-bank";
describe("MT940 / Stripe / Mollie", () => {
  const mt = [
    ":20:STARTUMS", ":25:10020030/1234567", ":28C:00001/001", ":60F:C261201EUR1000,00",
    ":61:2612011201C119,00NTRFNONREF//1234",
    ":86:166?00GUTSCHR. UEBERWEISUNG?10931?20Rechnung RE-2026-00042?21Danke?32Anna Müller?33Test",
    ":61:2612021202D50,00NMSCNONREF",
    ":86:LASTSCHRIFT",
    ":61:261203C1.234,56NTRFNONREF",
    ":86:Zahlung RE-2026-00043 Max",
    ":62F:C261203EUR2000,00", "-",
  ].join("\r\n");
  it("MT940: nur Gutschriften, strukturierter und freier Text", () => {
    const r = parseMt940(mt.replace("261203C1.234,56", "261203C1234,56"));
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ amountCents: 11900, reference: "Rechnung RE-2026-00042 Danke", payerName: "Anna MüllerTest" });
    expect(r[0]!.bookedAt.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(r[1]).toMatchObject({ amountCents: 123456 });
    expect(r[1]!.reference).toContain("RE-2026-00043");
    expect(parseBankFile("x.sta", mt.replace("261203C1.234,56", "261203C1234,56"))).toHaveLength(2);
  });
  it("Stripe-CSV (Created (UTC)/Amount/Status) und Mollie-CSV", () => {
    const stripe = "id,Created (UTC),Amount,Currency,Status,Description\nch_1,2026-12-01 10:00,119.00,eur,Paid,Rechnung RE-2026-00042\nch_2,2026-12-01 11:00,5.00,eur,Failed,x";
    const s = parseBankCsv(stripe);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ amountCents: 11900 });
    expect(s[0]!.reference).toContain("RE-2026-00042");
    const mollie = "Datum;Betrag;Beschreibung;Status\n2026-12-02;49,90;Bestellung RE-2026-00044;paid";
    expect(parseBankCsv(mollie)[0]).toMatchObject({ amountCents: 4990 });
  });
});
