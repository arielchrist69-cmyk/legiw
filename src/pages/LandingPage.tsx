import { Link } from 'react-router-dom';
import { ArrowRight, Check, ShieldCheck } from 'lucide-react';
import { LanguageToggle } from '../components/LanguageToggle.tsx';
import { LegiwLogo } from '../components/LegiwLogo.tsx';
import { useI18n } from '../i18n/I18nContext.tsx';
import heroOperationsImg from '../assets/images/replydesk_hero_operations_1795609716531.jpg';
import teamCollabImg from '../assets/images/replydesk_team_collaboration_1795609717893.jpg';

const PUBLIC_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    audienceFr: 'Pour démarrer et structurer votre support',
    audienceEn: 'For early-stage teams starting out',
    priceXaf: '0 XOF',
    priceEur: '0 EUR',
    limitsFr: ['2 agents inclus', 'Jusqu’à 150 clients', 'Email & Chat Web', 'Historique 30 jours'],
    limitsEn: ['2 agents included', 'Up to 150 clients', 'Email & Web Chat', '30-day history'],
  },
  {
    id: 'pro',
    name: 'Pro',
    audienceFr: 'Pour les équipes en croissance multicanale',
    audienceEn: 'For growing multichannel teams',
    priceXaf: '15 000 XOF',
    priceEur: '24 EUR',
    limitsFr: ['10 agents inclus', 'Clients illimités', 'WhatsApp, Email, Web & Téléphone', 'Historique illimité · Règles SLA'],
    limitsEn: ['10 agents included', 'Unlimited clients', 'WhatsApp, Email, Web & Phone', 'Unlimited history · SLA rules'],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    audienceFr: 'Pour les opérations multi-entreprises',
    audienceEn: 'For multi-entity operations',
    priceXaf: '45 000 XOF',
    priceEur: '69 EUR',
    limitsFr: ['Agents illimités', 'Multi-entités illimitées', 'Tous canaux + Webhooks API', 'Support prioritaire dédié 24/7'],
    limitsEn: ['Unlimited agents', 'Unlimited entities', 'All channels + API Webhooks', '24/7 dedicated priority support'],
  },
];

