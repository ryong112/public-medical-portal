'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CommandPaletteFile } from './command-palette';
import type { ContentHit } from '@/lib/document-content-search';

type Candidate = { key: string; file: CommandPaletteFile; terms: string[] };
const readable = /\.(txt|md|log|json|csv|tsv|hwp|hwpx|ppt|pps|doc|docx|docm|xlsx?|xlsm|pptx|pptm|ppsx|ppsm|pdf)$/iu;
const batch = 10;

export function useDocumentSearch(candidates: Candidate[]) {
  const jobs = useMemo(() => candidates.filter(({ file, terms }) => file.url && terms.length && readable.test(file.name)), [candidates]);
  const stamp = useMemo(() => JSON.stringify(jobs.map(({ key, file, terms }) => [key, file.url, terms])), [jobs]);
  const operation = useRef<AbortController | null>(null);
  const initial = { stamp, hits: new Map<string, ContentHit>(), busy: false, cursor: 0, skipped: 0 };
  const [progress, setProgress] = useState(initial);
  const current = stamp === progress.stamp ? progress : initial;
  useEffect(() => () => operation.current?.abort(), [stamp]);

  const scan = async (all = false) => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const signal = controller.signal;
    let { cursor, skipped } = current;
    const hits = new Map(current.hits);
    const until = all ? jobs.length : Math.min(cursor + batch, jobs.length);
    const report = (busy: boolean) => setProgress({ stamp, cursor, skipped, hits: new Map(hits), busy });
    report(true);
    while (!signal.aborted && cursor < until) {
      const { key, file, terms } = jobs[cursor];
      try {
        const { searchContent } = await import('@/lib/document-content-search');
        const hit = await searchContent(file, terms, signal);
        if (hit) hits.set(key, hit);
      } catch {
        if (!signal.aborted) skipped++;
      }
      if (signal.aborted) return;
      cursor++;
      report(cursor < until);
    }
  };
  const stop = () => {
    operation.current?.abort();
    setProgress(old => ({ ...old, busy: false }));
  };
  return { ...current, count: jobs.length, remaining: jobs.length - current.cursor, batch, scan, stop };
}
