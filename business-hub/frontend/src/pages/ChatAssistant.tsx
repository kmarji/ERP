import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Card, Empty, ErrorBox, Select, Table } from '../components/ui';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import { useI18n } from '../lib/i18n';

type Link = { id: string; channel: string; senderMasked: string; createdAt: string };
type Channels = { channels: string[]; contact: Record<string, string | undefined> };

const STEPS = [
  'Open WhatsApp and start a chat with the Business Hub number shown here.',
  'Tap "Link a chat" and copy the code.',
  'Send "LINK <code>" to that number. You will get "Linked" back.',
  'Now ask in your own words, for example "show me yesterday\'s sales", "top 5 items this week", "what is low in stock", "scheduled hours this week".',
  'Answers come from your own data in Business Hub, read-only: the assistant cannot change anything.',
];
const GOOD_TO_KNOW = [
  'Only owners can link a chat.',
  'The code works once and expires in 10 minutes.',
  'You can unlink any time here.',
  'Every question is recorded in the audit log.',
  'If a message is not answered, check that the number still shows as linked.',
];

export default function ChatAssistant() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const chans = useQuery({ queryKey: ['chat-channels'], queryFn: () => api<Channels>('/chat/channels') });
  const [channel, setChannel] = useState('');
  const [issued, setIssued] = useState<{ code: string; expiresAt: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const left = issued ? Math.max(0, Math.floor((new Date(issued.expiresAt).getTime() - now) / 1000)) : 0;
  const live = !!issued && left > 0;
  // The link happens in the chat app, so poll the list only while a code is live.
  const links = useQuery({ queryKey: ['chat-links'], queryFn: () => api<Link[]>('/chat/links'), refetchInterval: live ? 3000 : false });
  const make = useMutation({
    mutationFn: () => api<{ code: string; expiresAt: string }>('/chat/link-code', { method: 'POST', body: {} }),
    onSuccess: (d) => { setNow(Date.now()); setIssued(d); qc.invalidateQueries({ queryKey: ['chat-links'] }); },
  });
  const unlink = useMutation({ mutationFn: (id: string) => api(`/chat/links/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['chat-links'] }) });

  // Code lives in component state only (never persisted); tick once a second while it is shown.
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live]);
  useEffect(() => { if (issued && !live) qc.invalidateQueries({ queryKey: ['chat-links'] }); }, [issued, live, qc]);

  const channels = chans.data?.channels ?? [];
  const active = channel || channels[0] || '';
  const number = chans.data?.contact?.[active];

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <ErrorBox error={links.error ?? chans.error ?? make.error ?? unlink.error} />
      <div className="space-y-6">
        <Card title={t('Linked chats')}>
          {links.data?.length === 0 ? <Empty>{t('No chats are linked yet.')}</Empty> : (
            <Table head={[t('Channel'), t('Sender'), t('Linked on'), '']}>
              {links.data?.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2 font-medium">{l.channel}</td>
                  <td className="px-3 py-2" dir="ltr">{l.senderMasked}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{formatDate(l.createdAt)}</td>
                  <td className="px-3 py-2 text-end"><Button variant="danger" disabled={unlink.isPending} onClick={() => confirm(t('Unlink this chat? It will stop getting answers immediately.')) && unlink.mutate(l.id)}>{t('Unlink')}</Button></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card title={t('Link a chat')}>
          {channels.length === 0 ? (
            <Empty>{t('No chat app is set up yet. Ask whoever manages your server to set the WhatsApp details (see Integrations guide).')}</Empty>
          ) : (
            <div className="space-y-3 text-sm">
              {channels.length > 1 && <Select value={active} onChange={(e) => { setChannel(e.target.value); setIssued(null); }}>{channels.map((c) => <option key={c} value={c}>{c}</option>)}</Select>}
              <Button disabled={make.isPending} onClick={() => make.mutate()}>{t('Link a chat')}</Button>
              {issued && (
                <div className="rounded border border-slate-200 p-3">
                  {left > 0 ? (
                    <>
                      <p>{t('Send this exact message')}{number ? <> {t('to')} <span dir="ltr">{number}</span></> : null}:</p>
                      <p className="my-2 select-all font-mono text-lg" dir="ltr">LINK {issued.code}</p>
                      <p className="text-xs text-slate-500">{t('Expires in')} <span dir="ltr">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>. {t('The code works once.')}</p>
                    </>
                  ) : <p className="text-red-600">{t('This code has expired. Tap "Link a chat" for a new one.')}</p>}
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      <Card title={t('How to connect')}>
        <ol className="list-decimal space-y-2 ps-5 text-sm">{STEPS.map((s) => <li key={s}>{t(s)}</li>)}</ol>
        <h3 className="mb-1 mt-4 text-sm font-medium">{t('Good to know')}</h3>
        <ul className="list-disc space-y-1 ps-5 text-sm">{GOOD_TO_KNOW.map((s) => <li key={s}>{t(s)}</li>)}</ul>
      </Card>
    </div>
  );
}
