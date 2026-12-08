import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarDays, CalendarPlus, CheckSquare, Trash2, UserRound, X } from 'lucide-react';
import { api, type Task } from '../api';
import { useUsers } from '../hooks';
import { TASK_KINDS, findName, inversePatch, restoreBody, undoLabel, fmtDateTime, fromLocalInput, isOverdue, joinLocal, personLabel, removedFromTitle, splitLocal, taskKindLabel, titleParts, toLocalInput } from '../lib';
import { Avatar, EmptyState, Menu, MenuItem, PageHeader, PageLoader, toast } from '../components/ui';
import { currentId, noteMoved, pushUndo, undoKey } from '../components/undo';
import { HoverTimeline } from '../components/HoverTimeline';
import { TodoComposer } from '../components/TodoList';
import { MentionInput, tagPayload, type Tag } from '../components/Mentions';
import { KindIcon, kindColor } from '../components/TaskKind';

const taskTag = (t: Task): Tag | null =>
  t.contact_id
    ? { contactId: t.contact_id, contactName: t.contact_name || '', personId: t.person_id ?? null, personText: personLabel({ name: t.person_name, role: t.person_role }) || null }
    : null;
const sameTag = (a: Tag | null, b: Tag | null) =>
  (a?.contactId ?? null) === (b?.contactId ?? null) && (a?.personId ?? null) === (b?.personId ?? null) && !a?.newPerson === !b?.newPerson && (a?.personText ?? null) === (b?.personText ?? null);

// Calls save() on a mouse press anywhere outside the element.
function useClickOutside(active: boolean, save: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!active) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) saveRef.current(); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [active]);
  return ref;
}

// Double-click the title to edit it in place. Typing @ tags a company (or a person there);
// deleting a tagged name from the text drops that tag.
function TitleEditor({ task, onSave, onDone }: { task: Task; onSave: (patch: Record<string, unknown>) => void; onDone: () => void }) {
  const [title, setTitle] = useState(task.title);
  const [tag, setTag] = useState<Tag | null>(taskTag(task));
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, []);
  const save = () => {
    const next = title.trim();
    const patch: Record<string, unknown> = {};
    if (next && next !== task.title) patch.title = next;
    const after = next || task.title;
    if (!sameTag(tag, taskTag(task))) Object.assign(patch, tagPayload(tag));
    else if (removedFromTitle(task.title, after, task.contact_name)) Object.assign(patch, { contactId: null, personId: null });
    else if (task.person_id && removedFromTitle(task.title, after, task.person_name || task.person_role)) patch.personId = null;
    if (Object.keys(patch).length) onSave(patch);
    onDone();
  };
  const ref = useClickOutside(true, save);
  return (
    <div
      ref={ref}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onDone(); } }}
    >
      <MentionInput bare inputRef={inputRef} className="w-full" value={title} onChange={setTitle} tag={tag} onTag={setTag} onSubmit={save} placeholder="To-do… type @ to tag a company or person" />
    </div>
  );
}

