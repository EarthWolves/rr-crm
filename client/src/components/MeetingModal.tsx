import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Building2, Clock, MapPin, Pencil, Trash2, UserRound } from 'lucide-react';
import { api, type Meeting, type MeetingStatus, type SearchResult } from '../api';
import { useMe, useUsers } from '../hooks';
import { MEETING_STATUS, fmtDateTime, fmtTime, fromLocalInput, parsePersonText, personLabel, timeAgo, toLocalInput } from '../lib';
import { Avatar, Button, Field, Modal, Pill, Spinner } from './ui';
import { useDebounced } from './QuickSearch';

export const NOTE_SOURCES = ['Wispr Flow', 'Meeting notes', 'Typed', 'Call recording', 'Email'];

function CompanyPicker({ value, onChange }: { value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const q = useDebounced(text.trim());
  const res = useQuery({
    queryKey: ['search', q],
    queryFn: () => api.get<SearchResult>(`/search?q=${encodeURIComponent(q)}&limit=8`),
    enabled: !value && q.length > 0,
    placeholderData: (prev) => prev,
  });
  if (value) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-gray-200 px-3 py-1.5 text-sm">
        <span className="inline-flex items-center gap-1.5"><Building2 className="size-3.5 text-gray-400" />{value.name}</span>
        <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={() => { onChange(null); setText(''); }}>Change</button>
      </div>
    );
  }
  const hits = [
    ...(res.data?.companies || []).map((c) => ({ id: c.id, name: c.name, sub: [c.city, c.state].filter(Boolean).join(', ') })),
    ...(res.data?.people || []).map((p) => ({ id: p.contact_id, name: p.contact_name, sub: personLabel(p) })),
  ].filter((h, i, a) => a.findIndex((x) => x.id === h.id) === i);
  return (
    <div className="relative">
      <input className="input" autoFocus placeholder="Search a company or person…" value={text}
        onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)} />
      {open && q && (
        <div className="absolute inset-x-0 top-full z-10 mt-1 max-h-60 overflow-y-auto rounded-xl bg-white py-1 shadow-lg ring-1 ring-black/5">
          {!hits.length && <div className="px-3 py-2 text-xs text-gray-400">{res.isFetching ? 'Searching…' : 'No match.'}</div>}
          {hits.map((h) => (
            <button key={h.id} type="button" onMouseDown={(e) => { e.preventDefault(); onChange({ id: h.id, name: h.name }); }} className="block w-full px-3 py-1.5 text-left hover:bg-indigo-50">
              <span className="block truncate text-sm">{h.name}</span>
              {h.sub && <span className="block truncate text-xs text-gray-500">{h.sub}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const defaultStart = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d.toISOString());
};

// Book a meeting, or edit one. A company is required; the person can be someone saved or new.
export function BookMeetingModal({
  open, onClose, meeting, company, start, onSaved,
}: {
  open: boolean;
  onClose: () => void;
  meeting?: Meeting | null;
  company?: { id: string; name: string } | null;
  start?: string;
  onSaved?: (m: Meeting) => void;
}) {
  const { users } = useUsers();
  const { data: me } = useMe();
  const [co, setCo] = useState<{ id: string; name: string } | null>(null);
  const [personId, setPersonId] = useState('');
  const [newPerson, setNewPerson] = useState('');
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [duration, setDuration] = useState(30);
  const [location, setLocation] = useState('');
  const [ownerId, setOwnerId] = useState('');

  useEffect(() => {
    if (!open) return;
    setCo(meeting ? { id: meeting.contact_id, name: meeting.contact_name } : company ?? null);
    setPersonId(meeting?.person_id || '');
    setNewPerson('');
    setTitle(meeting?.title || '');
    setStartsAt(meeting ? toLocalInput(meeting.starts_at) : start || defaultStart());
    setDuration(meeting?.ends_at ? Math.max(5, Math.round((Date.parse(meeting.ends_at) - Date.parse(meeting.starts_at)) / 60000)) : 30);
    setLocation(meeting?.location || '');
    setOwnerId(meeting?.owner_id || me?.id || '');
  }, [open, meeting, company, start, me?.id]);

  const people = useQuery({
    queryKey: ['search', '', co?.id],
    queryFn: () => api.get<SearchResult>(`/search?q=&contactId=${co!.id}`).then((r) => r.people),
    enabled: open && !!co,
  });

  const save = useMutation({
    mutationFn: () => {
      const s = fromLocalInput(startsAt)!;
      const picked = people.data?.find((p) => (p.id || `main:${p.name}`) === personId);
      const person = newPerson.trim()
        ? { personId: null, newPerson: parsePersonText(newPerson) }
        : picked && !picked.id ? { personId: null, newPerson: { name: picked.name, role: picked.role } }
        : { personId: personId || null };
      const body = {
        contactId: co!.id,
        ...person,
        title: title.trim() || undefined,
        startsAt: s,
        endsAt: new Date(Date.parse(s) + duration * 60000).toISOString(),
        location: location.trim() || null,
        ownerId: ownerId || null,
      };
      return meeting
        ? api.patch<{ meeting: Meeting }>(`/meetings/${meeting.id}`, body)
        : api.post<{ meeting: Meeting }>('/meetings', body);
    },
    onSuccess: (r) => { onSaved?.(r.meeting); onClose(); },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={meeting ? 'Edit meeting' : 'Book a meeting'}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!co || !startsAt} loading={save.isPending} onClick={() => save.mutate()}>{meeting ? 'Save' : 'Book meeting'}</Button>
      </>}
    >
      <div className="space-y-3">
        <Field label="Company">
          {meeting ? <div className="text-sm">{meeting.contact_name}</div> : <CompanyPicker value={co} onChange={(v) => { setCo(v); setPersonId(''); }} />}
        </Field>
        {co && (
          <Field label="With">
            <div className="flex gap-2">
              <select className="input flex-1" value={personId} disabled={!!newPerson.trim()} onChange={(e) => setPersonId(e.target.value)}>
                <option value="">Anyone at {co.name}</option>
                {(people.data || []).map((p) => <option key={p.id || `main:${p.name}`} value={p.id || `main:${p.name}`}>{personLabel(p)}</option>)}
              </select>
              <input className="input flex-1" placeholder="or new: Carlos (estimator)" value={newPerson} onChange={(e) => setNewPerson(e.target.value)} />
            </div>
          </Field>
        )}
        <Field label="Title">
          <input className="input" placeholder={co ? `Meeting with ${co.name}` : 'Meeting title'} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Field label="Starts">
            <input type="datetime-local" className="input" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </Field>
          <Field label="Length">
            <select className="input" value={duration} onChange={(e) => setDuration(+e.target.value)}>
              {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} hr`}</option>)}
              {![15, 30, 45, 60, 90, 120].includes(duration) && <option value={duration}>{duration} min</option>}
            </select>
          </Field>
        </div>
        <Field label="Where">
          <input className="input" placeholder="Zoom link, Google Meet, phone, address…" value={location} onChange={(e) => setLocation(e.target.value)} />
        </Field>
        <Field label="Owner">
          <select className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">Nobody</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

// A meeting with its notes; paste Wispr Flow or meeting notes in here and they also land on the company.
export function MeetingModal({ meetingId, onClose }: { meetingId: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['meeting', meetingId],
    queryFn: () => api.get<{ meeting: Meeting }>(`/meetings/${meetingId}`).then((r) => r.meeting),
    enabled: !!meetingId,
  });
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState('');
  const [source, setSource] = useState(NOTE_SOURCES[0]);
  const m = q.data;
  const setStatus = useMutation({ mutationFn: (status: MeetingStatus) => api.patch(`/meetings/${meetingId}`, { status }) });
  const addNote = useMutation({ mutationFn: () => api.post(`/meetings/${meetingId}/notes`, { body, source }), onSuccess: () => setBody('') });
  const del = useMutation({ mutationFn: () => api.del(`/meetings/${meetingId}`), onSuccess: onClose });
  useEffect(() => { setBody(''); setEditing(false); }, [meetingId]);

  const st = m ? MEETING_STATUS[m.status] : null;
  return (
    <>
      <Modal open={!!meetingId && !editing} onClose={onClose} width="max-w-2xl" title={m ? m.title : 'Meeting'}>
        {!m ? <div className="flex justify-center py-8"><Spinner /></div> : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600">
              <Link to={`/contacts/${m.contact_id}`} onClick={onClose} className="inline-flex items-center gap-1 font-medium text-gray-900 hover:underline"><Building2 className="size-3.5 text-gray-400" />{m.contact_name}</Link>
              {(m.person_name || m.person_role) && <span className="inline-flex items-center gap-1"><UserRound className="size-3.5 text-gray-400" />{personLabel({ name: m.person_name, role: m.person_role })}</span>}
              <span className="inline-flex items-center gap-1"><Clock className="size-3.5 text-gray-400" />{fmtDateTime(m.starts_at)}{m.ends_at && `–${fmtTime(m.ends_at)}`}</span>
              {m.location && <span className="inline-flex min-w-0 items-center gap-1"><MapPin className="size-3.5 shrink-0 text-gray-400" /><span className="truncate">{m.location}</span></span>}
              {m.owner_name && <span className="inline-flex items-center gap-1"><Avatar user={{ name: m.owner_name, color: m.owner_color || '#999' }} size={16} />{m.owner_name}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {st && <Pill color={st.color}>{st.label}</Pill>}
              <span className="mx-1 text-gray-300">|</span>
              {(Object.keys(MEETING_STATUS) as MeetingStatus[]).filter((s) => s !== m.status).map((s) => (
                <button key={s} className="rounded-md px-2 py-0.5 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-800" onClick={() => setStatus.mutate(s)}>Mark {MEETING_STATUS[s].label.toLowerCase()}</button>
              ))}
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>
                <Button size="sm" variant="ghost" onClick={() => confirm('Delete this meeting? Its notes stay on the company.') && del.mutate()}><Trash2 className="size-3.5" /></Button>
              </span>
            </div>

            <div className="rounded-xl border border-gray-200 bg-white focus-within:border-indigo-300 focus-within:ring-2 focus-within:ring-indigo-50">
              <textarea className="w-full resize-y rounded-xl bg-transparent px-3 py-2.5 text-sm outline-none" rows={5}
                placeholder="Paste or dictate meeting notes (Wispr Flow, transcript summary…)" value={body} onChange={(e) => setBody(e.target.value)}
                onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && body.trim()) addNote.mutate(); }} />
              <div className="flex items-center gap-2 border-t border-gray-100 px-2 py-1.5">
                <select className="input w-auto py-0.5 text-xs" value={source} onChange={(e) => setSource(e.target.value)}>
                  {NOTE_SOURCES.map((s) => <option key={s}>{s}</option>)}
                </select>
                <span className="mr-auto text-xs text-gray-400">Also shows on the company's timeline</span>
                <Button size="sm" variant="primary" disabled={!body.trim()} loading={addNote.isPending} onClick={() => addNote.mutate()}>Save notes</Button>
              </div>
            </div>

            <div className="space-y-2">
              {(m.notes || []).map((n) => (
                <div key={n.id} className="rounded-xl border border-gray-200 p-3">
                  <div className="mb-1 flex items-center gap-2 text-xs text-gray-500">
                    <Avatar user={n.user_name ? { name: n.user_name, color: n.user_color || '#999' } : null} size={16} />
                    <span className="font-medium text-gray-700">{n.user_name || 'Someone'}</span>
                    {n.source && <Pill>{n.source}</Pill>}
                    <span title={fmtDateTime(n.created_at)}>{timeAgo(n.created_at)}</span>
                  </div>
                  <div className="text-sm whitespace-pre-wrap">{n.body}</div>
                </div>
              ))}
              {!m.notes?.length && <div className="py-2 text-center text-xs text-gray-400">No notes on this meeting yet.</div>}
            </div>
          </div>
        )}
      </Modal>
      <BookMeetingModal open={editing} onClose={() => setEditing(false)} meeting={m} />
    </>
  );
}

export function MeetingRow({ m, onOpen, showCompany = true }: { m: Meeting; onOpen: (id: string) => void; showCompany?: boolean }) {
  const st = MEETING_STATUS[m.status];
  const d = new Date(m.starts_at);
  return (
    <button onClick={() => onOpen(m.id)} className={clsx('flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-gray-50', m.status === 'cancelled' && 'opacity-50')}>
      <div className="w-11 shrink-0 rounded-lg bg-indigo-50 py-0.5 text-center leading-tight text-indigo-700">
        <div className="text-[10px] font-medium uppercase">{d.toLocaleDateString(undefined, { month: 'short' })}</div>
        <div className="text-base font-semibold">{d.getDate()}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{showCompany ? m.contact_name : m.title}</div>
        <div className="flex flex-wrap gap-x-2 text-xs text-gray-500">
          <span>{d.toLocaleDateString(undefined, { weekday: 'short' })} {fmtTime(m.starts_at)}</span>
          {(m.person_name || m.person_role) && <span>{personLabel({ name: m.person_name, role: m.person_role })}</span>}
          {m.note_count > 0 && <span>{m.note_count} note{m.note_count === 1 ? '' : 's'}</span>}
        </div>
      </div>
      {m.status !== 'scheduled' && <Pill color={st?.color}>{st?.label}</Pill>}
      {m.owner_name && <Avatar user={{ name: m.owner_name, color: m.owner_color || '#999' }} size={20} />}
    </button>
  );
}

