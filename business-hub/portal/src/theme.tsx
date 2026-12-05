import { useState } from 'react';
import { FONTS, SIZES, STYLES, THEMES } from './themes';

const KEY = 'bh_theme';
const LOOK = 'bh_look';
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

// Look and feel (brand colours, font, text size) is chosen once per business (owner, Settings > Appearance)
// and every app follows. Applied from the device cache before first paint (index.html), then refreshed here.
export type Look = { theme?: string; font?: string; size?: string; style?: string };
export function applyLook(l: Look) {
  const d = document.documentElement.dataset;
  const ok = (v: string | undefined, list: readonly { id: string }[], dflt: string) => (list.some((x) => x.id === v) ? v! : dflt);
  d.theme = ok(l.theme, THEMES, 'teal');
  d.font = ok(l.font, FONTS, 'sans');
  d.size = ok(l.size, SIZES, 'md');
  d.style = ok(l.style, STYLES, 'classic');
  try { localStorage.setItem(LOOK, JSON.stringify({ theme: d.theme, font: d.font, size: d.size, style: d.style })); } catch { /* not cached */ }
}

const NOT_A_BUSINESS = new Set(['status', 'interview', 'track', 'login']);
function businessSlug(): string | undefined {
  const seg = location.pathname.split('/')[1];
  const q = new URLSearchParams(location.search).get('tenant');
  try { return q ?? localStorage.getItem('bh_tenant') ?? localStorage.getItem('pos.tenant') ?? (seg && !NOT_A_BUSINESS.has(seg) ? seg : undefined) ?? import.meta.env.VITE_TENANT; } catch { return undefined; }
}

export function syncLook(slug = businessSlug()) {
  if (!slug) return;
  fetch(`${API}/theme/${encodeURIComponent(slug)}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && applyLook(d)).catch(() => { /* offline: keep the cached theme */ });
}

syncLook();
