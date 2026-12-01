import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { companiesApi } from '../services/api.ts';
import type { Company, CompanyCurrency } from '../types.ts';

export function CreateCompanyModal({
  open,
  onClose,
  onCreated,
  onNotify,
  defaultEmail,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (company: Company) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  defaultEmail: string;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [sector, setSector] = useState('Services & E-commerce');
  const [currency, setCurrency] = useState<CompanyCurrency>('XOF');
  const [supportEmail, setSupportEmail] = useState(defaultEmail);
  const [supportPhone, setSupportPhone] = useState('');
  const [ticketPrefix, setTicketPrefix] = useState('RD');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      onNotify('error', 'Le nom doit contenir au moins 2 caractères.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await companiesApi.create({
        name: name.trim(),
        sector: sector.trim() || 'Services & Commerce',
        currency,
        supportEmail: supportEmail.trim() || defaultEmail,
        supportPhone: supportPhone.trim(),
        ticketPrefix: ticketPrefix.trim() || 'RD',
      });
      onCreated(res.company);
      setName('');
      setSupportPhone('');
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              {t.companyCreate.title}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{t.companyCreate.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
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
              className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              placeholder="+228 90 00 00 00"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 min-h-[40px] text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 min-h-[40px] text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? t.common.saving : t.companyCreate.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
