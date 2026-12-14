import { AppError } from "../../core/errors";
/** DHL Paket API ülke kodunu ISO alpha-3 ister. Eksik ülke → hata (sessizce yanlış göndermesin). */
const A3: Record<string, string> = {
  DE: "DEU", AT: "AUT", BE: "BEL", BG: "BGR", HR: "HRV", CY: "CYP", CZ: "CZE", DK: "DNK", EE: "EST",
  FI: "FIN", FR: "FRA", GR: "GRC", HU: "HUN", IE: "IRL", IT: "ITA", LV: "LVA", LT: "LTU", LU: "LUX",
  MT: "MLT", NL: "NLD", PL: "POL", PT: "PRT", RO: "ROU", SK: "SVK", SI: "SVN", ES: "ESP", SE: "SWE",
  CH: "CHE", GB: "GBR", NO: "NOR", LI: "LIE", US: "USA", TR: "TUR", CN: "CHN", CA: "CAN", AU: "AUS",
};

export function toAlpha3(a2: string): string {
  const v = A3[a2.toUpperCase()];
  if (!v) throw new AppError("country_map", { country: a2 });
  return v;
}
