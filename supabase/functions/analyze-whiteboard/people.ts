import { readWhiteboardNamedAbsence, type PhotoSchedule } from './analysis.ts';

const canonical = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, '').toLocaleLowerCase('ko-KR');
const isAlias = /^[가-힣]{1,4}$/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Keep the department's actual names out of source and out of OCR prompts. */
export function readWhiteboardStaffAliases(value: string | undefined): Map<string, string> {
  if (!value || value.length > 8_192) return new Map();
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0))));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    const entries = Object.entries(parsed);
    if (entries.length > 40) return new Map();
    const result = new Map<string, string>();
    for (const [raw, target] of entries) {
      const alias = canonical(raw);
      if (!isAlias.test(alias) || typeof target !== 'string' || !target.trim() || target.length > 100) continue;
      const name = canonical(target);
      if (result.has(alias) && result.get(alias) !== name) return new Map();
      result.set(alias, name);
    }
    return result;
  } catch {
    return new Map();
  }
}

type PersonHint = PhotoSchedule & { suggested_attendee_member_ids?: string[] };

/**
 * Resolve only aliases visibly written in an explicit leave memo. The roster
 * comes from the requesting device's approved team RPC, not from Gemini.
 * Both image reads must independently support the same date, person and type.
 */
export function attachWhiteboardStaffAliases(
  rows: PhotoSchedule[], aliases: ReadonlyMap<string, string>, roster: unknown,
  initial: PhotoSchedule[], reviewed: PhotoSchedule[] = [],
): PersonHint[] {
  if (!aliases.size) return rows;
  const activeIds = new Map<string, Set<string>>();
  if (Array.isArray(roster)) for (const member of roster) {
    if (!member || typeof member.id !== 'string' || !uuid.test(member.id) || typeof member.display_name !== 'string' || member.active === false) continue;
    const name = canonical(member.display_name);
    const ids = activeIds.get(name) ?? new Set<string>();
    ids.add(member.id);
    activeIds.set(name, ids);
  }
  const known = new Set(aliases.keys());
  const observed = (row: PhotoSchedule) => {
    if (!row.date || row.schedule_type !== 'leave' || row.wrap_choice) return null;
    const memo = readWhiteboardNamedAbsence(row.source_text, known);
    if (!memo) return null;
    const alias = canonical(memo.alias);
    if (!aliases.has(alias) || row.person_labels.length !== 1 || canonical(row.person_labels[0]) !== alias) return null;
    const part = row.annual_leave_part ?? (row.absence_type === 'annual' ? 'full' : row.absence_type);
    return part === memo.part ? { alias, key: JSON.stringify([row.date, part, alias]) } : null;
  };
  const readings = (items: PhotoSchedule[]) => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const sighting = observed(item);
      if (sighting && item.confidence >= 0.75 && !item.requires_confirmation) counts.set(sighting.key, (counts.get(sighting.key) ?? 0) + 1);
    }
    return counts;
  };
  const first = readings(initial);
  const second = readings(reviewed);
  return rows.map((row) => {
    const evidence = observed(row);
    if (!evidence) return row;
    const name = aliases.get(evidence.alias)!;
    const ids = activeIds.get(name);
    const confirmed = first.get(evidence.key) === 1 && second.get(evidence.key) === 1 && !row.requires_confirmation;
    if (confirmed && ids?.size === 1) return { ...row, suggested_attendee_member_ids: [...ids] };
    return {
      ...row,
      requires_confirmation: true,
      warnings: [...new Set([...row.warnings, confirmed
        ? '사진 속 약칭을 팀원 한 명과 연결하지 못했습니다. 참석 팀원을 골라 주세요.'
        : '두 번의 사진 판독에서 같은 날짜·휴가 구분·약칭을 확인하지 못했습니다. 원문과 팀원을 확인해 주세요.'])],
    };
  });
}
