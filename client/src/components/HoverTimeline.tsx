import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, MessageSquare, PhoneCall } from 'lucide-react';
import { api, type Digest } from '../api';
import { MEETING_STATUS, fmtDateTime, outcomeOf, timeAgo } from '../lib';
import { Pill, Spinner } from './ui';

const OPEN_DELAY = 350;
const CLOSE_DELAY = 180;
const WIDTH = 320;

// Wraps a row; hovering it shows a small card with the company's recent notes, calls and meetings.
// The card stays open while the pointer is on the row or on the card itself.
export function HoverTimeline({ contactId, children, className }: { contactId: string | null | undefined; children: ReactNode; className?: string }) {
  const anchor = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [open, setOpen] = useState(false);

  const enter = () => {
    clearTimeout(closeTimer.current);
    if (!open) openTimer.current = setTimeout(() => setOpen(true), OPEN_DELAY);
  };
  const leave = () => {
    clearTimeout(openTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY);
  };
  useEffect(() => () => { clearTimeout(openTimer.current); clearTimeout(closeTimer.current); }, []);

  // Same element either way, so turning the card off (while editing) doesn't remount what's inside.
  return (
    <div ref={anchor} className={className} onMouseEnter={contactId ? enter : undefined} onMouseLeave={contactId ? leave : undefined}>
      {children}
      {open && contactId && <DigestCard contactId={contactId} anchor={anchor.current} onEnter={enter} onLeave={leave} />}
    </div>
  );
}

function DigestCard({ contactId, anchor, onEnter, onLeave }: { contactId: string; anchor: HTMLElement | null; onEnter: () => void; onLeave: () => void }) {
  const q = useQuery({ queryKey: ['digest', contactId], queryFn: () => api.get<Digest>(`/contacts/${contactId}/digest?limit=12`) });
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = card.current?.offsetHeight || 240;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      // Prefer the right of the row; fall back to the left, then below it on narrow screens.
      let left = r.right + 8;
      let top = r.top;
      if (left + WIDTH > vw - 8) left = r.left - WIDTH - 8;
      if (left < 8) { left = Math.min(Math.max(8, r.left), vw - WIDTH - 8); top = r.bottom + 4; }
      top = Math.max(8, Math.min(top, vh - h - 8));
      setPos({ left, top });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [anchor, q.data]);

  const d = q.data;
  return createPortal(
    <div
      ref={card}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ width: WIDTH, left: pos?.left ?? -9999, top: pos?.top ?? 0 }}
      className="fixed z-50 rounded-xl bg-white text-left shadow-[0_12px_40px_-8px_rgba(0,0,0,0.25)] ring-1 ring-black/5"
    >
      {!d ? (
        <div className="flex h-24 items-center justify-center"><Spinner /></div>
      ) : (
        <>
          <div className="border-b border-gray-100 px-3 py-2">
            <Link to={`/contacts/${d.company.id}`} className="block truncate text-sm font-semibold hover:underline">{d.company.name}</Link>
            <div className="flex flex-wrap gap-x-2 text-[11px] text-gray-500">
              {d.company.stage && <span>{d.company.stage}</span>}
              <span>{d.company.call_count} call{d.company.call_count === 1 ? '' : 's'}</span>
              {(d.company.city || d.company.state) && <span>{[d.company.city, d.company.state].filter(Boolean).join(', ')}</span>}
            </div>
          </div>
          <div className="max-h-80 overflow-y-auto px-3 py-2">
            {!d.items.length && <div className="py-3 text-center text-xs text-gray-400">No notes yet.</div>}
            <ol className="relative space-y-2.5 border-l border-gray-200 pl-3">
              {d.items.map((it) => {
                const o = it.kind === 'call' ? outcomeOf(it.outcome) : null;
                const st = it.kind === 'meeting' ? MEETING_STATUS[it.outcome || ''] : null;
                return (
                  <li key={`${it.kind}${it.id}`} className="relative">
                    <span className="absolute top-0.5 -left-[19px] flex size-3.5 items-center justify-center rounded-full bg-white text-gray-400 ring-1 ring-gray-200">
                      {it.kind === 'note' ? <MessageSquare className="size-2" /> : it.kind === 'call' ? <PhoneCall className="size-2" /> : <CalendarDays className="size-2" />}
                    </span>
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-400">
                      <span title={fmtDateTime(it.at)}>{it.kind === 'meeting' ? fmtDateTime(it.at) : timeAgo(it.at)}</span>
                      {it.by && <span className="truncate">· {it.by}</span>}
                      {o && <Pill color={o.color} className="!px-1 !py-0 !text-[10px]">{o.label}</Pill>}
                      {st && <Pill color={st.color} className="!px-1 !py-0 !text-[10px]">{st.label}</Pill>}
                      {it.source && <span className="truncate">· {it.source}</span>}
                    </div>
                    {it.kind === 'meeting' ? (
                      <div className="text-xs font-medium text-gray-800">{it.body}</div>
                    ) : it.body ? (
                      <div className="line-clamp-4 text-xs whitespace-pre-wrap text-gray-700">
                        {it.meeting_title && <span className="font-medium">{it.meeting_title}: </span>}
                        {it.body}
                      </div>
                    ) : (
                      <div className="text-xs text-gray-400">No call notes.</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
