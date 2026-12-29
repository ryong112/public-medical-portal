'use client';

import { CalendarClock, ChevronDown, ListChecks, X } from 'lucide-react';
import { shiftDateKey } from '@/lib/dashboard-schedules';
import { canChooseForSchedule } from '@/lib/schedule-roster';
import { splitHandoff, type WorkDraft } from '@/lib/work-fields';
import DirectTimeInput from './direct-time-input';
import TeamMemberPicker, { type TeamMember } from './team-member-picker';

interface Props {
  value: WorkDraft;
  onChange: (next: WorkDraft) => void;
  leave: boolean;
  date: string;
  members: TeamMember[];
  owner: string | null;
  attendees: string[];
  editingGroup: boolean;
  busy: boolean;
}

export default function ScheduleWork({ value, onChange, leave, date, members, owner, attendees, editingGroup, busy }: Props) {
  const change = (field: Partial<WorkDraft>) => onChange({ ...value, ...field });
  const active = leave ? !!(value.delegate || value.notes) : !!value.due;
  const count = splitHandoff(value.notes).length;
  const Icon = leave ? ListChecks : CalendarClock;
  const person = members.find(member => member.id === value.delegate);
  if (editingGroup) return <p className="text-xs leading-5 text-slate-600">회차별 마감과 대행 업무는 ‘이번 일정만’에서 변경할 수 있습니다.</p>;
  return <details key={String(leave)} className="group rounded-xl border border-slate-200 bg-white" open={active || undefined}>
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold text-slate-800 [&::-webkit-details-marker]:hidden">
      <Icon size={16} className="shrink-0 text-teal-700" />{leave ? '업무 인수인계' : '자료 제출 마감'}
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-600">{active ? leave ? [person?.display_name, count + '건'].filter(Boolean).join(' · ') : [value.due, value.time].join(' ') : '선택'}</span>
      <ChevronDown size={15} className="shrink-0 group-open:rotate-180" />
    </summary>
    <div className="space-y-3 border-t border-slate-100 p-3">
      {leave ? <>
        <TeamMemberPicker label="업무 대행자" multiple={false} members={members} selectedIds={value.delegate ? [value.delegate] : []}
          canChoose={person => canChooseForSchedule(person) && person.id !== owner && !attendees.includes(person.id)}
          disabled={busy} onChange={ids => change({ delegate: ids[0] ?? '' })} />
        <label className="block text-xs font-semibold text-slate-700">대행할 업무
          <textarea className="mt-1.5 w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium leading-6 outline-teal-700"
            placeholder={'한 줄에 한 가지씩 적어 주세요.\n월간 실적 취합\n회의 자료 전달'} rows={3} maxLength={6020}
            value={value.notes} onChange={event => change({ notes: event.target.value })} />
        </label>
        <p className="text-xs leading-5 text-slate-600">대행자에게 알림과 할 일이 전달됩니다. 업무와 연결 문서는 팀원에게도 보입니다.</p>
      </> : <>
        <div className="flex flex-wrap items-center gap-2">
          {[1, 2, 3].map(n => <button type="button" key={n} disabled={!date} className="min-h-8 rounded-lg bg-slate-100 px-3 text-xs font-bold text-slate-700 aria-pressed:bg-teal-100 aria-pressed:text-teal-900"
            aria-pressed={!!date && value.due === shiftDateKey(date, -n)} onClick={() => change({ due: shiftDateKey(date, -n) })}>{n}일 전</button>)}
        </div>
        <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
          <label className="min-w-0 text-xs font-semibold text-slate-600">제출일
            <input type="date" max={date} className="mt-1.5 block h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-2 text-sm text-slate-900" value={value.due} onChange={event => change({ due: event.target.value, ...(!event.target.value && { time: '' }) })} />
          </label>
          <DirectTimeInput label="마감" helpId="work-due-help" value={value.time} onChange={time => change({ time })} allowEmpty />
        </div>
        <p id="work-due-help" className="text-xs leading-5 text-slate-600">마감 7일 전부터 할 일에 표시됩니다. 시간은 비워도 됩니다.</p>
      </>}
      {active && <button type="button" className="flex min-h-8 items-center gap-1 text-xs font-semibold text-slate-600 hover:text-rose-700" onClick={() => change(leave ? { notes: '', delegate: '' } : { due: '', time: '' })}>
        <X size={13} />{leave ? '인수인계 지우기' : '마감 지우기'}</button>}
    </div>
  </details>;
}