// Click the time to type a new date and time (the date box has a calendar).
function DueEditor({ task, onSave, onDone }: { task: Task; onSave: (patch: Record<string, unknown>) => void; onDone: () => void }) {
  const [start] = useState(() => splitLocal(toLocalInput(task.due_at)));
  const [date, setDate] = useState(start[0]);
  const [time, setTime] = useState(start[1]);
  const dateRef = useRef<HTMLInputElement>(null);
  const commit = (next: string | null) => {
    const cur = task.due_at ? new Date(task.due_at).toISOString() : null;
    if (next !== cur) onSave({ dueAt: next });
    onDone();
  };
  const save = () => commit(fromLocalInput(joinLocal(date, time)));
  const ref = useClickOutside(true, save);
  const bare = 'border-0 bg-transparent p-0 text-xs text-gray-700 outline-none focus:bg-indigo-50/60 rounded';
  return (
    <span
      ref={ref}
      className="inline-flex items-center gap-1"
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); }
        if (e.key === 'Escape') { e.preventDefault(); onDone(); }
      }}
    >
      Due
      <input ref={dateRef} type="date" autoFocus aria-label="Date" className={clsx(bare, 'w-[7.6rem]')} value={date} onChange={(e) => setDate(e.target.value)} />
      <input type="time" aria-label="Time" className={clsx(bare, 'w-[5.6rem]')} value={time} onChange={(e) => setTime(e.target.value)} />
      <button type="button" title="Pick a date" className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700" onClick={() => { try { dateRef.current?.showPicker(); } catch { dateRef.current?.focus(); } }}>
        <CalendarDays className="size-3.5" />
      </button>
      {task.due_at && (
        <button type="button" title="Remove the time" className="rounded p-0.5 text-gray-400 hover:bg-red-50 hover:text-red-600" onClick={() => commit(null)}>
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

// The title, with the tagged company as a link and the person highlighted, right in the text.
function TitleText({ task, title, hideContact }: { task: Task; title: string; hideContact?: boolean }) {
  const personName = task.person_name || task.person_role;
  const parts = titleParts(title, task.contact_id ? task.contact_name : null, task.person_id ? personName : null);
  const inText = parts.some((p) => p.kind === 'company');
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'company' && !hideContact ? (
          <Link key={i} to={`/contacts/${task.contact_id}`} onDoubleClick={(e) => e.stopPropagation()} className="text-indigo-700 hover:underline">{p.text}</Link>
        ) : p.kind ? (
          <span key={i} className={p.kind === 'company' ? 'font-medium' : 'text-emerald-700'}>{p.text}</span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
      {/* Tagged, but the title doesn't name the company: keep the link on the same line. */}
      {!inText && task.contact_id && !hideContact && (
        <> <Link to={`/contacts/${task.contact_id}`} onDoubleClick={(e) => e.stopPropagation()} className="text-indigo-700 hover:underline">· {task.contact_name}</Link></>
      )}
    </>
  );
}

export function TaskRow({ task, hideContact }: { task: Task; hideContact?: boolean }) {
  // Every change and delete can be undone with Ctrl+Z / Cmd+Z.
  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch(`/tasks/${task.id}`, patch),
    // Take the "before" values when the change starts; by the time it saves, the row has refreshed.
    onMutate: (patch) => ({ id: task.id, back: inversePatch(task, patch) }),
    onSuccess: (_r, patch, ctx) => {
      if (ctx) pushUndo(undoLabel(patch), () => api.patch(`/tasks/${currentId(ctx.id)}`, ctx.back));
    },
  });
  const del = useMutation({
    mutationFn: () => api.del(`/tasks/${task.id}`),
    onMutate: () => ({ id: task.id, body: restoreBody(task) }),
    onSuccess: (_r, _v, ctx) => {
      if (ctx) pushUndo('the delete', () => api.post<{ task: Task }>('/tasks', ctx.body).then((r) => noteMoved(ctx.id, r.task.id)));
      toast(`To-do deleted · ${undoKey} to undo`);
    },
  });
  const [editing, setEditing] = useState<'title' | 'due' | null>(null);
  const pending = update.isPending ? update.variables : null;
  const title = (pending?.title as string | undefined) ?? task.title;
  const dueAt = pending && 'dueAt' in pending ? (pending.dueAt as string | null) : task.due_at;
  const kind = pending && 'kind' in pending ? (pending.kind as string | null) : task.kind;
  const person = personLabel({ name: task.person_name, role: task.person_role });
  const personInTitle = !!task.person_id && findName(title, task.person_name || task.person_role) >= 0;
  return (
    <HoverTimeline contactId={hideContact || editing ? null : task.contact_id} className="group flex items-start gap-2.5 px-3 py-2 hover:bg-gray-50/70">
      <input type="checkbox" className="mt-0.5 size-4" checked={task.done} onChange={(e) => update.mutate({ done: e.target.checked })} />
      <Menu
        trigger={
          <button
            type="button"
            title={kind ? `${taskKindLabel(kind)} · change type` : 'Set a type'}
            className={clsx('flex size-5 items-center justify-center rounded-md', kind ? kindColor(kind) : 'text-gray-300 opacity-0 group-hover:opacity-100 hover:bg-gray-100 hover:text-gray-500')}
          >
            <KindIcon kind={kind} className="size-3" />
          </button>
        }
      >
        {(close) => (
          <>
            {TASK_KINDS.map((k) => (
              <MenuItem key={k.value} active={kind === k.value} onClick={() => { close(); if (kind !== k.value) update.mutate({ kind: k.value }); }}>
                <KindIcon kind={k.value} />{k.label}
              </MenuItem>
            ))}
            {kind && <MenuItem onClick={() => { close(); update.mutate({ kind: null }); }}>No type</MenuItem>}
          </>
        )}
      </Menu>
      <div className="min-w-0 flex-1">
        {editing === 'title' ? (
          <TitleEditor task={task} onSave={(p) => update.mutate(p)} onDone={() => setEditing(null)} />
        ) : (
          <div
            title="Double-click to edit"
            onDoubleClick={(e) => { e.preventDefault(); window.getSelection()?.removeAllRanges(); setEditing('title'); }}
            className={clsx('truncate text-sm leading-5 select-none', task.done && 'text-gray-400 line-through')}
          >
            <TitleText task={task} title={title} hideContact={hideContact} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-gray-500">
          {person && !personInTitle && <span className="inline-flex items-center gap-0.5 text-emerald-700"><UserRound className="size-3" />{person}</span>}
          {editing === 'due' ? (
            <DueEditor task={{ ...task, due_at: dueAt }} onSave={(p) => update.mutate(p)} onDone={() => setEditing(null)} />
          ) : dueAt ? (
            <button
              type="button"
              title="Change the date or time"
              onClick={() => setEditing('due')}
              className={clsx('rounded hover:text-gray-800', !task.done && isOverdue(dueAt) && 'font-medium text-red-600')}
            >
              Due {fmtDateTime(dueAt)}
            </button>
          ) : !task.done && (
            <button type="button" onClick={() => setEditing('due')} className="inline-flex items-center gap-0.5 rounded text-gray-400 opacity-0 group-hover:opacity-100 hover:text-gray-700">
              <CalendarPlus className="size-3" />Add a time
            </button>
          )}
        </div>
      </div>
      {task.assignee_name && <Avatar user={{ name: task.assignee_name, color: task.assignee_color || '#999' }} size={20} />}
      <button className="rounded p-1 text-gray-300 opacity-0 group-hover:opacity-100 hover:text-red-600" onClick={() => del.mutate()}>
        <Trash2 className="size-3.5" />
      </button>
    </HoverTimeline>
  );
}

export default function Tasks() {
  const { users } = useUsers();
  const [assignee, setAssignee] = useState('me');
  const [status, setStatus] = useState('open');
  const q = useQuery({
    queryKey: ['tasks', assignee, status],
    queryFn: () => api.get<{ tasks: Task[] }>(`/tasks?assignee=${assignee}&status=${status}`).then((r) => r.tasks),
  });
  const tasks = q.data || [];
  const overdue = tasks.filter((t) => !t.done && isOverdue(t.due_at));
  const rest = tasks.filter((t) => !overdue.includes(t));

  return (
    <div>
      <PageHeader title="Tasks" icon={<CheckSquare className="size-4" />}>
        <select className="input w-auto" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="me">Assigned to me</option>
          <option value="all">Everyone</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Open</option>
          <option value="done">Completed</option>
          <option value="">All</option>
        </select>
      </PageHeader>
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <TodoComposer assigneeId={assignee === 'me' || assignee === 'all' ? undefined : assignee} />
        {q.isLoading ? <PageLoader /> : !tasks.length ? (
          <EmptyState icon={<CheckSquare className="size-10" />} title="Nothing here">Follow-ups you schedule while logging calls show up as tasks.</EmptyState>
        ) : (
          <>
            {overdue.length > 0 && (
              <div>
                <h3 className="mb-1.5 text-xs font-semibold text-red-600 uppercase">Overdue · {overdue.length}</h3>
                <div className="card divide-y divide-gray-100">{overdue.map((t) => <TaskRow key={t.id} task={t} />)}</div>
              </div>
            )}
            {rest.length > 0 && (
              <div>
                {overdue.length > 0 && <h3 className="mb-1.5 text-xs font-semibold text-gray-500 uppercase">Upcoming</h3>}
                <div className="card divide-y divide-gray-100">{rest.map((t) => <TaskRow key={t.id} task={t} />)}</div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
