import type { AbsenceType, NewScheduleInput } from '@/app/components/schedule-form-modal';
import { inferScheduleTypeFromText } from '@/lib/schedule-classification';

const weekdayIndexes: Record<string, number> = {
  일: 0,
  월: 1,
  화: 2,
  수: 3,
  목: 4,
  금: 5,
  토: 6,
};

const parseDateKey = (dateKey: string) => {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day);
};

const formatDateKey = (date: Date) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const getKstToday = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date());
  const readPart = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(readPart('year'), readPart('month') - 1, readPart('day'));
};

const isValidDate = (year: number, month: number, day: number) => {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
};

const pad = (n: number) => String(n).padStart(2, '0');

function readClock(token: string, inherited?: string) {
  const compact = token.replace(/\s+/gu, '');
  const period = compact.match(/오전|오후/u)?.[0] ?? inherited;
  const digits = compact.replace(/오전|오후|분/gu, '');
  const parts = digits.split(/[시:]/u);
  const packed = parts.length === 1 && digits.length >= 3;
  let hour = Number(packed ? digits.slice(0, -2) : parts[0]);
  const minute = Number(packed ? digits.slice(-2) : parts[1] || 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || hour > 23 || period && (hour < 1 || hour > 12)) return null;
  if (period) hour = hour % 12 + (period === '오후' ? 12 : 0);
  return pad(hour) + ':' + pad(minute);
}

// Only consume an unambiguous prefix: a project number in the middle of a title stays intact.
const datePrefix = /^(?:(?:(\d{4})[./-])?(\d{1,2})[./-](\d{1,2})일?|(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일|오늘|내일|모레|(?:(?:이번|다음)\s*주\s*)?[일월화수목금토]요일)(?=$|\s|,)/u;
const timePrefix = /^((?:오전\s*|오후\s*)?(?:\d{1,2}:\d{1,2}|\d{1,2}\s*시(?:\s*\d{1,2}\s*분?)?|\d{3,4}))(?:\s*(?:~|–|-|부터)\s*((?:오전\s*|오후\s*)?(?:\d{1,2}:\d{1,2}|\d{1,2}\s*시(?:\s*\d{1,2}\s*분?)?|\d{3,4}))\s*(?:까지)?)?(?=$|\s|,)/u;

export function parseQuickSchedule(source: string, defaultDate: string, today = getKstToday()) {
  const original = source.trim();
  let text = original;
  let date = defaultDate;
  let start: string | null = null, end: string | null = null;
  const warnings: string[] = [];
  const d = text.match(datePrefix);
  if (d) {
    const token = d[0].replace(/\s/gu, '');
    if (d[2] || d[5]) {
      const year = Number(d[1] || d[4] || parseDateKey(defaultDate).getFullYear());
      const month = Number(d[2] || d[5]), day = Number(d[3] || d[6]);
      if (!isValidDate(year, month, day)) warnings.push('날짜를 확인해 주세요.');
      else date = formatDateKey(new Date(year, month - 1, day));
    } else if (token.endsWith('요일')) {
      const weekday = weekdayIndexes[token.at(-3)!];
      const delta = (weekday + 6) % 7 - (today.getDay() + 6) % 7;
      const offset = token.startsWith('다음주') ? delta + 7 : token.startsWith('이번주') ? delta : (delta + 7) % 7;
      date = formatDateKey(addDays(today, offset));
    } else date = formatDateKey(addDays(today, ['오늘', '내일', '모레'].indexOf(token)));
    text = text.slice(d[0].length).replace(/^[,\s]+/u, '');
  }
  const m = text.match(timePrefix);
  // Standalone four-digit years should not become times.
  const hasTime = Boolean(m && !(/^(?:19|20)\d\d$/u.test(m[1]) && !m[2] && !d));
  if (m && hasTime) {
    start = readClock(m[1]);
    if (m[2]) end = readClock(m[2], /^[0-9]{1,2}\s*시/u.test(m[2]) ? m[1].match(/오전|오후/u)?.[0] : undefined);
    if (!start || m[2] && !end) warnings.push('시간은 0~23시, 분은 0~59분으로 입력해 주세요.');
    else if (end && start >= end) warnings.push('종료 시간은 시작 시간보다 늦어야 합니다.');
    text = text.slice(m[0].length).replace(/^[,\s]+/u, '');
  }
  const rawBody = text;
  const kind = inferScheduleTypeFromText(text);
  const half = kind === 'leave' && text.match(/(오전|오후)\s*반차/u)?.[1];
  const part = half === '오전' ? 'am' : half === '오후' ? 'pm' : 'full';
  const absence: AbsenceType = /조퇴/u.test(text) ? 'early' : /외출/u.test(text) ? 'outing' : 'annual';
  text = text.replace(/^(?:회의|출장|내부\s*일정|휴가|연차|반차|조퇴|외출|일반|미분류)\s*[)）:：]\s*/u, '');
  if (kind === 'leave') text = text.replace(/^(?:(?:오전|오후)\s*)?(?:연차|휴가|반차|조퇴|외출)(?:\s+|\s*[)）:：]\s*|$)/u, '');
  else if (kind === 'internal') text = text.replace(/^내부\s*일정\s+/u, '');
  else if (kind === 'business_trip') text = text.replace(/^출장\s+/u, '');
  const schedule: NewScheduleInput = {
    title: text.trim() || rawBody, date, end_date: null, start_time: start, end_time: end,
    is_notice: false, is_urgent: false, is_completed: false, is_todo: false, schedule_type: kind, absence_type: absence,
  };
  return { original, schedule, warnings, hasDate: Boolean(d), hasTime, part, rawBody };
}
