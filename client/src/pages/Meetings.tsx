import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { api, type Meeting } from '../api';
import { useUsers } from '../hooks';
import { MEETING_STATUS, fmtTime, toLocalInput } from '../lib';
import { Button, PageHeader } from '../components/ui';
import { BookMeetingModal, MeetingModal, MeetingRow } from '../components/MeetingModal';

const DAY = 86400000;
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export default function Meetings() {
  const { users } = useUsers();
  const [params, setParams] = useSearchParams();
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; });
  const [owner, setOwner] = useState('all');
  const [booking, setBooking] = useState<{ start?: string } | null>(null);
  const openId = params.get('meeting');
  const open = (id: string | null) => setParams((p) => { if (id) p.set('meeting', id); else p.delete('meeting'); return p; }, { replace: true });

  // Six weeks starting on the Sunday on or before the 1st.
  const gridStart = new Date(month);
  gridStart.setDate(1 - month.getDay());
  const days = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
  const gridEnd = new Date(days[41].getTime() + DAY);

  const cal = useQuery({
    queryKey: ['meetings', 'grid', gridStart.toISOString(), owner],
    queryFn: () => api.get<{ meetings: Meeting[] }>(`/meetings?from=${gridStart.toISOString()}&to=${gridEnd.toISOString()}&owner=${owner}`).then((r) => r.meetings),
  });
  const upcoming = useQuery({
    queryKey: ['meetings', 'upcoming', owner],
    queryFn: () => api.get<{ meetings: Meeting[] }>(`/meetings?from=${new Date().toISOString()}&owner=${owner}&limit=30`).then((r) => r.meetings),
  });
  const today = new Date();

  return (
    <div>
      <PageHeader title="Meetings" icon={<CalendarDays className="size-4" />}>
        <select className="input w-auto" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="all">Everyone</option>
          <option value="me">Mine</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <Button variant="primary" size="sm" onClick={() => setBooking({})}><Plus className="size-3.5" /> Book meeting</Button>
      </PageHeader>
      <div className="grid gap-4 p-4 xl:grid-cols-[1fr_22rem]">
        <div className="card overflow-hidden">
          <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-2.5">
            <h3 className="text-sm font-semibold">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
            <div className="ml-auto flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft className="size-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</Button>
              <Button size="sm" variant="ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight className="size-4" /></Button>
            </div>
          </div>
          <div className="grid grid-cols-7 border-b border-gray-100 text-center text-[11px] font-medium text-gray-400 uppercase">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="py-1">{d}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {days.map((d) => {
              const list = (cal.data || []).filter((m) => sameDay(new Date(m.starts_at), d));
              const inMonth = d.getMonth() === month.getMonth();
              return (
                <div
                  key={d.toISOString()}
                  className={clsx('group min-h-24 border-r border-b border-gray-100 p-1 [&:nth-child(7n)]:border-r-0', !inMonth && 'bg-gray-50/60')}
                  onDoubleClick={() => { const s = new Date(d); s.setHours(10); setBooking({ start: toLocalInput(s.toISOString()) }); }}
                >
                  <div className="flex items-center justify-between">
                    <span className={clsx('flex size-6 items-center justify-center rounded-full text-xs', sameDay(d, today) ? 'bg-indigo-600 font-semibold text-white' : inMonth ? 'text-gray-700' : 'text-gray-300')}>{d.getDate()}</span>
                    <button title="Book on this day" className="rounded p-0.5 text-gray-300 opacity-0 group-hover:opacity-100 hover:text-gray-700"
                      onClick={() => { const s = new Date(d); s.setHours(10); setBooking({ start: toLocalInput(s.toISOString()) }); }}>
                      <Plus className="size-3.5" />
                    </button>
                  </div>
                  <div className="mt-0.5 space-y-0.5">
                    {list.map((m) => (
                      <button key={m.id} onClick={() => open(m.id)} title={`${m.title} · ${m.contact_name}`}
                        className={clsx('block w-full truncate rounded px-1 py-0.5 text-left text-[11px] hover:brightness-95', m.status === 'cancelled' && 'line-through opacity-60')}
                        style={{ background: `${MEETING_STATUS[m.status]?.color || '#0071e3'}1f`, color: MEETING_STATUS[m.status]?.color || '#0071e3' }}>
                        <span className="font-medium">{fmtTime(m.starts_at)}</span> {m.contact_name}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="card self-start overflow-hidden">
          <h3 className="border-b border-gray-100 px-4 py-2.5 text-sm font-semibold">Coming up</h3>
          <div className="max-h-[36rem] divide-y divide-gray-50 overflow-y-auto">
            {(upcoming.data || []).filter((m) => m.status !== 'cancelled').map((m) => <MeetingRow key={m.id} m={m} onOpen={open} />)}
            {!upcoming.isLoading && !upcoming.data?.some((m) => m.status !== 'cancelled') && (
              <div className="px-4 py-6 text-center text-sm text-gray-400">Nothing booked.</div>
            )}
          </div>
        </div>
      </div>
      <BookMeetingModal open={!!booking} onClose={() => setBooking(null)} start={booking?.start} onSaved={(m) => open(m.id)} />
      <MeetingModal meetingId={openId} onClose={() => open(null)} />
    </div>
  );
}
