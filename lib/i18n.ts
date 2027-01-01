/**
 * Aftersee i18n — React bindings over the React-free core.
 *
 * Usage:
 *   import { t, useLocale } from "@/lib/i18n";
 *   t("welcome.start")                       // current locale
 *   t("welcome.watching", { count: 13 })     // {name} interpolation
 *
 * React:
 *   const { locale, t, setLocale } = useLocale();
 *
 * Dictionaries, locale detection and persistence live in `lib/i18n-core.ts`;
 * this file re-exports the whole public API and adds the React hook plus
 * `document.documentElement.lang` syncing for Aftersee-owned pages.
 *
 * Add keys to `en` in `lib/i18n-core.ts`, then matching keys to zhHant /
 * zhHans. The `Record<keyof typeof en, string>` annotations make a missing
 * key a compile error, so TypeScript is the translation coverage check.
 */

import { useMemo, useSyncExternalStore } from "react";
import {
  getLocale,
  setLocale,
  subscribe,
  syncDocumentLang,
  translate,
  type Locale,
  type MessageKey,
  type TranslateVars,
} from "./i18n-core";

export * from "./i18n-core";

export interface LocaleContext {
  locale: Locale;
  t: (key: MessageKey, vars?: TranslateVars) => string;
  setLocale: (locale: Locale) => Promise<void>;
}

/** React hook: re-renders on locale change and exposes a locale-bound `t`. */
export function useLocale(): LocaleContext {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale);
  return useMemo<LocaleContext>(
    () => ({
      locale,
      t: (key, vars) => translate(locale, key, vars),
      setLocale,
    }),
    [locale],
  );
}

// Keep `document.documentElement.lang` right from the first render and on
// every later locale change. Only pages that import this React-facing module
// touch the page language — content scripts never mutate the host page's lang.
syncDocumentLang(getLocale());
subscribe(() => syncDocumentLang(getLocale()));
