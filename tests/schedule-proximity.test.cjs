/* eslint-disable @typescript-eslint/no-require-imports -- Execute pure TypeScript helpers with the built-in Node runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const modules = new Map();
function load(relative) {
  if (modules.has(relative)) return modules.get(relative);
  const code = ts.transpileModule(readFileSync(path.join(__dirname, '..', relative), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const current = { exports: {} };
  vm.runInNewContext(code, { exports: current.exports, module: current, require: name => name.startsWith('.') ? load(`${path.join(path.dirname(relative), name)}.ts`) : require(name) });
  modules.set(relative, current.exports); return current.exports;
}
const { getDayDistance, getDayProximityLabel, getScheduleProximityLabel } = load('lib/schedule-proximity.ts');

test('weekly labels read today, tomorrow and a precise countdown', () => {
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => getDayProximityLabel(`2026-11-${12 + i}`, '2026-11-12')), ['오늘', '내일', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6']);
  assert.equal(getDayProximityLabel('2026-11-11', '2026-11-12'), '지난 일정');
});
test('month, year, leap and daylight-saving boundaries retain calendar-day distance', () => {
  for (const [start, end, days] of [['2026-12-31', '2027-01-02', 2], ['2028-02-28', '2028-03-01', 2], ['2026-03-07', '2026-03-09', 2], ['2026-10-31', '2026-11-02', 2]]) {
    assert.equal(getDayDistance(end, start), days);
    assert.equal(getDayProximityLabel(end, start), `D-${days}`);
  }
});
test('an ongoing range is today, while a future range counts down to its start', () => {
  assert.equal(getScheduleProximityLabel({ date: '2026-11-10', end_date: '2026-11-13' }, '2026-11-12'), '오늘');
  assert.equal(getScheduleProximityLabel({ date: '2026-11-14', end_date: '2026-11-16' }, '2026-11-12'), 'D-2');
  assert.equal(getScheduleProximityLabel({ date: '2026-11-10', end_date: '2026-11-11' }, '2026-11-12'), '지난 일정');
});
test('invalid dates do not silently roll over or produce NaN labels', () => {
  assert.equal(getDayDistance('2026-02-30', '2026-11-12'), null);
  assert.equal(getDayProximityLabel('bad-date', '2026-11-12'), '날짜 미정');
  assert.equal(getScheduleProximityLabel({ date: '2026-11-13' }, ''), '날짜 미정');
});

const { createFolderMeetingLookup } = load('lib/folder-meetings.ts');
const meeting = (title, date, end_date = null) => ({ title, date, end_date });

test('folder countdown handles schedule prefixes, spacing, year and the nearest meeting in each year', () => {
  const find = createFolderMeetingLookup([
    meeting('팀회의', '2026-12-28'), meeting('회의) 팀 회의 (본관)', '2026-12-21'),
    meeting('제1차 팀회의', '2027-01-04'), meeting('12월 확대간부회의', '2026-12-31'),
    meeting('회의）정책 결정 회의', '2026-12-23'), meeting('팀회의', '2026-12-12'),
    meeting('2026년 12월 월례회의', '2026-12-22'),
  ], '2026-12-14');
  assert.equal(find('26년 팀회의').date, '2026-12-21');
  assert.equal(find('2027년도 팀 회의').date, '2027-01-04');
  assert.equal(find('28년 팀회의'), null);
  assert.equal(find('팀회의록'), null);
  assert.equal(find('26년 정책결정회의').date, '2026-12-23');
  assert.equal(find('확대간부회의').date, '2026-12-31');
  assert.equal(find('월례회의').date, '2026-12-22');
  assert.equal(find('26년 팀회의').inferred, false);
});

test('the executive meeting folder recognises 확대간부 across categories without reviving past dates', () => {
  const folder = '26년 확대간부회의';
  const past = meeting('확대간부', '2026-11-26');
  for (const title of ['확대간부', '내부일정) 확대 간부', '회의) 확대간부', '12월 확대간부 (본관)', '제3차 확대간부회의']) {
    const find = createFolderMeetingLookup([
      past, { ...meeting(title, '2026-12-31'), schedule_type: 'internal' },
      meeting('확대간부회의', '2027-01-28'),
    ], '2026-12-14');
    assert.equal(find(folder)?.date, '2026-12-31', title);
    assert.equal(find(folder).inferred, false);
    assert.equal(getDayDistance(find(folder).date, '2026-12-14'), 17);
    assert.equal(find('27년 확대간부회의').date, '2027-01-28');
  }
  const find = createFolderMeetingLookup([
    past, ...['간부', '확대간부 자료 제출', '확대간부(취소)', '확대간부회의록', '확대간부 교육'].map(title => meeting(title, '2026-12-15')),
  ], '2026-12-14');
  assert.equal(find(folder), null);
});

test('generic titles, minutes, other teams, deadlines and invalid dates never create meeting reminders', () => {
  const find = createFolderMeetingLookup([
    ...['회의', '팀회의록 작성', '타팀회의', '팀회의 자료 제출', '팀회의(자료 제출)', '정책결정회의(취소)', '월례회의록'].map(title => meeting(title, '2026-12-15')),
    meeting('팀회의', '2026-12-32'), meeting('확대간부회의', '2026-12-01', '2026-12-13'),
  ], '2026-12-14');
  for (const name of ['팀회의', '정책결정회의', '확대간부회의', '월례회의', '공유자료']) assert.equal(find(name), null);
});

test('a current meeting takes precedence and a fallback Monday is marked as estimated only while upcoming', () => {
  const schedules = [meeting('정책결정회의', '2027-01-01'), meeting('팀회의', '2027-01-11')];
  const find = createFolderMeetingLookup(schedules, '2026-12-14');
  assert.equal(find('26년 팀회의').date, '2026-12-28');
  assert.ok(find('26년 팀회의').inferred);
  assert.equal(find('27년 팀회의').date, '2027-01-11');
  assert.equal(createFolderMeetingLookup(schedules, '2026-12-29')('26년 팀회의'), null);
  const current = createFolderMeetingLookup([...schedules, meeting('팀회의', '2026-12-13', '2026-12-15')], '2026-12-14');
  assert.equal(current('팀회의').date, '2026-12-13');
  assert.equal(current('팀회의').inferred, false);
});
