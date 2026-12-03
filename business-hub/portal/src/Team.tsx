import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { Button, Card, Empty, ErrorBox, Field, Input, Select, StatusBadge, Tabs } from './ui';
import { api } from './api';
import { addDays, formatDate, formatTime, ymd } from './format';

const hm = (m: number | null | undefined) => (m ? `${Math.floor(m / 60)} h ${m % 60} min` : '-');

// Manager tools for the phone: roster for one day, and punches waiting for approval. Branch scope and roles are enforced by the API.
export default function Team({ leave, manager }: { leave: ReactNode; manager: boolean }) {
  const [tab, setTab] = useState(manager ? 'Schedule' : 'Leave');
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api<any[]>('/org/branches'), enabled: manager });
  const [picked, setBranch] = useState('');
  const branchId = picked || (branches.data?.length === 1 ? branches.data[0].id : '');
  return (
    <div className="space-y-4">
      {manager && <Tabs tabs={['Schedule', 'Time', 'Leave']} value={tab} onChange={setTab} />}
      {tab !== 'Leave' && (
        <Card><Field label="Branch · الفرع"><Select value={branchId} onChange={(e) => setBranch(e.target.value)}><option value="">Select...</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field></Card>
      )}
      {tab === 'Schedule' ? <Schedule branchId={branchId} /> : tab === 'Time' ? <TimeApprovals branchId={branchId} /> : leave}
    </div>
  );
}

function Schedule({ branchId }: { branchId: string }) {
  const [date, setDate] = useState(ymd(new Date()));
  const [edit, setEdit] = useState<{ employee: any; shift?: any } | null>(null);
  const emps = useQuery({ queryKey: ['t-emps', branchId], queryFn: () => api<any[]>(`/employees?branchId=${branchId}&status=ACTIVE`), enabled: !!branchId });
  const shifts = useQuery({ queryKey: ['t-shifts', date], queryFn: () => api<any[]>(`/schedules?from=${date}&to=${date}`) });
  if (!branchId) return <Card><Empty>Select a branch.</Empty></Card>;
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-center gap-2">
          <Button variant="ghost" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}>&lt;</Button>
          <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <Button variant="ghost" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}>&gt;</Button>
        </div>
      </Card>
      <ErrorBox error={emps.error ?? shifts.error} />
      {edit && <ShiftForm key={`${edit.employee.id}:${edit.shift?.id}`} {...edit} date={date} branchId={branchId} onClose={() => setEdit(null)} />}
      <Card title={`Roster · ${date}`}>
        {emps.data?.length === 0 ? <Empty>No employees.</Empty> : emps.data?.map((e) => {
          const mine = (shifts.data ?? []).filter((s) => s.employeeId === e.id && s.status !== 'CANCELLED' && s.date.slice(0, 10) === date);
          return (
            <div key={e.id} className="flex items-center justify-between gap-2 border-b py-2 last:border-0">
              <span className="font-medium">{e.name}</span>
              <span className="flex flex-wrap justify-end gap-1">
                {mine.map((s) => <Button key={s.id} variant="ghost" onClick={() => setEdit({ employee: e, shift: s })}>{formatTime(s.startAt)}-{formatTime(s.endAt)}{s.status === 'PENDING_APPROVAL' ? ' ⏳' : ''}</Button>)}
                <Button variant="ghost" aria-label={`Add shift for ${e.name}`} onClick={() => setEdit({ employee: e })}>+</Button>
              </span>
            </div>
          );
        })}
      </Card>
    </div>
  );
}

