import { getHalfDayPart } from './annual-leave-part';

export interface WhiteboardComparableSchedule {
  title: string;
  date: string;
  end_date?: string | null;
  start_time: string | null;
  end_time: string | null;
  schedule_type: string;
  absence_type?: string;
  is_urgent?: boolean;
  attendee_member_ids?: string[];
  owner_member_id?: string | null;
  annual_leave_part?: 'am' | 'pm';
}

const normalizeTitle = (title: string) => title
  .normalize('NFKC')
  .replace(/^(?:회의|출장|내부일정|휴가|연차|조퇴|외출)\s*\)\s*/u, '')
  .replace(/\s+/gu, ' ')
  .trim()
  .toLocaleLowerCase('ko-KR');

const normalizeTime = (time: string | null) => (time ?? '').slice(0, 5);
const attendeeKey = (ids?: string[]) => JSON.stringify([...new Set(Array.isArray(ids) ? ids : [])].sort());
const leavePersonIds = (schedule: WhiteboardComparableSchedule): string[] => {
  const ids = [...new Set((schedule.attendee_member_ids ?? []).filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))];
  return ids.length ? ids : schedule.owner_member_id?.trim() ? [schedule.owner_member_id.trim()] : [];
};
const annualPart = (schedule: WhiteboardComparableSchedule): 'am' | 'pm' | null =>
  schedule.annual_leave_part ?? getHalfDayPart(schedule.title.replace(/^\s*(?:휴가|연차)\s*[)）]\s*/u, ''));

export const isWhiteboardDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const isWhiteboardTime = (value: string): boolean => value === '' || /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);

export const getPhotoExistingSchedules = <T extends { date: string; end_date?: string | null }>(
  existing: T[],
  photoDates: string[],
): T[] => {
  const dates = new Set(photoDates.filter(isWhiteboardDate));
  return existing.filter((schedule) => dates.has(schedule.date));
};

/** A grouped OCR range must not turn existing single days into a silent update. */
export const checkWhiteboardLeavePeriod = <T extends WhiteboardComparableSchedule & { id: number }>(
  draft: WhiteboardComparableSchedule,
  existing: T[],
): { kind: 'duplicate' | 'same-person-overlap' | 'review'; matched: T | null } | null => {
  const lastDate = draft.end_date;
  if (draft.schedule_type !== 'leave' || !lastDate || lastDate < draft.date) return null;
  const overlaps = existing.filter((row) => row.schedule_type === 'leave'
    && row.date <= lastDate && (row.end_date || row.date) >= draft.date);
  if (!overlaps.length) return null;
  const draftIds = leavePersonIds(draft);
  if (!draftIds.length) return { kind: 'review', matched: null };
  const ids = new Set(draftIds);
  const samePeople = overlaps.filter((row) => leavePersonIds(row).some((id) => ids.has(id)));
  const exactlyCovered = samePeople.find((row) =>
    row.date <= draft.date && (row.end_date || row.date) >= lastDate
    && attendeeKey(leavePersonIds(row)) === attendeeKey(draftIds)
    && (row.absence_type ?? 'annual') === draft.absence_type
    && !annualPart(row) && !annualPart(draft)
    && !row.start_time && !row.end_time && !draft.start_time && !draft.end_time);
  if (exactlyCovered) return { kind: 'duplicate', matched: exactlyCovered };
  return samePeople.length ? { kind: 'same-person-overlap', matched: samePeople[0] } : { kind: 'review', matched: null };
};

