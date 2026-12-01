import { createContext, useContext, useState, type ReactNode } from 'react';
import { getTranslation, type TranslationDict } from './translations.ts';
import type { Language } from '../types.ts';

interface I18nContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: TranslationDict;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLanguage(): Language {
  try {
    const saved = window.localStorage.getItem('replydesk_lang');
    if (saved === 'en' || saved === 'fr') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'fr';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(readInitialLanguage);
  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
    try {
      window.localStorage.setItem('replydesk_lang', lang);
    } catch {
      // Ignore storage errors
    }
  };

  const t = getTranslation(language);

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
