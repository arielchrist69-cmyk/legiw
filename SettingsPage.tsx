import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { authApi, companiesApi } from '../services/api.ts';
import type { AuthUser, Company, CompanyCurrency } from '../types.ts';

export function SettingsPage({
  user,
  company,
  onCompanyUpdated,
  onUserUpdated,
  onNotify,
}: {
  user: AuthUser;
  company: Company;
  onCompanyUpdated: (company: Company) => void;
  onUserUpdated: (user: AuthUser) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();

  // Company form
  const [name, setName] = useState(company.name);
  const [sector, setSector] = useState(company.sector);
  const normalizeCurrency = (raw: string): CompanyCurrency =>
    raw === 'XOF' || raw === 'XAF' || raw === 'EUR' || raw === 'USD' ? raw : 'XAF';
  const [currency, setCurrency] = useState<CompanyCurrency>(normalizeCurrency(company.currency));
  const [supportEmail, setSupportEmail] = useState(company.support_email);
  const [supportPhone, setSupportPhone] = useState(company.support_phone);
  const [ticketPrefix, setTicketPrefix] = useState(company.ticket_prefix);
  const [savingCompany, setSavingCompany] = useState(false);

  // User profile form
  const [fullName, setFullName] = useState(user.fullName);
  const [roleTitle, setRoleTitle] = useState(user.roleTitle);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    setName(company.name);
    setSector(company.sector);
    setCurrency(normalizeCurrency(company.currency));
    setSupportEmail(company.support_email);
    setSupportPhone(company.support_phone);
    setTicketPrefix(company.ticket_prefix);
  }, [company]);

  useEffect(() => {
    setFullName(user.fullName);
    setRoleTitle(user.roleTitle);
  }, [user]);

  const handleSaveCompany = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCompany(true);
    try {
      const res = await companiesApi.update(company.id, {
        name: name.trim(),
        sector: sector.trim(),
        currency,
        supportEmail: supportEmail.trim(),
        supportPhone: supportPhone.trim(),
        ticketPrefix: ticketPrefix.trim().toUpperCase(),
      });
      onCompanyUpdated(res.company);
      onNotify('success', t.settings.savedCompany);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Mise à jour impossible.');
    } finally {
      setSavingCompany(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await authApi.updateProfile({
        fullName: fullName.trim(),
        roleTitle: roleTitle.trim(),
        currentPassword: newPassword ? currentPassword : undefined,
        newPassword: newPassword || undefined,
      });
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      onNotify('success', t.settings.savedProfile);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Mise à jour profil impossible.');
    } finally {
      setSavingProfile(false);
    }
  };

  const canEditCompany = company.role === 'owner' || company.role === 'admin';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">{t.settings.title}</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Company Settings */}
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
            {t.settings.companySection}
          </h2>
          {!canEditCompany && (
            <p className="mb-4 text-xs text-slate-500">
              Lecture seule : seuls les propriétaires et administrateurs peuvent modifier ces paramètres.
            </p>
          )}
          <form onSubmit={handleSaveCompany} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.name}
              </label>
              <input
                type="text"
                required
                minLength={2}
                disabled={!canEditCompany}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.companyCreate.sector}
                </label>
                <input
                  type="text"
                  disabled={!canEditCompany}
                  value={sector}
                  onChange={(e) => setSector(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.companyCreate.currency}
                </label>
                <select
                  disabled={!canEditCompany}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as CompanyCurrency)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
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
                  disabled={!canEditCompany}
                  value={supportEmail}
                  onChange={(e) => setSupportEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.companyCreate.ticketPrefix}
                </label>
                <input
                  type="text"
                  maxLength={6}
                  disabled={!canEditCompany}
                  value={ticketPrefix}
                  onChange={(e) => setTicketPrefix(e.target.value.toUpperCase())}
                  className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.companyCreate.supportPhone}
              </label>
              <input
                type="text"
                disabled={!canEditCompany}
                value={supportPhone}
                onChange={(e) => setSupportPhone(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>

            {canEditCompany && (
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={savingCompany}
                  className="px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
                >
                  {savingCompany ? t.common.saving : t.common.save}
                </button>
              </div>
            )}
          </form>
        </section>

        {/* User Profile & Password */}
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
            {t.settings.profileSection}
          </h2>
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t.auth.email}
              </label>
              <input
                type="email"
                disabled
                value={user.email}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-slate-50 text-slate-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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

            <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.settings.currentPassword}
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.settings.newPassword}
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2.5 min-h-[42px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
              >
                {savingProfile ? t.common.saving : t.common.save}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
