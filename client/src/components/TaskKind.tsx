import clsx from 'clsx';
import { Mail, Phone, PhoneForwarded, Presentation, Tag as TagIcon } from 'lucide-react';
import { TASK_KINDS, type TaskKind } from '../lib';

const ICONS = { call_back: Phone, email: Mail, call_back_person: PhoneForwarded, send_demo: Presentation } as const;
const COLORS = {
  call_back: 'bg-sky-50 text-sky-700',
  email: 'bg-amber-50 text-amber-700',
  call_back_person: 'bg-emerald-50 text-emerald-700',
  send_demo: 'bg-violet-50 text-violet-700',
} as const;

export function KindIcon({ kind, className }: { kind: string | null | undefined; className?: string }) {
  const Icon = kind && kind in ICONS ? ICONS[kind as TaskKind] : TagIcon;
  return <Icon className={clsx('size-3.5', className)} />;
}

export const kindColor = (k: string | null | undefined) => (k && k in COLORS ? COLORS[k as TaskKind] : 'text-gray-300');

// The quick action chips under a new to-do.
export function KindChips({ value, onPick }: { value: TaskKind | null; onPick: (k: TaskKind | null) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {TASK_KINDS.map((k) => (
        <button
          key={k.value}
          type="button"
          onClick={() => onPick(value === k.value ? null : k.value)}
          className={clsx(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ring-1 transition-colors',
            value === k.value ? clsx(COLORS[k.value], 'ring-current/30 font-medium') : 'text-gray-500 ring-gray-200 hover:bg-gray-50 hover:text-gray-700',
          )}
        >
          <KindIcon kind={k.value} className="size-3" />
          {k.label}
        </button>
      ))}
    </div>
  );
}
