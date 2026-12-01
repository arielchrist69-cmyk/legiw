import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Loader2, LogOut } from 'lucide-react';
import { AppShell } from './components/AppShell.tsx';
import { CreateCompanyModal } from './components/CreateCompanyModal.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LanguageToggle } from './components/LanguageToggle.tsx';
import { LegiwLogo } from './components/LegiwLogo.tsx';
import { Toast, type ToastMessage } from './components/Toast.tsx';
import { I18nProvider, useI18n } from './i18n/I18nContext.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { BillingPage } from './pages/BillingPage.tsx';
import { CannedResponsesPage } from './pages/CannedResponsesPage.tsx';
import { ClientsPage } from './pages/ClientsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { InboxPage } from './pages/InboxPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { PaymentReturnPage } from './pages/PaymentReturnPage.tsx';
import { PrivacyPage } from './pages/PrivacyPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { TeamPage } from './pages/TeamPage.tsx';
import { TicketsPage } from './pages/TicketsPage.tsx';
import { authApi, companiesApi } from './services/api.ts';
import type { AuthUser, Company, CompanyCurrency } from './types.ts';

function EmptyCompanySetup({
  user,
  onCreated,
  onLogout,
  onNotify,
}: {
  user: AuthUser;
  onCreated: (company: Company) => void;
  onLogout: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [sector, setSector] = useState('Services & E-commerce');
  const [currency, setCurrency] = useState<CompanyCurrency>('XOF');
  const [supportEmail, setSupportEmail] = useState(user.email);
  const [supportPhone, setSupportPhone] = useState('');
  const [ticketPrefix, setTicketPrefix] = useState('RD');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return;
    setSubmitting(true);
    try {
      const res = await companiesApi.create({
        name: name.trim(),
        sector: sector.trim() || 'Services & Commerce',
        currency,
        supportEmail: supportEmail.trim() || user.email,
        supportPhone: supportPhone.trim(),
        ticketPrefix: ticketPrefix.trim() || 'RD',
      });
      onCreated(res.company);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between p-4 sm:p-6">
      <div className="max-w-3xl w-full mx-auto flex items-center justify-between">
        <LegiwLogo label={t.brand} size="md" />
        <div className="flex items-center gap-3">
          <LanguageToggle />
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60"
          >
            <LogOut className="w-4 h-4" />
            <span>{t.nav.logout}</span>
          </button>
        </div>
      </div>

      <div className="max-w-lg w-full mx-auto my-8 bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <h1 className="font-display text-2xl font-bold text-slate-900">
          {t.companyCreate.title}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">{t.companyCreate.subtitle}</p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t.companyCreate.name}
            </label>
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              placeholder="Ex: Atlantique Support SARL"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.sector}
              </label>
              <input
                type="text"
                value={sector}
                onChange={(e) => setSector(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.currency}
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CompanyCurrency)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              >
                <option value="XOF">XOF (FCFA BCEAO)</option>
                <option value="XAF">XAF (FCFA BEAC)</option>
                <option value="EUR">EUR (€)</option>
                <option value="USD">USD ($)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.supportEmail}
              </label>
              <input
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.ticketPrefix}
              </label>
              <input
                type="text"
                maxLength={6}
                value={ticketPrefix}
                onChange={(e) => setTicketPrefix(e.target.value.toUpperCase())}
                className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t.companyCreate.supportPhone}
            </label>
            <input
              type="text"
              value={supportPhone}
              onChange={(e) => setSupportPhone(e.target.value)}
              placeholder="+228 90 00 00 00"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full px-4 py-2.5 min-h-[44px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
          >
            {submitting ? t.common.saving : t.companyCreate.submit}
          </button>
        </form>
      </div>

      <div />
    </div>
  );
}

