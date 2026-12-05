import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorBox } from '../components/ui';
import { api } from '../lib/api';
import { applyBrand } from '../theme';
import { THEMES } from '../themes';

// Owner picks the brand theme once; the back office, POS, portal, storefront and careers pages all follow it.
export default function Appearance() {
  const [current, setCurrent] = useState(document.documentElement.dataset.theme ?? 'teal');
  const save = useMutation({
    mutationFn: (theme: string) => api('/org/theme', { method: 'PUT', body: { theme } }),
    onSuccess: (_r, theme) => { applyBrand(theme); setCurrent(theme); },
  });
  return (
    <Card title="Brand theme">
      <p className="mb-4 text-sm text-slate-500">Applies to every app for this business: back office, POS, employee portal, online store and careers. Each person still picks their own light or dark mode.</p>
      <ErrorBox error={save.error} />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {THEMES.map((t) => (
          <button key={t.id} onClick={() => save.mutate(t.id)} disabled={save.isPending} aria-pressed={current === t.id}
            className={`rounded-xl border bg-white p-3 text-start transition hover:shadow-md ${current === t.id ? 'border-brand-600 ring-2 ring-brand-500/40' : 'border-slate-200'}`}>
            <div className="mb-2 flex h-16 overflow-hidden rounded-lg border border-slate-200">
              <div className="w-1/4" style={{ background: t.dark }} />
              <div className="flex flex-1 flex-col justify-between bg-slate-50 p-1.5">
                <div className="h-1.5 w-2/3 rounded bg-slate-300" />
                <div className="h-3 w-1/2 rounded" style={{ background: t.swatch }} />
              </div>
            </div>
            <div className="flex items-center justify-between text-sm font-medium text-slate-800">
              {t.label}
              {current === t.id && <span className="text-xs text-brand-600">✓ Active</span>}
            </div>
          </button>
        ))}
      </div>
    </Card>
  );
}
