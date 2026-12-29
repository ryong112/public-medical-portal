import { getAbsenceTypeLabel, getScheduleEndDate, shiftDateKey, toLocalDateKey, type DashboardSchedule } from './dashboard-schedules';
import { ANNUAL_LEAVE_PRESETS } from './annual-leave-part';
import { getScheduleCategory } from './schedule-category';

export type HandoffLine = { text: string; done: boolean };
export type ScheduleChange = { label: string; before: string; after: string };
export type WorkFields = {
  materials_due_date?: string | null;
  materials_due_time?: string | null;
  materials_done?: boolean;
  handoff_member_id?: string | null;
  handoff_items?: HandoffLine[];
  last_changes?: ScheduleChange[];
  brief_revision?: number;
};
type Slot = Omit<DashboardSchedule, 'id'> & { id?: number | string; recurrence_status?: string | null; recurrence_group_id?: string | null };
type Person = { id: string; display_name: string; handle?: string };

const mins = (s?: string | null) => s ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) : null;
const clock = (n: number) => [Math.floor(n / 60), n % 60].map(x => String(x).padStart(2, '0')).join(':');

function bounds(item: Slot) {
  const absent = getScheduleCategory(item) === 'leave';
  const label = absent ? getAbsenceTypeLabel(item) : '';
  const preset = !item.start_time && !item.end_time && absent
    ? Object.values(ANNUAL_LEAVE_PRESETS).find(entry => entry.label === label) : null;
  const start = item.start_time || preset?.start_time;
  const end = item.end_time || preset?.end_time;
  // A lone start is a point, not a booking until midnight. Early departure runs through closing.
  const lower = mins(start) ?? (end && !absent ? Math.max(0, mins(end)! - 1) : 0);
  const upper = mins(end) ?? (label.includes('조퇴') ? Math.max(18 * 60, lower + 1) : start ? lower + 1 : 1440);
  return { lower, upper, known: Boolean(start || end), label, time: start && end ? clock(lower) + '–' + clock(upper)
    : start ? start.slice(0, 5) + '부터' : end ? end.slice(0, 5) + '까지' : '시간 미정' };
}

function participants(row: Slot) {
  return new Set([row.owner_member_id, ...(row.attendee_member_ids ?? [])].filter((x): x is string => !!x));
}

/** Explicit identities only. Never infer team assignments from arbitrary titles or nicknames. */
export function participantConflicts(incoming: Slot[], existing: Slot[], members: Person[], excluded: Set<string> = new Set()) {
  const matches: { names: string; date: string; time: string; title: string; possible: boolean }[] = [];
  const roster = new Map(members.map(person => [person.id, person.display_name + (members.some(other => other.id !== person.id && other.display_name === person.display_name) && person.handle ? ' @' + person.handle.replace(/^@/, '') : '')]));
  const pool = existing.filter(entry => entry.recurrence_status !== 'cancelled' && !excluded.has(String(entry.id)));
  for (const entry of incoming) {
    const ids = participants(entry);
    const a = bounds(entry);
    if (ids.size) for (const other of pool) {
      const date = entry.date > other.date ? entry.date : other.date;
      if (date > getScheduleEndDate(entry) || date > getScheduleEndDate(other)) continue;
      const common = [...participants(other)].filter(id => ids.has(id) && roster.has(id));
      if (!common.length) continue;
      const b = bounds(other);
      const repeated = entry.end_date && entry.end_date > entry.date || other.end_date && other.end_date > other.date;
      // Multi-day leave uses a daily interval. Other overnight events run across the date boundary.
      const daily = (slot: Slot, limit: ReturnType<typeof bounds>, day: string) => {
        if (slot.date === getScheduleEndDate(slot) || getScheduleCategory(slot) === 'leave') return limit;
        return { lower: day === slot.date ? limit.lower : 0, upper: day === getScheduleEndDate(slot) ? limit.upper : 1440 };
      };
      const next = shiftDateKey(date, 1);
      const days = repeated && next && next <= getScheduleEndDate(entry) && next <= getScheduleEndDate(other) ? [date, next] : [date];
      const overlap = days.find(day => {
        const left = daily(entry, a, day), right = daily(other, b, day);
        return left.lower < right.upper && right.lower < left.upper;
      });
      if (!overlap || (!a.known && !a.label) || (!b.known && !b.label)) continue;
      matches.push({ names: common.map(id => roster.get(id)).join(', '), date: overlap, time: b.time,
        title: b.label || other.title, possible: !a.known || !b.known });
    }
    pool.push(entry);
  }
  return matches;
}

