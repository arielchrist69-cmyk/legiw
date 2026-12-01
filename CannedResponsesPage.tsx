import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Plus, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';
import { inboxApi } from '../services/api.ts';
import type { CannedResponseRecord, Company } from '../types.ts';

export function CannedResponsesPage({
  company,
  onNotify,
}: {
  company: Company;
  onNotify: (type: 'success' | 'error', text: string) => void;
}) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<CannedResponseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [shortcut, setShortcut] = useState('/');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await inboxApi.listCanned(company.id);
      setTemplates(res.templates);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Chargement impossible.');
    } finally {
      setLoading(false);
    }
  }, [company.id, onNotify]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  const handleCopy = async (tpl: CannedResponseRecord) => {
    try {
      await navigator.clipboard.writeText(tpl.body);
      setCopiedId(tpl.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === tpl.id ? null : prev));
      }, 1800);
    } catch {
      onNotify('error', 'Copie presse-papiers impossible.');
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2 || body.trim().length < 2) return;
    setSubmitting(true);
    try {
      const res = await inboxApi.createCanned(company.id, {
        title: title.trim(),
        shortcut: shortcut.trim(),
        body: body.trim(),
      });
      setTemplates((prev) => [...prev, res.template]);
      setTitle('');
      setShortcut('/');
      setBody('');
      setModalOpen(false);
      onNotify('success', 'Modèle enregistré.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (templateId: string) => {
    try {
      await inboxApi.deleteCanned(company.id, templateId);
      setTemplates((prev) => prev.filter((item) => item.id !== templateId));
      onNotify('success', 'Modèle supprimé.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Suppression impossible.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">{t.canned.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{t.canned.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[40px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{t.canned.newTemplate}</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-4">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-20 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : templates.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">{t.canned.empty}</div>
        ) : (
          <div className="divide-y divide-slate-200">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-slate-50/70 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">{tpl.title}</h2>
                    {tpl.shortcut && (
                      <span className="text-xs font-mono text-[#1D4ED8] bg-slate-100 px-2 py-0.5 rounded">
                        {tpl.shortcut}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm text-slate-600 whitespace-pre-wrap leading-relaxed">
                    {tpl.body}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopy(tpl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                  >
                    {copiedId === tpl.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                        <span>{t.common.copied}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>{t.common.copy}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(tpl.id)}
                    aria-label={t.common.delete}
                    className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-red-700 hover:border-red-200 hover:bg-red-50 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                {t.canned.newTemplate}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label={t.common.close}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.canned.titleLabel}
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ex: Accueil client"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {t.canned.shortcutLabel}
                  </label>
                  <input
                    type="text"
                    maxLength={30}
                    value={shortcut}
                    onChange={(e) => setShortcut(e.target.value)}
                    placeholder="/bonjour"
                    className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {t.canned.bodyLabel}
                </label>
                <textarea
                  required
                  minLength={2}
                  rows={5}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 min-h-[40px] rounded-lg bg-[#1D4ED8] text-white text-sm font-medium hover:bg-[#1E40AF] disabled:opacity-60"
                >
                  {submitting ? t.common.saving : t.common.create}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
