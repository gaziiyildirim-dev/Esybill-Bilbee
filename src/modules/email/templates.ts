import type { Lang } from "../../i18n/config";

export type TemplateId = "invoice" | "creditNote" | "reminder" | "quote" | "orderConfirmation" | "shipped";
interface Tpl { subject: string; body: string }
/** Yer tutucular: {company} {no} {name} {amount} {due} {tracking} {level}. Gönderen firma adı imzada. */
const T: Record<Lang, Record<TemplateId, Tpl>> = {
  de: {
    invoice: { subject: "Ihre Rechnung {no} von {company}", body: "Guten Tag {name},\n\nanbei erhalten Sie Ihre Rechnung {no} über {amount}.\nZahlungsziel: {due}.\n\nMit freundlichen Grüßen\n{company}" },
    creditNote: { subject: "Ihre Gutschrift {no} von {company}", body: "Guten Tag {name},\n\nanbei erhalten Sie die Gutschrift {no} über {amount}.\n\nMit freundlichen Grüßen\n{company}" },
    reminder: { subject: "{level}. Zahlungserinnerung zu Rechnung {no}", body: "Guten Tag {name},\n\nzu unserer Rechnung {no} über {amount} (fällig am {due}) konnten wir noch keinen Zahlungseingang feststellen. Bitte überweisen Sie den Betrag zeitnah. Falls Sie bereits gezahlt haben, betrachten Sie diese Nachricht bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n{company}" },
    quote: { subject: "Ihr Angebot {no} von {company}", body: "Guten Tag {name},\n\nvielen Dank für Ihre Anfrage. Anbei unser Angebot {no} über {amount}.\n\nMit freundlichen Grüßen\n{company}" },
    orderConfirmation: { subject: "Auftragsbestätigung {no} von {company}", body: "Guten Tag {name},\n\nvielen Dank für Ihre Bestellung. Anbei die Auftragsbestätigung {no} über {amount}.\n\nMit freundlichen Grüßen\n{company}" },
    shipped: { subject: "Ihre Bestellung {no} wurde versendet", body: "Guten Tag {name},\n\nIhre Bestellung {no} ist unterwegs. Sendungsnummer: {tracking}.\n\nMit freundlichen Grüßen\n{company}" },
  },
  en: {
    invoice: { subject: "Your invoice {no} from {company}", body: "Hello {name},\n\nplease find attached invoice {no} for {amount}.\nPayment due: {due}.\n\nKind regards\n{company}" },
    creditNote: { subject: "Your credit note {no} from {company}", body: "Hello {name},\n\nplease find attached credit note {no} for {amount}.\n\nKind regards\n{company}" },
    reminder: { subject: "Payment reminder {level} for invoice {no}", body: "Hello {name},\n\nwe have not yet received payment for invoice {no} ({amount}, due {due}). Please transfer the amount promptly. If you have already paid, please disregard this message.\n\nKind regards\n{company}" },
    quote: { subject: "Your quote {no} from {company}", body: "Hello {name},\n\nthank you for your enquiry. Please find attached quote {no} for {amount}.\n\nKind regards\n{company}" },
    orderConfirmation: { subject: "Order confirmation {no} from {company}", body: "Hello {name},\n\nthank you for your order. Please find attached order confirmation {no} for {amount}.\n\nKind regards\n{company}" },
    shipped: { subject: "Your order {no} has been shipped", body: "Hello {name},\n\nyour order {no} is on its way. Tracking number: {tracking}.\n\nKind regards\n{company}" },
  },
  tr: {
    invoice: { subject: "{company} firmasından {no} numaralı faturanız", body: "Merhaba {name},\n\n{amount} tutarındaki {no} numaralı faturanız ektedir.\nÖdeme vadesi: {due}.\n\nSaygılarımızla\n{company}" },
    creditNote: { subject: "{company} firmasından {no} numaralı alacak dekontunuz", body: "Merhaba {name},\n\n{amount} tutarındaki {no} numaralı alacak dekontu ektedir.\n\nSaygılarımızla\n{company}" },
    reminder: { subject: "{no} numaralı fatura için {level}. ödeme hatırlatması", body: "Merhaba {name},\n\n{no} numaralı faturanın ({amount}, vade {due}) ödemesini henüz alamadık. Lütfen tutarı en kısa sürede havale ediniz. Ödemeyi yaptıysanız bu mesajı dikkate almayınız.\n\nSaygılarımızla\n{company}" },
    quote: { subject: "{company} firmasından {no} numaralı teklifiniz", body: "Merhaba {name},\n\ntalebiniz için teşekkürler. {amount} tutarındaki {no} numaralı teklifimiz ektedir.\n\nSaygılarımızla\n{company}" },
    orderConfirmation: { subject: "{company} sipariş onayı {no}", body: "Merhaba {name},\n\nsiparişiniz için teşekkürler. {amount} tutarındaki {no} numaralı sipariş onayı ektedir.\n\nSaygılarımızla\n{company}" },
    shipped: { subject: "{no} numaralı siparişiniz gönderildi", body: "Merhaba {name},\n\n{no} numaralı siparişiniz yola çıktı. Takip numarası: {tracking}.\n\nSaygılarımızla\n{company}" },
  },
  zh: {
    invoice: { subject: "{company} 发来的发票 {no}", body: "{name}，您好：\n\n随附发票 {no}，金额 {amount}。\n付款截止日期：{due}。\n\n此致\n{company}" },
    creditNote: { subject: "{company} 发来的贷项通知单 {no}", body: "{name}，您好：\n\n随附贷项通知单 {no}，金额 {amount}。\n\n此致\n{company}" },
    reminder: { subject: "发票 {no} 第 {level} 次付款提醒", body: "{name}，您好：\n\n我们尚未收到发票 {no}（{amount}，到期日 {due}）的款项，请尽快付款。如已付款，请忽略此邮件。\n\n此致\n{company}" },
    quote: { subject: "{company} 发来的报价单 {no}", body: "{name}，您好：\n\n感谢您的询价。随附报价单 {no}，金额 {amount}。\n\n此致\n{company}" },
    orderConfirmation: { subject: "{company} 订单确认 {no}", body: "{name}，您好：\n\n感谢您的订单。随附订单确认 {no}，金额 {amount}。\n\n此致\n{company}" },
    shipped: { subject: "您的订单 {no} 已发货", body: "{name}，您好：\n\n您的订单 {no} 已发出。运单号：{tracking}。\n\n此致\n{company}" },
  },
  tw: {
    invoice: { subject: "{company} 發來的發票 {no}", body: "{name}，您好：\n\n隨附發票 {no}，金額 {amount}。\n付款截止日期：{due}。\n\n此致\n{company}" },
    creditNote: { subject: "{company} 發來的折讓單 {no}", body: "{name}，您好：\n\n隨附折讓單 {no}，金額 {amount}。\n\n此致\n{company}" },
    reminder: { subject: "發票 {no} 第 {level} 次付款提醒", body: "{name}，您好：\n\n我們尚未收到發票 {no}（{amount}，到期日 {due}）的款項，請儘快付款。如已付款，請忽略此郵件。\n\n此致\n{company}" },
    quote: { subject: "{company} 發來的報價單 {no}", body: "{name}，您好：\n\n感謝您的詢價。隨附報價單 {no}，金額 {amount}。\n\n此致\n{company}" },
    orderConfirmation: { subject: "{company} 訂單確認 {no}", body: "{name}，您好：\n\n感謝您的訂單。隨附訂單確認 {no}，金額 {amount}。\n\n此致\n{company}" },
    shipped: { subject: "您的訂單 {no} 已發貨", body: "{name}，您好：\n\n您的訂單 {no} 已發出。運單號：{tracking}。\n\n此致\n{company}" },
  },
  ar: {
    invoice: { subject: "فاتورتكم {no} من {company}", body: "مرحباً {name}،\n\nيرجى الاطلاع على الفاتورة {no} المرفقة بمبلغ {amount}.\nتاريخ الاستحقاق: {due}.\n\nمع خالص التحية\n{company}" },
    creditNote: { subject: "إشعار الدائن {no} من {company}", body: "مرحباً {name}،\n\nمرفق إشعار الدائن {no} بمبلغ {amount}.\n\nمع خالص التحية\n{company}" },
    reminder: { subject: "تذكير الدفع رقم {level} للفاتورة {no}", body: "مرحباً {name}،\n\nلم نستلم بعد دفعة الفاتورة {no} ({amount}، تاريخ الاستحقاق {due}). يرجى تحويل المبلغ في أقرب وقت. إذا كنتم قد دفعتم، يرجى تجاهل هذه الرسالة.\n\nمع خالص التحية\n{company}" },
    quote: { subject: "عرض السعر {no} من {company}", body: "مرحباً {name}،\n\nنشكركم على استفساركم. مرفق عرض السعر {no} بمبلغ {amount}.\n\nمع خالص التحية\n{company}" },
    orderConfirmation: { subject: "تأكيد الطلب {no} من {company}", body: "مرحباً {name}،\n\nنشكركم على طلبكم. مرفق تأكيد الطلب {no} بمبلغ {amount}.\n\nمع خالص التحية\n{company}" },
    shipped: { subject: "تم شحن طلبكم {no}", body: "مرحباً {name}،\n\nطلبكم {no} في الطريق. رقم التتبع: {tracking}.\n\nمع خالص التحية\n{company}" },
  },
  ru: {
    invoice: { subject: "Ваш счёт {no} от {company}", body: "Здравствуйте, {name}!\n\nВо вложении счёт {no} на сумму {amount}.\nСрок оплаты: {due}.\n\nС уважением,\n{company}" },
    creditNote: { subject: "Ваше кредитовое авизо {no} от {company}", body: "Здравствуйте, {name}!\n\nВо вложении кредитовое авизо {no} на сумму {amount}.\n\nС уважением,\n{company}" },
    reminder: { subject: "Напоминание об оплате ({level}) по счёту {no}", body: "Здравствуйте, {name}!\n\nМы пока не получили оплату по счёту {no} ({amount}, срок {due}). Пожалуйста, переведите сумму в ближайшее время. Если вы уже оплатили, проигнорируйте это письмо.\n\nС уважением,\n{company}" },
    quote: { subject: "Ваше коммерческое предложение {no} от {company}", body: "Здравствуйте, {name}!\n\nСпасибо за запрос. Во вложении предложение {no} на сумму {amount}.\n\nС уважением,\n{company}" },
    orderConfirmation: { subject: "Подтверждение заказа {no} от {company}", body: "Здравствуйте, {name}!\n\nСпасибо за заказ. Во вложении подтверждение заказа {no} на сумму {amount}.\n\nС уважением,\n{company}" },
    shipped: { subject: "Ваш заказ {no} отправлен", body: "Здравствуйте, {name}!\n\nВаш заказ {no} в пути. Номер отслеживания: {tracking}.\n\nС уважением,\n{company}" },
  },
  es: {
    invoice: { subject: "Su factura {no} de {company}", body: "Hola {name}:\n\nadjuntamos la factura {no} por importe de {amount}.\nVencimiento: {due}.\n\nUn saludo,\n{company}" },
    creditNote: { subject: "Su nota de abono {no} de {company}", body: "Hola {name}:\n\nadjuntamos la nota de abono {no} por importe de {amount}.\n\nUn saludo,\n{company}" },
    reminder: { subject: "Recordatorio de pago ({level}) de la factura {no}", body: "Hola {name}:\n\naún no hemos recibido el pago de la factura {no} ({amount}, vencimiento {due}). Le rogamos que transfiera el importe cuanto antes. Si ya ha pagado, ignore este mensaje.\n\nUn saludo,\n{company}" },
    quote: { subject: "Su presupuesto {no} de {company}", body: "Hola {name}:\n\ngracias por su consulta. Adjuntamos el presupuesto {no} por importe de {amount}.\n\nUn saludo,\n{company}" },
    orderConfirmation: { subject: "Confirmación de pedido {no} de {company}", body: "Hola {name}:\n\ngracias por su pedido. Adjuntamos la confirmación {no} por importe de {amount}.\n\nUn saludo,\n{company}" },
    shipped: { subject: "Su pedido {no} ha sido enviado", body: "Hola {name}:\n\nsu pedido {no} está en camino. Número de seguimiento: {tracking}.\n\nUn saludo,\n{company}" },
  },
};

