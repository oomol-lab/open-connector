import type { Locale, LocaleLang } from "@embra/i18n";

import { I18n, detectLang } from "@embra/i18n";
import en from "./locales/en.json";

export type AppLang = "en" | "zh-CN" | "zh-TW" | "ja" | "ru" | "fr";

export const supportedLangs = ["en", "zh-CN", "zh-TW", "ja", "ru", "fr"] as const satisfies readonly AppLang[];
export const langStorageKey = "oomol-connect.lang";

const localeLoaders: Record<Exclude<AppLang, "en">, () => Promise<{ default: Locale }>> = {
  "zh-CN": () => import("./locales/zh-CN.json"),
  "zh-TW": () => import("./locales/zh-TW.json"),
  "ja": () => import("./locales/ja.json"),
  "ru": () => import("./locales/ru.json"),
  "fr": () => import("./locales/fr.json"),
};

async function fetchLocale(lang: LocaleLang): Promise<Locale> {
  if (lang === "en") {
    return en;
  }
  const loader = localeLoaders[lang as Exclude<AppLang, "en">];
  if (!loader) {
    return en;
  }
  return (await loader()).default;
}

/**
 * Load only English eagerly and code-split the remaining 5 locales so the entry
 * bundle stays small. Non-English users fetch only their active locale chunk.
 */
export async function loadAppI18n(initialLang: AppLang): Promise<I18n> {
  if (initialLang === "en") {
    return new I18n("en", { en }, { fallback: "en", fetcher: fetchLocale });
  }
  const activeLocale = await fetchLocale(initialLang);
  return new I18n(initialLang, { en, [initialLang]: activeLocale }, { fallback: "en", fetcher: fetchLocale });
}

export function resolveInitialLang(input: { storedLang: string | null; detectedLang: string | null }): AppLang {
  return toAppLang(input.storedLang) ?? matchAppLang(input.detectedLang) ?? "en";
}

export function readInitialLang(storage: Storage | undefined = globalThis.localStorage): AppLang {
  return resolveInitialLang({
    storedLang: storage?.getItem(langStorageKey) ?? null,
    detectedLang: detectLang(),
  });
}

export function persistLang(lang: LocaleLang, storage: Storage | undefined = globalThis.localStorage): void {
  const appLang = toAppLang(lang);
  if (appLang) {
    storage?.setItem(langStorageKey, appLang);
  }
}

function toAppLang(value: string | null): AppLang | undefined {
  return supportedLangs.find((lang) => lang === value);
}

// Regions and scripts that write Chinese in Traditional characters.
const traditionalChineseSubtags = new Set(["tw", "hk", "mo", "hant"]);

function matchAppLang(value: string | null): AppLang | undefined {
  if (!value) {
    return undefined;
  }
  const locale = value.toLowerCase();
  const subtags = locale.split("-");
  // Chinese cannot be matched on a prefix: zh-HK and zh-Hant-TW are Traditional,
  // zh-Hans-CN and zh-SG are Simplified. Same split as the OAuth completion page.
  // An explicit script wins over the region, so zh-Hans-HK stays Simplified.
  if (subtags[0] === "zh") {
    if (subtags.includes("hans")) {
      return "zh-CN";
    }
    return subtags.some((subtag) => traditionalChineseSubtags.has(subtag)) ? "zh-TW" : "zh-CN";
  }
  return supportedLangs.find((lang) => locale.startsWith(lang.toLowerCase()));
}
