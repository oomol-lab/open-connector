import type { AppLang } from "./i18n-runtime";
import type { Locales } from "@embra/i18n";

import { I18n } from "@embra/i18n";
import en from "./locales/en.json";
import fr from "./locales/fr.json";
import ja from "./locales/ja.json";
import ru from "./locales/ru.json";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";

export type { AppLang } from "./i18n-runtime";
export {
  langStorageKey,
  loadAppI18n,
  persistLang,
  readInitialLang,
  resolveInitialLang,
  supportedLangs,
} from "./i18n-runtime";

const locales = {
  en,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  ja,
  ru,
  fr,
} satisfies Locales;

export function createAppI18n(initialLang: AppLang): I18n {
  return new I18n(initialLang, locales, { fallback: "en" });
}
