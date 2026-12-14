/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TypeScript helper tests. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const source = readFileSync(path.join(__dirname, '..', 'lib/leave-schedule-title.ts'), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', output)(require, loaded, loaded.exports);
const { getLeaveScheduleTitle, formatCalendarLeaveTitle } = loaded.exports;
const members = [{ id: 'a', display_name: '김민수' }, { id: 'b', display_name: '이지영' }, { id: 'c', display_name: '김민수' }];
const base = { scheduleType: 'leave', absenceType: 'annual', manualTitle: '', ownerMemberId: null, ownerName: '', attendeeMemberIds: [], members, autoEnabled: true };

test('calendar leaves show a single consistent caption for names and existing titled events', () => {
  for (const title of ['이서현', '휴가) 이서현', '연차 · 이서현', '휴가) 연차 · 이서현']) {
    assert.equal(formatCalendarLeaveTitle(title, '연차'), '연차 · 이서현');
  }
  assert.equal(formatCalendarLeaveTitle('휴가) 오전반차) 김민수', '오전반차'), '오전반차 · 김민수');
  assert.equal(formatCalendarLeaveTitle('조퇴) 이지영', '오후 조퇴'), '오후 조퇴 · 이지영');
  assert.equal(formatCalendarLeaveTitle('외출 대상 명단', '외출'), '외출 · 외출 대상 명단');
});

test('owner names take precedence over selected attendees and save without a prefix', () => {
  assert.deepEqual(getLeaveScheduleTitle({ ...base, ownerMemberId: 'a', attendeeMemberIds: ['b'] }), { title: '김민수', displayTitle: '휴가) 김민수', automatic: true });
});

test('selected attendees keep selection order and deduplicate display names', () => {
  assert.deepEqual(getLeaveScheduleTitle({ ...base, attendeeMemberIds: ['b', 'a', 'unknown', 'c', 'b'] }), { title: '이지영, 김민수', displayTitle: '휴가) 이지영, 김민수', automatic: true });
});

test('absence subtypes only affect the live prefix, never the stored title', () => {
  for (const [absenceType, prefix] of [['early', '조퇴'], ['early_am', '조퇴'], ['early_pm', '조퇴'], ['outing', '외출'], ['annual', '휴가']]) {
    const result = getLeaveScheduleTitle({ ...base, absenceType, attendeeMemberIds: ['a'] });
    assert.equal(result.title, '김민수');
    assert.equal(result.displayTitle, `${prefix}) 김민수`);
  }
});

test('work schedule titles are never generated or changed by selected people', () => {
  for (const scheduleType of ['meeting', 'business_trip', 'internal', 'unclassified']) {
    assert.deepEqual(getLeaveScheduleTitle({ ...base, scheduleType, manualTitle: '  업무 협의회  ', attendeeMemberIds: ['a'] }), { title: '업무 협의회', displayTitle: '  업무 협의회  ', automatic: false });
  }
});

test('untouched existing custom leave titles are preserved when auto is disabled', () => {
  assert.deepEqual(getLeaveScheduleTitle({ ...base, autoEnabled: false, ownerMemberId: 'a', manualTitle: '병가 진료 일정' }), { title: '병가 진료 일정', displayTitle: '병가 진료 일정', automatic: false });
});

test('stored owner names only serve their explicit selected owner ID', () => {
  assert.equal(getLeaveScheduleTitle({ ...base, ownerMemberId: 'inactive', ownerName: '기존 담당자', attendeeMemberIds: ['b'] }).title, '기존 담당자');
  assert.equal(getLeaveScheduleTitle({ ...base, ownerName: '직접 입력 담당자', attendeeMemberIds: ['b'] }).title, '이지영');
  assert.equal(getLeaveScheduleTitle({ ...base, ownerMemberId: 'inactive', attendeeMemberIds: ['b'], manualTitle: '보존된 제목' }).title, '보존된 제목');
});

test('removing people or switching away restores the same unmodified manual title', () => {
  const manualTitle = '내가 작성한 제목';
  assert.equal(getLeaveScheduleTitle({ ...base, manualTitle, attendeeMemberIds: ['a'] }).title, '김민수');
  assert.equal(getLeaveScheduleTitle({ ...base, manualTitle }).title, manualTitle);
  assert.equal(getLeaveScheduleTitle({ ...base, manualTitle, attendeeMemberIds: ['a'], scheduleType: 'internal' }).title, manualTitle);
  assert.equal(getLeaveScheduleTitle(base).title, '');
});
