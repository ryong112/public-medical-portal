import { isWhiteboardDate } from './whiteboard-import';
import { cleanWhiteboardTitle, normalizeWhiteboardPersonLabels } from './whiteboard-title';
import { getHalfDayPart } from './annual-leave-part';

export interface WhiteboardLeavePeriodCandidate {
  title: string;
  date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  schedule_type: string;
  absence_type?: string;
  annual_leave_part?: 'am' | 'pm';
  attendee_member_ids?: readonly string[];
  owner_member_id?: string | null;
  source_text: string;
  person_labels?: readonly string[];
  confidence?: number;
  color_confidence?: number;
  warnings?: readonly string[];
  outside_photo_month?: boolean;
  requires_confirmation?: boolean;
  is_manual?: boolean;
}

type LeaveKind = '휴가';
type LeaveIdentity = { kind: LeaveKind; person: string };
type Observation = LeaveIdentity & { year?: number; month?: number; day?: number };

const millisecondsPerDay = 86_400_000;
const canonicalKind = (value: string): LeaveKind | null => {
  // Both handwritten markers denote the same full annual leave. The member,
  // observed date and half-day guards still decide whether rows can group.
  if (value === '휴' || value === '휴가' || value === '연' || value === '연차') return '휴가';
  return null;
};

function readNamedLeave(sourceText: string, personLabels?: readonly string[]): Observation | null {
  if (typeof sourceText !== 'string' || /[\r\n]/u.test(sourceText.trim())) return null;
  const source = sourceText.normalize('NFKC').trim().replace(/^[*★☆•\s]+|[*★☆•\s]+$/gu, '');
  const prefix = source.match(/^(?:(?:(\d{4})[-/.])?(\d{1,2})(?:월\s*|[-/.])(\d{1,2})(?:일)?|(\d{1,2})(?:일|\.)?)\s+/u);
  const line = (prefix ? source.slice(prefix[0].length) : source)
    .trim().replace(/^[*★☆•\s]+|[*★☆•\s]+$/gu, '')
    .replace(/[‐‑‒–—−:：]/gu, '-');
  // Require the handwritten name or initial in the same line, not only a model-supplied label.
  const memo = line.match(/^(휴가|연차|휴|연)(?:\s*-\s*|\s+)([가-힣]{1,4})$/u);
  if (!memo) return null;
  const kind = canonicalKind(memo[1]);
  const person = memo[2];
  const labels = normalizeWhiteboardPersonLabels(personLabels?.map((label) => label.normalize('NFKC')));
  if (!kind || (labels.length && (labels.length !== 1 || labels[0] !== person))) return null;
  const cleaned = cleanWhiteboardTitle(line, { personLabels: labels });
  if (cleaned.removedNames.length !== 1 || cleaned.removedNames[0] !== person || canonicalKind(cleaned.title) !== kind) return null;
  return {
    kind, person,
    year: prefix?.[1] ? Number(prefix[1]) : undefined,
    month: prefix?.[2] ? Number(prefix[2]) : undefined,
    day: prefix ? Number(prefix[3] || prefix[4]) : undefined,
  };
}

/** The name evidence is for identifying adjacent handwriting, not for assigning member IDs. */
export function getWhiteboardLeavePeriodIdentity(sourceText: string, personLabels?: readonly string[]): LeaveIdentity | null {
  const observation = readNamedLeave(sourceText, personLabels);
  return observation ? { kind: observation.kind, person: observation.person } : null;
}

