import nodemailer from "nodemailer";
import type { EmailMessage, EmailSender } from "./types";
import { AppError } from "../core/errors";

/** SMTP (EU bölgeli herhangi bir sağlayıcı). SMTP_URL örn. smtps://user:pass@smtp.example.eu:465 ; EMAIL_FROM örn. "Firma <rechnung@firma.de>" */
export class SmtpSender implements EmailSender {
  private tx = process.env.SMTP_URL ? nodemailer.createTransport(process.env.SMTP_URL) : null;
  async send(m: EmailMessage) {
    if (!this.tx || !process.env.EMAIL_FROM) throw new AppError("email_not_configured");
    const r = await this.tx.sendMail({
      from: process.env.EMAIL_FROM, to: m.to, subject: m.subject, text: m.text, replyTo: m.replyTo,
      attachments: m.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType })),
    });
    return { messageId: r.messageId };
  }
}