function ReplyDeskRouter() {
  const { t } = useI18n();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string>('');
  const [authLoading, setAuthLoading] = useState(true);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [createCompanyOpen, setCreateCompanyOpen] = useState(false);

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToast({ id, type, text });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4500);
  }, []);

  useEffect(() => {
    let active = true;
    authApi
      .me()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setCompanies(res.companies);
        setActiveCompanyId((prev) =>
          res.companies.some((c) => c.id === prev) ? prev : res.companies[0]?.id || ''
        );
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setCompanies([]);
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const activeCompany = useMemo(
    () => companies.find((c) => c.id === activeCompanyId) || companies[0] || null,
    [companies, activeCompanyId]
  );

  const handleAuthSuccess = useCallback((nextUser: AuthUser, nextCompanies: Company[]) => {
    setUser(nextUser);
    setCompanies(nextCompanies);
    setActiveCompanyId(nextCompanies[0]?.id || '');
  }, []);

  const handleCompanyCreated = useCallback(
    (company: Company) => {
      setCompanies((prev) => [company, ...prev]);
      setActiveCompanyId(company.id);
      notify('success', `Entreprise "${company.name}" créée.`);
    },
    [notify]
  );

  const handleCompanyUpdated = useCallback((updated: Company) => {
    setCompanies((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  }, []);

  const handleLogout = useCallback(async () => {
    await authApi.logout();
    setUser(null);
    setCompanies([]);
    setActiveCompanyId('');
  }, []);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center gap-3 text-sm text-slate-600">
        <Loader2 className="w-5 h-5 animate-spin text-[#1D4ED8]" />
        <span>{t.common.loading}</span>
      </div>
    );
  }

  return (
    <>
      <Routes>
        <Route path="/" element={<LandingPage isAuthenticated={Boolean(user)} />} />
        <Route
          path="/auth"
          element={
            user ? (
              <Navigate to="/app/dashboard" replace />
            ) : (
              <AuthPage onAuthSuccess={handleAuthSuccess} />
            )
          }
        />
        <Route path="/privacy" element={<PrivacyPage isAuthenticated={Boolean(user)} />} />
        <Route
          path="/saspay/return"
          element={
            <PaymentReturnPage
              user={user}
              companies={companies}
              activeCompany={activeCompany}
              onCompanyUpdated={handleCompanyUpdated}
            />
          }
        />
        <Route
          path="/payment-return"
          element={
            <PaymentReturnPage
              user={user}
              companies={companies}
              activeCompany={activeCompany}
              onCompanyUpdated={handleCompanyUpdated}
            />
          }
        />

        <Route
          path="/app"
          element={
            !user ? (
              <Navigate to="/auth?mode=login" replace />
            ) : !activeCompany ? (
              <EmptyCompanySetup
                user={user}
                onCreated={handleCompanyCreated}
                onLogout={handleLogout}
                onNotify={notify}
              />
            ) : (
              <AppShell
                user={user}
                companies={companies}
                activeCompany={activeCompany}
                onSelectCompany={setActiveCompanyId}
                onOpenCreateCompany={() => setCreateCompanyOpen(true)}
                onLogout={handleLogout}
              />
            )
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route
            path="dashboard"
            element={
              activeCompany ? (
                <DashboardPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="inbox"
            element={
              activeCompany ? (
                <InboxPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="tickets"
            element={
              activeCompany ? (
                <TicketsPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="clients"
            element={
              activeCompany ? (
                <ClientsPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="canned"
            element={
              activeCompany ? (
                <CannedResponsesPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="team"
            element={
              activeCompany ? (
                <TeamPage company={activeCompany} onNotify={notify} />
              ) : null
            }
          />
          <Route
            path="billing"
            element={
              user && activeCompany ? (
                <BillingPage
                  user={user}
                  company={activeCompany}
                  onCompanyUpdated={handleCompanyUpdated}
                  onNotify={notify}
                />
              ) : null
            }
          />
          <Route
            path="settings"
            element={
              user && activeCompany ? (
                <SettingsPage
                  user={user}
                  company={activeCompany}
                  onCompanyUpdated={handleCompanyUpdated}
                  onUserUpdated={setUser}
                  onNotify={notify}
                />
              ) : null
            }
          />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {user && (
        <CreateCompanyModal
          open={createCompanyOpen}
          onClose={() => setCreateCompanyOpen(false)}
          onCreated={handleCompanyCreated}
          onNotify={notify}
          defaultEmail={user.email}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <I18nProvider>
        <BrowserRouter>
          <ReplyDeskRouter />
        </BrowserRouter>
      </I18nProvider>
    </ErrorBoundary>
  );
}
