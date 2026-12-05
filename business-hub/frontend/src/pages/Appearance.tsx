import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, ErrorBox } from '../components/ui';
import { api } from '../lib/api';
import { applyLook, Look } from '../theme';
import { FONTS, SIZES, THEMES } from '../themes';

const read = (): Required<Look> => { const d = document.documentElement.dataset; return { theme: d.theme ?? 'teal', font: d.font ?? 'sans', size: d.size ?? 'md' }; };
const pick = (on: boolean) => `rounded-xl border bg-white p-3 text-start transition hover:shadow-md ${on ? 'border-brand-600 ring-2 ring-brand-500/40' : 'border-slate-200'}`;

// Owner sets the look once; the back office, POS, portal, storefront and careers pages all follow it.
export default function Appearance() {
  const [cur, setCur] = useState(read());
  const save = useMutation({
    mutationFn: (change: Look) => api('/org/theme', { method: 'PUT', body: change }),
    onSuccess: (_r, change) => { applyLook({ ...cur, ...change }); setCur(read()); },
  });
  const go = (change: Look) => save.mutate(change);
  return (
    <div className="space-y-6">
      <ErrorBox error={save.error} />
      <p className="text-sm text-slate-500">These apply to every app for this business: back office, POS, employee portal, online store and careers. Each person still picks their own light or dark mode.</p>
      <Card title="Colour theme">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {THEMES.map((t) => (
            <button key={t.id} onClick={() => go({ theme: t.id })} disabled={save.isPending} aria-pressed={cur.theme === t.id} className={pick(cur.theme === t.id)}>
              <div className="mb-2 flex h-16 overflow-hidden rounded-lg border border-slate-200">
                <div className="w-1/4" style={{ background: t.dark }} />
                <div className="flex flex-1 flex-col justify-between bg-slate-50 p-1.5">
                  <div className="h-1.5 w-2/3 rounded bg-slate-300" />
                  <div className="h-3 w-1/2 rounded" style={{ background: t.swatch }} />
                </div>
              </div>
              <div className="flex items-center justify-between text-sm font-medium text-slate-800">{t.label}{cur.theme === t.id && <span className="text-xs text-brand-600">✓ Active</span>}</div>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Font">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          {FONTS.map((f) => (
            <button key={f.id} onClick={() => go({ font: f.id })} disabled={save.isPending} aria-pressed={cur.font === f.id} className={pick(cur.font === f.id)}>
              <div className="text-2xl text-slate-900" style={{ fontFamily: f.stack }}>Aa أب</div>
              <div className="mt-1 text-sm font-medium text-slate-800" style={{ fontFamily: f.stack }}>{f.label}</div>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Text size">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {SIZES.map((s) => (
            <button key={s.id} onClick={() => go({ size: s.id })} disabled={save.isPending} aria-pressed={cur.size === s.id} className={pick(cur.size === s.id)}>
              <div className="font-medium text-slate-900" style={{ fontSize: s.px }}>Aa</div>
              <div className="mt-1 text-sm text-slate-600">{s.label} · {s.px}px</div>
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
}
