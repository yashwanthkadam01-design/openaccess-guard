import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';

interface RetireDialogProps {
  route: string;
  onCancel: () => void;
  onConfirm: (payload: { route: string; reason: string; approvedBy: string }) => void;
}

export function RetireDialog({ route, onCancel, onConfirm }: RetireDialogProps) {
  const [reason, setReason] = useState('');
  const [approvedBy, setApprovedBy] = useState('@maintainer');
  const [error, setError] = useState('');

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onCancel();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = reason.trim();
    if (!trimmed) {
      setError('Enter a short reason explaining why this target is retired.');
      return;
    }
    onConfirm({
      route,
      reason: trimmed,
      approvedBy: approvedBy.trim() || '@maintainer',
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="retire-dialog-title"
    >
      <div className="w-full max-w-md border border-slate-200 bg-white p-6 shadow-lg dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="retire-dialog-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-50"
            >
              Retire historical target
            </h2>
            <p className="mt-1 font-mono text-xs text-slate-600 break-all dark:text-slate-400">
              {route}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close dialog"
            className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
              Reason for retirement
            </span>
            <input
              type="text"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError('');
              }}
              placeholder="e.g. Archived 2024 event per editorial policy"
              autoFocus
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
            />
            {error && (
              <span role="alert" className="block text-xs text-red-700 dark:text-red-400">
                {error}
              </span>
            )}
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
              Approved by
            </span>
            <input
              type="text"
              value={approvedBy}
              onChange={(e) => setApprovedBy(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
            >
              Record tombstone
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
