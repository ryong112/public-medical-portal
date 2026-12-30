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
}

// This recurring folder normally has no year. Only known labels qualify for
// cleanup, and a similarly named shared folder must never join its backup.
const compact = (name: string) => name.normalize('NFKC').replace(/\s+/gu, '');
const recurringChildren = /^공공어린이재활운영단(?:\(2주에한번\))?$/u;
const childrenFolder = /^(?:(?:\d{2}|\d{4})년(?:도)?)?공공어린이재활운영단(?:\(2주에한번\))?$/u;
const seoulYear = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric' });

export function categoryDocumentsForYear<T extends { category?: string | null; created_at?: string | null }>(
  files: T[], name: string, registrationYear?: number,
) {
  return files.filter(file => {
    if (file.category !== name) return false;
    if (registrationYear === undefined) return true;
    const instant = Date.parse(file.created_at ?? '');
    return Number.isFinite(instant) && Number(seoulYear.format(instant)) === registrationYear;
  });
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

export function yearlyCleanupTargets(
  categories: YearlyCleanupCategory[], files: YearlyCleanupFile[], currentYear: number,
): YearlyDocumentCleanupTarget[] {
  const order = Object.keys(meetingLabels);
  return categories.flatMap<YearlyDocumentCleanupTarget>(category => {
    const kind = getMeetingKind(category.name);
    if (!kind) return [];
    const recurring = kind === 'children' && recurringChildren.test(compact(category.name));
    const nextCategoryName = recurring ? null : getNextCategoryName(category.name, currentYear);
    if (!recurring && !nextCategoryName) return [];
    const registrationYear = recurring ? currentYear : undefined;
    const selected = categoryDocumentsForYear(files, category.name, registrationYear);
    const excluded = recurring ? files.filter(file => file.category === category.name).length - selected.length : 0;
    return [{ category, kind, files: selected, excluded, nextCategoryName, registrationYear }];
  }).sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind)
    || left.category.name.localeCompare(right.category.name, 'ko-KR'));
}
