import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Building2, UserPlus, UserRound, X } from 'lucide-react';
import { api, type SearchResult } from '../api';
import { parsePersonText, personLabel } from '../lib';
import { useDebounced } from './QuickSearch';

export type Tag = {
  contactId: string;
  contactName: string;
  personId?: string | null;
  newPerson?: { name: string | null; role: string | null } | null;
  personText?: string | null;
  isNew?: boolean;
};

type Option =
  | { kind: 'company'; id: string; label: string; sub: string }
  | { kind: 'person'; id: string | null; contactId: string; contactName: string; name: string | null; role: string | null }
  | { kind: 'new'; text: string; name: string | null; role: string | null };

// The "@query" right before the caret, if the user is typing a mention.
function mentionAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null; // an email address, not a mention
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query)) return null;
  return { start: at, query };
}

// A text box where "@" tags a company or a person there, and "@Name (role)" adds someone new.
export function MentionInput({
  value, onChange, tag, onTag, placeholder, onSubmit, className, inputRef, autoFocus, bare,
}: {
  value: string;
  onChange: (v: string) => void;
  tag: Tag | null;
  onTag: (t: Tag | null) => void;
  placeholder?: string;
  onSubmit?: () => void;
  className?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  bare?: boolean; // edit in place: no box, same background as the text around it
}) {
  const inner = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? inner;
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const m = focused ? mentionAt(value, caret) : null;
  const q = useDebounced(m?.query.trim() ?? '', 120);
  const open = !!m;

  const global = useQuery({
    queryKey: ['search', q],
    queryFn: () => api.get<SearchResult>(`/search?q=${encodeURIComponent(q)}&limit=6`),
    enabled: open && q.length > 0,
    placeholderData: (prev) => prev,
  });
  const here = useQuery({
    queryKey: ['search', q, tag?.contactId],
    queryFn: () => api.get<SearchResult>(`/search?q=${encodeURIComponent(q)}&contactId=${tag!.contactId}`),
    enabled: open && !!tag,
    placeholderData: (prev) => prev,
  });

  const options: Option[] = [];
  if (open) {
    if (tag) {
      for (const p of here.data?.people || []) options.push({ kind: 'person', id: p.id, contactId: p.contact_id, contactName: p.contact_name, name: p.name, role: p.role });
      if (q) {
        const parsed = parsePersonText(q);
        const exact = options.some((o) => o.kind === 'person' && personLabel(o).toLowerCase() === personLabel(parsed).toLowerCase());
        if (!exact) options.push({ kind: 'new', text: q, ...parsed });
      }
    }
    if (q) {
      for (const c of global.data?.companies || []) {
        if (c.id === tag?.contactId) continue;
        options.push({ kind: 'company', id: c.id, label: c.name, sub: [c.stage, [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') });
      }
      if (!tag) for (const p of global.data?.people || []) options.push({ kind: 'person', id: p.id, contactId: p.contact_id, contactName: p.contact_name, name: p.name, role: p.role });
    }
  }
  useEffect(() => setActive(0), [q, tag?.contactId]);

  const pick = (o: Option) => {
    if (!m) return;
    let text = '';
    if (o.kind === 'company') {
      text = o.label;
      onTag({ contactId: o.id, contactName: o.label });
    } else if (o.kind === 'person') {
      text = o.name || o.role || '';
      onTag({
        contactId: o.contactId, contactName: o.contactName,
        personId: o.id, newPerson: o.id ? null : { name: o.name, role: o.role }, personText: personLabel(o),
      });
    } else {
      if (!tag) return;
      text = o.name || o.role || o.text;
      onTag({ ...tag, personId: null, newPerson: { name: o.name, role: o.role }, personText: personLabel(o), isNew: true });
    }
    const next = value.slice(0, m.start) + text + ' ' + value.slice(caret);
    onChange(next);
    const pos = m.start + text.length + 1;
    requestAnimationFrame(() => { ref.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  const sync = () => setCaret(ref.current?.selectionStart ?? value.length);

  return (
    <div className={clsx('relative', className)}>
      <input
        ref={ref}
        autoFocus={autoFocus}
        className={bare ? 'w-full border-0 bg-transparent p-0 text-sm leading-5 outline-none' : 'input w-full'}
        placeholder={placeholder}
        value={value}
        onChange={(e) => { onChange(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
        onKeyUp={sync}
        onClick={sync}
        onFocus={() => { setFocused(true); sync(); }}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        onKeyDown={(e) => {
          if (open && options.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(options[active]); return; }
          }
          if (e.key === 'Escape' && open) { e.preventDefault(); setFocused(false); return; }
          if (e.key === 'Enter' && onSubmit) { e.preventDefault(); onSubmit(); }
        }}
      />
      {open && (
        <div className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-xl bg-white py-1 shadow-[0_12px_40px_-8px_rgba(0,0,0,0.25)] ring-1 ring-black/5">
          {!options.length && (
            <div className="px-3 py-2 text-xs text-gray-400">
              {tag ? `Type a name or role at ${tag.contactName}, like Carlos (estimator), or another company.` : 'Type a company, person or role.'}
            </div>
          )}
          {options.map((o, i) => (
            <button
              key={o.kind === 'company' ? `c${o.id}` : o.kind === 'person' ? `p${o.id}${o.contactId}${o.name}` : 'new'}
              type="button"
              onMouseDown={(e) => { e.preventDefault(); pick(o); }}
              onMouseEnter={() => setActive(i)}
              className={clsx('flex w-full items-center gap-2.5 px-3 py-1.5 text-left', i === active && 'bg-indigo-50')}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-500">
                {o.kind === 'company' ? <Building2 className="size-3.5" /> : o.kind === 'person' ? <UserRound className="size-3.5" /> : <UserPlus className="size-3.5" />}
              </span>
              <span className="min-w-0 flex-1">
                {o.kind === 'company' && (<><span className="block truncate text-sm">{o.label}</span>{o.sub && <span className="block truncate text-xs text-gray-500">{o.sub}</span>}</>)}
                {o.kind === 'person' && (<><span className="block truncate text-sm">{personLabel(o)}</span><span className="block truncate text-xs text-gray-500">{o.contactName}{!o.id && ' · main contact'}</span></>)}
                {o.kind === 'new' && (
                  <span className="block truncate text-sm">
                    Add <b>{personLabel(o) || o.text}</b> at {tag?.contactName}
                    <span className="block text-xs text-gray-500">{o.name && o.role ? 'Name and role' : o.role ? 'Saved as a role' : 'Saved as a name. Add “(role)” for the role'}</span>
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TagChips({ tag, onTag }: { tag: Tag | null; onTag: (t: Tag | null) => void }) {
  if (!tag) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700">
        <Building2 className="size-3" />{tag.contactName}
        <button type="button" className="rounded-full hover:text-indigo-900" onClick={() => onTag(null)}><X className="size-3" /></button>
      </span>
      {tag.personText && (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
          {tag.isNew ? <UserPlus className="size-3" /> : <UserRound className="size-3" />}
          {tag.personText}{tag.isNew && <span className="text-emerald-500">(new)</span>}
          <button type="button" className="rounded-full hover:text-emerald-900" onClick={() => onTag({ contactId: tag.contactId, contactName: tag.contactName })}><X className="size-3" /></button>
        </span>
      )}
    </div>
  );
}

// The body the server wants for a tagged task or meeting.
export function tagPayload(tag: Tag | null) {
  if (!tag) return { contactId: null, personId: null };
  return {
    contactId: tag.contactId,
    personId: tag.personId || null,
    ...(tag.newPerson && !tag.personId ? { newPerson: tag.newPerson } : {}),
  };
}
