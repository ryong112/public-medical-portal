'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, CalendarClock, ClipboardList } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { DashboardSchedule } from '@/lib/dashboard-schedules';
import type { ScheduleChange } from '@/lib/schedule-assist';

export function ScheduleChanges({ changes }: { changes?: ScheduleChange[] }) {
  if (!changes?.length) return null;
  return <div className="my-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm leading-6 text-amber-950">
    <p className="mb-1 text-xs font-bold text-amber-800">최근 변경</p>
    {changes.map(({ label, before, after }) => <div key={label} className="flex flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">
      <span className="font-semibold">{label}</span>
      <del className="text-amber-900/80">{before}</del>
      <ArrowRight size={14} aria-label="변경 후" /><strong>{after}</strong>
    </div>)}
  </div>;
}

type Stats = { seen?: number; total?: number; stale?: boolean; error?: boolean };
function ReadStatus({ id, revision, publication, onRead }: {
  id: number; revision: number; publication?: number; onRead?: () => void;
}) {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    let active = true;
    void supabase.rpc('read_schedule_brief', { p_schedule_id: id, p_revision: revision, p_publication: publication ?? null })
      .then(({ data, error }) => {
        if (!active) return;
        setStats(error || !data ? { error: true } : data);
        if (publication && !error && data && !data.stale) onRead?.();
      });
    return () => { active = false; };
  }, [id, revision, publication, onRead]);
  return <p className="mb-3 text-xs font-medium leading-5 text-slate-600" role="status">
    {stats?.stale ? '일정이 변경되었습니다. 다시 열어 최신 내용을 확인하세요.' :
      stats?.error ? '열람 집계를 불러오지 못했습니다.' :
      stats?.seen !== undefined && stats.total !== undefined
        ? <>{publication ? '중요 일정' : '공지'} 열람 현황 · <strong className="text-teal-800">확인 {stats.seen}명</strong> · 미확인 {stats.total - stats.seen}명</>
        : '열람 현황은 인원수로만 표시됩니다.'}
  </p>;
}

export default function ScheduleBrief({ item, publication, delegate, onToggle, onRead }: {
  item: DashboardSchedule; publication?: number; delegate?: string;
  onToggle: (item: DashboardSchedule, line?: number) => Promise<void>;
  onRead?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const toggle = async (line?: number) => {
    setBusy(true);
    try { await onToggle(item, line); } finally { setBusy(false); }
  };
  const lines = item.handoff_items ?? [];
  return <>
    <ScheduleChanges changes={item.last_changes} />
    {(item.is_notice || publication) && item.brief_revision != null && <ReadStatus
      key={[item.id, item.brief_revision, publication].join('-')} id={item.id}
      revision={item.brief_revision} publication={publication} onRead={onRead} />}
    {item.materials_due_date && <section className="mb-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-950">
      <h4 className="flex items-center gap-2 font-bold"><CalendarClock size={17} />자료 제출 마감</h4>
      <label className="mt-1.5 flex min-h-9 cursor-pointer items-center gap-2">
        <input type="checkbox" className="size-4 accent-teal-700" checked={Boolean(item.materials_done)} disabled={busy} onChange={() => void toggle()} />
        {item.materials_due_date} {item.materials_due_time?.slice(0,5)} · {item.materials_done ? '제출 완료' : '제출 전'}
      </label>
    </section>}
    {lines.length > 0 && <section className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-950">
      <h4 className="mb-1 flex flex-wrap items-center gap-2 font-bold"><ClipboardList size={16} />대행 업무 · {delegate || '지정된 팀원'}
        <span className="ml-auto text-xs">{lines.filter(line => line.done).length} / {lines.length} 완료</span></h4>
      {lines.map((line, index) => <label key={index} className="flex min-h-10 cursor-pointer items-center gap-2 border-t border-indigo-100 py-1.5 leading-5 [overflow-wrap:anywhere]">
        <input type="checkbox" className="size-4 shrink-0 accent-indigo-700" checked={line.done} disabled={busy} onChange={() => void toggle(index)} />
        <span className={line.done ? 'text-slate-500 line-through' : ''}>{line.text}</span>
      </label>)}
    </section>}
  </>;
}
