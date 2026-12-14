import type { EInvoiceFormat, Party } from "./types";

/** Tüketiciye düz PDF; işletmeye yapılandırılmış E-Rechnung (2027'den itibaren B2B iç piyasada zorunlu olabilir). */
export function chooseFormat(buyer: Party, hasEmbedder: boolean): EInvoiceFormat {
  if (buyer.leitwegId) return "XRECHNUNG";
  const business = !!(buyer.company || buyer.vatId);
  if (!business) return "NONE";
  return hasEmbedder ? "ZUGFERD" : "XRECHNUNG";
}
