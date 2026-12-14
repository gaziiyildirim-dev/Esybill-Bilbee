import { describe, expect, it } from "vitest";
import { parseCustomersCsv } from "./customers-import";
import { customersCsv } from "./customers-csv";

describe("müşteri CSV içe aktarma", () => {
  it("kendi dışa aktarımımızı geri okur (gidiş-dönüş)", () => {
    const out = customersCsv([{ name: "Anna Müller", company: "Müller GmbH", email: "A@X.de", vatId: "DE123456789", line1: "Hauptstr. 1", postalCode: "10115", city: "Berlin", country: "DE" }]);
    const r = parseCustomersCsv(out);
    expect(r.rows).toEqual([{ name: "Anna Müller", company: "Müller GmbH", email: "a@x.de", vatId: "DE123456789", line1: "Hauptstr. 1", postalCode: "10115", city: "Berlin", country: "DE" }]);
  });
  it("İngilizce başlık, virgül ayracı, varsayılan ülke, geçersiz satırlar atlanır", () => {
    const r = parseCustomersCsv("Name,Email,City,Country\nBob,bob@x.com,Wien,at\n,no@x.com,X,DE\nEve,not-mail,Y,DE\nZed,,Z,Germany");
    expect(r.rows.map((x) => [x.name, x.country])).toEqual([["Bob", "AT"]]);
    expect(r.skipped).toBe(3);
  });
  it("formül kaçışını kaldırır, başlıksız dosyayı reddeder", () => {
    expect(parseCustomersCsv("Name;Land\n'=Evil;DE").rows[0]!.name).toBe("=Evil");
    expect(() => parseCustomersCsv("foo;bar\n1;2")).toThrow();
  });
});
