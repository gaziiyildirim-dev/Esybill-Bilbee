import { SmtpSender } from "@/modules/email/smtp";
import { S3Storage } from "@/modules/core/storage";
import { AnthropicLlm } from "@/modules/core/llm";

/** Etiketler: normal bucket. Rechnungen + Eingangsbelege: Object-Lock (WORM) bucket. */
export const labelStorage = new S3Storage(process.env.S3_BUCKET_LABELS ?? "");
export const wormStorage = new S3Storage(process.env.S3_BUCKET_INVOICES ?? "");
export const llm = new AnthropicLlm();
export const emailSender = new SmtpSender();
