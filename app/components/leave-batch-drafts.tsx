'use client';

import { Check, X } from 'lucide-react';
import { ANNUAL_LEAVE_PRESETS, getHalfDayPart, stripHalfDayPrefix } from '@/lib/annual-leave-part';

export interface LeaveBatchDraftsProps {
  items: ReadonlyArray<{
    title: string;
    date: string;
    endDate?: string | null;
    absenceType: 'annual' | 'early' | 'outing';
  }>;
  activeIndex: number;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
  disabled?: boolean;
}

const absenceLabels = { annual: '연차', early: '조퇴', outing: '외출' } as const;
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];

function formatDate(value: string, includeYear = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return '날짜 미정';
  const parsed = new Date(`${value}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return '날짜 미정';
  return `${includeYear ? `${parsed.getFullYear()}.` : ''}${parsed.getMonth() + 1}.${parsed.getDate()}(${weekdays[parsed.getDay()]})`;
}

/** A compact navigator only. The parent owns every draft and the single editor. */
export default function LeaveBatchDrafts({ items, activeIndex, onSelect, onRemove, disabled = false }: LeaveBatchDraftsProps) {
  if (items.length === 0) return null;

  return <section aria-label="작성 중인 휴가" className="min-w-0 rounded-2xl border border-orange-100 bg-orange-50/30 px-3 py-2.5">
    <h3 className="mb-2 text-xs font-bold text-slate-700">작성 중인 휴가 <span className="font-extrabold tabular-nums text-orange-700">{items.length}건</span></h3>
    <ul data-leave-batch-list className="flex max-h-32 min-w-0 flex-wrap gap-1.5 overflow-y-auto overscroll-contain p-0.5">
      {items.map((item, index) => {
        const selected = index === activeIndex;
        const titleBody = item.title.trim().replace(/^(?:휴가|연차|조퇴|외출)\s*[)）]\s*/u, '').trim();
        const halfDay = item.absenceType === 'annual' ? getHalfDayPart(titleBody) : null;
        const names = (halfDay ? stripHalfDayPrefix(titleBody) : titleBody) || '새 휴가';
        const type = halfDay ? ANNUAL_LEAVE_PRESETS[halfDay].label : absenceLabels[item.absenceType];
        const spansYears = Boolean(item.endDate && item.endDate.slice(0, 4) !== item.date.slice(0, 4));
        const dates = item.endDate && item.endDate > item.date
          ? `${formatDate(item.date, spansYears)} – ${formatDate(item.endDate, spansYears)}`
          : formatDate(item.date);
        return <li key={index} data-leave-batch-item={index} className={`flex min-w-0 max-w-full items-stretch overflow-hidden rounded-xl border transition-colors ${selected ? 'border-orange-300 bg-white ring-1 ring-orange-200' : 'border-slate-200 bg-white/80 hover:border-orange-200'}`}>
          <button type="button" data-leave-batch-select={index} disabled={disabled} aria-pressed={selected} aria-label={`${index + 1}번째 휴가 선택, ${type} ${names}, ${dates}`} title={`${type} ${names} · ${dates}`} onClick={() => onSelect(index)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500 disabled:cursor-not-allowed disabled:opacity-50">
            <span className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold tabular-nums ${selected ? 'bg-orange-100 text-orange-800' : 'bg-slate-100 text-slate-500'}`}>{selected ? <Check size={12} aria-hidden="true" /> : index + 1}</span>
            <span className="min-w-0"><span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0 text-[10px] font-semibold text-orange-700">{type}</span><span className="max-w-52 truncate text-xs font-bold text-slate-800">{names}</span></span><span className="mt-0.5 block truncate text-[10px] tabular-nums text-slate-500">{dates}</span></span>
          </button>
          <button type="button" data-leave-batch-remove={index} disabled={disabled} aria-label={`${index + 1}번째 휴가 ${names} 삭제`} title="이 휴가 삭제" onClick={() => onRemove(index)} className="flex w-9 shrink-0 items-center justify-center border-l border-slate-100 text-slate-400 outline-none transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500 disabled:cursor-not-allowed disabled:opacity-40"><X size={14} aria-hidden="true" /></button>
        </li>;
      })}
    </ul>
  </section>;
}
