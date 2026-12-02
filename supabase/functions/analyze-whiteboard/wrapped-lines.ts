export interface WrappedLineChoice {
  group_key: string;
  title: string;
  source_text: string;
  part: 'first' | 'second';
}

export interface WrappedPhotoLine {
  title: string;
  date: string | null;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  schedule_type: string;
  ink_color: string;
  person_labels: readonly string[];
  warnings: readonly string[];
  source_text: string;
  cell_line?: number;
  line_layout?: 'single' | 'wrapped' | 'uncertain';
  continues_previous?: boolean;
  requires_confirmation?: boolean;
}

type WithWrapChoice<T> = T & { wrap_choice?: WrappedLineChoice };
type Side = 'first' | 'second';
type Candidate = { wholeSide: Side; whole: number; upper: number; lower: number };

const normalizeVisual = (value: string) => value.normalize('NFKC')
  .replace(/[‐‑‒–—−]/gu, '-').replace(/\s+/gu, '').toLocaleLowerCase('ko-KR');
const visualLines = (value: string) => value.split(/\r\n?|\n/u).map((line) => line.trim()).filter(Boolean);
const dateKey = (value: string | null) => value && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : null;
const otherSide = (side: Side): Side => side === 'first' ? 'second' : 'first';

// A parser sometimes prefixes the calendar day on every transcription.
// Remove only the known cell's literal date; do not strip arbitrary numbers,
// bullets, or times from the visual evidence.
function withoutCellHeader(value: string, date: string | null) {
  const source = value.trim();
  const cell = dateKey(date);
  if (!cell) return source;
  const [year, month, day] = cell.split('-').map(Number);
  const full = /^(?:(?:([0-9０-９]{4})[-/.])?([0-9０-９]{1,2})(?:월\s*|[-/.])([0-9０-９]{1,2})(?:일)?|([0-9０-９]{1,2})일?)\s+/u.exec(source);
  const decimal = (part: string) => Number(part.normalize('NFKC'));
  if (full && (!full[1] || decimal(full[1]) === year) && (!full[2] || decimal(full[2]) === month)
    && decimal(full[3] || full[4]) === day) return source.slice(full[0].length).trim();
  return source;
}

const sourceOf = (row: WrappedPhotoLine) => visualLines(row.source_text)
  .map((line) => normalizeVisual(withoutCellHeader(line, row.date))).join('');
const keyFor = (date: string, text: string) => JSON.stringify([date, text]);
const distinct = (values: Array<string | null | undefined>) => new Set(values.filter(Boolean)).size > 1;
const peopleKey = (row: WrappedPhotoLine) => [...new Set(row.person_labels.map(normalizeVisual).filter(Boolean))].sort().join(',');
const inkKey = (row: WrappedPhotoLine) => ['unknown', 'teal', ''].includes(row.ink_color) ? null
  : row.ink_color === 'cyan' ? 'blue' : row.ink_color;
const scheduleType = (row: WrappedPhotoLine) => row.schedule_type === 'unclassified' ? null : row.schedule_type;

function contradictsPositions(upper: WrappedPhotoLine, lower: WrappedPhotoLine, whole?: WrappedPhotoLine) {
  const top = upper.cell_line;
  const bottom = lower.cell_line;
  const first = whole?.cell_line;
  return (top !== undefined && bottom !== undefined && bottom !== top + 1)
    || (first !== undefined && top !== undefined && first !== top)
    || (first !== undefined && bottom !== undefined && bottom !== first + 1);
}

function mergedTitle(whole: WrappedPhotoLine, upper: WrappedPhotoLine, lower: WrappedPhotoLine) {
  const fragments = [upper, lower].map((row) => row.title.trim()).filter(Boolean);
  const comparable = (title: string) => normalizeVisual(title).replace(/-/gu, '');
  // A complete source transcription does not guarantee the cleaned title retained
  // the lower line. Use both cleaned fragments when the composite dropped text,
  // keeping the composite if each fragment occurs in order (it may add details).
  const consolidated = comparable(whole.title);
  let cursor = 0;
  for (const fragment of fragments.map(comparable).filter(Boolean)) {
    const at = consolidated.indexOf(fragment, cursor);
    if (at < 0) return fragments.join(' ');
    cursor = at + fragment.length;
  }
  return whole.title;
}

