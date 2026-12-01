import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageSquarePlus, Plus, Send, Ticket, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { clientsApi, companiesApi, inboxApi, ticketsApi } from '../services/api.ts';
import type {
  CannedResponseRecord,
  ChannelType,
  ClientRecord,
  Company,
  CompanyMember,
  ConversationRecord,
  ConversationStatus,
  MessageRecord,
  PriorityLevel,
  TicketCategory,
} from '../types.ts';

export function InboxPage({
  company,
  onNotify,
}: {
  company: Company;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [canned, setCanned] = useState<CannedResponseRecord[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>(searchParams.get('conv') || '');

  const [loading, setLoading] = useState(true);
  const [msgLoading, setMsgLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ConversationStatus>('all');

  const [composerMode, setComposerMode] = useState<'reply' | 'internal_note'>('reply');
  const [bodyText, setBodyText] = useState('');
  const [sending, setSending] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newClientId, setNewClientId] = useState('');
  const [newSubject, setNewSubject] = useState('');
  const [newChannel, setNewChannel] = useState<ChannelType>('whatsapp');
  const [newPriority, setNewPriority] = useState<PriorityLevel>('normal');
  const [newInitialMsg, setNewInitialMsg] = useState('');
  const [creatingConv, setCreatingConv] = useState(false);

  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [tkTitle, setTkTitle] = useState('');
  const [tkCategory, setTkCategory] = useState<TicketCategory>('support');
  const [tkPriority, setTkPriority] = useState<PriorityLevel>('normal');
  const [tkDesc, setTkDesc] = useState('');
  const [creatingTicket, setCreatingTicket] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const [convRes, cliRes, mbrRes, canRes] = await Promise.all([
        inboxApi.listConversations(company.id),
        clientsApi.list(company.id),
        companiesApi.members(company.id),
        inboxApi.listCanned(company.id),
      ]);
      setConversations(convRes.conversations);
      setClients(cliRes.clients);
      setMembers(mbrRes.members);
      setCanned(canRes.templates);
      if (!newClientId && cliRes.clients[0]) {
        setNewClientId(cliRes.clients[0].id);
      }
      setSelectedId((curr) => {
        if (curr && convRes.conversations.some((c) => c.id === curr)) return curr;
        return convRes.conversations[0]?.id || '';
      });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Erreur de chargement.');
    } finally {
      setLoading(false);
    }
  }, [company.id, newClientId, onNotify]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const loadMessages = useCallback(
    async (convId: string) => {
      if (!convId) {
        setMessages([]);
        return;
      }
      setMsgLoading(true);
      try {
        const res = await inboxApi.listMessages(company.id, convId);
        setMessages(res.messages);
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, unread_count: 0 } : c))
        );
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Messages indisponibles.');
      } finally {
        setMsgLoading(false);
      }
    },
    [company.id, onNotify]
  );

  useEffect(() => {
    if (selectedId) {
      loadMessages(selectedId);
    } else {
      setMessages([]);
    }
  }, [selectedId, loadMessages]);

  const filteredConvs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.subject.toLowerCase().includes(q) ||
        c.client_name.toLowerCase().includes(q) ||
        c.last_message_preview.toLowerCase().includes(q)
      );
    });
  }, [conversations, search, statusFilter]);

  const selectedConv = useMemo(
    () => conversations.find((c) => c.id === selectedId) || null,
    [conversations, selectedId]
  );

  const handleSelectConv = (id: string) => {
    setSelectedId(id);
    setSearchParams({ conv: id });
  };

  const handleUpdateConv = async (patch: {
    status?: ConversationStatus;
    priority?: PriorityLevel;
    assignedUserId?: string | null;
  }) => {
    if (!selectedConv) return;
    try {
      const res = await inboxApi.updateConversation(company.id, selectedConv.id, patch);
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedConv.id ? res.conversation : c))
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Mise à jour impossible.');
    }
  };

  const handleSendMessage = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedConv || !bodyText.trim()) return;
    setSending(true);
    try {
      const res = await inboxApi.sendMessage(company.id, selectedConv.id, {
        body: bodyText.trim(),
        mode: composerMode,
      });
      setMessages((prev) => [...prev, res.message]);
      setBodyText('');
      const convRes = await inboxApi.listConversations(company.id);
      setConversations(convRes.conversations);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Envoi impossible.');
    } finally {
      setSending(false);
    }
  };

  const handleCreateConversation = async (e: FormEvent) => {
    e.preventDefault();
    if (!newClientId || newSubject.trim().length < 2) return;
    setCreatingConv(true);
    try {
      const res = await inboxApi.createConversation(company.id, {
        clientId: newClientId,
        subject: newSubject.trim(),
        channel: newChannel,
        priority: newPriority,
        initialMessage: newInitialMsg.trim(),
        senderRole: 'agent',
      });
      setConversations((prev) => [res.conversation, ...prev]);
      setSelectedId(res.conversation.id);
      setSearchParams({ conv: res.conversation.id });
      setCreateOpen(false);
      setNewSubject('');
      setNewInitialMsg('');
      onNotify('success', 'Conversation créée.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setCreatingConv(false);
    }
  };

  const openTicketFromConv = () => {
    if (!selectedConv) return;
    setTkTitle(selectedConv.subject);
    setTkPriority(selectedConv.priority);
    setTkCategory('support');
    setTkDesc(selectedConv.last_message_preview || '');
    setTicketModalOpen(true);
  };

  const handleCreateTicket = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedConv || tkTitle.trim().length < 3) return;
    setCreatingTicket(true);
    try {
      const res = await ticketsApi.create(company.id, {
        clientId: selectedConv.client_id,
        conversationId: selectedConv.id,
        title: tkTitle.trim(),
        description: tkDesc.trim(),
        category: tkCategory,
        priority: tkPriority,
      });
      setTicketModalOpen(false);
      onNotify('success', `Ticket ${res.ticket.reference} créé.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setCreatingTicket(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-slate-900">{t.inbox.title}</h1>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>{t.inbox.newConv}</span>
        </button>
      </div>

      {/* 2-Pane Inbox */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[620px]">
        {/* Left List */}
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col">
          <div className="p-3.5 border-b border-slate-200 space-y-2.5">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.common.search}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
            <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'open', 'pending', 'resolved'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`py-1.5 px-1.5 text-xs font-medium rounded-md transition-colors truncate ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'all' ? t.common.all : t.common.convStatuses[st]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200 max-h-[360px] lg:max-h-[580px]">
            {loading ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : filteredConvs.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                {t.inbox.noConversations}
              </div>
            ) : (
              filteredConvs.map((cv) => {
                const active = cv.id === selectedId;
                return (
                  <button
                    key={cv.id}
                    type="button"
                    onClick={() => handleSelectConv(cv.id)}
                    className={`w-full text-left p-4 transition-colors ${
                      active ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {cv.client_name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                        {cv.unread_count > 0 ? `(${cv.unread_count})` : ''}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-medium text-slate-800 truncate">{cv.subject}</p>
                    <p className="mt-1 text-xs text-slate-500 truncate">{cv.last_message_preview}</p>
                    <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
                      <span>{t.common.channels[cv.channel]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{t.common.convStatuses[cv.status]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{t.common.priorities[cv.priority]}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Thread */}
        <div className="lg:col-span-8 flex flex-col">
          {!selectedConv ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500">
              <MessageSquarePlus className="w-8 h-8 text-slate-300 mb-3" />
              <p className="text-sm max-w-sm">{t.inbox.selectPrompt}</p>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-semibold text-slate-900 truncate">
                    {selectedConv.subject}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 truncate">
                    {selectedConv.client_name}
                    {selectedConv.client_org ? ` · ${selectedConv.client_org}` : ''}
                    {selectedConv.client_email ? ` · ${selectedConv.client_email}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <select
                    value={selectedConv.status}
                    onChange={(e) =>
                      handleUpdateConv({ status: e.target.value as ConversationStatus })
                    }
                    aria-label={t.tickets.status}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="open">{t.common.convStatuses.open}</option>
                    <option value="pending">{t.common.convStatuses.pending}</option>
                    <option value="resolved">{t.common.convStatuses.resolved}</option>
                  </select>

                  <select
                    value={selectedConv.priority}
                    onChange={(e) =>
                      handleUpdateConv({ priority: e.target.value as PriorityLevel })
                    }
                    aria-label={t.inbox.priorityLabel}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="low">{t.common.priorities.low}</option>
                    <option value="normal">{t.common.priorities.normal}</option>
                    <option value="high">{t.common.priorities.high}</option>
                    <option value="urgent">{t.common.priorities.urgent}</option>
                  </select>

                  <select
                    value={selectedConv.assigned_user_id || ''}
                    onChange={(e) =>
                      handleUpdateConv({ assignedUserId: e.target.value || null })
                    }
                    aria-label={t.inbox.assignAgent}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg max-w-[160px]"
                  >
                    <option value="">{t.common.unassigned}</option>
                    {members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.member_name}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={openTicketFromConv}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Ticket className="w-3.5 h-3.5" />
                    <span>{t.inbox.createTicket}</span>
                  </button>
                </div>
              </div>

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#F8FAFC] max-h-[380px]">
                {msgLoading ? (
                  <div className="text-sm text-slate-500">{t.common.loading}</div>
                ) : (
                  messages.map((msg) => {
                    const isAgent = msg.sender_type === 'agent';
                    const isNote = msg.message_type === 'internal_note';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${
                          isNote ? 'items-center' : isAgent ? 'items-end' : 'items-start'
                        }`}
                      >
                        <div
                          className={`max-w-[85%] rounded-xl px-4 py-3 text-sm border ${
                            isNote
                              ? 'bg-amber-50 border-amber-200 text-amber-950 w-full'
                              : isAgent
                                ? 'bg-slate-900 border-slate-900 text-white'
                                : 'bg-white border-slate-200 text-slate-900'
                          }`}
                        >
                          <div
                            className={`text-xs mb-1 flex items-center gap-2 ${
                              isNote
                                ? 'text-amber-800'
                                : isAgent
                                  ? 'text-slate-300'
                                  : 'text-slate-500'
                            }`}
                          >
                            <span className="font-medium">{msg.sender_name}</span>
                            {isNote && <span>· {t.inbox.noteTab}</span>}
                            <span className="font-mono tabular-nums">
                              · {new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Composer */}
              <form
                onSubmit={handleSendMessage}
                className="p-4 border-t border-slate-200 bg-white space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex p-0.5 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setComposerMode('reply')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        composerMode === 'reply'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {t.inbox.replyTab}
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposerMode('internal_note')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        composerMode === 'internal_note'
                          ? 'bg-amber-100 text-amber-950'
                          : 'text-slate-600'
                      }`}
                    >
                      {t.inbox.noteTab}
                    </button>
                  </div>

                  {canned.length > 0 && (
                    <select
                      value=""
                      onChange={(e) => {
                        const tpl = canned.find((x) => x.id === e.target.value);
                        if (tpl) {
                          setBodyText((prev) => (prev ? `${prev}\n${tpl.body}` : tpl.body));
                        }
                      }}
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 max-w-[220px]"
                    >
                      <option value="">{t.inbox.cannedInsert}...</option>
                      {canned.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.shortcut ? `${tpl.shortcut} — ` : ''}
                          {tpl.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <textarea
                  rows={3}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  placeholder={t.inbox.messagePlaceholder}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={sending || !bodyText.trim()}
                    className={`inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      composerMode === 'internal_note'
                        ? 'bg-amber-600 text-white hover:bg-amber-700'
                        : 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                    }`}
                  >
                    <Send className="w-4 h-4" />
                    <span>
                      {composerMode === 'internal_note' ? t.inbox.saveNote : t.inbox.sendReply}
                    </span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      {/* Modal: New Conversation */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {t.inbox.newConv}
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
              <form onSubmit={handleCreateConversation} className="mt-4 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.inbox.clientLabel}
                  </label>
                  <select
                    required
                    value={newClientId}
                    onChange={(e) => setNewClientId(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {clients.map((cl) => (
                      <option key={cl.id} value={cl.id}>
                        {cl.full_name} {cl.organization ? `(${cl.organization})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.inbox.subjectLabel}
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={newSubject}
                    onChange={(e) => setNewSubject(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.inbox.channelLabel}
                    </label>
                    <select
                      value={newChannel}
                      onChange={(e) => setNewChannel(e.target.value as ChannelType)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="email">Email</option>
                      <option value="web">Web Chat</option>
                      <option value="phone">{t.common.channels.phone}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      {t.inbox.priorityLabel}
                    </label>
                    <select
                      value={newPriority}
                      onChange={(e) => setNewPriority(e.target.value as PriorityLevel)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="low">{t.common.priorities.low}</option>
                      <option value="normal">{t.common.priorities.normal}</option>
                      <option value="high">{t.common.priorities.high}</option>
                      <option value="urgent">{t.common.priorities.urgent}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.inbox.initialMessage}
                  </label>
                  <textarea
                    rows={3}
                    value={newInitialMsg}
                    onChange={(e) => setNewInitialMsg(e.target.value)}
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
                    disabled={creatingConv}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    {creatingConv ? t.common.saving : t.common.create}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Modal: Escalate to Ticket */}
      {ticketModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {t.inbox.createTicket}
              </h2>
              <button
                type="button"
                onClick={() => setTicketModalOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTicket} className="mt-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.tickets.subject}
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={tkTitle}
                  onChange={(e) => setTkTitle(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.tickets.category}
                  </label>
                  <select
                    value={tkCategory}
                    onChange={(e) => setTkCategory(e.target.value as TicketCategory)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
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
                    value={tkPriority}
                    onChange={(e) => setTkPriority(e.target.value as PriorityLevel)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="low">{t.common.priorities.low}</option>
                    <option value="normal">{t.common.priorities.normal}</option>
                    <option value="high">{t.common.priorities.high}</option>
                    <option value="urgent">{t.common.priorities.urgent}</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.tickets.description}
                </label>
                <textarea
                  rows={3}
                  value={tkDesc}
                  onChange={(e) => setTkDesc(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setTicketModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={creatingTicket}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                >
                  {creatingTicket ? t.common.saving : t.common.create}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
