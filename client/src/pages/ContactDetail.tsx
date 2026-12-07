import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  ArrowLeft, ArrowRight, CalendarClock, CalendarDays, CheckSquare, Globe, MessageSquare, MoreHorizontal, Phone, PhoneCall, Plus, Sparkles, Trash2, UserPlus, UserRound, X,
} from 'lucide-react';
import { api, type Activity, type Attribute, type Call, type Contact, type Meeting, type Note, type Person, type SearchResult, type Task } from '../api';
import { useAttributes, usePipelines, useUsers } from '../hooks';
import { CORE_FIELDS, fmtDate, fmtDateTime, fromLocalInput, isOverdue, outcomeOf, parsePersonText, personLabel, prettySite, siteHref, telHref, timeAgo, toLocalInput } from '../lib';
import { Button, EmptyState, Menu, MenuItem, PageLoader, Pill, toast } from '../components/ui';
import { LogCallModal } from '../components/CallForm';
import { TaskRow } from './Tasks';
import { NoteCard, NoteComposer, TradesEditor } from '../components/Notes';
import { TodoComposer } from '../components/TodoList';
import { BookMeetingModal, MeetingModal, MeetingRow } from '../components/MeetingModal';

type Tab = 'activity' | 'notes' | 'calls' | 'tasks';