const fill = (s: string, p: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ""));

export function renderEmail(id: TemplateId, lang: Lang, p: Record<string, string | number>) {
  const t = T[lang][id];
  return { subject: fill(t.subject, p), text: fill(t.body, p) };
}

export const TEMPLATE_DICTS = T;

const COUNTRY_LANG: Record<string, Lang> = {
  DE: "de", AT: "de", CH: "de", LI: "de", GB: "en", IE: "en", US: "en", CA: "en", AU: "en", TR: "tr", CN: "zh", TW: "tw", HK: "tw",
  SA: "ar", AE: "ar", EG: "ar", JO: "ar", KW: "ar", QA: "ar", MA: "ar", RU: "ru", BY: "ru", KZ: "ru", ES: "es", MX: "es", AR: "es", CO: "es", CL: "es",
};
/** Alıcı dilini ülkeden tahmin eder; bilinmiyorsa firmanın dili. */
export const langForCountry = (country: string | undefined, fallback: Lang): Lang => COUNTRY_LANG[(country ?? "").toUpperCase()] ?? fallback;

const EXTRA: Record<Lang, string> = {
  de: "Mahngebühr: {fee}\nVerzugszinsen: {interest}", en: "Reminder fee: {fee}\nDefault interest: {interest}", tr: "Hatırlatma ücreti: {fee}\nGecikme faizi: {interest}",
  zh: "催款费用：{fee}\n逾期利息：{interest}", tw: "催款費用：{fee}\n逾期利息：{interest}", ar: "رسوم التذكير: {fee}\nفوائد التأخير: {interest}", ru: "Плата за напоминание: {fee}\nПроценты за просрочку: {interest}", es: "Gastos de reclamación: {fee}\nIntereses de demora: {interest}",
};
/** Hatırlatma e-postasına ücret/faiz satırı (yalnızca > 0 ise çağrılır). */
export const reminderExtra = (lang: Lang, fee: string, interest: string) => fill(EXTRA[lang], { fee, interest });

/** Ücret/faiz satırını, imza bloğundan (son iki satır) hemen önce ekler. */
export function withReminderExtra(text: string, lang: Lang, fee: string, interest: string) {
  const m = text.match(/\n\n[^\n]*\n[^\n]*$/);
  const extra = reminderExtra(lang, fee, interest);
  return m ? `${text.slice(0, m.index)}\n\n${extra}${m[0]}` : `${text}\n\n${extra}`;
}
