import { getScheduleEndDate, parseLocalDateKey, shiftDateKey, type DashboardSchedule } from './dashboard-schedules';
import { normalizeScheduleTitle } from './schedule-workflow';

type MeetingSchedule = Pick<DashboardSchedule, 'title' | 'date' | 'end_date'>;
export type FolderMeeting = { date: string; inferred: boolean };

// Keep the match specific. A bare '회의', minutes or a submission deadline
// must not become the countdown for several unrelated meeting folders.
const meetingTitle = /^(?:\d{2,4}년(?:도)?)?(?:\d{1,2}월)?(?:제?\d+(?:차|회))?(?:공공의료지원과)?(?:정기|임시)?(팀회의|정책결정회의|월례회의|확대간부(?:회의)?|공공어린이재활운영단)(?:개최|진행|참석|예정|정기회의|회의)?$/u;

export function createFolderMeetingLookup(schedules: MeetingSchedule[], today: string) {
  const meetings = new Map<string, string[]>();
  const mondays: string[] = [];
  for (const schedule of schedules) {
    if (getScheduleEndDate(schedule) < today || !schedule.title) continue;
    const raw = schedule.title.normalize('NFKC');
    if (/취소|제출|회의록/u.test(raw)) continue;
    const title = normalizeScheduleTitle(raw.replace(/\s*\([^()]*\)\s*$/u, ''));
    const matched = title.match(meetingTitle)?.[1];
    if (!matched) continue;
    const topic = matched === '확대간부' ? '확대간부회의' : matched;
    const start = parseLocalDateKey(schedule.date);
    if (!start || (schedule.end_date && !parseLocalDateKey(schedule.end_date))) continue;
    const dates = meetings.get(topic) ?? [];
    dates.push(schedule.date);
    meetings.set(topic, dates);
    if (topic === '정책결정회의') {
      const monday = shiftDateKey(schedule.date, -((start.getDay() + 6) % 7));
      if (monday >= today) mondays.push(monday);
    }
  }
  for (const dates of meetings.values()) dates.sort();
  mondays.sort();

  return (name: string): FolderMeeting | null => {
    const folder = name.normalize('NFKC').replace(/\s+/gu, '').replace(/\([^()]*\)$/u, '');
    const [, year, topic] = folder.match(/^(?:(\d{2}|\d{4})년(?:도)?)?(.+)$/u) ?? [];
    if (!topic) return null;
    const inYear = (date: string) => !year || date.slice(0, 4).endsWith(year);
    const date = meetings.get(topic)?.find(inYear);
    if (date) return { date, inferred: false };
    // Without a registered team meeting, the policy meeting week's Monday is only an estimate.
    const monday = topic === '팀회의' && mondays.find(inYear);
    return monday ? { date: monday, inferred: true } : null;
  };
}