export function LandingPage({ isAuthenticated }: { isAuthenticated: boolean }) {
  const { t, language } = useI18n();

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900">
      {/* Top Bar Contract: 3 zones (Brand | 4 nav links | 1 primary action) */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/" className="whitespace-nowrap shrink-0">
            <LegiwLogo label={t.brand} size="md" />
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#capabilities"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {t.landing.navFeatures}
            </a>
            <a
              href="#workflow"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {t.landing.navWorkflow}
            </a>
            <a
              href="#pricing"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {t.landing.navPricing}
            </a>
            <a
              href="#security"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {t.landing.navSecurity}
            </a>
          </nav>

          <div className="shrink-0">
            <Link
              to={isAuthenticated ? '/app/dashboard' : '/auth?mode=register'}
              className="inline-flex items-center justify-center px-4 py-2 min-h-[40px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
            >
              {isAuthenticated ? t.landing.ctaOpenApp : t.landing.ctaStart}
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* Hero Split */}
        <section className="max-w-[1200px] mx-auto px-4 sm:px-6 pt-12 pb-16 lg:pt-16 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between py-2">
              <div>
                <p className="text-sm font-medium text-[#1D4ED8]">{t.landing.heroKicker}</p>
                <h1
                  className="mt-4 font-display font-bold tracking-tight text-slate-900 leading-[1.1] text-balance"
                  style={{ fontSize: 'clamp(2.25rem, 3.8vw, 3.35rem)' }}
                >
                  {t.landing.heroTitle}
                </h1>
                <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                  {t.landing.heroSubtitle}
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <Link
                    to={isAuthenticated ? '/app/dashboard' : '/auth?mode=register'}
                    className="inline-flex items-center gap-2 px-5 py-3 min-h-[44px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>{isAuthenticated ? t.landing.ctaOpenApp : t.landing.ctaStart}</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                  {!isAuthenticated && (
                    <Link
                      to="/auth"
                      className="inline-flex items-center gap-1.5 px-4 py-3 min-h-[44px] rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0"
                    >
                      <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      <span>Démo 1-clic (Gratuit)</span>
                    </Link>
                  )}
                  {!isAuthenticated && (
                    <Link
                      to="/auth?mode=login"
                      className="inline-flex items-center px-4 py-3 min-h-[44px] rounded-lg bg-white border border-slate-200 text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {t.landing.ctaSignIn}
                    </Link>
                  )}
                </div>
              </div>

              <div className="mt-10 pt-6 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
                <div className="flex flex-wrap items-center gap-2">
                  <span>WhatsApp</span>
                  <span aria-hidden="true">·</span>
                  <span>Email</span>
                  <span aria-hidden="true">·</span>
                  <span>MTN MoMo &amp; Orange Money</span>
                  <span aria-hidden="true">·</span>
                  <span>Wave &amp; Cards</span>
                </div>
                <LanguageToggle />
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[280px] sm:min-h-[360px] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <img
                  src={heroOperationsImg}
                  alt={t.landing.heroAlt}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="capabilities" className="bg-white border-y border-slate-200 py-16 lg:py-24">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
                {t.landing.capSectionTitle}
              </h2>
              <p className="mt-3 text-base text-slate-600 leading-relaxed">
                {t.landing.capSectionSub}
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="md:col-span-2 bg-[#F8FAFC] border border-slate-200 rounded-xl p-6 sm:p-8">
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {t.landing.caps[0].index} {t.landing.caps[0].title}
                </h3>
                <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                  {t.landing.caps[0].desc}
                </p>
              </div>

              <div className="bg-[#F8FAFC] border border-slate-200 rounded-xl p-6 sm:p-8">
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {t.landing.caps[1].index} {t.landing.caps[1].title}
                </h3>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  {t.landing.caps[1].desc}
                </p>
              </div>

              <div className="bg-[#F8FAFC] border border-slate-200 rounded-xl p-6 sm:p-8">
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {t.landing.caps[2].index} {t.landing.caps[2].title}
                </h3>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  {t.landing.caps[2].desc}
                </p>
              </div>

              <div className="md:col-span-2 bg-[#F8FAFC] border border-slate-200 rounded-xl p-6 sm:p-8">
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {t.landing.caps[3].index} {t.landing.caps[3].title}
                </h3>
                <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                  {t.landing.caps[3].desc}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Operations / Workflow Split */}
        <section id="workflow" className="max-w-[1200px] mx-auto px-4 sm:px-6 py-16 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-6">
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <img
                  src={teamCollabImg}
                  alt={t.landing.workflowAlt}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
            <div className="lg:col-span-6">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
                {t.landing.workflowTitle}
              </h2>
              <p className="mt-4 text-base text-slate-600 leading-relaxed">
                {t.landing.workflowBody}
              </p>
              <div className="mt-8 grid grid-cols-2 gap-6 pt-6 border-t border-slate-200">
                <div>
                  <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900">4</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {language === 'fr' ? 'Canaux unifiés par entreprise' : 'Unified channels per workspace'}
                  </p>
                </div>
                <div>
                  <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900">HMAC-SHA256</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {language === 'fr' ? 'Validation cryptographique SASPAY' : 'Cryptographic SASPAY verification'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Pricing Plans matching Backend SASPAY_PLANS */}
        <section id="pricing" className="bg-white border-y border-slate-200 py-16 lg:py-24">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
                {t.landing.pricingTitle}
              </h2>
              <p className="mt-3 text-base text-slate-600 leading-relaxed">
                {t.landing.pricingSubtitle}
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
              {PUBLIC_PLANS.map((plan) => {
                const limits = language === 'fr' ? plan.limitsFr : plan.limitsEn;
                const audience = language === 'fr' ? plan.audienceFr : plan.audienceEn;
                const isPro = plan.id === 'pro';
                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl p-6 sm:p-7 flex flex-col justify-between border ${
                      isPro
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-[#F8FAFC] text-slate-900 border-slate-200'
                    }`}
                  >
                    <div>
                      <h3 className="font-display text-xl font-semibold">{plan.name}</h3>
                      <p className={`mt-1.5 text-sm ${isPro ? 'text-slate-300' : 'text-slate-600'}`}>
                        {audience}
                      </p>

                      <div className="mt-6 flex items-baseline gap-2">
                        <span className="font-mono tabular-nums text-3xl font-bold">
                          {plan.priceXaf}
                        </span>
                        <span className={`text-sm ${isPro ? 'text-slate-300' : 'text-slate-500'}`}>
                          {t.landing.pricingMonth}
                        </span>
                      </div>
                      <p className={`mt-1 text-xs font-mono tabular-nums ${isPro ? 'text-slate-400' : 'text-slate-500'}`}>
                        {plan.priceEur} {t.landing.pricingMonth}
                      </p>

                      <ul className="mt-6 space-y-2.5 text-sm">
                        {limits.map((lim) => (
                          <li key={lim} className="flex items-start gap-2.5">
                            <Check
                              className={`w-4 h-4 shrink-0 mt-0.5 ${
                                isPro ? 'text-blue-400' : 'text-[#1D4ED8]'
                              }`}
                            />
                            <span>{lim}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <Link
                      to={isAuthenticated ? '/app/billing' : '/auth?mode=register'}
                      className={`mt-8 w-full inline-flex items-center justify-center px-4 py-2.5 min-h-[42px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                        isPro
                          ? 'bg-[#1D4ED8] text-white hover:bg-blue-600'
                          : 'bg-white border border-slate-200 text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      {t.landing.pricingSelect}
                    </Link>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Security Assurance Section */}
        <section id="security" className="max-w-[1200px] mx-auto px-4 sm:px-6 py-16 lg:py-20">
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5">
              <div className="w-10 h-10 rounded-lg bg-slate-100 text-[#1D4ED8] flex items-center justify-center mb-4">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                {t.landing.securityTitle}
              </h2>
            </div>
            <ul className="lg:col-span-7 space-y-4 text-sm sm:text-base text-slate-700">
              {t.landing.securityPoints.map((pt) => (
                <li key={pt} className="flex items-start gap-3">
                  <Check className="w-4 h-4 text-[#16A34A] shrink-0 mt-1" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <footer className="bg-white border-t border-slate-200">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-slate-500">
          <div className="flex items-center gap-3">
            <LegiwLogo label={t.brand} size="sm" />
            <span aria-hidden="true">·</span>
            <span>© {new Date().getFullYear()} {t.landing.footerRights}</span>
          </div>
          <div className="flex items-center gap-6">
            <Link to="/privacy" className="hover:text-slate-900 transition-colors whitespace-nowrap">
              {t.landing.footerPrivacy}
            </Link>
            <LanguageToggle />
          </div>
        </div>
      </footer>
    </div>
  );
}
