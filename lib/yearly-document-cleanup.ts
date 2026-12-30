export interface YearlyCleanupCategory {
  id: number | string;
  name: string;
  [key: string]: unknown;
}

export interface YearlyCleanupFile {
  version_no?: number;
  created_at?: string | null;
  id: number | string;
  name: string;
  url: string;
  category?: string | null;
  size?: number | null;
  [key: string]: unknown;
}

export interface YearlyDocumentCleanupTarget {
  category: YearlyCleanupCategory;
  files: YearlyCleanupFile[];
  kind: keyof typeof meetingLabels;
  excluded: number;
  nextCategoryName: string | null;
  registrationYear?: number;
  /** An old files.category value with no corresponding categories row. Never rename it. */
  detachedYear?: number;
}

// This recurring folder normally has no year. Only known labels qualify for
// cleanup, and a similarly named shared folder must never join its backup.
const compact = (name: string) => name.normalize('NFKC').replace(/\s+/gu, '');
const recurringChildren = /^공공어린이재활운영단(?:\(2주에한번\))?$/u;
const childrenFolder = /^(?:(?:\d{2}|\d{4})년(?:도)?)?공공어린이재활운영단(?:\(2주에한번\))?$/u;
const seoulYear = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric' });

function registeredYear(file: { created_at?: string | null }) {
  const instant = Date.parse(file.created_at ?? '');
  return Number.isFinite(instant) ? Number(seoulYear.format(instant)) : undefined;
}

export function categoryDocumentsForYear<T extends { category?: string | null; created_at?: string | null }>(
  files: T[], name: string, registrationYear?: number,
) {
  return files.filter(file => file.category === name
    && (registrationYear === undefined || registeredYear(file) === registrationYear));
}

export const meetingLabels = {
  team: '팀회의',
  minutes: '팀회의록',
  policy: '정책결정회의',
  executives: '확대간부회의',
  monthly: '월례회의',
  children: '운영단',
} as const;

// A meeting number or day of the month (제26회, 26일) is not a year label.
const getNextCategoryName = (name: string, currentYear: number) => {
  const match = /(?:^|[^0-9])([0-9]{4}|[0-9]{2})(?=\s*년)/u.exec(name)
    ?? /(?:^|[\s_-])([0-9]{4}|[0-9]{2})(?!\s*(?:일|회|차|월))(?=$|[\s_-])/u.exec(name);
  if (!match) return null;
  const year = match[1];
  if ((year.length === 2 ? 2000 + Number(year) : Number(year)) !== currentYear) return null;
  const next = String(currentYear + 1).slice(-year.length);
  const offset = match.index + match[0].length - year.length;
  return name.slice(0, offset) + next + name.slice(offset + year.length);
};

const getMeetingKind = (name: string): keyof typeof meetingLabels | null => {
  if (childrenFolder.test(compact(name))) return 'children';
  if (name.includes('팀회의록')) return 'minutes';
  if (name.includes('정책결정회의')) return 'policy';
  if (name.includes('확대간부회의')) return 'executives';
  if (name.includes('월례회의')) return 'monthly';
  if (name.includes('팀회의')) return 'team';
  return null;
};

// A deleted/renamed category has no ID to check. Recognize only known meeting
// labels, including the old scheduling note. Keep the raw name for all queries.
function detachedMeeting(name: string) {
  const normalized = name.normalize('NFKC').trim();
  if (recurringChildren.test(compact(normalized))) return { kind: 'children' as const, year: undefined };
  const match = /^(20\d{2}|\d{2})(?:\s*년(?:도)?|[\s_-]+)(.*)$/u.exec(normalized);
  if (!match) return null;
  const topic = compact(match[2]);
  const year = match[1].length === 2 ? 2000 + Number(match[1]) : Number(match[1]);
  if (recurringChildren.test(topic)) return { kind: 'children' as const, year };
  const label = topic.replace(/\(정책결정주월요일10시\)$/u, '');
  const kind = getMeetingKind(label);
  return kind && kind !== 'children' && meetingLabels[kind] === label ? { kind, year } : null;
}

export function yearlyCleanupTargets(
  categories: YearlyCleanupCategory[], files: YearlyCleanupFile[], currentYear: number,
): YearlyDocumentCleanupTarget[] {
  const order = Object.keys(meetingLabels);
  const targets = categories.flatMap<YearlyDocumentCleanupTarget>(category => {
    const kind = getMeetingKind(category.name);
    if (!kind) return [];
    const recurring = kind === 'children' && recurringChildren.test(compact(category.name));
    const nextCategoryName = recurring ? null : getNextCategoryName(category.name, currentYear);
    if (!recurring && !nextCategoryName) return [];
    const registrationYear = recurring ? currentYear : undefined;
    const selected = categoryDocumentsForYear(files, category.name, registrationYear);
    const excluded = recurring ? files.filter(file => file.category === category.name).length - selected.length : 0;
    return [{ category, kind, files: selected, excluded, nextCategoryName, registrationYear }];
  });

  const currentNames = new Set(categories.map(category => category.name));
  const detached = new Map<string, YearlyDocumentCleanupTarget>();
  for (const file of files) {
    const name = file.category;
    if (!name || currentNames.has(name)) continue;
    const meeting = detachedMeeting(name);
    if (!meeting) continue;
    const year = meeting.year ?? registeredYear(file);
    if (year === undefined || year > currentYear) continue;
    const id = 'previous:' + year + ':' + name;
    const group: YearlyDocumentCleanupTarget = detached.get(id) ?? {
      category: { id, name }, kind: meeting.kind, files: [], excluded: 0,
      detachedYear: year, nextCategoryName: null, registrationYear: meeting.year === undefined ? year : undefined,
    };
    group.files.push(file);
    detached.set(id, group);
  }
  return targets.concat([...detached.values()]).sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind)
    || left.category.name.localeCompare(right.category.name, 'ko-KR'));
}
