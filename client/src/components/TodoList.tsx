import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckSquare } from 'lucide-react';
import { api, type Task } from '../api';
import { useUsers } from '../hooks';
import { fromLocalInput, isOverdue, quickDate, toLocalInput } from '../lib';
import { Button } from './ui';
import { MentionInput, TagChips, tagPayload, type Tag } from './Mentions';
import { TaskRow } from '../pages/Tasks';

// New to-do: type "@" to tag a company, then "@" again for a person or role there.
export function TodoComposer({ assigneeId, defaultTag, compact }: { assigneeId?: string; defaultTag?: Tag | null; compact?: boolean }) {
  const [title, setTitle] = useState('');
  const [tag, setTag] = useState<Tag | null>(defaultTag ?? null);
  const [due, setDue] = useState('');
  const add = useMutation({
    mutationFn: () => api.post('/tasks', { title: title.trim(), dueAt: fromLocalInput(due), assigneeId, ...tagPayload(tag) }),
    onSuccess: () => { setTitle(''); setDue(''); setTag(defaultTag ?? null); },
  });
  const submit = () => { if (title.trim() && !add.isPending) add.mutate(); };
  return (
    <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="flex flex-wrap gap-2">
        <MentionInput
          className="min-w-48 flex-1"
          value={title}
          onChange={setTitle}
          tag={tag}
          onTag={setTag}
          onSubmit={submit}
          placeholder={defaultTag ? `To-do… type @ to tag someone at ${defaultTag.contactName}` : 'To-do… type @ to tag a company or person'}
        />
        <input type="datetime-local" className="input w-auto" value={due} onChange={(e) => setDue(e.target.value)} title="Due" />
        <Button variant="primary" type="submit" disabled={!title.trim()} loading={add.isPending}>Add</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <TagChips tag={tag} onTag={(t) => setTag(t ?? defaultTag ?? null)} />
        {!compact && (
          <span className="flex gap-1 text-xs text-gray-400">
            {([['later', 'Later today'], ['tomorrow', 'Tomorrow'], ['week', 'Next week']] as const).map(([k, label]) => (
              <button key={k} type="button" className="rounded px-1.5 py-0.5 hover:bg-gray-100 hover:text-gray-700" onClick={() => setDue(toLocalInput(quickDate(k)))}>{label}</button>
            ))}
          </span>
        )}
      </div>
    </form>
  );
}

const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d; };

// Home-screen to-do list, one per teammate (defaults to yours).
export function TodoPanel({ meId }: { meId?: string }) {
  const { users } = useUsers();
  const [who, setWho] = useState('me');
  const q = useQuery({
    queryKey: ['tasks', who, 'open'],
    queryFn: () => api.get<{ tasks: Task[] }>(`/tasks?assignee=${who}&status=open`).then((r) => r.tasks),
  });
  const tasks = q.data || [];
  const eod = endOfToday();
  const groups: [string, Task[], string][] = [
    ['Overdue', tasks.filter((t) => isOverdue(t.due_at)), 'text-red-600'],
    ['Today', tasks.filter((t) => t.due_at && !isOverdue(t.due_at) && new Date(t.due_at) <= eod), 'text-gray-500'],
    ['Upcoming', tasks.filter((t) => t.due_at && new Date(t.due_at) > eod), 'text-gray-500'],
    ['No date', tasks.filter((t) => !t.due_at), 'text-gray-500'],
  ];
  return (
    <div className="card overflow-visible">
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-2.5">
        <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold"><CheckSquare className="size-4 text-gray-400" /> To-do</h3>
        <div className="flex items-center gap-2">
          <select className="input w-auto py-0.5 text-xs" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="me">Mine</option>
            {users.filter((u) => u.id !== meId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            <option value="all">Everyone</option>
          </select>
          <Link to="/tasks" className="text-xs text-indigo-600 hover:underline">All</Link>
        </div>
      </div>
      <div className="border-b border-gray-100 px-3 py-2.5">
        <TodoComposer assigneeId={who === 'me' || who === 'all' ? undefined : who} compact />
      </div>
      <div className="max-h-[28rem] overflow-y-auto">
        {groups.filter(([, list]) => list.length).map(([label, list, color]) => (
          <div key={label}>
            <div className={`bg-gray-50/80 px-4 py-1 text-[11px] font-semibold uppercase ${color}`}>{label} · {list.length}</div>
            <div className="divide-y divide-gray-50">{list.map((t) => <TaskRow key={t.id} task={t} />)}</div>
          </div>
        ))}
        {!q.isLoading && !tasks.length && <div className="px-4 py-6 text-center text-sm text-gray-400">Nothing on the list.</div>}
      </div>
      <div className="border-t border-gray-100 px-4 py-1.5 text-[11px] text-gray-400">Hover a to-do to see that company's latest notes.</div>
    </div>
  );
}
