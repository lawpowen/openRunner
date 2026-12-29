import type { Locale } from '@openrunner/core';
import { en, type TranslationDict, type TranslationKey } from './en';
import { zhCN } from './zh-CN';

export type { TranslationDict, TranslationKey };
export { en, zhCN };

export type TranslationVars = Record<string, string | number>;

const DICTIONARIES: Record<Locale, TranslationDict> = {
  en,
  'zh-CN': zhCN,
};

export function getDictionary(locale: Locale): TranslationDict {
  return DICTIONARIES[locale] ?? en;
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  vars?: TranslationVars,
): string {
  const dict = getDictionary(locale);
  const template = dict[key] ?? en[key] ?? key;

  if (!vars) {
    return template;
  }

  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) => {
    const value = vars[token];
    return value !== undefined ? String(value) : `{{${token}}}`;
  });
}

export function createTranslator(locale: Locale) {
  return (key: TranslationKey, vars?: TranslationVars): string =>
    translate(locale, key, vars);
}
