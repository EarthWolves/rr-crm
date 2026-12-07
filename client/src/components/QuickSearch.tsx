import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Building2, Search, UserRound } from 'lucide-react';
import { api, type SearchResult } from '../api';
import { personLabel } from '../lib';
import { Spinner } from './ui';

export function useDebounced<T>(value: T, ms = 150) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Hit = { key: string; contactId: string; kind: 'company' | 'person'; title: string; sub: string };

// Finds a company, or a saved person or role ("Carlos", "estimator"), and opens the company page.
export function QuickSearch({ autoFocus }: { autoFocus?: boolean }) {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = useDebounced(text.trim());
  const res = useQuery({
    queryKey: ['search', q],
    queryFn: () => api.get<SearchResult>(`/search?q=${encodeURIComponent(q)}&limit=8`),
    enabled: q.length > 0,
    placeholderData: (prev) => prev,
  });

  // "/" anywhere on the page jumps to the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const hits: Hit[] = !q || !res.data ? [] : [
    ...res.data.companies.map((c) => ({
      key: `c${c.id}`, contactId: c.id, kind: 'company' as const, title: c.name,
      sub: [c.stage, [c.city, c.state].filter(Boolean).join(', '), c.contact_person && personLabel({ name: c.contact_person, role: c.contact_title })].filter(Boolean).join(' · '),
    })),
    ...res.data.people.map((p, i) => ({
      key: `p${p.id || i}${p.contact_id}`, contactId: p.contact_id, kind: 'person' as const, title: personLabel(p), sub: p.contact_name,
    })),
  ];
  useEffect(() => setActive(0), [q]);

  const go = (h: Hit) => {
    setOpen(false);
    setText('');
    input.current?.blur();
    navigate(`/contacts/${h.contactId}`);
  };

  return (
    <div className="relative">
      <div className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 shadow-sm focus-within:border-indigo-300 focus-within:ring-2 focus-within:ring-indigo-50">
        <Search className="size-4 shrink-0 text-gray-400" />
        <input
          ref={input}
          autoFocus={autoFocus}
          className="h-10 w-full bg-transparent text-sm outline-none"
          placeholder="Search companies, people or roles…"
          value={text}
          onChange={(e) => { setText(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === 'Enter' && hits[active]) go(hits[active]);
            if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
          }}
        />
        {res.isFetching ? <Spinner className="size-3.5" /> : <kbd className="hidden rounded border border-gray-200 px-1.5 text-[10px] text-gray-400 sm:block">/</kbd>}
      </div>
      {open && q && (
        <div className="absolute inset-x-0 top-full z-40 mt-1 max-h-96 overflow-y-auto rounded-xl bg-white py-1 shadow-[0_12px_40px_-8px_rgba(0,0,0,0.25)] ring-1 ring-black/5">
          {!hits.length && !res.isFetching && <div className="px-3 py-3 text-sm text-gray-400">Nothing matches “{q}”.</div>}
          {hits.map((h, i) => (
            <button
              key={h.key}
              onMouseDown={(e) => { e.preventDefault(); go(h); }}
              onMouseEnter={() => setActive(i)}
              className={clsx('flex w-full items-center gap-2.5 px-3 py-1.5 text-left', i === active && 'bg-indigo-50')}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-500">
                {h.kind === 'company' ? <Building2 className="size-3.5" /> : <UserRound className="size-3.5" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{h.title}</span>
                {h.sub && <span className="block truncate text-xs text-gray-500">{h.sub}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
