import { useSyncExternalStore } from 'react';
import { messages, type Locale, type MessageKey } from './messages';

export type { Locale, MessageKey } from './messages';
export { LOCALES } from './messages';

const STORAGE_KEY = 'work-graph:locale';

interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface LocaleEnvironment {
  document?: { documentElement?: { lang?: string } };
  localStorage?: LocaleStorage;
  navigator?: { language?: string };
}

// This module is also imported by engine-side code (calc.ts is part of the server type check), so browser globals are
// read through a narrow structural view instead of relying on the DOM lib.
function environment(): LocaleEnvironment {
  return globalThis as LocaleEnvironment;
}

function isLocale(value: unknown): value is Locale {
  return value === 'zh' || value === 'en';
}

function detectLocale(): Locale {
  const env = environment();
  if (!env.document) return 'zh';
  try {
    const stored = env.localStorage?.getItem(STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // Storage can be unavailable; fall back to the browser language.
  }
  const language = env.navigator?.language ?? '';
  if (!language) return 'zh';
  // The first visit follows the browser: Chinese browsers get Chinese, everything else English.
  return language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

let currentLocale: Locale = detectLocale();
const listeners = new Set<() => void>();

function applyLocale(): void {
  const root = environment().document?.documentElement;
  if (root) root.lang = currentLocale === 'zh' ? 'zh-CN' : 'en';
}

applyLocale();

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  if (next === currentLocale || !isLocale(next)) return;
  currentLocale = next;
  try {
    environment().localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable; the choice still applies to this tab.
  }
  applyLocale();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, () => 'zh');
}

// Text lookup for code outside React (error constructors, pure helpers). `locale` is explicit for tests and
// callers that render for a specific language; the default reads the active locale at call time.
export function translate(
  key: MessageKey,
  params?: Record<string, string | number>,
  locale: Locale = currentLocale,
): string {
  let text = messages[locale][key];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

// Components call this at the top so they re-render when the language changes. `t` reads the active locale when it is
// called, so event handlers and callbacks never hold a stale translation.
export function useI18n(): { locale: Locale; setLocale: (next: Locale) => void; t: typeof translate } {
  const locale = useLocale();
  return { locale, setLocale, t: translate };
}
