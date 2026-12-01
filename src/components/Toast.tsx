import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.tsx';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error';
  text: string;
}

export function Toast({
  toast,
  onDismiss,
}: {
  toast: ToastMessage | null;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  if (!toast) return null;

  const isSuccess = toast.type === 'success';
  return (
    <div className="fixed bottom-5 right-4 left-4 sm:left-auto sm:max-w-sm z-50 pointer-events-auto">
      <div
        role="status"
        className={`flex items-start gap-3 px-4 py-3.5 rounded-xl border shadow-lg ${
          isSuccess
            ? 'bg-slate-900 text-white border-slate-700'
            : 'bg-red-900 text-white border-red-700'
        }`}
      >
        {isSuccess ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
        ) : (
          <AlertCircle className="w-5 h-5 text-red-200 shrink-0 mt-0.5" />
        )}
        <p className="text-sm font-medium leading-snug flex-1">{toast.text}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t.common.close}
          className="text-slate-300 hover:text-white p-1 -m-1 shrink-0 min-h-[32px] min-w-[32px] flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
