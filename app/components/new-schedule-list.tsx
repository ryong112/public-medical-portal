'use client';

import { useRef } from 'react';
import { BellRing, CheckCheck, ChevronRight, X } from 'lucide-react';
import { getScheduleCategory, scheduleCategoryStyles } from '@/lib/schedule-category';
import { formatScheduleTime } from '@/lib/dashboard-schedules';
import type { NewScheduleInput } from './schedule-form-modal';

type Item = NewScheduleInput & { id: number };

export function ScheduleCount({ count, id }: { count: number; id: string }) {
  if (count === 0) return null;
  return (
    <span data-new-schedule-count={count} className="absolute -right-1 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-300 px-1 text-[11px] font-extrabold leading-none tabular-nums text-amber-950 ring-2 ring-[#1c3449]">
      <span className="sr-only" id={id}><span>새 일정 있음</span> · {count}건</span>
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
    </span>
  );
}

const dateLabel = (date: string) => new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric', day: 'numeric', weekday: 'short',
}).format(new Date(`${date}T12:00:00`));

interface Props<T extends Item> {
  unread: T[];
  typeLabel: (schedule: T) => string;
  onOpen: (schedule: T) => void;
  onReadAll: () => void;
}

export default function NewScheduleList<T extends Item>({ unread, typeLabel, onOpen, onReadAll }: Props<T>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const latest = unread[0];
  if (!latest) return null;

  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-label={`새 일정 ${unread.length}건 모아보기`}
        title={`${dateLabel(latest.date)} · ${latest.title}`}
        onClick={() => dialog.current?.showModal()}
        className="flex min-h-[34px] min-w-0 items-center gap-2 rounded-[10px] border border-amber-300 bg-amber-50 px-2 py-1.5 text-left text-[13px] text-amber-950 transition-colors hover:bg-amber-100 max-sm:w-full sm:shrink-0">
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-bold">
          <BellRing size={16} aria-hidden="true" />새 일정
          <span className="rounded-md bg-amber-300 px-1.5 text-[13px] tabular-nums">{unread.length}건</span>
        </span>
        <span className="min-w-0 flex-1 truncate border-l border-amber-300 pl-2 font-semibold sm:hidden">
          <span className="mr-1.5 text-xs text-amber-800">{dateLabel(latest.date)}</span>{latest.title}
        </span>
        <ChevronRight size={16} className="shrink-0 sm:hidden" />
      </button>
      <dialog ref={dialog} aria-labelledby="new-schedule-heading"
        className="fixed inset-0 m-auto w-[min(540px,calc(100vw-24px))] max-w-none overflow-hidden rounded-3xl bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/45 backdrop:backdrop-blur-sm">
        <div className="flex max-h-[min(78dvh,660px)] flex-col">
          <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-800"><BellRing size={21} /></span>
            <div className="flex-1">
              <h2 id="new-schedule-heading" className="text-xl font-extrabold tracking-tight">새 일정 <span className="text-amber-700">{unread.length}건</span></h2>
              <p className="mt-0.5 text-[13px] font-medium text-slate-600">팀 전체 · 모든 날짜 · 최근 등록순</p>
            </div>
            <button type="button" aria-label="새 일정 목록 닫기" onClick={() => dialog.current?.close()}
              className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200"><X size={19} /></button>
          </div>
          <ul className="min-h-0 divide-y divide-slate-200 overflow-y-auto overscroll-contain">
            {unread.map((item) => {
              const tone = scheduleCategoryStyles[getScheduleCategory(item)];
              const endDate = item.end_date && item.end_date > item.date ? item.end_date : null;
              const time = formatScheduleTime({ start_time: item.start_time?.slice(0, 5) ?? null, end_time: item.end_time?.slice(0, 5) ?? null });
              return <li key={item.id}>
                <button type="button" data-new-schedule-id={item.id}
                  onClick={() => { dialog.current?.close(); onOpen(item); }}
                  className="flex w-full items-center gap-2 px-4 py-3.5 text-left hover:bg-blue-50 focus-visible:outline-offset-[-3px] sm:px-5">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold text-slate-600">
                      <span className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${tone.badge}`}>{typeLabel(item)}</span>
                      <span>{item.date.slice(0, 4)}. {dateLabel(item.date)}{endDate && ` – ${endDate.slice(0, 4) !== item.date.slice(0, 4) ? endDate.slice(0, 4) + ". " : ""}${dateLabel(endDate)}`}</span>
                      <span>{time}</span>
                    </span>
                    <strong className="mt-1 block break-words text-[17px] leading-snug">{item.title}</strong>
                    {(item.owner_name || item.location) && <span className="mt-1 block break-words text-sm text-slate-600">{[item.owner_name && `담당 ${item.owner_name}`, item.location].filter(Boolean).join(' · ')}</span>}
                  </span>
                  <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-slate-500" />
                </button>
              </li>;
            })}
          </ul>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
            <p className="text-[13px] font-medium text-slate-600">상세 내용을 열면 확인 처리됩니다.</p>
            <button type="button" className="ml-auto flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-sm font-bold text-white hover:bg-slate-700"
              onClick={() => { dialog.current?.close(); onReadAll(); }}>
              <CheckCheck size={16} />모두 확인
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