export function dailyTimeline(items: DashboardSchedule[], now: Date) {
  const day = toLocalDateKey(now);
  const minute = now.getHours() * 60 + now.getMinutes();
  const statuses = new Map<number, { state: 'past' | 'current' | 'next'; text: string }>();
  let nextMinute = Infinity;
  let currentIndex = -1, nextIndex = -1, pendingIndex = -1;
  items.forEach((item, i) => {
    const first = item.date === day;
    const last = getScheduleEndDate(item) === day;
    const leave = getScheduleCategory(item) === 'leave';
    const start = first || leave ? mins(item.start_time) : 0;
    const finish = last || leave ? mins(item.end_time) : 1440;
    if (item.is_completed || (finish !== null && finish <= minute)) {
      statuses.set(item.id, { state: 'past', text: item.is_completed ? '완료' : '종료' });
    } else if (start !== null && start <= minute && finish !== null) {
      statuses.set(item.id, { state: 'current', text: '진행 중' });
      if (!leave && currentIndex === -1) currentIndex = i;
    } else if (!leave && start !== null && start >= minute && start < nextMinute) {
      nextMinute = start;
      nextIndex = i;
    } else if (pendingIndex === -1 && (start === null || (start <= minute && finish === null))) pendingIndex = i;
  });
  if (nextIndex >= 0) {
    const left = nextMinute - minute;
    const text = left === 0 ? '지금 시작' : left < 60 ? left + '분 후 시작'
      : Math.floor(left / 60) + '시간 ' + (left % 60 ? left % 60 + '분 ' : '') + '후 시작';
    statuses.set(items[nextIndex].id, { state: 'next', text });
  }
  const focus = nextIndex >= 0 ? nextIndex : currentIndex >= 0 ? currentIndex : Math.max(0, pendingIndex);
  return { statuses, focus, currentIndex, nextIndex };
}

export function linkedDocuments<T extends { id: number; document_state?: string | null }>(ids: readonly number[] | undefined, files: T[]) {
  const selected = new Set(ids);
  return files.filter(file => selected.has(file.id)).sort((a, b) =>
    Number(b.document_state === 'final') - Number(a.document_state === 'final') || ids!.indexOf(a.id) - ids!.indexOf(b.id));
}

// Derived tasks share their source's lifecycle. They never create extra calendar or kiosk rows.
export function linkedTasks(schedules: DashboardSchedule[], today: string, currentMemberId?: string | null, personal = false) {
  const tasks: DashboardSchedule[] = [];
  const upcoming = shiftDateKey(today, 7);
  for (const item of schedules) {
    const due = item.materials_due_date;
    if (due && due <= upcoming && (!item.materials_done || due === today) && (!personal || !!currentMemberId && item.owner_member_id === currentMemberId)) {
      tasks.push({ ...item, id: -2 * item.id, source_id: item.id, task_kind: 'materials',
        title: '자료 제출 · ' + item.title, schedule_type: 'internal', date: due, end_date: null, start_time: null,
        end_time: item.materials_due_time ?? null, is_completed: item.materials_done, is_todo: true, is_notice: false });
    }
    if (item.handoff_member_id && item.handoff_member_id === currentMemberId && item.handoff_items?.length) {
      const unfinished = item.handoff_items.filter(line => !line.done);
      if (!unfinished.length && getScheduleEndDate(item) !== today) continue;
      tasks.push({ ...item, id: -2 * item.id - 1, source_id: item.id, task_kind: 'handoff',
        title: '대행 · ' + (unfinished[0]?.text ?? item.handoff_items[0].text) + (unfinished.length > 1 ? ' 외 ' + (unfinished.length - 1) + '건' : ''),
        date: getScheduleEndDate(item), end_date: null, start_time: null, owner_name: null, schedule_type: 'internal',
        is_completed: !unfinished.length, is_todo: true, is_notice: false });
    }
  }
  return tasks;
}
