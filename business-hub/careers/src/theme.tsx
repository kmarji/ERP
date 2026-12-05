import { useState } from 'react';
import { THEMES } from './themes';

const KEY = 'bh_theme';
const BRAND = 'bh_brand';
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
const isDark = () => document.documentElement.classList.contains('dark');

// The saved choice wins; otherwise follow the system. index.html applies it before first paint to avoid a flash.
export function ThemeButton({ className = '' }: { className?: string }) {
  const [dark, setDark] = useState(isDark());
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem(KEY, next ? 'dark' : 'light'); } catch { /* private mode: not saved */ }
    setDark(next);
  };
  return (
    <button className={className} onClick={toggle} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} title={dark ? 'Light mode' : 'Dark mode'}>
      {dark ? '☀' : '☾'}
    </button>
  );
}

// Brand colours are chosen once per business (owner, Settings > Appearance) and every app follows.
// Applied from the device cache before first paint (index.html), then refreshed from the server here.
export function applyBrand(id: string) {
  if (!THEMES.some((t) => t.id === id)) id = 'teal';
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem(BRAND, id); } catch { /* not cached */ }
}

const NOT_A_BUSINESS = new Set(['status', 'interview', 'track', 'login']);
function businessSlug(): string | undefined {
  const seg = location.pathname.split('/')[1];
  const q = new URLSearchParams(location.search).get('tenant');
  try { return q ?? localStorage.getItem('bh_tenant') ?? localStorage.getItem('pos.tenant') ?? (seg && !NOT_A_BUSINESS.has(seg) ? seg : undefined) ?? import.meta.env.VITE_TENANT; } catch { return undefined; }
}

export function syncBrand(slug = businessSlug()) {
  if (!slug) return;
  fetch(`${API}/theme/${encodeURIComponent(slug)}`).then((r) => (r.ok ? r.json() : null)).then((d) => d?.theme && applyBrand(d.theme)).catch(() => { /* offline: keep the cached theme */ });
}

syncBrand();
