import { describe, expect, it } from "vitest";
import { addTag, removeTag, normalizeTag } from "./tags";
describe("Etiketler", () => {
  it("normalize + tekrar + sınır", () => {
    expect(normalizeTag("  Eilig,  VIP<b> ")).toBe("Eilig VIP b");
    expect(addTag(["VIP"], "vip")).toEqual(["VIP"]);
    expect(addTag([], " Geschenk ")).toEqual(["Geschenk"]);
    expect(() => addTag([], " , ")).toThrow();
    expect(() => addTag(Array.from({ length: 10 }, (_, i) => `t${i}`), "yeni")).toThrow();
    expect(removeTag(["a", "b"], "a")).toEqual(["b"]);
  });
});