function ShiftForm({ employee, shift, date, branchId, onClose }: { employee: any; shift?: any; date: string; branchId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const tpls = useQuery({ queryKey: ['t-tpls', branchId], queryFn: () => api<any[]>(`/shift-templates?branchId=${branchId}`) });
  const [f, setF] = useState({ templateId: shift?.templateId ?? '', start: shift ? formatTime(shift.startAt) : '09:00', end: shift ? formatTime(shift.endAt) : '17:00', rest: '', over: '' });
  const [ask, setAsk] = useState({ rest: false, over: false });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const done = () => { qc.invalidateQueries({ queryKey: ['t-shifts'] }); onClose(); };
  const instant = (time: string, plus = 0) => new Date(new Date(`${date}T${time}:00+03:00`).getTime() + plus * 86_400_000).toISOString(); // Jordan is UTC+3
  const save = useMutation({
    mutationFn: () => {
      const body = { date, ...(f.templateId ? { templateId: f.templateId } : { startAt: instant(f.start), endAt: instant(f.end, f.end <= f.start ? 1 : 0) }), ...(ask.rest && { overrideRestReason: f.rest.trim() }), ...(ask.over && { overLimitReason: f.over.trim() }) };
      return shift ? api(`/schedules/${shift.id}`, { method: 'PATCH', body }) : api('/schedules', { body: { ...body, employeeId: employee.id, branchId } });
    },
    onSuccess: done,
    onError: (e: Error) => setAsk((a) => ({ rest: a.rest || /hours of rest/.test(e.message), over: a.over || /weekly maximum/.test(e.message) })),
  });
  const cancel = useMutation({ mutationFn: () => api(`/schedules/${shift.id}/cancel`, { method: 'POST' }), onSuccess: done });
  const missing = (ask.rest && f.rest.trim().length < 3) || (ask.over && f.over.trim().length < 3);
  return (
    <Card title={`${shift ? 'Edit shift' : 'Add shift'}: ${employee.name}`} className="border-brand-500">
      <ErrorBox error={save.error ?? cancel.error ?? tpls.error} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Shift"><Select value={f.templateId} onChange={set('templateId')}><option value="">Own times</option>{tpls.data?.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name} {t.startTime}-{t.endTime}</option>)}</Select></Field>
        {!f.templateId && <div className="flex gap-3">
          <Field label="Start"><Input type="time" required value={f.start} onChange={set('start')} /></Field>
          <Field label={f.end <= f.start ? 'End (next day)' : 'End'}><Input type="time" required value={f.end} onChange={set('end')} /></Field>
        </div>}
        {(ask.rest || ask.over) && (
          <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            {ask.rest && <Field label="Reason for less rest between shifts (recorded)"><Input required minLength={3} value={f.rest} onChange={set('rest')} /></Field>}
            {ask.over && <><p>You can save anyway. HR and the owner are told.</p><Field label="Reason for going over the weekly limit"><Input required minLength={3} value={f.over} onChange={set('over')} /></Field></>}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={save.isPending || missing}>{ask.rest || ask.over ? 'Save anyway' : 'Save shift'}</Button>
          {shift && <Button type="button" variant="danger" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Cancel shift</Button>}
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </form>
    </Card>
  );
}

function TimeApprovals({ branchId }: { branchId: string }) {
  const qc = useQueryClient();
  const to = ymd(new Date());
  const from = addDays(to, -6);
  const [all, setAll] = useState(false);
  const emps = useQuery({ queryKey: ['t-emps-all', branchId], queryFn: () => api<any[]>(`/employees?branchId=${branchId}`), enabled: !!branchId });
  const list = useQuery({ queryKey: ['t-time', branchId], queryFn: () => api<any[]>(`/time-entries?branchId=${branchId}&from=${from}&to=${to}`), enabled: !!branchId });
  const refresh = () => qc.invalidateQueries({ queryKey: ['t-time'] });
  const approve = useMutation({ mutationFn: (id: string) => api(`/time-entries/${id}/approve`, { method: 'POST' }), onSuccess: refresh });
  const period = useMutation({ mutationFn: () => api<{ approved: number }>('/time-entries/approve-period', { body: { branchId, from, to } }), onSuccess: refresh });
  if (!branchId) return <Card><Empty>Select a branch.</Empty></Card>;
  const rows = (list.data ?? []).filter((e) => all || e.status !== 'APPROVED').sort((a, b) => b.clockIn.localeCompare(a.clockIn));
  const name = (id: string) => emps.data?.find((e) => e.id === id)?.name ?? '…';
  return (
    <Card title={`Punches · ${from} to ${to}`}>
      <ErrorBox error={list.error ?? approve.error ?? period.error} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show approved too</label>
        <Button disabled={period.isPending} onClick={() => confirm('Approve every completed punch in this period for the branch?') && period.mutate()}>Approve all complete</Button>
        {period.data && <span className="text-sm text-slate-600">{period.data.approved} approved.</span>}
      </div>
      {rows.length === 0 ? <Empty>Nothing waiting.</Empty> : rows.map((e) => (
        <div key={e.id} className="flex items-center justify-between gap-2 border-b py-2 last:border-0">
          <div className="text-sm">
            <div className="font-medium">{name(e.employeeId)} <StatusBadge status={e.status} /></div>
            <div className="text-xs text-slate-500">{formatDate(e.clockIn)} → {e.clockOut ? formatDate(e.clockOut) : 'still open'}</div>
            <div className="text-xs">{hm(e.workedMinutes)}{e.overtimeMinutes ? ` · OT ${hm(e.overtimeMinutes)}` : ''}{e.lateMinutes ? ` · late ${e.lateMinutes} min` : ''}{(e.flags ?? []).map((x: any) => ` · ${x.code}`)}</div>
          </div>
          {e.status === 'COMPLETE' && <Button disabled={approve.isPending} onClick={() => approve.mutate(e.id)}>Approve</Button>}
        </div>
      ))}
    </Card>
  );
}