const hasIndependentStart = (row: WrappedPhotoLine) => {
  const text = withoutCellHeader(row.source_text, row.date);
  return Boolean(row.start_time || row.end_time || (row.end_date && row.end_date !== row.date))
    || /^[①-⑳㉑-㉟❶-❿]/u.test(text)
    || /^(?:[-*★☆•▪●◦○□■▶▷+–—]|(?:\d{1,2}|[가-하])[.)]\s|(?:오[전후]\s*)?\d{1,2}\s*(?::\d{2}|시(?:\s*\d{1,2}\s*분)?)|\d{1,2}(?:월\s*\d{1,2}일?|일)\s+)/u.test(text.normalize('NFKC'));
};

const isExplicitLeave = (row: WrappedPhotoLine) => row.schedule_type === 'leave'
  || visualLines(row.source_text).some((line) => /^(?:오[전후]\s*반차|휴가|연차|반차|조퇴|외출|휴|연)(?=$|[\s:：\-‐‑‒–—−])/u
    .test(withoutCellHeader(line, row.date).replace(/^[*★☆•\s]+/gu, '')));

function blocksJoining(whole: WrappedPhotoLine, upper: WrappedPhotoLine, lower: WrappedPhotoLine) {
  const rows = [whole, upper, lower];
  return hasIndependentStart(lower) || rows.some(isExplicitLeave)
    || contradictsPositions(upper, lower, whole)
    || distinct(rows.map(peopleKey)) || distinct(rows.map(inkKey)) || distinct(rows.map(scheduleType))
    || distinct(rows.map((row) => row.start_time)) || distinct(rows.map((row) => row.end_time))
    || distinct(rows.map((row) => row.end_date));
}

function provesWrap(whole: WrappedPhotoLine, upper: WrappedPhotoLine, lower: WrappedPhotoLine) {
  const lines = visualLines(whole.source_text);
  return whole.line_layout === 'wrapped' && lines.length === 2
    && normalizeVisual(withoutCellHeader(lines[0], whole.date)) === sourceOf(upper)
    && normalizeVisual(withoutCellHeader(lines[1], whole.date)) === sourceOf(lower)
    && ![whole, upper, lower].some((row) => row.requires_confirmation);
}

function addChoice<T extends WrappedPhotoLine>(row: T, whole: WrappedPhotoLine, groupKey: string, part: 'first' | 'second'): WithWrapChoice<T> {
  return {
    ...row,
    requires_confirmation: true,
    warnings: [...new Set([...row.warnings, '두 줄이 한 일정인지 사진에서 확인해 주세요.'])],
    wrap_choice: { group_key: groupKey, title: whole.title, source_text: whole.source_text, part },
  };
}

/**
 * Reconcile one composite versus two adjacent raw lines in either pass.
 * Every consumed row has exactly one candidate across both directions.
 */
