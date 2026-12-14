'use client';

import { useEffect, useMemo, useState } from 'react';

const storageKey = 'portal-schedule-reads-v1';
type Reads = { baseline: number; opened: number[] };

function loadReads(): Reads | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const value = JSON.parse(raw);
      if (Number.isSafeInteger(value?.baseline) && value.baseline >= 0 && Array.isArray(value.opened)) {
        return { baseline: value.baseline, opened: value.opened.filter(Number.isSafeInteger) };
      }
    }
    // The previous calendar stored the highest ID seen when the user visited it.
    const previous = localStorage.getItem('last_seen_schedule_id');
    if (previous && Number.isSafeInteger(Number(previous)) && Number(previous) >= 0) {
      return { baseline: Number(previous), opened: [] };
    }
  } catch { /* Private browsing or invalid local data. */ }
  return null;
}

function saveReads(reads: Reads) {
  try { localStorage.setItem(storageKey, JSON.stringify(reads)); } catch { /* Session only. */ }
}

export function useUnreadSchedules<T extends { id: number }>(schedules: T[], ready: boolean) {
  const [reads, setReads] = useState(loadReads);

  useEffect(() => {
    // On a new browser, start with the first successful snapshot, even if empty.
    if (!ready || reads) return;
    const initial = loadReads() ?? {
      baseline: schedules.reduce((max, row) => Math.max(max, row.id), 0), opened: [],
    };
    saveReads(initial);
    const frame = window.requestAnimationFrame(() => setReads(loadReads() ?? initial));
    return () => window.cancelAnimationFrame(frame);
  }, [ready, reads, schedules]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setReads(loadReads());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const unread = useMemo(() => {
    if (!reads) return [];
    const opened = new Set(reads.opened);
    return schedules.filter(({ id }) => id > reads.baseline && !opened.has(id)).sort((a, b) => b.id - a.id);
  }, [reads, schedules]);
  const unreadIds = useMemo(() => new Set(unread.map(({ id }) => id)), [unread]);

  function markRead(ids: number[]) {
    if (!reads || !ids.some((id) => unreadIds.has(id))) return;
    const stored = loadReads() ?? reads;
    // Keep individual IDs so opening the most recent item cannot hide older unread ones.
    const opened = new Set([...reads.opened, ...stored.opened, ...ids]);
    const next = { baseline: stored.baseline, opened: [...opened] };
    saveReads(next);
    setReads(next);
  }

  return { unread, unreadIds, markRead };
}
