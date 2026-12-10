import { setLang } from "./actions";
import { LANGS, LANG_NAMES, type Lang } from "./config";

export function LangSwitcher({ lang, label }: { lang: Lang; label: string }) {
  return (
    <form action={setLang} className="lang">
      <span>{label}</span>
      {LANGS.map((l) => (
        <button key={l} name="lang" value={l} className={l === lang ? "on" : ""} type="submit">{LANG_NAMES[l]}</button>
      ))}
    </form>
  );
}
