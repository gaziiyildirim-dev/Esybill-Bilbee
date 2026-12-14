import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";

/** Genel (yönlendirilebilir) IP mi? Özel/loopback/link-local/CGNAT/belgeleme/çok noktaya yayın → false (SSRF koruması). */
export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isPublicIp(mapped[1]!);
    if (x === "::" || x === "::1") return false;
    if (/^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x)) return false; // ULA, link-local, multicast
    if (x.startsWith("2001:db8")) return false;
    return true;
  }
  return false;
}

/** Biçim denetimi (DNS'siz): yalnızca https, kimlik bilgisi yok, bilinen iç ad/IP yok, port 443/8443. */
export function checkWebhookUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("url_invalid"); }
  if (u.protocol !== "https:" || u.username || u.password) throw new Error("url_invalid");
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && isIP(host) === 0) throw new Error("url_private");
  if (isIP(host) && !isPublicIp(host)) throw new Error("url_private");
  if (u.port && !["443", "8443"].includes(u.port)) throw new Error("url_invalid");
  return u;
}

/** DNS çözümü + her adresin genel olması (kayıt anında erken hata için). */
export async function assertResolvesPublic(host: string): Promise<void> {
  const addrs = await new Promise<{ address: string }[]>((res, rej) => dnsLookup(host, { all: true }, (e, a) => (e ? rej(e) : res(a))));
  if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) throw new Error("url_private");
}

export interface PostResult { status: number }
export type Poster = (url: string, headers: Record<string, string>, body: string) => Promise<PostResult>;

/** Güvenli POST: bağlantı anında çözümlenen adresler doğrulanır (DNS rebinding'e karşı), yönlendirme izlenmez, 10 sn zaman aşımı, yanıt gövdesi atılır. */
export const postJson: Poster = (url, headers, body) => new Promise((resolve, reject) => {
  const u = checkWebhookUrl(url);
  const req = request(u, {
    method: "POST", headers: { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "user-agent": "saas-erp-webhooks/1" }, timeout: 10_000,
    lookup: (host, opts, cb) => dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
      const list = (addrs ?? []) as { address: string; family: number }[];
      if (err) return (cb as (e: Error | null) => void)(err);
      if (!list.length || list.some((a) => !isPublicIp(a.address))) return (cb as (e: Error | null) => void)(new Error("url_private"));
      if ((opts as { all?: boolean }).all) (cb as (e: null, a: typeof list) => void)(null, list);
      else (cb as (e: null, a: string, f: number) => void)(null, list[0]!.address, list[0]!.family);
    }),
  }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode ?? 0 })); res.on("error", reject); });
  req.on("timeout", () => req.destroy(new Error("timeout")));
  req.on("error", reject);
  req.end(body);
});