export default function ContactDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('activity');
  const [logging, setLogging] = useState(false);

  const contactQ = useQuery({ queryKey: ['contact', id], queryFn: () => api.get<{ contact: Contact }>(`/contacts/${id}`).then((r) => r.contact) });
  const notesQ = useQuery({ queryKey: ['notes', id], queryFn: () => api.get<{ notes: Note[] }>(`/contacts/${id}/notes`).then((r) => r.notes) });
  const callsQ = useQuery({ queryKey: ['calls', id], queryFn: () => api.get<{ calls: Call[] }>(`/contacts/${id}/calls`).then((r) => r.calls) });
  const tasksQ = useQuery({ queryKey: ['tasks', 'contact', id], queryFn: () => api.get<{ tasks: Task[] }>(`/tasks?assignee=all&contactId=${id}`).then((r) => r.tasks) });
  const timelineQ = useQuery({ queryKey: ['timeline', id], queryFn: () => api.get<{ activity: Activity[] }>(`/contacts/${id}/timeline`).then((r) => r.activity) });

  const del = useMutation({
    mutationFn: () => api.del(`/contacts/${id}`),
    onSuccess: () => {
      toast('Contact deleted');
      navigate('/contacts');
    },
  });

  const c = contactQ.data;
  if (contactQ.isLoading) return <PageLoader />;
  if (!c) return <EmptyState title="Contact not found"><Link className="text-indigo-600" to="/contacts">Back to contacts</Link></EmptyState>;

  const notes = notesQ.data || [];
  const calls = callsQ.data || [];
  const tasks = tasksQ.data || [];

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-gray-200 px-4 py-3 sm:px-6">
          <button onClick={() => navigate(-1)} className="mb-2 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-800">
            <ArrowLeft className="size-3" /> Back
          </button>
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-500 text-lg font-semibold text-white">
              {c.name[0]?.toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-xl font-semibold">{c.name}</h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500">
                {c.phone && <a href={telHref(c.phone)} className="inline-flex items-center gap-1 hover:text-indigo-600"><Phone className="size-3.5" />{c.phone}</a>}
                {c.website && <a href={siteHref(c.website)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-indigo-600"><Globe className="size-3.5" />{prettySite(c.website)}</a>}
                {(c.city || c.state) && <span>{[c.city, c.state].filter(Boolean).join(', ')}</span>}
                <span>{c.call_count} call{c.call_count === 1 ? '' : 's'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {c.phone && (
                <a href={telHref(c.phone)} onClick={() => setTimeout(() => setLogging(true), 300)}>
                  <Button><Phone className="size-3.5" /> Call</Button>
                </a>
              )}
              <Button variant="primary" onClick={() => setLogging(true)}><PhoneCall className="size-3.5" /> Log call</Button>
              <Menu align="right" trigger={<Button variant="ghost"><MoreHorizontal className="size-4" /></Button>}>
                {(close) => (
                  <MenuItem danger onClick={() => { close(); if (confirm(`Delete ${c.name}? This also deletes its calls, notes and tasks.`)) del.mutate(); }}>
                    <Trash2 className="size-4" /> Delete contact
                  </MenuItem>
                )}
              </Menu>
            </div>
          </div>
        </div>

        <div className="flex gap-1 border-b border-gray-200 px-4 sm:px-6">
          {([
            ['activity', 'Activity', null],
            ['notes', 'Notes', notes.length],
            ['calls', 'Calls', calls.length],
            ['tasks', 'Tasks', tasks.filter((t) => !t.done).length],
          ] as const).map(([k, label, n]) => (
            <button key={k} onClick={() => setTab(k)} className={clsx('-mb-px border-b-2 px-2.5 py-2 text-sm', tab === k ? 'border-gray-900 font-medium text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800')}>
              {label}
              {!!n && <span className="ml-1.5 rounded bg-gray-100 px-1 text-xs text-gray-500">{n}</span>}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {tab === 'activity' && (
            <>
              <NoteComposer contactId={c.id} />
              <Timeline notes={notes} calls={calls} activity={timelineQ.data || []} />
            </>
          )}
          {tab === 'notes' && (
            <>
              <NoteComposer contactId={c.id} />
              <div className="mt-4 space-y-3">
                {notes.map((n) => <NoteCard key={n.id} note={n} />)}
                {!notes.length && <EmptyState icon={<MessageSquare className="size-8" />} title="No notes yet" />}
              </div>
            </>
          )}
          {tab === 'calls' && (
            <div className="space-y-3">
              {calls.map((cl) => <CallCard key={cl.id} call={cl} />)}
              {!calls.length && (
                <EmptyState icon={<PhoneCall className="size-8" />} title="No calls logged">
                  <Button className="mt-2" variant="primary" onClick={() => setLogging(true)}>Log a call</Button>
                </EmptyState>
              )}
            </div>
          )}
          {tab === 'tasks' && <ContactTasks contactId={c.id} contactName={c.name} tasks={tasks} />}
        </div>
      </div>

      <aside className="w-full shrink-0 overflow-y-auto border-t border-gray-200 bg-gray-50/50 lg:w-96 lg:border-t-0 lg:border-l">
        <PipelinesSection contact={c} />
        <PeopleSection contact={c} />
        <MeetingsSection contact={c} />
        <DetailsSection contact={c} />
      </aside>

      <LogCallModal open={logging} onClose={() => setLogging(false)} contactId={c.id} contactName={c.name} entries={c.entries} />
    </div>
  );
}

// ---------------- Sidebar ----------------

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-b border-gray-200 px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold tracking-wide text-gray-500 uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function PipelinesSection({ contact }: { contact: Contact }) {
  const { pipelines } = usePipelines();
  const move = useMutation({ mutationFn: ({ entryId, stageId }: { entryId: string; stageId: string }) => api.patch(`/entries/${entryId}`, { stageId }) });
  const remove = useMutation({ mutationFn: (entryId: string) => api.del(`/entries/${entryId}`) });
  const add = useMutation({ mutationFn: (pipelineId: string) => api.post(`/pipelines/${pipelineId}/entries`, { contactIds: [contact.id] }) });
  const available = pipelines.filter((p) => !contact.entries.some((e) => e.pipeline_id === p.id));

  return (
    <Section
      title="Pipelines"
      action={
        available.length > 0 && (
          <Menu align="right" trigger={<button className="rounded p-0.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700"><Plus className="size-4" /></button>}>
            {(close) => available.map((p) => <MenuItem key={p.id} onClick={() => { add.mutate(p.id); close(); }}>{p.name}</MenuItem>)}
          </Menu>
        )
      }
    >
      <div className="space-y-2">
        {contact.entries.map((e) => {
          const p = pipelines.find((x) => x.id === e.pipeline_id);
          if (!p) return null;
          const stage = p.stages.find((s) => s.id === e.stage_id);
          return (
            <div key={e.id} className="rounded-lg border border-gray-200 bg-white p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <Link to={`/pipelines/${p.id}`} className="text-sm font-medium hover:underline">{p.name}</Link>
                <button title="Remove from pipeline" onClick={() => remove.mutate(e.id)} className="rounded p-0.5 text-gray-300 hover:text-gray-600"><X className="size-3.5" /></button>
              </div>
              <div className="flex items-center gap-2">
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: stage?.color }} />
                <select className="input py-1" value={e.stage_id} onChange={(ev) => move.mutate({ entryId: e.id, stageId: ev.target.value })}>
                  {p.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            </div>
          );
        })}
        {!contact.entries.length && <div className="text-sm text-gray-400">Not in any pipeline. {pipelines.length ? 'Use + to add.' : ''}</div>}
      </div>
    </Section>
  );
}

function PeopleSection({ contact }: { contact: Contact }) {
  const q = useQuery({
    queryKey: ['search', '', contact.id],
    queryFn: () => api.get<SearchResult>(`/search?q=&contactId=${contact.id}`).then((r) => r.people),
  });
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const add = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post(`/contacts/${contact.id}/people`, body),
    onSuccess: () => { setAdding(false); setText(''); setPhone(''); setEmail(''); },
  });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/people/${id}`) });
  const people = q.data || [];
  return (
    <Section
      title="People"
      action={<button title="Add a person" onClick={() => setAdding((v) => !v)} className="rounded p-0.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700"><Plus className="size-4" /></button>}
    >
      {adding && (
        <form className="mb-2 space-y-1.5 rounded-lg border border-gray-200 bg-white p-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) add.mutate({ ...parsePersonText(text), phone: phone.trim() || null, email: email.trim() || null }); }}>
          <input className="input py-1" autoFocus placeholder="Carlos (estimator), or just a role" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-1.5">
            <input className="input py-1" placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <input className="input py-1" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            <Button size="sm" variant="primary" type="submit" disabled={!text.trim()} loading={add.isPending}>Add</Button>
          </div>
        </form>
      )}
      <div className="space-y-1">
        {people.map((p: Person) => (
          <div key={p.id || 'main'} className="group flex items-center gap-2 text-sm">
            <UserRound className="size-3.5 shrink-0 text-gray-400" />
            <span className="min-w-0 flex-1 truncate">{personLabel(p)}{!p.id && <span className="text-xs text-gray-400"> · main contact</span>}</span>
            {p.phone && p.phone !== contact.phone && <a href={`tel:${p.phone}`} className="text-xs text-gray-500 hover:text-indigo-600">{p.phone}</a>}
            {p.id
              ? <button title="Remove" onClick={() => confirm(`Remove ${personLabel(p)}?`) && del.mutate(p.id!)} className="rounded p-0.5 text-gray-300 opacity-0 group-hover:opacity-100 hover:text-red-600"><X className="size-3.5" /></button>
              : <button title="Save as a person" onClick={() => add.mutate({ name: p.name, role: p.role, phone: p.phone, email: p.email })} className="rounded p-0.5 text-gray-300 opacity-0 group-hover:opacity-100 hover:text-indigo-600"><UserPlus className="size-3.5" /></button>}
          </div>
        ))}
        {!q.isLoading && !people.length && <div className="text-sm text-gray-400">No one saved yet. Tag someone in a to-do with @, or use +.</div>}
      </div>
    </Section>
  );
}

function MeetingsSection({ contact }: { contact: Contact }) {
  const [booking, setBooking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['meetings', 'contact', contact.id],
    queryFn: () => api.get<{ meetings: Meeting[] }>(`/meetings?contactId=${contact.id}`).then((r) => r.meetings),
  });
  const list = [...(q.data || [])].sort((a, b) => {
    const now = Date.now();
    const af = Date.parse(a.starts_at) >= now, bf = Date.parse(b.starts_at) >= now;
    if (af !== bf) return af ? -1 : 1;
    return af ? a.starts_at.localeCompare(b.starts_at) : b.starts_at.localeCompare(a.starts_at);
  });
  return (
    <Section
      title="Meetings"
      action={<button title="Book a meeting" onClick={() => setBooking(true)} className="rounded p-0.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700"><Plus className="size-4" /></button>}
    >
      <div className="-mx-4 divide-y divide-gray-100">
        {list.map((m) => <MeetingRow key={m.id} m={m} onOpen={setOpenId} showCompany={false} />)}
      </div>
      {!q.isLoading && !list.length && <div className="text-sm text-gray-400">None booked.</div>}
      <BookMeetingModal open={booking} onClose={() => setBooking(false)} company={{ id: contact.id, name: contact.name }} onSaved={(m) => setOpenId(m.id)} />
      <MeetingModal meetingId={openId} onClose={() => setOpenId(null)} />
    </Section>
  );
}

function DetailsSection({ contact }: { contact: Contact }) {
  const { users } = useUsers();
  const { attributes } = useAttributes();
  const update = useMutation({ mutationFn: (patch: Record<string, unknown>) => api.patch(`/contacts/${contact.id}`, patch) });
  const [tagInput, setTagInput] = useState('');

  return (
    <Section title="Details">
      <dl className="space-y-0.5 text-sm">
        <Row label="Owner">
          <select className="w-full rounded px-1.5 py-1 hover:bg-gray-100 focus:bg-white focus:outline-indigo-300" value={contact.owner_id || ''} onChange={(e) => update.mutate({ owner_id: e.target.value || null })}>
            <option value="">Unassigned</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Row>
        <Row label="Follow-up">
          <input
            type="datetime-local"
            className={clsx('w-full rounded px-1.5 py-1 hover:bg-gray-100 focus:bg-white', isOverdue(contact.next_follow_up_at) && 'text-red-600')}
            value={toLocalInput(contact.next_follow_up_at)}
            onChange={(e) => update.mutate({ next_follow_up_at: fromLocalInput(e.target.value) })}
          />
        </Row>
        <Row label="Last outcome">
          <span className="px-1.5 py-1">
            {contact.last_outcome ? <Pill color={outcomeOf(contact.last_outcome)?.color}>{outcomeOf(contact.last_outcome)?.label}</Pill> : <span className="text-gray-400">—</span>}
            {contact.last_called_at && <span className="ml-1.5 text-xs text-gray-400">{timeAgo(contact.last_called_at)}</span>}
          </span>
        </Row>
        <Row label="Tags">
          <div className="flex flex-wrap items-center gap-1 px-1.5 py-1">
            {contact.tags.map((t) => (
              <span key={t} className="inline-flex items-center gap-0.5 rounded bg-gray-200/70 px-1.5 py-0.5 text-xs">
                {t}
                <button onClick={() => update.mutate({ tags: contact.tags.filter((x) => x !== t) })} className="text-gray-400 hover:text-gray-700"><X className="size-3" /></button>
              </span>
            ))}
            <input
              className="min-w-16 flex-1 bg-transparent text-xs outline-none"
              placeholder="Add tag…"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && tagInput.trim()) {
                  if (!contact.tags.includes(tagInput.trim())) update.mutate({ tags: [...contact.tags, tagInput.trim()] });
                  setTagInput('');
                }
              }}
            />
          </div>
        </Row>
        <Row label="Trade">
          <TradesEditor trades={contact.trades} onChange={(trades) => update.mutate({ trades })} />
        </Row>
        {CORE_FIELDS.map((f) => (
          <Row key={f.key} label={f.label}>
            <EditableText
              value={(contact as Record<string, any>)[f.key] || ''}
              long={f.long}
              onSave={(v) => {
                if (f.key === 'name' && !v.trim()) return;
                update.mutate({ [f.key]: v || null });
              }}
            />
          </Row>
        ))}
        {attributes.map((a) => (
          <Row key={a.id} label={a.label}>
            <CustomInput attr={a} value={contact.custom?.[a.key]} onSave={(v) => update.mutate({ custom: { [a.key]: v } })} />
          </Row>
        ))}
        <Row label="Created"><span className="px-1.5 py-1 text-gray-500">{fmtDateTime(contact.created_at)}</span></Row>
      </dl>
      <Link to="/settings#fields" className="mt-2 inline-block text-xs text-gray-400 hover:text-gray-700">+ Add a custom field</Link>
    </Section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-start gap-2">
      <dt className="truncate py-1 text-gray-500">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function EditableText({ value, onSave, long, type = 'text' }: { value: string; onSave: (v: string) => void; long?: boolean; type?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    setEditing(false);
    if (draft.trim() !== (value || '').trim()) onSave(draft.trim());
  };
  if (!editing) {
    return (
      <div onClick={() => setEditing(true)} className={clsx('min-h-7 cursor-text rounded px-1.5 py-1 break-words hover:bg-gray-100', !value && 'text-gray-300', long && 'line-clamp-6 whitespace-pre-wrap')}>
        {value || 'Empty'}
      </div>
    );
  }
  const props = {
    autoFocus: true,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && (!long || e.metaKey || e.ctrlKey)) commit();
      if (e.key === 'Escape') { setDraft(value); setEditing(false); }
    },
    className: 'input',
  };
  return long ? <textarea {...props} rows={6} /> : <input type={type} {...props} />;
}

function CustomInput({ attr, value, onSave }: { attr: Attribute; value: unknown; onSave: (v: unknown) => void }) {
  if (attr.type === 'select') {
    return (
      <select className="w-full rounded px-1.5 py-1 hover:bg-gray-100" value={(value as string) || ''} onChange={(e) => onSave(e.target.value || null)}>
        <option value="">—</option>
        {attr.options.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  }
  if (attr.type === 'checkbox') {
    return <input type="checkbox" className="m-1.5" checked={!!value} onChange={(e) => onSave(e.target.checked)} />;
  }
  if (attr.type === 'date') {
    return <input type="date" className="w-full rounded px-1.5 py-1 hover:bg-gray-100" value={(value as string) || ''} onChange={(e) => onSave(e.target.value || null)} />;
  }
  return (
    <EditableText
      value={value === null || value === undefined ? '' : String(value)}
      type={attr.type === 'number' ? 'number' : 'text'}
      onSave={(v) => onSave(v === '' ? null : attr.type === 'number' ? Number(v) : v)}
    />
  );
}

// ---------------- Notes, calls, timeline ----------------

function CallCard({ call }: { call: Call }) {
  const o = outcomeOf(call.outcome);
  const del = useMutation({ mutationFn: () => api.del(`/calls/${call.id}`) });
  return (
    <div className="group rounded-xl border border-gray-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
        <PhoneCall className="size-3.5 text-gray-400" />
        <Pill color={o?.color}>{o?.label || call.outcome}</Pill>
        <span>by <span className="font-medium text-gray-700">{call.user_name || 'Someone'}</span></span>
        <span title={fmtDateTime(call.called_at)}>{timeAgo(call.called_at)}</span>
        {call.to_stage_name && (
          <span className="inline-flex items-center gap-1">
            {call.from_stage_name} <ArrowRight className="size-3" /> <span style={{ color: call.to_stage_color || undefined }} className="font-medium">{call.to_stage_name}</span>
          </span>
        )}
        <button className="ml-auto rounded px-1.5 py-0.5 text-red-600 opacity-0 group-hover:opacity-100 hover:bg-red-50" onClick={() => confirm('Delete this call log?') && del.mutate()}>Delete</button>
      </div>
      {call.notes && <div className="mt-2 text-sm whitespace-pre-wrap text-gray-800">{call.notes}</div>}
    </div>
  );
}

type TimelineItem = { at: string; key: string; node: React.ReactNode };

function Timeline({ notes, calls, activity }: { notes: Note[]; calls: Call[]; activity: Activity[] }) {
  const { attributes } = useAttributes();
  const { byId } = useUsers();
  const label = (k: string) =>
    k.startsWith('custom.') ? attributes.find((a) => a.key === k.slice(7))?.label || k.slice(7) : CORE_FIELDS.find((f) => f.key === k)?.label || k.replace(/_/g, ' ');
  const fmtVal = (k: string, v: unknown) => {
    if (v === null || v === undefined || v === '') return 'empty';
    if (k === 'owner_id') return byId[v as string]?.name || 'someone';
    if (k === 'next_follow_up_at') return fmtDateTime(v as string);
    if (Array.isArray(v)) return v.join(', ') || 'none';
    const s = String(v);
    return s.length > 60 ? s.slice(0, 60) + '…' : s;
  };

  const items: TimelineItem[] = [
    ...notes.map((n) => ({ at: n.created_at, key: `n${n.id}`, node: <NoteCard note={n} /> })),
    ...calls.map((c) => ({ at: c.called_at, key: `c${c.id}`, node: <CallCard call={c} /> })),
    ...activity
      .filter((a) => a.type !== 'call.logged')
      .map((a) => {
        let text: React.ReactNode = a.type;
        let icon = <Sparkles className="size-3.5" />;
        if (a.type === 'contact.created') text = 'created this contact';
        if (a.type === 'pipeline.added') text = <>added to <b>{a.data.pipeline}</b></>;
        if (a.type === 'pipeline.removed') text = <>removed from <b>{a.data.pipeline}</b></>;
        if (a.type === 'stage.changed') {
          icon = <ArrowRight className="size-3.5" />;
          text = <>moved from <b>{a.data.from}</b> to <b style={{ color: a.data.toColor }}>{a.data.to}</b> in {a.data.pipeline}</>;
        }
        if (a.type === 'meeting.booked') {
          icon = <CalendarDays className="size-3.5" />;
          text = <>booked a meeting for <b>{fmtDateTime(a.data.startsAt)}</b></>;
        }
        if (a.type === 'meeting.updated') {
          icon = <CalendarDays className="size-3.5" />;
          text = a.data.status && a.data.status !== 'scheduled'
            ? <>marked a meeting <b>{String(a.data.status).replace('_', '-')}</b></>
            : <>moved a meeting to <b>{fmtDateTime(a.data.startsAt)}</b></>;
        }
        if (a.type === 'person.added') {
          icon = <UserPlus className="size-3.5" />;
          text = <>added <b>{personLabel({ name: a.data.name, role: a.data.role })}</b></>;
        }
        if (a.type === 'contact.updated') {
          const changes = Object.entries(a.data.changes || {}) as [string, { from: unknown; to: unknown }][];
          icon = <CalendarClock className="size-3.5" />;
          text = (
            <>
              {changes.map(([k, v], i) => (
                <span key={k}>
                  {i > 0 && ', '}changed <b>{label(k)}</b> to <span className="text-gray-700">{fmtVal(k, v.to)}</span>
                </span>
              ))}
            </>
          );
        }
        return {
          at: a.created_at,
          key: `a${a.id}`,
          node: (
            <div className="flex items-center gap-2 px-1 text-xs text-gray-500">
              <span className="flex size-5 items-center justify-center rounded-full bg-gray-100 text-gray-400">{icon}</span>
              <span className="font-medium text-gray-700">{a.user_name || (a.data?.auto ? 'Auto-update' : a.data?.source === 'website' ? 'Website' : 'Someone')}</span>
              <span className="min-w-0">{text}</span>
              <span className="ml-auto shrink-0" title={fmtDateTime(a.created_at)}>{timeAgo(a.created_at)}</span>
            </div>
          ),
        };
      }),
  ].sort((x, y) => y.at.localeCompare(x.at));

  if (!items.length) return <EmptyState title="No activity yet" />;
  return <div className="mt-4 space-y-3">{items.map((i) => <div key={i.key}>{i.node}</div>)}</div>;
}

function ContactTasks({ contactId, contactName, tasks }: { contactId: string; contactName: string; tasks: Task[] }) {
  return (
    <div>
      <TodoComposer defaultTag={{ contactId, contactName }} />
      <div className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
        {tasks.map((t) => <TaskRow key={t.id} task={t} hideContact />)}
        {!tasks.length && <EmptyState icon={<CheckSquare className="size-8" />} title="No tasks" />}
      </div>
      {tasks.some((t) => !t.done && t.due_at) && (
        <p className="mt-2 text-xs text-gray-400">Next due {fmtDate(tasks.filter((t) => !t.done && t.due_at).map((t) => t.due_at!).sort()[0])}</p>
      )}
    </div>
  );
}
