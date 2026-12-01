import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ShieldAlert, Trash2, UserPlus, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { companiesApi } from '../services/api.ts';
import type { Company, CompanyInvite, CompanyMember } from '../types.ts';

export function TeamPage({
  company,
  onNotify,
}: {
  company: Company;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t, language } = useI18n();
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [invites, setInvites] = useState<CompanyInvite[]>([]);
  const [loading, setLoading] = useState(true);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'agent'>('agent');
  const [submitting, setSubmitting] = useState(false);

  const canManageMembers = company.role === 'owner' || company.role === 'admin';
  const canInviteAdmin = company.role === 'owner';

  const loadTeam = useCallback(async () => {
    setLoading(true);
    try {
      const res = await companiesApi.members(company.id);
      setMembers(res.members);
      setInvites(res.invites);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Chargement impossible.');
    } finally {
      setLoading(false);
    }
  }, [company.id, onNotify]);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageMembers) return;
    if (fullName.trim().length < 2 || !email.trim()) return;
    setSubmitting(true);
    try {
      const res = await companiesApi.inviteMember(company.id, {
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        role: canInviteAdmin ? role : 'agent',
      });
      setFullName('');
      setEmail('');
      setRole('agent');
      onNotify(
        'success',
        res.type === 'member' ? t.team.memberAdded : t.team.inviteCreated
      );
      await loadTeam();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await companiesApi.revokeInvite(company.id, inviteId);
      setInvites((prev) => prev.filter((item) => item.id !== inviteId));
      onNotify('success', language === 'en' ? 'Invitation cancelled.' : 'Invitation annulée.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action impossible.');
    }
  };

  const handleRemoveMember = async (member: CompanyMember) => {
    try {
      await companiesApi.removeMember(company.id, member.id);
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      onNotify('success', language === 'en' ? 'Member removed.' : 'Membre retiré.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action impossible.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">{t.team.title}</h1>
        <p className="mt-1 text-sm text-slate-600">{t.team.subtitle}</p>
      </div>

      {/* Invite Form (Owner / Admin only) */}
      {canManageMembers ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center gap-2 mb-4">
            <UserPlus className="w-4 h-4 text-[#1D4ED8]" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t.team.inviteTitle}
            </h2>
          </div>

          <form onSubmit={handleInvite} className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.team.fullName}
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Aminata Diallo"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.team.email}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="agent@entreprise.com"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.team.roleLabel}
              </label>
              <select
                value={canInviteAdmin ? role : 'agent'}
                onChange={(e) => setRole(e.target.value as 'admin' | 'agent')}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              >
                <option value="agent">{t.common.role.agent}</option>
                {canInviteAdmin && <option value="admin">{t.common.role.admin}</option>}
              </select>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {submitting ? t.common.saving : t.team.inviteBtn}
            </button>
          </form>
        </section>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-start gap-3 text-sm text-slate-600">
          <ShieldAlert className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
          <p>
            {language === 'en'
              ? 'Only company owners and administrators can invite or remove team members.'
              : 'Seuls les propriétaires et administrateurs peuvent inviter ou retirer des membres.'}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Active Members */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t.team.membersTitle}
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {members.length}
            </span>
          </div>

          {loading ? (
            <div className="p-5 space-y-3">
              {[0, 1].map((idx) => (
                <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {members.map((member) => {
                const canRemove =
                  member.role !== 'owner' &&
                  (company.role === 'owner' || (company.role === 'admin' && member.role === 'agent'));
                return (
                  <div key={member.id} className="px-5 py-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {member.member_name}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{member.member_email}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-medium text-slate-700 bg-slate-100 px-2.5 py-1 rounded">
                        {t.common.role[member.role]}
                      </span>
                      {canRemove && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(member)}
                          aria-label={t.common.delete}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Pending Invitations (Owner / Admin only) */}
        {canManageMembers && (
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-900">
                {t.team.invitesTitle}
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {invites.length}
              </span>
            </div>

            {loading ? (
              <div className="p-5 space-y-3">
                <div className="h-12 bg-slate-100 rounded-lg animate-pulse" />
              </div>
            ) : invites.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">{t.team.emptyInvites}</div>
            ) : (
              <div className="divide-y divide-slate-200">
                {invites.map((invite) => {
                  const canRevoke = company.role === 'owner' || invite.role !== 'admin';
                  return (
                    <div key={invite.id} className="px-5 py-4 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">
                          {invite.full_name}
                        </p>
                        <p className="text-xs text-slate-500 truncate">{invite.email}</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-xs text-slate-600 text-right">
                          <span className="font-medium">{t.common.role[invite.role]}</span>
                          <span className="mx-1.5 text-slate-300">·</span>
                          <span className="capitalize text-amber-700">{invite.status}</span>
                        </div>
                        {canRevoke && (
                          <button
                            type="button"
                            onClick={() => handleRevokeInvite(invite.id)}
                            aria-label={t.common.cancel}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 transition-colors"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
