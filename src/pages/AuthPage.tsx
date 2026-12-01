import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Sparkles } from 'lucide-react';
import { LanguageToggle } from '../components/LanguageToggle.tsx';
import { LegiwLogo } from '../components/LegiwLogo.tsx';
import { useI18n } from '../i18n/I18nContext.tsx';
import { authApi, type DemoAccountPublic } from '../services/api.ts';
import type { AuthUser, Company } from '../types.ts';

export function AuthPage({
  onAuthSuccess,
}: {
  onAuthSuccess: (user: AuthUser, companies: Company[]) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'register' ? 'register' : 'login';

  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleTitle, setRoleTitle] = useState('Responsable Support');
  const [companyName, setCompanyName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccountPublic[]>([]);
  const [demoLoadingKey, setDemoLoadingKey] = useState<string | null>(null);

  useEffect(() => {
    authApi
      .getDemoAccounts()
      .then((res) => setDemoAccounts(res.accounts))
      .catch(() => setDemoAccounts([]));
  }, []);

  const handleFastDemoLogin = async (key: string) => {
    setError('');
    setDemoLoadingKey(key);
    try {
      const res = await authApi.demoLogin(key);
      onAuthSuccess(res.user, res.companies);
      navigate('/app/dashboard', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connexion démo impossible.');
    } finally {
      setDemoLoadingKey(null);
    }
  };

  const handleEphemeralDemo = async () => {
    setError('');
    setDemoLoadingKey('ephemeral');
    try {
      const res = await authApi.demo();
      onAuthSuccess(res.user, res.companies);
      navigate('/app/dashboard', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Génération démo éphémère impossible.');
    } finally {
      setDemoLoadingKey(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (mode === 'login') {
        const res = await authApi.login({
          email: email.trim(),
          password,
        });
        onAuthSuccess(res.user, res.companies);
        navigate('/app/dashboard', { replace: true });
      } else {
        const res = await authApi.register({
          email: email.trim(),
          password,
          fullName: fullName.trim(),
          companyName: companyName.trim() || undefined,
          roleTitle: roleTitle.trim() || undefined,
        });
        onAuthSuccess(res.user, res.companies);
        navigate('/app/dashboard', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentification impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between p-4 sm:p-6">
      <div className="max-w-5xl w-full mx-auto flex items-center justify-between">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{t.auth.backHome}</span>
        </Link>
        <LanguageToggle />
      </div>

      <div className="max-w-5xl w-full mx-auto my-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Instant Demo Workspaces */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 shadow-xs">
          <div className="flex items-center gap-2 mb-3">
            <span className="inline-flex items-center justify-center p-1.5 rounded-lg bg-blue-50 text-[#1D4ED8]">
              <Sparkles className="w-5 h-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Espaces de Démonstration 1-Clic</h2>
              <p className="text-xs text-slate-500">Testez instantanément sans créer de compte ni carte bancaire</p>
            </div>
          </div>

          <p className="text-xs text-slate-600 mb-4 bg-slate-50 border border-slate-200 rounded-lg p-2.5 leading-relaxed">
            <strong className="text-slate-800">Isolation stricte :</strong> Deux entreprises indépendantes tournant sur PostgreSQL. Les agents et propriétaires ne voient que les données de leur propre organisation.
          </p>

          <div className="space-y-4">
            {/* Enterprise 1: Atelier Digital Express */}
            <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/60">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <span>Atelier Digital Express</span>
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">XAF · Pro</span>
                  </h3>
                  <p className="text-xs text-slate-500">E-commerce & Impression (Douala) · 4 clients, 4 tickets</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                <button
                  type="button"
                  disabled={demoLoadingKey !== null}
                  onClick={() => handleFastDemoLogin('atelier_owner')}
                  className="w-full text-left p-2.5 rounded-md bg-white border border-slate-200 hover:border-blue-400 hover:shadow-xs transition-all text-xs group"
                >
                  <div className="font-semibold text-slate-900 group-hover:text-blue-700 flex items-center justify-between">
                    <span>Ariel Christ</span>
                    {demoLoadingKey === 'atelier_owner' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                    ) : (
                      <span className="text-[10px] bg-blue-50 text-blue-700 px-1.5 py-0.2 rounded font-medium">Owner</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">demo.admin@replydesk.app</div>
                </button>

                <button
                  type="button"
                  disabled={demoLoadingKey !== null}
                  onClick={() => handleFastDemoLogin('atelier_agent')}
                  className="w-full text-left p-2.5 rounded-md bg-white border border-slate-200 hover:border-blue-400 hover:shadow-xs transition-all text-xs group"
                >
                  <div className="font-semibold text-slate-900 group-hover:text-blue-700 flex items-center justify-between">
                    <span>Sarah Kamga</span>
                    {demoLoadingKey === 'atelier_agent' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                    ) : (
                      <span className="text-[10px] bg-emerald-50 text-emerald-700 px-1.5 py-0.2 rounded font-medium">Agent</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">demo.agent@replydesk.app</div>
                </button>
              </div>
            </div>

            {/* Enterprise 2: Sahel Logistics & Tech */}
            <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/60">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <span>Sahel Logistics &amp; Tech</span>
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">XOF · Enterprise</span>
                  </h3>
                  <p className="text-xs text-slate-500">Transport & Fret (Dakar) · 3 clients, 3 tickets</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                <button
                  type="button"
                  disabled={demoLoadingKey !== null}
                  onClick={() => handleFastDemoLogin('sahel_owner')}
                  className="w-full text-left p-2.5 rounded-md bg-white border border-slate-200 hover:border-purple-400 hover:shadow-xs transition-all text-xs group"
                >
                  <div className="font-semibold text-slate-900 group-hover:text-purple-700 flex items-center justify-between">
                    <span>Ibrahim Traoré</span>
                    {demoLoadingKey === 'sahel_owner' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
                    ) : (
                      <span className="text-[10px] bg-purple-50 text-purple-700 px-1.5 py-0.2 rounded font-medium">Owner</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">demo.sahel@replydesk.app</div>
                </button>

                <button
                  type="button"
                  disabled={demoLoadingKey !== null}
                  onClick={() => handleFastDemoLogin('sahel_agent')}
                  className="w-full text-left p-2.5 rounded-md bg-white border border-slate-200 hover:border-purple-400 hover:shadow-xs transition-all text-xs group"
                >
                  <div className="font-semibold text-slate-900 group-hover:text-purple-700 flex items-center justify-between">
                    <span>Fatou Diallo</span>
                    {demoLoadingKey === 'sahel_agent' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
                    ) : (
                      <span className="text-[10px] bg-emerald-50 text-emerald-700 px-1.5 py-0.2 rounded font-medium">Agent</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">demo.sahel.agent@replydesk.app</div>
                </button>
              </div>
            </div>

            {/* Ephemeral Workspace */}
            <button
              type="button"
              disabled={demoLoadingKey !== null}
              onClick={handleEphemeralDemo}
              className="w-full py-2.5 px-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50/50 text-xs text-slate-700 font-medium transition-colors flex items-center justify-center gap-2"
            >
              {demoLoadingKey === 'ephemeral' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-blue-600" />
              )}
              <span>Générer un nouvel espace démo vierge éphémère</span>
            </button>
          </div>
        </div>

        {/* Right Column: Custom Auth */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 sm:p-8 shadow-xs">
          <div className="mb-6">
            <LegiwLogo label={t.brand} size="sm" />
            <h1 className="mt-3 font-display text-2xl font-bold text-slate-900">
              {mode === 'login' ? t.auth.loginTitle : t.auth.registerTitle}
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">{t.auth.subtitle}</p>
          </div>

          {/* Mode Switcher */}
          <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-lg mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.auth.loginTab}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'register'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.auth.registerTab}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.auth.fullName}
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                    placeholder="Amina Kouassi"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.auth.companyName}
                    </label>
                    <input
                      type="text"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                      placeholder="Horizon Express"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.auth.roleTitle}
                    </label>
                    <input
                      type="text"
                      value={roleTitle}
                      onChange={(e) => setRoleTitle(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.auth.email}
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                placeholder="equipe@entreprise.com"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.auth.password}
              </label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{mode === 'login' ? t.auth.submitLogin : t.auth.submitRegister}</span>
            </button>
          </form>
        </div>
      </div>

      <p className="text-center text-xs text-slate-500">
        {t.brand} ·{' '}
        <Link to="/privacy" className="hover:text-slate-900 underline underline-offset-2">
          {t.landing.footerPrivacy}
        </Link>
      </p>
    </div>
  );
}
