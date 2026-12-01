import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { clientsApi, companiesApi, ticketsApi } from '../services/api.ts';
import type {
  ClientRecord,
  Company,
  CompanyMember,
  PriorityLevel,
  TicketCategory,
  TicketRecord,
  TicketStatus,
} from '../types.ts';

export function TicketsPage({
  company,
  onNotify,
}: {
  company: Company;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const canDeleteTickets = company.role === 'owner' || company.role === 'admin';

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<TicketRecord | null>(null);

  const [newClientId, setNewClientId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState<TicketCategory>('support');
  const [newPriority, setNewPriority] = useState<PriorityLevel>('normal');
  const [newDueDate, setNewDueDate] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editStatus, setEditStatus] = useState<TicketStatus>('new');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('normal');
  const [editAssignee, setEditAssignee] = useState('');
  const [editResolution, setEditResolution] = useState('');

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const [tkRes, cliRes, mbrRes] = await Promise.all([
        ticketsApi.list(company.id),
        clientsApi.list(company.id),
        companiesApi.members(company.id),
      ]);
      setTickets(tkRes.tickets);
      setClients(cliRes.clients);
      setMembers(mbrRes.members);
      if (!newClientId && cliRes.clients[0]) {
        setNewClientId(cliRes.clients[0].id);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Chargement impossible.');
    } finally {
      setLoading(false);
    }
  }, [company.id, newClientId, onNotify]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((tk) => {
      if (statusFilter !== 'all' && tk.status !== statusFilter) return false;
      if (!q) return true;
      return (
        tk.reference.toLowerCase().includes(q) ||
        tk.title.toLowerCase().includes(q) ||
        tk.client_name.toLowerCase().includes(q)
      );
    });
  }, [tickets, search, statusFilter]);

  const openEditDrawer = (tk: TicketRecord) => {
    setSelectedTicket(tk);
    setEditStatus(tk.status);
    setEditPriority(tk.priority);
    setEditAssignee(tk.assigned_user_id || '');
    setEditResolution(tk.resolution_note || '');
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newClientId || newTitle.trim().length < 3) return;
    setSubmitting(true);
    try {
      const res = await ticketsApi.create(company.id, {
        clientId: newClientId,
        title: newTitle.trim(),
        description: newDesc.trim(),
        category: newCategory,
        priority: newPriority,
        dueDate: newDueDate || undefined,
      });
      setTickets((prev) => [res.ticket, ...prev]);
      setCreateOpen(false);
      setNewTitle('');
      setNewDesc('');
      onNotify('success', `Ticket ${res.ticket.reference} créé.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveTicket = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTicket) return;
    setSubmitting(true);
    try {
      const res = await ticketsApi.update(company.id, selectedTicket.id, {
        status: editStatus,
        priority: editPriority,
        assignedUserId: editAssignee || null,
        resolutionNote: editResolution,
      });
      setTickets((prev) => prev.map((tk) => (tk.id === res.ticket.id ? res.ticket : tk)));
      setSelectedTicket(null);
      onNotify('success', `Ticket ${res.ticket.reference} mis à jour.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Mise à jour impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (ticketId: string) => {
    if (!window.confirm(t.common.confirmDelete)) return;
    try {
      await ticketsApi.remove(company.id, ticketId);
      setTickets((prev) => prev.filter((tk) => tk.id !== ticketId));
      if (selectedTicket?.id === ticketId) setSelectedTicket(null);
      onNotify('success', 'Ticket supprimé.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Suppression impossible.');
    }
  };

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) map.set(m.user_id, m.member_name);
    return map;
  }, [members]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-slate-900">{t.tickets.title}</h1>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>{t.tickets.newTicket}</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.common.search}
          className="w-full md:max-w-xs px-3.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
        />
        <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'new', 'in_progress', 'waiting_client', 'resolved', 'closed'] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'all' ? t.common.all : t.common.ticketStatuses[st]}
              </button>
            )
          )}
        </div>
      </div>

      {/* Data Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">{t.tickets.empty}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50">
                  <th className="py-3 px-4">{t.tickets.reference}</th>
                  <th className="py-3 px-4">{t.tickets.subject}</th>
                  <th className="py-3 px-4">{t.tickets.client}</th>
                  <th className="py-3 px-4">{t.tickets.priority}</th>
                  <th className="py-3 px-4">{t.tickets.status}</th>
                  <th className="py-3 px-4">{t.tickets.assignee}</th>
                  <th className="py-3 px-4">{t.tickets.dueDate}</th>
                  <th className="py-3 px-4 text-right">{t.common.edit}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredTickets.map((tk) => (
                  <tr key={tk.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs font-semibold text-slate-700 whitespace-nowrap">
                      {tk.reference}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900 max-w-[260px] truncate">
                      {tk.title}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{tk.client_name}</td>
                    <td className="py-3 px-4 text-xs whitespace-nowrap">
                      <span
                        className={
                          tk.priority === 'urgent'
                            ? 'text-red-700 font-semibold'
                            : tk.priority === 'high'
                              ? 'text-amber-700 font-medium'
                              : 'text-slate-600'
                        }
                      >
                        {t.common.priorities[tk.priority]}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {t.common.ticketStatuses[tk.status]}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {tk.assigned_user_id
                        ? memberNameById.get(tk.assigned_user_id) || t.common.unassigned
                        : t.common.unassigned}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                      {tk.due_date || '—'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditDrawer(tk)}
                          className="text-xs font-medium text-[#1D4ED8] hover:underline px-2 py-1"
                        >
                          {t.common.edit}
                        </button>
                        {canDeleteTickets && (
                          <button
                            type="button"
                            onClick={() => handleDelete(tk.id)}
                            aria-label={t.common.delete}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Ticket Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {t.tickets.newTicket}
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {clients.length === 0 ? (
              <div className="mt-5 space-y-4">
                <p className="text-sm text-slate-600">{t.inbox.needClientFirst}</p>
                <Link
                  to="/app/clients"
                  className="inline-flex items-center px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-sm font-medium"
                >
                  {t.nav.clients}
                </Link>
              </div>
            ) : (
              <form onSubmit={handleCreate} className="mt-4 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.client}
                  </label>
                  <select
                    required
                    value={newClientId}
                    onChange={(e) => setNewClientId(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.subject}
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.tickets.category}
                    </label>
                    <select
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value as TicketCategory)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="support">{t.common.ticketCategories.support}</option>
                      <option value="billing">{t.common.ticketCategories.billing}</option>
                      <option value="account">{t.common.ticketCategories.account}</option>
                      <option value="sales">{t.common.ticketCategories.sales}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.tickets.priority}
                    </label>
                    <select
                      value={newPriority}
                      onChange={(e) => setNewPriority(e.target.value as PriorityLevel)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="low">{t.common.priorities.low}</option>
                      <option value="normal">{t.common.priorities.normal}</option>
                      <option value="high">{t.common.priorities.high}</option>
                      <option value="urgent">{t.common.priorities.urgent}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.tickets.dueDate}
                    </label>
                    <input
                      type="date"
                      value={newDueDate}
                      onChange={(e) => setNewDueDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.description}
                  </label>
                  <textarea
                    rows={3}
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                  />
                </div>

                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
                  >
                    {t.common.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    {submitting ? t.common.saving : t.common.create}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Edit / Assign Ticket Modal */}
      {selectedTicket && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-mono text-slate-500">{selectedTicket.reference}</p>
                <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                  {selectedTicket.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedTicket.description && (
              <p className="mt-3 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                {selectedTicket.description}
              </p>
            )}

            <form onSubmit={handleSaveTicket} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.status}
                  </label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as TicketStatus)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="new">{t.common.ticketStatuses.new}</option>
                    <option value="in_progress">{t.common.ticketStatuses.in_progress}</option>
                    <option value="waiting_client">{t.common.ticketStatuses.waiting_client}</option>
                    <option value="resolved">{t.common.ticketStatuses.resolved}</option>
                    <option value="closed">{t.common.ticketStatuses.closed}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.priority}
                  </label>
                  <select
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value as PriorityLevel)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="low">{t.common.priorities.low}</option>
                    <option value="normal">{t.common.priorities.normal}</option>
                    <option value="high">{t.common.priorities.high}</option>
                    <option value="urgent">{t.common.priorities.urgent}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.assignee}
                  </label>
                  <select
                    value={editAssignee}
                    onChange={(e) => setEditAssignee(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="">{t.common.unassigned}</option>
                    {members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.member_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.tickets.resolutionNote}
                </label>
                <textarea
                  rows={3}
                  value={editResolution}
                  onChange={(e) => setEditResolution(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedTicket(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                >
                  {submitting ? t.common.saving : t.common.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
