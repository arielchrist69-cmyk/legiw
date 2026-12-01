import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Clock, Loader2, RefreshCw } from 'lucide-react';
import { LanguageToggle } from '../components/LanguageToggle.tsx';
import { LegiwLogo } from '../components/LegiwLogo.tsx';
import { useI18n } from '../i18n/I18nContext.tsx';
import { billingApi } from '../services/api.ts';
import type { AuthUser, Company, SasPayTransactionRecord } from '../types.ts';

export function PaymentReturnPage({
  user,
  companies,
  activeCompany,
  onCompanyUpdated,
}: {
  user: AuthUser | null;
  companies: Company[];
  activeCompany: Company | null;
  onCompanyUpdated: (company: Company) => void;
}) {
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const queryCompanyId = searchParams.get('company_id') || '';
  const querySessionId = searchParams.get('session_id') || '';

  const targetCompany =
    companies.find((c) => c.id === queryCompanyId) || activeCompany || companies[0] || null;

  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [latestTx, setLatestTx] = useState<SasPayTransactionRecord | null>(null);

  const checkServerStatus = useCallback(
    async (explicitSession?: string) => {
      if (!targetCompany) {
        setLoading(false);
        return;
      }
      setError('');
      setChecking(true);
      try {
        const statusRes = await billingApi.saspayStatus(targetCompany.id);
        const match =
          (explicitSession &&
            statusRes.transactions.find((tx) => tx.checkout_session_id === explicitSession)) ||
          statusRes.transactions[0] ||
          null;

        if (match && match.checkout_session_id && match.status === 'pending') {
          try {
            const verifyRes = await billingApi.verifySessionStatus(
              targetCompany.id,
              match.checkout_session_id
            );
            setLatestTx(verifyRes.transaction);
            if (verifyRes.company) {
              onCompanyUpdated(verifyRes.company);
            }
          } catch {
            // Keep DB transaction state if upstream SASPAY status endpoint isn't configured or unreachable
            setLatestTx(match);
          }
        } else {
          setLatestTx(match);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Vérification impossible.');
      } finally {
        setLoading(false);
        setChecking(false);
      }
    },
    [onCompanyUpdated, targetCompany]
  );

  useEffect(() => {
    if (!user || !targetCompany) {
      setLoading(false);
      return;
    }
    checkServerStatus(querySessionId || undefined);
  }, [user, targetCompany?.id, querySessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between p-4 sm:p-6">
      <div className="max-w-3xl w-full mx-auto flex items-center justify-between">
        <Link to="/" className="whitespace-nowrap shrink-0">
          <LegiwLogo label={t.brand} size="md" />
        </Link>
        <LanguageToggle />
      </div>

      <div className="max-w-xl w-full mx-auto my-8 bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <h1 className="font-display text-2xl font-bold text-slate-900">
          {t.paymentReturn.title}
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">{t.paymentReturn.subtitle}</p>

        {!user ? (
          <div className="mt-6 pt-6 border-t border-slate-200">
            <h2 className="font-display text-lg font-semibold text-slate-900">
              {t.paymentReturn.unauthTitle}
            </h2>
            <p className="mt-2 text-sm text-slate-600">{t.paymentReturn.unauthDesc}</p>
            <Link
              to="/auth?mode=login"
              className="mt-5 inline-flex items-center px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors"
            >
              {t.paymentReturn.goLogin}
            </Link>
          </div>
        ) : loading ? (
          <div className="mt-8 py-8 flex items-center justify-center gap-3 text-slate-600 text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-[#1D4ED8]" />
            <span>{t.paymentReturn.checking}</span>
          </div>
        ) : (
          <div className="mt-6 pt-6 border-t border-slate-200 space-y-5">
            {error && (
              <div className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {error}
              </div>
            )}

            {latestTx?.status === 'succeeded' ? (
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-[#16A34A] shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    {t.paymentReturn.confirmedTitle}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {latestTx.description} —{' '}
                    <span className="font-mono tabular-nums font-medium text-slate-900">
                      {latestTx.amount.toLocaleString('fr-FR')} {latestTx.currency}
                    </span>
                  </p>
                  {latestTx.subscription_end_at && (
                    <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                      Réf: {latestTx.reference} · Échéance:{' '}
                      {new Date(latestTx.subscription_end_at).toLocaleDateString()}
                    </p>
                  )}
                </div>
              </div>
            ) : latestTx?.status === 'failed' || latestTx?.status === 'cancelled' ? (
              <div className="flex items-start gap-3">
                <AlertCircle className="w-6 h-6 text-[#DC2626] shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    {t.paymentReturn.failedTitle}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {latestTx.failure_reason || latestTx.description}
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-3">
                <Clock className="w-6 h-6 text-[#D97706] shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    {t.paymentReturn.pendingTitle}
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                    {t.paymentReturn.pendingDesc}
                  </p>
                  {latestTx && (
                    <p className="mt-2 text-xs font-mono tabular-nums text-slate-500">
                      {latestTx.reference} · {latestTx.amount.toLocaleString('fr-FR')}{' '}
                      {latestTx.currency}
                    </p>
                  )}
                </div>
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center gap-3">
              {latestTx?.checkout_session_id && latestTx.status === 'pending' && (
                <button
                  type="button"
                  disabled={checking}
                  onClick={() => checkServerStatus(latestTx.checkout_session_id)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
                  <span>{t.paymentReturn.recheckBtn}</span>
                </button>
              )}
              <Link
                to="/app/billing"
                className="inline-flex items-center px-4 py-2.5 min-h-[42px] rounded-lg bg-white border border-slate-200 text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                {t.paymentReturn.backBilling}
              </Link>
              <Link
                to="/app/dashboard"
                className="inline-flex items-center px-4 py-2.5 min-h-[42px] rounded-lg text-slate-600 text-sm font-medium hover:text-slate-900 transition-colors whitespace-nowrap"
              >
                {t.paymentReturn.backDashboard}
              </Link>
            </div>
          </div>
        )}
      </div>

      <div />
    </div>
  );
}
