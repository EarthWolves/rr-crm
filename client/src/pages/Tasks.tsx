import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckSquare, Trash2, UserRound } from 'lucide-react';
import { api, type Task } from '../api';
import { useUsers } from '../hooks';
import { fmtDateTime, isOverdue, personLabel } from '../lib';
import { Avatar, EmptyState, PageHeader, PageLoader } from '../components/ui';
import { HoverTimeline } from '../components/HoverTimeline';
import { TodoComposer } from '../components/TodoList';

export function TaskRow({ task, hideContact }: { task: Task; hideContact?: boolean }) {
  const update = useMutation({ mutationFn: (patch: Record<string, unknown>) => api.patch(`/tasks/${task.id}`, patch) });
  const del = useMutation({ mutationFn: () => api.del(`/tasks/${task.id}`) });
  const person = personLabel({ name: task.person_name, role: task.person_role });
  return (
    <HoverTimeline contactId={hideContact ? null : task.contact_id} className="group flex items-center gap-3 px-3 py-2 hover:bg-gray-50/70">
      <input type="checkbox" className="size-4" checked={task.done} onChange={(e) => update.mutate({ done: e.target.checked })} />
      <div className="min-w-0 flex-1">
        <div className={clsx('truncate text-sm', task.done && 'text-gray-400 line-through')}>{task.title}</div>
        <div className="flex flex-wrap gap-x-2 text-xs text-gray-500">
          {!hideContact && task.contact_id && (
            <Link to={`/contacts/${task.contact_id}`} className="hover:text-indigo-600 hover:underline">{task.contact_name}</Link>
          )}
          {person && <span className="inline-flex items-center gap-0.5 text-emerald-700"><UserRound className="size-3" />{person}</span>}
          {task.due_at && <span className={clsx(!task.done && isOverdue(task.due_at) && 'font-medium text-red-600')}>Due {fmtDateTime(task.due_at)}</span>}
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
