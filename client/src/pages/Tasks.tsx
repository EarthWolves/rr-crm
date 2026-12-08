import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarPlus, CheckSquare, Trash2, UserRound, X } from 'lucide-react';
import { api, type Task } from '../api';
import { useUsers } from '../hooks';
import { TASK_KINDS, fmtDateTime, fromLocalInput, isOverdue, personLabel, quickDate, taskKindLabel, toLocalInput } from '../lib';
import { Avatar, EmptyState, Menu, MenuItem, PageHeader, PageLoader } from '../components/ui';
import { HoverTimeline } from '../components/HoverTimeline';
import { TodoComposer } from '../components/TodoList';
import { MentionInput, TagChips, tagPayload, type Tag } from '../components/Mentions';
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

// Click the title to edit it (and its @ tag) in place.
function TitleEditor({ task, onSave, onDone }: { task: Task; onSave: (patch: Record<string, unknown>) => void; onDone: () => void }) {
  const [title, setTitle] = useState(task.title);
  const [tag, setTag] = useState<Tag | null>(taskTag(task));
  const save = () => {
    const patch: Record<string, unknown> = {};
    if (title.trim() && title.trim() !== task.title) patch.title = title.trim();
    if (!sameTag(tag, taskTag(task))) Object.assign(patch, tagPayload(tag));
    if (Object.keys(patch).length) onSave(patch);
    onDone();
  };
  const ref = useClickOutside(true, save);
  return (
    <div
      ref={ref}
      className="space-y-1"
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onDone(); } }}
    >
      <MentionInput className="w-full" value={title} onChange={setTitle} tag={tag} onTag={setTag} onSubmit={save} autoFocus placeholder="To-do… type @ to tag a company or person" />
      <div className="flex flex-wrap items-center gap-2">
        <TagChips tag={tag} onTag={setTag} />
        <span className="text-[11px] text-gray-400">Enter to save · Esc to cancel</span>
      </div>
    </div>
  );
}

// Click the time to change it.
function DueEditor({ task, onSave, onDone }: { task: Task; onSave: (patch: Record<string, unknown>) => void; onDone: () => void }) {
  const [due, setDue] = useState(toLocalInput(task.due_at));
  const commit = (v: string | null) => {
    const next = v ? fromLocalInput(v) : null;
    const cur = task.due_at ? new Date(task.due_at).toISOString() : null;
    if (next !== cur) onSave({ dueAt: next });
    onDone();
  };
  const ref = useClickOutside(true, () => commit(due));
  return (
    <div ref={ref} className="mt-1 flex flex-wrap items-center gap-1.5" onKeyDown={(e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(due); }
      if (e.key === 'Escape') { e.preventDefault(); onDone(); }
    }}>
      <input type="datetime-local" autoFocus className="input w-auto py-0.5 text-xs" value={due} onChange={(e) => setDue(e.target.value)} />
      {([['later', 'Later today'], ['tomorrow', 'Tomorrow'], ['week', 'Next week']] as const).map(([k, label]) => (
        <button key={k} type="button" className="rounded px-1.5 py-0.5 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-700" onClick={() => commit(toLocalInput(quickDate(k)))}>{label}</button>
      ))}
      {task.due_at && (
        <button type="button" className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-xs text-gray-500 hover:bg-red-50 hover:text-red-600" onClick={() => commit(null)}>
          <X className="size-3" />No time
        </button>
      )}
      <button type="button" className="rounded bg-indigo-600 px-2 py-0.5 text-xs text-white hover:bg-indigo-700" onClick={() => commit(due)}>Save</button>
    </div>
  );
}

export function TaskRow({ task, hideContact }: { task: Task; hideContact?: boolean }) {
  const update = useMutation({ mutationFn: (patch: Record<string, unknown>) => api.patch(`/tasks/${task.id}`, patch) });
  const del = useMutation({ mutationFn: () => api.del(`/tasks/${task.id}`) });
  const [editing, setEditing] = useState<'title' | 'due' | null>(null);
  const pending = update.isPending ? update.variables : null;
  const title = (pending?.title as string | undefined) ?? task.title;
  const dueAt = pending && 'dueAt' in pending ? (pending.dueAt as string | null) : task.due_at;
  const kind = pending && 'kind' in pending ? (pending.kind as string | null) : task.kind;
  const person = personLabel({ name: task.person_name, role: task.person_role });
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
          <button
            type="button"
            title="Click to edit"
            onClick={() => setEditing('title')}
            className={clsx('block w-full cursor-text truncate rounded text-left text-sm hover:bg-white hover:ring-1 hover:ring-gray-200', task.done && 'text-gray-400 line-through')}
          >
            {title}
          </button>
        )}
        {editing !== 'title' && (
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-gray-500">
            {!hideContact && task.contact_id && (
              <Link to={`/contacts/${task.contact_id}`} className="hover:text-indigo-600 hover:underline">{task.contact_name}</Link>
            )}
            {person && <span className="inline-flex items-center gap-0.5 text-emerald-700"><UserRound className="size-3" />{person}</span>}
            {editing !== 'due' && (dueAt ? (
              <button
                type="button"
                title="Change the time"
                onClick={() => setEditing('due')}
                className={clsx('rounded hover:bg-gray-100 hover:text-gray-800', !task.done && isOverdue(dueAt) && 'font-medium text-red-600')}
              >
                Due {fmtDateTime(dueAt)}
              </button>
            ) : !task.done && (
              <button type="button" onClick={() => setEditing('due')} className="inline-flex items-center gap-0.5 rounded text-gray-400 opacity-0 group-hover:opacity-100 hover:text-gray-700">
                <CalendarPlus className="size-3" />Add time
              </button>
            ))}
          </div>
        )}
        {editing === 'due' && <DueEditor task={{ ...task, due_at: dueAt }} onSave={(p) => update.mutate(p)} onDone={() => setEditing(null)} />}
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
