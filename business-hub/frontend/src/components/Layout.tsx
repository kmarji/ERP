import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, auth } from '../lib/api';
import { cache, flush, queue } from '../lib/offline';
import { useI18n } from '../lib/i18n';
import { NAV } from '../nav';
import { ThemeButton } from '../theme';

export function Layout() {
  const { lang, setLang, t } = useI18n();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState(false); // phone/tablet: the sidebar slides over the page
  const [closed, setClosed] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('bh_nav_closed') ?? '[]'); } catch { return []; } });
  const toggle = (g: string) => setClosed((c) => { const n = c.includes(g) ? c.filter((x) => x !== g) : [...c, g]; try { localStorage.setItem('bh_nav_closed', JSON.stringify(n)); } catch { /* not saved */ } return n; });
  // The menu and the page scroll separately; opening a page starts it at the top.
  useEffect(() => { main.current?.scrollTo(0, 0); setMenu(false); }, [pathname]);
  const qc = useQueryClient();
  // Offline checklists sync as soon as the connection is back, from any screen.
  useEffect(() => {
    const run = () => { if (queue.list().some((x) => !x.error) && navigator.onLine) flush().then((r) => { if (r.synced || r.already) qc.invalidateQueries({ queryKey: ['me-checklists'] }); }); };
    run();
    window.addEventListener('online', run);
    const t = setInterval(run, 30_000);
    return () => { window.removeEventListener('online', run); clearInterval(t); };
  }, [qc]);
  const unread = useQuery({ queryKey: ['notif-count'], queryFn: () => api<any[]>('/notifications').then((r) => r.filter((n) => !n.readAt).length), refetchInterval: 60_000, retry: false });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/auth/me') });
  const owner = me.data?.roles?.some((r: { key: string; branchId: string | null; legalEntityId: string | null }) => r.key === 'OWNER' && !r.branchId && !r.legalEntityId);
  const items = NAV.filter((n) => !n.roles || owner || me.data?.isSystem || me.data?.roles?.some((r: { key: string }) => n.roles!.includes(r.key)) || n.areas?.some((a) => me.data?.areas?.includes(a)));
  const groups = [...new Set(items.map((n) => n.group))];

  return (
    <div className="flex h-screen overflow-hidden">
      {menu && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setMenu(false)} />}
      <aside className={`fixed inset-y-0 start-0 z-40 w-64 shrink-0 overflow-y-auto bg-brand-800 text-white shadow-xl transition-transform lg:static lg:translate-x-0 ${menu ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full'}`}>
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/15 text-sm font-bold ring-1 ring-white/20">A</span>
          <span className="text-lg font-semibold tracking-tight">ALFRED</span>
        </div>
        <nav className="space-y-6 px-3 pb-8">
          {groups.map((g) => (
            <div key={g}>
              <button type="button" onClick={() => toggle(g)} aria-expanded={!closed.includes(g)} className="flex w-full items-center justify-between px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-widest text-brand-100/50 hover:text-brand-100">
                {g}<span aria-hidden className={`transition-transform ${closed.includes(g) ? '-rotate-90 rtl:rotate-90' : ''}`}>▾</span>
              </button>
              {(!closed.includes(g) || items.some((n) => n.group === g && (n.to === '/' ? pathname === '/' : pathname.startsWith(n.to)))) && items.filter((n) => n.group === g).map((n) => (
                <NavLink
                  key={n.to}
                  to={n.to}
                  end={n.to === '/'}
                  className={({ isActive }) => `block rounded-lg border-s-2 px-3 py-1.5 text-sm transition-colors ${isActive ? 'border-brand-300 bg-white/10 font-medium text-white' : 'border-transparent text-brand-100 hover:bg-white/5 hover:text-white'}`}
                >
                  {t(n.label)}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-end gap-3 border-b border-brand-100 bg-brand-50 px-4 py-2.5 text-sm sm:px-6">
          <button className="me-auto rounded-lg border border-slate-300 px-2.5 py-1 text-base lg:hidden" aria-label="Menu" onClick={() => setMenu(true)}>☰</button>
          <ThemeButton className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs transition-colors hover:bg-slate-50" />
          <button className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs transition-colors hover:bg-slate-50" onClick={() => setLang(lang === 'en' ? 'ar' : 'en')}>
            {lang === 'en' ? 'العربية' : 'English'}
          </button>
          <Link to="/me?tab=Notifications" className="relative rounded-lg border border-slate-300 px-2.5 py-1 text-xs transition-colors hover:bg-slate-50" title="Notifications">🔔{!!unread.data && <span className="ms-1 rounded-full bg-red-600 px-1.5 text-white">{unread.data}</span>}</Link>
          <span className="hidden text-slate-500 md:inline">{me.data?.email}</span>
          {me.data?.email && <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-100 text-xs font-semibold uppercase text-brand-700">{me.data.email[0]}</span>}
          <button
            className="whitespace-nowrap text-brand-600 hover:underline"
            onClick={() => {
              cache.clear();
              auth.clear();
              nav('/login');
            }}
          >
            {t('Sign out')}
          </button>
        </header>
        <main ref={main} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
