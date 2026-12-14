import { describe, expect, it } from "vitest";
import { bundleAvailable } from "./stock-service";

describe("set stoğu", () => {
  it("bileşenlerin en kısıtlayıcısı, tam bölünen, negatif 0", () => {
    expect(bundleAvailable([{ available: 10, quantity: 2 }, { available: 7, quantity: 1 }])).toBe(5);
    expect(bundleAvailable([{ available: 3, quantity: 2 }])).toBe(1);
    expect(bundleAvailable([{ available: -4, quantity: 1 }, { available: 9, quantity: 1 }])).toBe(0);
    expect(bundleAvailable([])).toBe(0);
  });
});
