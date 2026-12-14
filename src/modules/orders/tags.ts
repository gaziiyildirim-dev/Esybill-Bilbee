import { AppError } from "../core/errors";
export const MAX_TAGS = 10;
export const MAX_TAG_LEN = 30;

export const normalizeTag = (raw: string) => raw.replace(/[,;<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LEN);

/** Etiket ekler (büyük/küçük harf duyarsız tekrar yok). */
export function addTag(tags: string[], raw: string): string[] {
  const tag = normalizeTag(raw);
  if (!tag) throw new AppError("tag_invalid");
  if (tags.some((x) => x.toLowerCase() === tag.toLowerCase())) return tags;
  if (tags.length >= MAX_TAGS) throw new AppError("tag_limit", { max: MAX_TAGS });
  return [...tags, tag];
}
export const removeTag = (tags: string[], tag: string) => tags.filter((x) => x !== tag);
