import type { WorkFields, HandoffLine } from './schedule-assist';
import { shiftDateKey } from './dashboard-schedules';

export type WorkDraft = { due: string; time: string; delegate: string; notes: string };
export const workDraft = (from?: WorkFields | null): WorkDraft => ({
  due: from?.materials_due_date ?? '', time: from?.materials_due_time?.slice(0, 5) ?? '',
  delegate: from?.handoff_member_id ?? '', notes: from?.handoff_items?.map(item => item.text).join('\n') ?? '',
});

export function splitHandoff(notes: string) {
  return notes.split(/\r?\n/u).map(line => line.trim().replace(/^[-•]\s+/u, '')).filter(Boolean);
}

export function workError(draft: WorkDraft, isLeave: boolean, day: string, start?: string | null, owner?: string | null, attendees?: string[]) {
  if (!isLeave) {
    if (!draft.due && draft.time) return '자료 제출 날짜를 선택해 주세요.';
    if (draft.due > day || (draft.due === day && draft.time && start && draft.time > start.slice(0, 5))) return '자료 제출 마감은 일정 시작 전으로 선택해 주세요.';
    return '';
  }
  const lines = splitHandoff(draft.notes);
  if (!lines.length && !draft.delegate) return '';
  if (!draft.delegate) return '업무를 맡을 대행자를 선택해 주세요.';
  if (owner === draft.delegate || attendees?.includes(draft.delegate)) return '휴가자와 다른 대행자를 선택해 주세요.';
  if (!lines.length) return '대행할 업무를 한 줄 이상 적어 주세요.';
  if (lines.length > 20 || lines.some(line => line.length > 300)) return '대행 업무는 최대 20개, 한 줄에 300자까지 적을 수 있습니다.';
  return '';
}

// Leave unrelated fields untouched, including a delegate's concurrent completion.
export function workValues(draft: WorkDraft, isLeave: boolean, original?: WorkFields | null): WorkFields {
  const result: WorkFields = {};
  const due = !isLeave && draft.due || null;
  const time = due && draft.time || null;
  if (due !== (original?.materials_due_date ?? null) || time !== (original?.materials_due_time?.slice(0, 5) ?? null)) {
    result.materials_due_date = due;
    result.materials_due_time = time;
    result.materials_done = false;
  }
  const delegate = isLeave && draft.delegate || null;
  const lines = delegate ? splitHandoff(draft.notes) : [];
  const prev = original?.handoff_items ?? [];
  if (delegate !== (original?.handoff_member_id ?? null) || lines.length !== prev.length || lines.some((line, i) => line !== prev[i]?.text)) {
    const remaining = delegate === original?.handoff_member_id ? [...prev] : [];
    result.handoff_member_id = delegate;
    result.handoff_items = lines.map((text): HandoffLine => {
      const match = remaining.findIndex(item => item.text === text);
      return { text, done: match >= 0 && remaining.splice(match, 1)[0].done };
    });
  }
  return result;
}

export function offsetDate(day: string, oldBase: string, newBase: string) {
  return shiftDateKey(day, Math.round((Date.parse(newBase) - Date.parse(oldBase)) / 86400000));
}
