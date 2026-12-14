import { AppError } from "../core/errors";

/** Ondalık para tutarı → cent (yuvarlama hatasına karşı epsilon, işaret simetrik). */
export const centsOf = (n: number) => Math.round(n * 100 + (n >= 0 ? 1e-7 : -1e-7));
/** Brüt/net farkından KDV oranını bilinen oranlara (0/7/19 %) oturtur; belirsizse varsayılan. Pazar yerleri oranı güvenilir vermediğinde kullanılır. */
export function snapRateBp(grossCents: number, netCents: number | null | undefined, fallbackBp = 1900): number {
  if (netCents == null || netCents <= 0 || grossCents < netCents) return fallbackBp;
  const bp = ((grossCents - netCents) / netCents) * 10000;
  return ([0, 700, 1900] as const).find((k) => Math.abs(bp - k) <= 60) ?? fallbackBp;
}
export async function okJson<T>(r: Response, channel: string): Promise<T> {
  if (!r.ok) throw new AppError("channel_api", { channel, status: r.status });
  return (await r.json()) as T;
}
export const joinName = (...p: (string | null | undefined)[]) => p.filter(Boolean).join(" ").trim();
