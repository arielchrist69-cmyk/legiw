import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { companiesApi } from '../services/api.ts';
import type { Company, DashboardResponse } from '../types.ts';

export function DashboardPage({
  company,
  onNotify,
}: {
  company: Company;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await companiesApi.dashboard(company.id);
      setData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Chargement impossible.');
    } finally {
      setLoading(false);
    }
  }, [company.id, onNotify]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const metrics = data?.metrics;
  const totalChannelCount = (data?.channelBreakdown || []).reduce((acc, row) => acc + row.count, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">{t.dashboard.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{t.dashboard.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={loadDashboard}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          <span>{t.common.refresh}</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.dashboard.kpiOpenConvs}</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {loading || !metrics ? '—' : metrics.openConversations}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {metrics ? `${metrics.pendingConversations} ${t.dashboard.kpiPendingConvs}` : ' '}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.dashboard.kpiActiveTickets}</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {loading || !metrics ? '—' : metrics.activeTickets}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {metrics ? `${metrics.urgentTickets} ${t.dashboard.kpiUrgentTickets}` : ' '}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.dashboard.kpiResolutionRate}</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {loading || !metrics ? '—' : `${metrics.resolutionRate}%`}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {metrics ? `${metrics.resolvedTickets} ${t.dashboard.kpiResolvedCount}` : ' '}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">{t.dashboard.kpiRevenue}</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {loading || !metrics
              ? '—'
              : `${metrics.mobileMoneyTotal.toLocaleString('fr-FR')} ${company.currency}`}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {metrics ? `${metrics.clientsCount} ${t.dashboard.kpiClientsCount}` : ' '}
          </p>
        </div>
      </div>

      {/* Main Grid: Recent Conversations + Channel Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t.dashboard.recentConvsTitle}
            </h2>
            <Link
              to="/app/inbox"
              className="text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
            >
              {t.dashboard.viewAll}
            </Link>
          </div>

          {loading ? (
            <div className="p-5 space-y-3">
              {[1, 2, 3].map((row) => (
                <div key={row} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : !data || data.recentConversations.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              <p>{t.dashboard.emptyConvs}</p>
              <Link
                to="/app/inbox"
                className="mt-3 inline-flex items-center px-3.5 py-2 rounded-lg bg-[#1D4ED8] text-white text-xs font-medium hover:bg-[#1E40AF] transition-colors"
              >
                {t.inbox.newConv}
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {data.recentConversations.map((cv) => (
                <Link
                  key={cv.id}
                  to={`/app/inbox?conv=${encodeURIComponent(cv.id)}`}
                  className="block px-5 py-3.5 hover:bg-slate-50 transition-colors"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-medium text-slate-900 truncate">{cv.subject}</p>
                    <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                      {new Date(cv.last_message_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 truncate">
                    <span>{cv.client_name}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t.common.channels[cv.channel]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t.common.convStatuses[cv.status]}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t.dashboard.channelsTitle}
          </h2>
          {loading ? (
            <div className="mt-4 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-8 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : !data || data.channelBreakdown.length === 0 ? (
            <p className="mt-6 text-sm text-slate-500">{t.common.noData}</p>
          ) : (
            <div className="mt-5 space-y-4">
              {data.channelBreakdown.map((item) => {
                const pct = totalChannelCount > 0 ? Math.round((item.count / totalChannelCount) * 100) : 0;
                return (
                  <div key={item.channel}>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium text-slate-700">
                        {t.common.channels[item.channel] || item.channel}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#1D4ED8] rounded-full"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom Grid: Recent Tickets + Activity Log */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t.dashboard.recentTicketsTitle}
            </h2>
            <Link
              to="/app/tickets"
              className="text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
            >
              {t.dashboard.viewAll}
            </Link>
          </div>

          {!loading && (!data || data.recentTickets.length === 0) ? (
            <div className="p-8 text-center text-sm text-slate-500">
              {t.dashboard.emptyTickets}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">{t.tickets.reference}</th>
                    <th className="py-3 px-4">{t.tickets.subject}</th>
                    <th className="py-3 px-4">{t.tickets.client}</th>
                    <th className="py-3 px-4">{t.tickets.status}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {(data?.recentTickets || []).map((tk) => (
                    <tr key={tk.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono tabular-nums text-xs font-medium text-slate-700 whitespace-nowrap">
                        {tk.reference}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900 max-w-[240px] truncate">
                        {tk.title}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{tk.client_name}</td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {t.common.ticketStatuses[tk.status]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t.dashboard.activityTitle}
          </h2>
          {!loading && (!data || data.recentActivity.length === 0) ? (
            <p className="mt-6 text-sm text-slate-500">{t.dashboard.emptyActivity}</p>
          ) : (
            <div className="mt-4 space-y-3.5">
              {(data?.recentActivity || []).map((act) => (
                <div key={act.id} className="text-xs border-b border-slate-100 pb-3 last:border-b-0 last:pb-0">
                  <p className="text-slate-800 leading-snug">{act.summary}</p>
                  <p className="mt-1 text-slate-500 font-mono tabular-nums">
                    {act.actor_name} · {new Date(act.created_at).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
