// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import de from './de.json';
import zh from './zh.json';
import pt from './pt.json';
import ja from './ja.json';
import ko from './ko.json';
import ar from './ar.json';
import hi from './hi.json';
import tr from './tr.json';

const translations: Record<string, Record<string, string>> = { en, es, fr, de, zh, pt, ja, ko, ar, hi, tr };

export const LANGUAGES = [
  { code: 'en', label: 'English',    flag: '🇺🇸', dateFormat: 'MM/DD/YYYY' },
  { code: 'es', label: 'Español',    flag: '🇲🇽', dateFormat: 'DD/MM/YYYY' },
  { code: 'fr', label: 'Français',   flag: '🇫🇷', dateFormat: 'DD/MM/YYYY' },
  { code: 'de', label: 'Deutsch',    flag: '🇩🇪', dateFormat: 'DD.MM.YYYY' },
  { code: 'zh', label: '中文',        flag: '🇨🇳', dateFormat: 'YYYY/MM/DD' },
  { code: 'pt', label: 'Português',  flag: '🇧🇷', dateFormat: 'DD/MM/YYYY' },
  { code: 'ja', label: '日本語',      flag: '🇯🇵', dateFormat: 'YYYY/MM/DD' },
  { code: 'ko', label: '한국어',      flag: '🇰🇷', dateFormat: 'YYYY.MM.DD' },
  { code: 'ar', label: 'العربية',    flag: '🇸🇦', dateFormat: 'DD/MM/YYYY' },
  { code: 'hi', label: 'हिन्दी',     flag: '🇮🇳', dateFormat: 'DD/MM/YYYY' },
  { code: 'tr', label: 'Türkçe',     flag: '🇹🇷', dateFormat: 'DD.MM.YYYY' },
];

const SUPPORTED_CODES = new Set(LANGUAGES.map(l => l.code));

function detectBrowserLang(): string {
  const saved = localStorage.getItem('MORE_AI_LANGUAGE');
  if (saved && SUPPORTED_CODES.has(saved)) return saved;
  const browserLangs = navigator.languages ?? [navigator.language ?? 'en'];
  for (const bl of browserLangs) {
    const code = bl.split('-')[0].toLowerCase();
    if (SUPPORTED_CODES.has(code)) return code;
  }
  return 'en';
}

interface I18nContextValue {
  lang: string;
  setLang: (code: string) => void;
  t: (key: string, fallback?: string) => string;
  formatDate: (dateStr: string | null | undefined) => string;
  formatNumber: (num: number | null | undefined) => string;
  LANGUAGES: typeof LANGUAGES;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<string>(detectBrowserLang);

  const setLang = useCallback((code: string) => {
    setLangState(code);
    localStorage.setItem('MORE_AI_LANGUAGE', code);
  }, []);

  const t = useCallback((key: string, fallback?: string): string => {
    const dict = translations[lang] ?? translations.en;
    const enDict = translations.en;
    const resolvePath = (obj: Record<string, string>, path: string): string | undefined =>
      path.split('.').reduce<Record<string, string> | string | undefined>((o, i) =>
        o && typeof o === 'object' ? (o as Record<string, string>)[i] : undefined, obj) as string | undefined;

    return (
      dict[key] ??
      resolvePath(dict, key) ??
      enDict[key] ??
      resolvePath(enDict, key) ??
      fallback ??
      key
    );
  }, [lang]);

  const formatDate = useCallback((dateStr: string | null | undefined): string => {
    if (!dateStr) return '--';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      const info = LANGUAGES.find(l => l.code === lang) ?? LANGUAGES[0];
      if (info.dateFormat === 'DD/MM/YYYY') {
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      }
      if (info.dateFormat === 'DD.MM.YYYY') {
        return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
      }
      if (info.dateFormat === 'YYYY/MM/DD' || info.dateFormat === 'YYYY.MM.DD') {
        const sep = info.dateFormat.includes('/') ? '/' : '.';
        return `${d.getFullYear()}${sep}${String(d.getMonth() + 1).padStart(2, '0')}${sep}${String(d.getDate()).padStart(2, '0')}`;
      }
      return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    } catch { return dateStr; }
  }, [lang]);

  const formatNumber = useCallback((num: number | null | undefined): string => {
    if (num === null || num === undefined) return '--';
    try {
      const localeMap: Record<string, string> = {
        es: 'es-MX', fr: 'fr-FR', de: 'de-DE', zh: 'zh-CN', pt: 'pt-BR',
        ja: 'ja-JP', ko: 'ko-KR', ar: 'ar-SA', hi: 'hi-IN', tr: 'tr-TR', en: 'en-US',
      };
      return new Intl.NumberFormat(localeMap[lang] ?? 'en-US').format(num);
    } catch { return String(num); }
  }, [lang]);

  const value = useMemo<I18nContextValue>(() => ({
    lang, setLang, t, formatDate, formatNumber, LANGUAGES,
  }), [lang, setLang, t, formatDate, formatNumber]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useTranslation(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      lang: 'en',
      setLang: () => {},
      t: (key: string, fallback?: string) => (translations.en[key] ?? fallback ?? key),
      formatDate: (d) => d ?? '--',
      formatNumber: (n) => String(n ?? '--'),
      LANGUAGES,
    };
  }
  return ctx;
}

export default I18nProvider;

