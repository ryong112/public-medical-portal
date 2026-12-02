export const MAX_LEAVE_BATCH_ENTRIES = 20;

export interface LeaveBatchEntry {
  title: string;
  date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  schedule_type: string;
  absence_type: string;
  recurrenceMode?: string;
  dateMode?: string;
  timeMode?: string;
}

const isCalendarDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const isAbsent = (value: unknown) => value === undefined || value === null || value === '';
const isTime = (value: unknown): value is string => typeof value === 'string'
  && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.test(value);
const secondsAfterMidnight = (value: string) => {
  const [hours, minutes, seconds = 0] = value.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
};

/** Validate a normalized, non-recurring leave entry without changing any values. */
export function getLeaveBatchEntryError(entry: LeaveBatchEntry): string | null {
  if (entry.schedule_type !== 'leave') return '휴가·조퇴·외출 일정만 함께 등록할 수 있습니다.';
  if (!['annual', 'early', 'outing'].includes(entry.absence_type)) return '휴가 구분을 다시 선택해 주세요.';
  if (typeof entry.title !== 'string' || !entry.title.trim()) return '휴가자를 선택하거나 일정 제목을 입력해 주세요.';
  if (entry.title.trim().length > 500) return '일정 제목은 500자 이내로 입력해 주세요.';
  if (!isCalendarDate(entry.date)) return '날짜를 확인해 주세요.';
  if (!isAbsent(entry.end_date) && !isCalendarDate(entry.end_date)) return '종료 날짜를 확인해 주세요.';
  if (entry.recurrenceMode !== undefined && entry.recurrenceMode !== 'none') return '여러 휴가를 함께 등록할 때는 반복 일정을 사용할 수 없습니다.';

  const dateMode = entry.dateMode ?? (isAbsent(entry.end_date) || entry.end_date === entry.date ? 'single' : 'range');
  if (dateMode !== 'single' && dateMode !== 'range') return '날짜 형식을 다시 선택해 주세요.';
  if (dateMode === 'range') {
    if (isAbsent(entry.end_date)) return '종료 날짜를 입력해 주세요.';
    if (entry.end_date! <= entry.date) return '기간 일정의 종료일은 시작일보다 늦어야 합니다.';
  } else if (!isAbsent(entry.end_date) && entry.end_date !== entry.date) return '하루 일정은 시작일과 종료일이 같아야 합니다.';

  const hasStart = !isAbsent(entry.start_time);
  const hasEnd = !isAbsent(entry.end_time);
  if ((hasStart && !isTime(entry.start_time)) || (hasEnd && !isTime(entry.end_time))) return '시간을 올바르게 입력해 주세요.';
  const timeMode = entry.timeMode ?? (hasStart && hasEnd ? 'both' : hasStart ? 'start' : hasEnd ? 'end' : 'none');
  if (!['both', 'start', 'end', 'none'].includes(timeMode)) return '시간 형식을 다시 선택해 주세요.';
  if (timeMode === 'both' && (!hasStart || !hasEnd)) return '시작 시간과 종료 시간을 모두 입력해 주세요.';
  if (timeMode === 'start') {
    if (!hasStart) return '시작 시간을 입력해 주세요.';
    if (hasEnd) return '시작 시간만 사용하는 일정에는 종료 시간을 넣을 수 없습니다.';
  }
  if (timeMode === 'end') {
    if (!hasEnd) return '종료 시간을 입력해 주세요.';
    if (hasStart) return '종료 시간만 사용하는 일정에는 시작 시간을 넣을 수 없습니다.';
  }
  if (timeMode === 'none' && (hasStart || hasEnd)) return '시간 미정 일정에는 시간을 넣을 수 없습니다.';
  // For multi-day ranges the end clock may precede the start clock. Single-day
  // entries must still have a strictly later end, including legacy second values.
  if (dateMode === 'single' && timeMode === 'both'
    && secondsAfterMidnight(entry.end_time!) <= secondsAfterMidnight(entry.start_time!)) {
    return '종료 시간은 시작 시간보다 늦어야 합니다.';
  }
  return null;
}
