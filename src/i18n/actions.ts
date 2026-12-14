"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isLang } from "./config";
import { LANG_COOKIE } from "./server";

export async function setLang(fd: FormData) {
  const v = fd.get("lang");
  if (isLang(v)) (await cookies()).set(LANG_COOKIE, v, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  revalidatePath("/", "layout");
}
