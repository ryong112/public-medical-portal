/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the shared display classification with the built-in Node runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '..', 'lib', 'schedule-category.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const helpers = {};
vm.runInNewContext(compiled, { exports: helpers });
const { compareCalendarDaySchedules, getScheduleCategory } = helpers;

test('saved classification remains authoritative despite meeting, trip or leave words in the title', () => {
  assert.equal(getScheduleCategory({ title: '휴가 운영 협의회', schedule_type: 'internal' }), 'internal');
  assert.equal(getScheduleCategory({ title: '출장) 기관 간담회', schedule_type: 'meeting' }), 'meeting');
  assert.equal(getScheduleCategory({ title: '내부일정) 교육', schedule_type: 'business_trip' }), 'business_trip');
  assert.equal(getScheduleCategory({ title: '오후반차) 교육', schedule_type: 'meeting' }), 'meeting');
});

test('legacy category prefixes still display correctly, including full-width punctuation', () => {
  for (const [title, expected] of [['출장） 기관 방문', 'business_trip'], ['회의) 팀회의', 'meeting'], ['내부일정: 간담회', 'internal'], ['조퇴) 김팀원', 'leave'], ['휴가) 김팀원', 'leave'], ['오후반차-김팀원', 'leave'], ['오전 반차) 김팀원', 'leave']]) {
    assert.equal(getScheduleCategory({ title, schedule_type: 'unclassified' }), expected, title);
  }
});

test('range, urgent and notice metadata do not change a schedule category', () => {
  for (const schedule_type of ['internal', 'business_trip', 'meeting', 'leave']) {
    assert.equal(getScheduleCategory({ title: '테스트', schedule_type, end_date: '2026-11-13', is_urgent: true, is_notice: true }), schedule_type);
  }
});

test('unspecified titles use the neutral general category without reclassifying existing content', () => {
  for (const title of ['', '근무 검토', '휴가 계획 회의자료 검토', '기관 간담회']) assert.equal(getScheduleCategory({ title }), 'general', title);
});

test('calendar leaves all absence types below work while retaining existing time order within both groups', () => {
  const schedules = [
    { id: 1, title: '연차', schedule_type: 'leave', date: '2026-12-15', end_date: '2026-12-18', start_time: null },
    { id: 2, title: '외출', schedule_type: 'leave', absence_type: 'outing', start_time: '08:00' },
    { id: 3, title: '오후반차-김팀원', schedule_type: 'unclassified', start_time: '13:00' },
    { id: 4, title: '조퇴', schedule_type: 'leave', absence_type: 'early_pm', start_time: '16:00' },
    { id: 5, title: '교육', schedule_type: 'internal', end_time: '15:00' },
    { id: 6, title: '기관 방문', schedule_type: 'business_trip', start_time: '11:00' },
    { id: 7, title: '휴가 제도 협의', schedule_type: 'meeting', start_time: null },
  ];
  assert.deepEqual(schedules.sort(compareCalendarDaySchedules).map(({ id }) => id), [6, 5, 7, 2, 3, 4, 1]);
});