/** Group only contiguous, independently read cells for an identical named all-day leave. */
export function groupConsecutiveWhiteboardLeaves<T extends WhiteboardLeavePeriodCandidate>(
  rows: readonly T[],
): Array<T & { grouped_leave_days?: string[] }> {
  type Entry = { index: number; day: number; rangeEnd: number; eligible: boolean };
  const observed = new Map<string, Entry[]>();
  for (const [index, row] of rows.entries()) {
    if (row.schedule_type !== 'leave' || row.absence_type !== 'annual' || !isWhiteboardDate(row.date)) continue;
    const observation = readNamedLeave(row.source_text, row.person_labels);
    const kind = canonicalKind(row.title.normalize('NFKC').trim());
    if (!observation || kind !== observation.kind) continue;
    const [year, month, date] = row.date.split('-').map(Number);
    const dateMatches = (observation.year === undefined || observation.year === year)
      && (observation.month === undefined || observation.month === month)
      && (observation.day === undefined || observation.day === date);
    const day = Date.parse(`${row.date}T00:00:00Z`) / millisecondsPerDay;
    const explicitRange = Boolean(row.end_date && row.end_date !== row.date);
    const rangeEnd = explicitRange && row.end_date && isWhiteboardDate(row.end_date)
      ? Date.parse(`${row.end_date}T00:00:00Z`) / millisecondsPerDay
      : day;
    const halfDay = row.annual_leave_part === 'am' || row.annual_leave_part === 'pm'
      || Boolean(getHalfDayPart(row.title.replace(/^\s*(?:휴가|연차)\s*[)）]\s*/u, '')));
    const eligible = !halfDay && dateMatches && !row.start_time && !row.end_time && !explicitRange && !row.is_manual
      && !row.outside_photo_month && !row.requires_confirmation
      && (row.confidence === undefined || row.confidence >= 0.75);
    const participantIds = [...new Set((row.attendee_member_ids ?? []).filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].sort();
    const identityIds = participantIds.length ? participantIds : row.owner_member_id?.trim() ? [row.owner_member_id.trim()] : [];
    const key = JSON.stringify([kind, observation.person, identityIds]);
    const entry = { index, day, rangeEnd, eligible };
    if (observed.has(key)) observed.get(key)?.push(entry);
    else observed.set(key, [entry]);
  }

  const mergedByIndex = new Map<number, T & { grouped_leave_days?: string[] }>();
  const removedIndices = new Set<number>();
  for (const entries of observed.values()) {
    const countsByDay = new Map<number, number>();
    for (const entry of entries) countsByDay.set(entry.day, (countsByDay.get(entry.day) ?? 0) + 1);
    const explicitRanges = entries.filter((entry) => entry.rangeEnd > entry.day);
    const eligible = entries.filter((entry) => entry.eligible && countsByDay.get(entry.day) === 1
      && !explicitRanges.some((range) => range.day <= entry.day && entry.day <= range.rangeEnd))
      .sort((a, b) => a.day - b.day);
    for (let start = 0; start < eligible.length;) {
      let end = start + 1;
      while (end < eligible.length && eligible[end].day === eligible[end - 1].day + 1) end++;
      const run = eligible.slice(start, end);
      start = end;
      if (run.length < 2) continue;
      const members = run.map(({ index }) => rows[index]);
      const first = members[0];
      const last = members[members.length - 1];
      const confidence = members.flatMap((row) => row.confidence === undefined ? [] : [row.confidence]);
      const colorConfidence = members.flatMap((row) => row.color_confidence === undefined ? [] : [row.color_confidence]);
      mergedByIndex.set(run[0].index, {
        ...first,
        end_date: last.date,
        source_text: members.map((row) => `${row.date} · ${row.source_text.trim()}`).join('\n'),
        warnings: [...new Set(members.flatMap((row) => row.warnings ?? []))],
        ...(confidence.length ? { confidence: Math.min(...confidence) } : {}),
        ...(colorConfidence.length ? { color_confidence: Math.min(...colorConfidence) } : {}),
        grouped_leave_days: members.map((row) => row.date),
      });
      for (const { index } of run.slice(1)) removedIndices.add(index);
    }
  }
  return rows.flatMap((row, index) => removedIndices.has(index) ? [] : [mergedByIndex.get(index) ?? row]);
}
