import { Link } from 'react-router-dom';
import { useI18n } from '../lib/i18n';
import { syncNow, useNet } from '../lib/offline';

// Always visible: whether the tablet can reach the server, what is waiting, and what went wrong.
export function Banner() {
  const n = useNet();
  const { t } = useI18n();
  let tone = 'bg-emerald-500';
  let text = t('Online');
  if (!n.online) {
    tone = 'bg-amber-500';
    text = `${t('Offline')}: ${n.pending} sale(s) waiting to sync`;
  } else if (n.rejected) {
    tone = 'bg-red-500';
    text = `Sync problems: ${n.rejected} sale(s) rejected`;
  } else if (n.syncing || n.pending) {
    tone = 'bg-sky-500';
    text = `Syncing ${n.pending} sale(s)...`;
  }
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-1 text-sm text-slate-600">
      <span className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${tone} ${n.online ? '' : 'animate-pulse'}`} />{text}{n.problem ? ` - ${n.problem}` : ''}</span>
      <span className="flex gap-4">
        {(n.rejected > 0 || n.pending > 0) && <Link to="/offline-sales" className="font-medium text-brand-600 underline">{t('Offline sales')}</Link>}
        {n.online && n.pending > 0 && <button className="font-medium text-brand-600 underline" onClick={() => void syncNow()}>{t('Sync now')}</button>}
      </span>
    </div>
  );
}