export const compareWhiteboardSchedule = <T extends WhiteboardComparableSchedule & { id: number }>(
  draft: WhiteboardComparableSchedule,
  existing: T[],
): { status: 'new' | 'duplicate' | 'changed'; matched: T | null; changedFields: string[] } => {
  const sameTitleAndDate = existing.filter((schedule) => {
    if (schedule.date !== draft.date) return false;
    if (schedule.schedule_type === 'leave' && annualPart(schedule) && draft.schedule_type !== 'leave') return false;
    if (draft.schedule_type !== 'leave') return normalizeTitle(schedule.title) === normalizeTitle(draft.title);
    const draftPart = annualPart(draft);
    const existingPart = annualPart(schedule);
    const draftIds = leavePersonIds(draft);
    const existingIds = leavePersonIds(schedule);
    // A half-day observation can only address the same explicitly identified
    // people and the same half. It cannot become an update of a full day or the
    // other half, even when OCR stripped a title down to the same word/name.
    if (draftPart || existingPart) return schedule.schedule_type === 'leave'
      && draftPart === existingPart
      && (draft.absence_type ?? 'annual') === (schedule.absence_type ?? 'annual')
      && draftIds.length > 0 && existingIds.length > 0
      && attendeeKey(draftIds) === attendeeKey(existingIds);
    if (schedule.schedule_type === 'leave' && draftIds.length && existingIds.length) {
      if (attendeeKey(draftIds) !== attendeeKey(existingIds)) return false;
      if ((draft.absence_type ?? 'annual') === (schedule.absence_type ?? 'annual')) return true;
      return normalizeTitle(schedule.title) === normalizeTitle(draft.title);
    }
    // Preserve the existing legacy/full-day title comparison when stable IDs
    // cannot identify both sides. No roster name or initial is guessed here.
    return normalizeTitle(schedule.title) === normalizeTitle(draft.title);
  });
  const differences = (schedule: T) => [
    normalizeTime(schedule.start_time) !== normalizeTime(draft.start_time) ? '시작 시간' : '',
    normalizeTime(schedule.end_time) !== normalizeTime(draft.end_time) ? '종료 시간' : '',
    // A photo without a visible end date must not shorten an existing range.
    draft.end_date && draft.end_date !== (schedule.end_date || schedule.date) ? '종료 날짜' : '',
    schedule.schedule_type !== draft.schedule_type ? '일정 유형' : '',
    draft.schedule_type === 'leave' && schedule.absence_type !== draft.absence_type ? '휴가 구분' : '',
    draft.is_urgent !== undefined && Boolean(schedule.is_urgent) !== draft.is_urgent ? '긴급 표시' : '',
    draft.attendee_member_ids !== undefined && attendeeKey(draft.schedule_type === 'leave' ? leavePersonIds(schedule) : schedule.attendee_member_ids) !== attendeeKey(draft.schedule_type === 'leave' ? leavePersonIds(draft) : draft.attendee_member_ids) ? '참석 팀원' : '',
  ].filter((field): field is string => Boolean(field));
  const exactMatch = sameTitleAndDate.find((schedule) => differences(schedule).length === 0);
  if (exactMatch) return { status: 'duplicate', matched: exactMatch, changedFields: [] };
  if (sameTitleAndDate.length !== 1) return { status: 'new', matched: null, changedFields: [] };
  const matched = sameTitleAndDate[0];
  return { status: 'changed', matched, changedFields: differences(matched) };
};

export const getWhiteboardImportIssue = (drafts: (WhiteboardComparableSchedule & { updateId?: number })[]) => {
  if (drafts.length === 0) return { index: -1, message: '등록할 일정을 선택해 주십시오.' };
  const seen = new Set<string>();
  const updates = new Map<number, number>();
  for (const [index, draft] of drafts.entries()) {
    const issue = (reason: string) => ({ index, message: `${index + 1}번째 일정${reason}` });
    if (!draft.title.trim()) return issue('의 제목을 입력해 주십시오.');
    if (!isWhiteboardDate(draft.date)) return issue('의 날짜를 확인해 주십시오.');
    if (draft.end_date && !isWhiteboardDate(draft.end_date)) return issue('의 종료 날짜를 확인해 주십시오.');
    if (draft.end_date && draft.end_date < draft.date) return issue('의 종료 날짜는 시작 날짜보다 빠를 수 없습니다.');
    if (draft.schedule_type === 'leave' && annualPart(draft) && draft.end_date && draft.end_date !== draft.date) return issue('의 반차는 하루 일정으로 등록해 주십시오.');
    if (!isWhiteboardTime(draft.start_time ?? '') || !isWhiteboardTime(draft.end_time ?? '')) {
      return issue('의 시간을 확인해 주십시오.');
    }
    if ((!draft.end_date || draft.end_date === draft.date) && draft.start_time && draft.end_time && draft.end_time < draft.start_time) {
      return issue('의 종료 시간은 시작 시간보다 빠를 수 없습니다.');
    }
    if (draft.updateId != null) {
      const previous = updates.get(draft.updateId);
      if (previous !== undefined) return issue(`과 ${previous + 1}번째 일정이 같은 기존 일정을 변경합니다. 한 건만 선택해 주세요.`);
      updates.set(draft.updateId, index);
    }
    const key = JSON.stringify([
      normalizeTitle(draft.title), draft.date, draft.end_date || draft.date,
      normalizeTime(draft.start_time), normalizeTime(draft.end_time), draft.schedule_type,
      draft.schedule_type === 'leave' ? draft.absence_type : '', Boolean(draft.is_urgent),
      draft.schedule_type === 'leave' ? annualPart(draft) : '',
      attendeeKey(draft.schedule_type === 'leave' ? leavePersonIds(draft) : draft.attendee_member_ids),
    ]);
    if (seen.has(key)) return issue('이 선택한 다른 일정과 중복됩니다. 한 건만 선택해 주십시오.');
    seen.add(key);
  }
  return null;
};

export const getWhiteboardImportError = (drafts: WhiteboardComparableSchedule[]): string | null =>
  getWhiteboardImportIssue(drafts)?.message ?? null;
