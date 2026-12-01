import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { billingApi, isSafeHttpsCheckoutUrl } from '../services/api.ts';
import type {
  AuthUser,
  Company,
  SasPayConfigStatus,
  SasPayCurrency,
  SasPayMethod,
  SasPayOperatorInfo,
  SasPayPlanInfo,
  SasPayTransactionRecord,
  SubscriptionRecord,
} from '../types.ts';

export function BillingPage({
  user,
  company,
  onCompanyUpdated,
  onNotify,
}: {
  user: AuthUser;
  company: Company;
  onCompanyUpdated: (company: Company) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<SasPayConfigStatus | null>(null);
  const [plans, setPlans] = useState<SasPayPlanInfo[]>([]);
  const [operators, setOperators] = useState<Record<SasPayMethod, SasPayOperatorInfo> | null>(null);
  const [transactions, setTransactions] = useState<SasPayTransactionRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);

  const [currency, setCurrency] = useState<SasPayCurrency>(
    company.currency === 'EUR' || company.currency === 'XAF' ? company.currency : 'XOF'
  );
  const [paymentMethod, setPaymentMethod] = useState<SasPayMethod>('card');
  const [country, setCountry] = useState('TG');
  const [billingEmail, setBillingEmail] = useState(company.support_email || user.email);
  const [customerPhone, setCustomerPhone] = useState(company.support_phone || '');

  const [submittingPlan, setSubmittingPlan] = useState<'pro' | 'enterprise' | null>(null);
  const [verifyingSessionId, setVerifyingSessionId] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  const canManageBilling = company.role === 'owner' || company.role === 'admin';

  const loadStatus = useCallback(async () => {
    if (!canManageBilling) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [statusRes, subRes] = await Promise.all([
        billingApi.saspayStatus(company.id),
        billingApi.subscriptions(company.id),
      ]);
      setConfig(statusRes.config);
      setPlans(statusRes.plans);
      setOperators(statusRes.operators);
      setTransactions(statusRes.transactions);
      setSubscriptions(subRes.subscriptions);
      onCompanyUpdated({
        ...company,
        plan: subRes.company.plan,
        plan_status: subRes.company.plan_status,
        next_billing_at: subRes.company.next_billing_at,
      });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Chargement facturation impossible.');
    } finally {
      setLoading(false);
    }
  }, [canManageBilling, company.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setBillingEmail(company.support_email || user.email);
    setCustomerPhone(company.support_phone || '');
    setCurrency(
      company.currency === 'EUR' || company.currency === 'XAF' ? company.currency : 'XOF'
    );
    loadStatus();
  }, [company.id, loadStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!canManageBilling) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">{t.billing.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{t.billing.subtitle}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
          La gestion des abonnements et des paiements SASPAY est réservée aux rôles Propriétaire et Administrateur.
        </div>
      </div>
    );
  }

  const handleCheckout = async (planId: 'pro' | 'enterprise') => {
    if (submitLockRef.current || submittingPlan) return;
    if (!billingEmail.trim()) {
      onNotify('error', 'Veuillez saisir une adresse email de facturation.');
      return;
    }

    submitLockRef.current = true;
    setSubmittingPlan(planId);
    try {
      const res = await billingApi.createCheckout(company.id, {
        txType: 'subscription',
        planId,
        currency,
        country: country.trim().toUpperCase() || 'TG',
        paymentMethod,
        customerPhone: customerPhone.trim(),
        customerEmail: billingEmail.trim(),
      });

      if (!res.checkoutUrl || !isSafeHttpsCheckoutUrl(res.checkoutUrl)) {
        throw new Error('URL de paiement SASPAY invalide.');
      }

      window.location.assign(res.checkoutUrl);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Initialisation SASPAY impossible.');
      setSubmittingPlan(null);
      submitLockRef.current = false;
    }
  };

  const handleVerifySession = async (sessionId: string) => {
    setVerifyingSessionId(sessionId);
    try {
      const res = await billingApi.verifySessionStatus(company.id, sessionId);
      if (res.company) {
        onCompanyUpdated(res.company);
      }
      await loadStatus();
      if (res.activated || res.transaction.status === 'succeeded') {
        onNotify('success', 'Paiement confirmé par le serveur et abonnement activé.');
      } else {
        onNotify(
          'success',
          `Statut vérifié côté serveur : ${t.common.txStatuses[res.transaction.status]}`
        );
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Vérification impossible.');
    } finally {
      setVerifyingSessionId(null);
    }
  };

  const formatPlanPrice = (plan: SasPayPlanInfo) => {
    if (plan.id === 'starter') return currency === 'EUR' ? '0 EUR' : `0 ${currency}`;
    if (currency === 'EUR') return `${plan.priceEur.toLocaleString('fr-FR')} EUR`;
    return `${plan.priceXaf.toLocaleString('fr-FR')} ${currency}`;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">{t.billing.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{t.billing.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={loadStatus}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          <span>{t.common.refresh}</span>
        </button>
      </div>

      {/* Company Plan Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.billing.currentPlan}</p>
          <p className="mt-2 font-display text-xl font-bold text-slate-900 capitalize">
            {company.plan}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.billing.planStatus}</p>
          <p className="mt-2 font-display text-xl font-bold text-slate-900 capitalize">
            {company.plan_status}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.billing.nextBilling}</p>
          <p className="mt-2 font-mono text-sm font-semibold text-slate-900 tabular-nums">
            {company.next_billing_at
              ? new Date(company.next_billing_at).toLocaleDateString()
              : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.billing.configMode}</p>
          <p className="mt-2 text-sm font-semibold text-slate-900">
            {config?.configured
              ? `${config.environment.toUpperCase()} · ${t.billing.checkoutReady}`
              : t.billing.checkoutNotConfigured}
          </p>
        </div>
      </div>

      {/* Checkout Parameters + Security Notice */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t.billing.currencyLabel}
            </label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as SasPayCurrency)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            >
              <option value="XOF">XOF (FCFA BCEAO)</option>
              <option value="XAF">XAF (FCFA BEAC)</option>
              <option value="EUR">EUR (€)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t.billing.methodLabel}
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as SasPayMethod)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            >
              <option value="card">{operators?.card?.label || 'Carte Bancaire'}</option>
              <option value="mtn_momo">{operators?.mtn_momo?.label || 'MTN Mobile Money'}</option>
              <option value="orange_money">{operators?.orange_money?.label || 'Orange Money'}</option>
              <option value="wave">{operators?.wave?.label || 'Wave Mobile Money'}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t.billing.countryLabel}
            </label>
            <input
              type="text"
              maxLength={2}
              value={country}
              onChange={(e) => setCountry(e.target.value.toUpperCase())}
              placeholder="TG"
              className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t.billing.billingEmailLabel}
            </label>
            <input
              type="email"
              value={billingEmail}
              onChange={(e) => setBillingEmail(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {t.billing.phoneLabel}
            </label>
            <input
              type="text"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="+228 90 00 00 00"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
          </div>
        </div>

        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
          <span>{t.billing.securityNotice}</span>
        </div>
      </section>

      {/* Plans Grid */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          {t.billing.plansTitle}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {(loading && plans.length === 0 ? [] : plans).map((plan) => {
            const isCurrent = company.plan === plan.id && company.plan_status === 'active';
            const isPaid = plan.id === 'pro' || plan.id === 'enterprise';
            return (
              <div
                key={plan.id}
                className={`bg-white rounded-xl p-6 flex flex-col justify-between border ${
                  plan.id === 'pro' ? 'border-[#1D4ED8]' : 'border-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-lg font-semibold text-slate-900">
                      {plan.name}
                    </h3>
                    {isCurrent && (
                      <span className="text-xs font-medium text-[#16A34A]">
                        {t.billing.currentBadge}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-slate-600">{plan.tagline}</p>

                  <div className="mt-5 flex items-baseline gap-1.5">
                    <span className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                      {formatPlanPrice(plan)}
                    </span>
                    <span className="text-xs text-slate-500">{t.landing.pricingMonth}</span>
                  </div>

                  <ul className="mt-5 space-y-2.5 text-sm text-slate-600">
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#16A34A] shrink-0" />
                      <span>{plan.limits.agents}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#16A34A] shrink-0" />
                      <span>{plan.limits.clients}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#16A34A] shrink-0" />
                      <span>{plan.limits.channels}</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-[#16A34A] shrink-0" />
                      <span>{plan.limits.sla}</span>
                    </li>
                  </ul>
                </div>

                <div className="mt-6 pt-4 border-t border-slate-100">
                  {!isPaid ? (
                    <p className="text-xs text-slate-500 py-2">{t.billing.freePlanNote}</p>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(submittingPlan) || !config?.configured}
                      onClick={() => handleCheckout(plan.id as 'pro' | 'enterprise')}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-50 transition-colors"
                    >
                      <span>
                        {submittingPlan === plan.id
                          ? t.billing.redirecting
                          : t.billing.payWithSasPay}
                      </span>
                      <ExternalLink className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Transactions Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t.billing.txHistoryTitle}
          </h2>
        </div>

        {transactions.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.billing.emptyTx}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Référence</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Montant</th>
                  <th className="py-3 px-4">Méthode</th>
                  <th className="py-3 px-4">Statut</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {transactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50">
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {tx.reference}
                    </td>
                    <td className="py-3.5 px-4 text-slate-900">{tx.description}</td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {tx.amount.toLocaleString('fr-FR')} {tx.currency}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {tx.operator_label || tx.payment_method}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={`text-xs font-medium ${
                          tx.status === 'succeeded'
                            ? 'text-[#16A34A]'
                            : tx.status === 'pending'
                            ? 'text-[#D97706]'
                            : 'text-[#DC2626]'
                        }`}
                      >
                        {t.common.txStatuses[tx.status]}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(tx.created_at).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      {tx.status === 'pending' && tx.checkout_session_id && (
                        <button
                          type="button"
                          disabled={verifyingSessionId === tx.checkout_session_id}
                          onClick={() => handleVerifySession(tx.checkout_session_id)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {verifyingSessionId === tx.checkout_session_id
                            ? t.billing.verifying
                            : t.billing.verifyStatus}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Activated Subscriptions History */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t.billing.subHistoryTitle}
          </h2>
        </div>

        {subscriptions.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">{t.billing.emptySubs}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Offre</th>
                  <th className="py-3 px-4">Référence</th>
                  <th className="py-3 px-4">Montant</th>
                  <th className="py-3 px-4">Début</th>
                  <th className="py-3 px-4">Échéance</th>
                  <th className="py-3 px-4">Statut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {subscriptions.map((sub) => (
                  <tr key={sub.id} className="hover:bg-slate-50">
                    <td className="py-3.5 px-4 font-medium text-slate-900 capitalize">
                      {sub.plan_id}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {sub.reference}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {sub.amount.toLocaleString('fr-FR')} {sub.currency}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(sub.starts_at).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(sub.ends_at).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-[#16A34A] capitalize">
                      {sub.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