export function reconcileWrappedPhotoLines<T extends WrappedPhotoLine>(
  first: readonly T[], second: readonly T[],
  matchedFirst: ReadonlySet<number> = new Set(), matchedSecond: ReadonlySet<number> = new Set(),
) {
  const rowsBySide = { first, second };
  const matchedBySide = { first: matchedFirst, second: matchedSecond };
  const candidates: Candidate[] = [];
  for (const wholeSide of ['first', 'second'] as const) {
    const partsSide = otherSide(wholeSide);
    const parts = rowsBySide[partsSide];
    const partsMatched = matchedBySide[partsSide];
    const consecutive = new Map<string, number[]>();
    for (let upper = 0; upper + 1 < parts.length; upper++) {
      const lower = upper + 1;
      const a = parts[upper];
      const b = parts[lower];
      const date = dateKey(a.date);
      if (!date || date !== b.date || partsMatched.has(upper) || partsMatched.has(lower)
        || visualLines(a.source_text).length !== 1 || visualLines(b.source_text).length !== 1) continue;
      const upperKey = sourceOf(a);
      const lowerKey = sourceOf(b);
      if (!upperKey || !lowerKey) continue;
      const key = keyFor(date, upperKey + lowerKey);
      const starts = consecutive.get(key);
      if (starts) starts.push(upper);
      else consecutive.set(key, [upper]);
    }
    for (const [whole, item] of rowsBySide[wholeSide].entries()) {
      const date = dateKey(item.date);
      if (!date || matchedBySide[wholeSide].has(whole)) continue;
      for (const upper of consecutive.get(keyFor(date, sourceOf(item))) ?? []) {
        candidates.push({ wholeSide, whole, upper, lower: upper + 1 });
      }
    }
  }

  const references = (candidate: Candidate) => [
    `${candidate.wholeSide}:${candidate.whole}`,
    `${otherSide(candidate.wholeSide)}:${candidate.upper}`,
    `${otherSide(candidate.wholeSide)}:${candidate.lower}`,
  ];
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    for (const ref of references(candidate)) counts.set(ref, (counts.get(ref) ?? 0) + 1);
  }

  const consumedFirst = new Set<number>();
  const consumedSecond = new Set<number>();
  const consumed = { first: consumedFirst, second: consumedSecond };
  const collapsed = { first: 0, second: 0 };
  const rows: Array<WithWrapChoice<T>> = [];
  for (const candidate of candidates) {
    if (references(candidate).some((ref) => counts.get(ref) !== 1)) continue;
    const { wholeSide, whole: wholeIndex, upper: upperIndex, lower: lowerIndex } = candidate;
    const partsSide = otherSide(wholeSide);
    const whole = rowsBySide[wholeSide][wholeIndex];
    const upper = rowsBySide[partsSide][upperIndex];
    const lower = rowsBySide[partsSide][lowerIndex];
    const title = mergedTitle(whole, upper, lower);
    consumed[wholeSide].add(wholeIndex);
    consumed[partsSide].add(upperIndex);
    consumed[partsSide].add(lowerIndex);
    if (blocksJoining(whole, upper, lower)) {
      // A duplicated composite cannot turn two independently marked events into three.
      rows.push(upper, lower);
    } else if (provesWrap(whole, upper, lower)) {
      rows.push({
        ...whole,
        title,
        start_time: whole.start_time ?? upper.start_time ?? null,
        end_time: whole.end_time ?? upper.end_time ?? null,
        end_date: whole.end_date ?? upper.end_date ?? null,
        person_labels: whole.person_labels.length ? whole.person_labels : upper.person_labels.length ? upper.person_labels : lower.person_labels,
        warnings: [...new Set([...whole.warnings, ...upper.warnings, ...lower.warnings])],
      });
      collapsed[partsSide]++;
    } else {
      const groupKey = JSON.stringify([whole.date, wholeSide, wholeIndex, upperIndex, lowerIndex]);
      const choice = { ...whole, title };
      rows.push(addChoice(upper, choice, groupKey, 'first'), addChoice(lower, choice, groupKey, 'second'));
    }
  }
  return {
    consumedFirst, consumedSecond, rows,
    collapsedFirst: collapsed.first, collapsedSecond: collapsed.second, autoMergedCount: collapsed.first + collapsed.second,
  };
}

/** Both passes kept two lines: only an explicit visual-continuation observation can suggest a manual join. */
export function suggestMatchedWrappedPhotoLines(
  first: readonly WrappedPhotoLine[], second: readonly WrappedPhotoLine[], pairs: ReadonlyMap<number, number>,
) {
  const candidates: Array<{ upper: number; lower: number; whole: WrappedPhotoLine }> = [];
  const counts = new Map<number, number>();
  for (let upper = 0; upper + 1 < first.length; upper++) {
    const lower = upper + 1;
    const upperMatch = pairs.get(upper);
    const lowerMatch = pairs.get(lower);
    if (upperMatch === undefined || lowerMatch !== upperMatch + 1) continue;
    const a = first[upper];
    const b = first[lower];
    const c = second[upperMatch];
    const d = second[lowerMatch];
    if (!c || !d || !dateKey(a.date) || a.date !== b.date || a.date !== c.date || a.date !== d.date
      || (!b.continues_previous && !d.continues_previous)) continue;
    const rows = [a, b, c, d];
    if (rows.some((row) => visualLines(row.source_text).length !== 1 || !sourceOf(row) || row.requires_confirmation)
      || sourceOf(a) !== sourceOf(c) || sourceOf(b) !== sourceOf(d)) continue;
    const sourceText = `${a.source_text.trim()}\n${b.source_text.trim()}`;
    const title = [a, b].map((row) => row.title.trim()).filter(Boolean).join(' ');
    if (!title) continue;
    const whole = { ...a, title, source_text: sourceText };
    if (blocksJoining(whole, a, b) || blocksJoining(whole, c, d)
      || distinct([b.cell_line, d.cell_line].map((line) => line?.toString()))) continue;
    candidates.push({ upper, lower, whole });
    counts.set(upper, (counts.get(upper) ?? 0) + 1);
    counts.set(lower, (counts.get(lower) ?? 0) + 1);
  }
  const choices = new Map<number, WrappedLineChoice>();
  for (const { upper, lower, whole } of candidates) {
    if (counts.get(upper) !== 1 || counts.get(lower) !== 1) continue;
    const common = { group_key: JSON.stringify([whole.date, 'same-split', upper, lower]), title: whole.title, source_text: whole.source_text };
    choices.set(upper, { ...common, part: 'first' });
    choices.set(lower, { ...common, part: 'second' });
  }
  return choices;
}
