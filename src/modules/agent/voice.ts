import type { Lang } from "../../i18n/config";

/** Tarayıcı konuşma tanıma/sentez dil etiketleri. */
export const SPEECH_LANG: Record<Lang, string> = { de: "de-DE", en: "en-US", tr: "tr-TR", zh: "zh-CN", tw: "zh-TW", ar: "ar-SA", ru: "ru-RU", es: "es-ES" };

const YES: Record<Lang, string[]> = {
  de: ["ja", "ja bitte", "bestätigen", "bestätige", "okay", "ok", "mach das", "mach es", "genau"],
  en: ["yes", "yes please", "confirm", "okay", "ok", "do it", "go ahead", "confirmed"],
  tr: ["evet", "onayla", "onaylıyorum", "tamam", "olur", "yap", "evet lütfen"],
  zh: ["是", "是的", "好", "好的", "确认", "确定", "可以", "执行"],
  tw: ["是", "是的", "好", "好的", "確認", "確定", "可以", "執行"],
  ar: ["نعم", "أكد", "تأكيد", "موافق", "تمام", "نفذ", "أجل"],
  ru: ["да", "подтверждаю", "подтвердить", "ок", "хорошо", "давай", "выполняй", "да пожалуйста"],
  es: ["sí", "si", "confirmar", "confirmo", "vale", "de acuerdo", "hazlo", "sí por favor"],
};
const NO: Record<Lang, string[]> = {
  de: ["nein", "abbrechen", "ablehnen", "stopp", "stop", "nicht", "lieber nicht"],
  en: ["no", "cancel", "reject", "stop", "don't", "dont", "nope"],
  tr: ["hayır", "hayir", "iptal", "reddet", "vazgeç", "durdur", "yapma"],
  zh: ["不", "否", "不要", "取消", "拒绝", "停止"],
  tw: ["不", "否", "不要", "取消", "拒絕", "停止"],
  ar: ["لا", "ارفض", "رفض", "إلغاء", "الغاء", "توقف"],
  ru: ["нет", "отмена", "отклонить", "стоп", "не надо", "отменить"],
  es: ["no", "cancelar", "rechazar", "para", "detente", "mejor no"],
};

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Konuşma metnini onay/red olarak yorumlar. Bilinçli olarak SIKI: tüm söz, bilinen kısa ifadelerden biri olmalı
 * ("ja, aber erst die Rechnung für 1043" onay SAYILMAZ). Belirsizse null → kullanıcı butonla karar verir.
 */
export function parseVoiceDecision(text: string, lang: Lang): "approve" | "reject" | null {
  const t = norm(text);
  if (!t) return null;
  if (NO[lang].map(norm).includes(t)) return "reject";
  if (YES[lang].map(norm).includes(t)) return "approve";
  return null;
}
