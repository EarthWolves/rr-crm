import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from './ui';

// A short history of to-do changes that Ctrl+Z (Cmd+Z on a Mac) steps back through, newest first.
type Entry = { label: string; run: () => Promise<unknown> };
const stack: Entry[] = [];
const MAX = 30;

// Undoing a delete adds the to-do back under a new id; older undo steps follow it there.
const moved = new Map<string, string>();
export const currentId = (id: string) => { while (moved.has(id)) id = moved.get(id)!; return id; };
export const noteMoved = (from: string, to: string) => { if (from !== to) moved.set(from, to); };

export const undoKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z';

export function pushUndo(label: string, run: () => Promise<unknown>) {
  stack.push({ label, run });
  if (stack.length > MAX) stack.shift();
}

// Text boxes keep their own undo for what's being typed.
const typing = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
};

export function useUndoShortcut() {
  const qc = useQueryClient();
  useEffect(() => {
    let busy = false;
    const onKey = async (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (typing(e.target) || busy) return;
      const entry = stack.pop();
      if (!entry) return;
      e.preventDefault();
      busy = true;
      try {
        await entry.run();
        toast(`Undid ${entry.label}`);
      } catch (err) {
        toast(`Couldn't undo ${entry.label}: ${(err as Error).message}`, true);
      } finally {
        busy = false;
        qc.invalidateQueries();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [qc]);
}
