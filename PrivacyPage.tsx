import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { LanguageToggle } from '../components/LanguageToggle.tsx';
import { useI18n } from '../i18n/I18nContext.tsx';

export function PrivacyPage({ isAuthenticated }: { isAuthenticated: boolean }) {
  const { t } = useI18n();

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to={isAuthenticated ? '/app/dashboard' : '/'}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t.common.back}</span>
          </Link>
          <LanguageToggle />
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
        <h1 className="font-display text-3xl font-bold text-slate-900">{t.privacy.title}</h1>
        <p className="mt-2 text-sm text-slate-500">{t.privacy.updated}</p>

        <div className="mt-8 space-y-6">
          {t.privacy.sections.map((section) => (
            <section
              key={section.heading}
              className="bg-white border border-slate-200 rounded-xl p-6"
            >
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {section.heading}
              </h2>
              <p className="mt-2 text-sm sm:text-base text-slate-600 leading-relaxed">
                {section.body}
              </p>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
