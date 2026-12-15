import type { SupportedLanguage } from '../src/app/common/app-state';

// The renderer can select a locale, but it cannot supply native dialog text or
// a path to load. Only the selected language and the English fallback are read.
const bundledMessages: Record<SupportedLanguage, () => Record<string, string>> = {
  ar: () => require('../i18n/ar.json').SYSTEM,
  bn: () => require('../i18n/bn.json').SYSTEM,
  cs: () => require('../i18n/cs.json').SYSTEM,
  de: () => require('../i18n/de.json').SYSTEM,
  en: () => require('../i18n/en.json').SYSTEM,
  es: () => require('../i18n/es.json').SYSTEM,
  fr: () => require('../i18n/fr.json').SYSTEM,
  hi: () => require('../i18n/hi.json').SYSTEM,
  it: () => require('../i18n/it.json').SYSTEM,
  ja: () => require('../i18n/ja.json').SYSTEM,
  ko: () => require('../i18n/ko.json').SYSTEM,
  ms: () => require('../i18n/ms.json').SYSTEM,
  nl: () => require('../i18n/nl.json').SYSTEM,
  pl: () => require('../i18n/pl.json').SYSTEM,
  pt: () => require('../i18n/pt.json').SYSTEM,
  ru: () => require('../i18n/ru.json').SYSTEM,
  tr: () => require('../i18n/tr.json').SYSTEM,
  uk: () => require('../i18n/uk.json').SYSTEM,
  vi: () => require('../i18n/vi.json').SYSTEM,
  zh: () => require('../i18n/zh.json').SYSTEM,
};

const english = bundledMessages.en();

// main-ipc retains this reference for the lifetime of the window.
export const systemMessages = { ...english };

// Native prompts interpolate only main-process counts. Keep paths on their
// own lines, outside translated templates and behind pathForNativeDialog.
export function formatSystemCounts(message: string, counts: Record<string, number>): string {
  return message.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(counts[name]));
}

export function setSystemLanguage(language: unknown): boolean {
  if (typeof language !== 'string' || !Object.hasOwn(bundledMessages, language)) {
    return false;
  }
  const messages = bundledMessages[language as SupportedLanguage]();
  Object.assign(systemMessages, english, messages);
  return true;
}
