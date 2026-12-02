/* eslint-disable @typescript-eslint/no-require-imports -- Execute a pure TypeScript helper with Node's built-in test runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const moduleExports = { exports: {} };
const code = ts.transpileModule(readFileSync(path.join(__dirname, '../lib/schedule-leave-batch.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInNewContext(code, { module: moduleExports, exports: moduleExports.exports });
const { MAX_LEAVE_BATCH_ENTRIES, getLeaveBatchEntryError } = moduleExports.exports;
const entry = (overrides = {}) => ({ title: '가람 휴가', date: '2026-12-04', schedule_type: 'leave', absence_type: 'annual', ...overrides });
const valid = (overrides) => assert.equal(getLeaveBatchEntryError(entry(overrides)), null, JSON.stringify(overrides));
const invalid = (overrides, pattern) => assert.match(getLeaveBatchEntryError(entry(overrides)), pattern, JSON.stringify(overrides));

test('leave batch has a fixed twenty-entry limit and recognizes only leave absence types', () => {
  assert.equal(MAX_LEAVE_BATCH_ENTRIES, 20);
  for (const absence_type of ['annual', 'early', 'outing']) valid({ absence_type });
  for (const schedule_type of ['meeting', 'business_trip', 'internal', 'unclassified', '', undefined]) invalid({ schedule_type }, /휴가·조퇴·외출/);
  for (const absence_type of ['early_am', 'early_pm', 'sick', '', undefined]) invalid({ absence_type }, /휴가 구분/);
});

test('a nonempty trimmed title up to five hundred characters is required', () => {
  valid({ title: '가'.repeat(500) });
  valid({ title: '  가람 휴가  ' });
  invalid({ title: '가'.repeat(501) }, /500자/);
  for (const title of ['', ' \n\t ', null, undefined, 12]) invalid({ title }, /제목/);
});

test('only real fixed-width ISO dates pass, including leap day rules', () => {
  for (const date of ['2026-12-04', '2028-02-29', '2000-02-29', '0001-01-01', '9999-12-31']) valid({ date });
  for (const date of ['0000-01-01', '2026-02-29', '1900-02-29', '2026-04-31', '2026-13-01', '2026-00-04', '2026-12-00', '2026-12-32', '2026-1-04', '2026-12-4', '2026/12/04', '2026-12-04T00:00:00Z', ' 2026-12-04', '', null]) invalid({ date }, /날짜/);
});

test('range mode requires a valid strictly later end; single mode cannot conceal a different date', () => {
  valid({ dateMode: 'range', end_date: '2026-12-05' });
  valid({ end_date: '2026-12-05' });
  valid({ dateMode: 'single', end_date: '2026-12-04' });
  valid({ end_date: null });
  valid({ end_date: '' });
  invalid({ dateMode: 'range', end_date: '' }, /종료 날짜/);
  invalid({ dateMode: 'range', end_date: null }, /종료 날짜/);
  invalid({ dateMode: 'range', end_date: '2026-12-04' }, /종료일/);
  invalid({ dateMode: 'range', end_date: '2026-12-03' }, /종료일/);
  invalid({ end_date: '2026-12-03' }, /종료일/);
  invalid({ dateMode: 'single', end_date: '2026-12-05' }, /하루 일정/);
  invalid({ dateMode: 'range', end_date: '2026-02-30' }, /종료 날짜/);
  invalid({ dateMode: 'unknown' }, /날짜 형식/);
});

test('batch entries cannot expand into any recurring schedule', () => {
  valid({ recurrenceMode: 'none' });
  for (const recurrenceMode of ['weekly', 'biweekly', 'monthly', 'daily', '', null]) invalid({ recurrenceMode }, /반복 일정/);
  invalid({ dateMode: 'range', end_date: '2026-12-05', recurrenceMode: 'weekly' }, /반복 일정/);
});

test('empty, one-sided and two-sided times are inferred without mutating the payload', () => {
  valid({ start_time: '', end_time: null });
  valid({ start_time: '09:00' });
  valid({ end_time: '17:00' });
  valid({ start_time: '09:00', end_time: '17:00' });
  valid({ timeMode: 'none', start_time: null, end_time: null });
  valid({ timeMode: 'start', start_time: '00:00', end_time: '' });
  valid({ timeMode: 'end', start_time: '', end_time: '23:59' });
  valid({ timeMode: 'both', start_time: '09:00:00', end_time: '09:00:01' });
});

test('explicit time modes reject missing required or hidden contradictory times', () => {
  invalid({ timeMode: 'both', start_time: '', end_time: '10:00' }, /모두 입력/);
  invalid({ timeMode: 'both', start_time: '09:00', end_time: null }, /모두 입력/);
  invalid({ timeMode: 'start', start_time: '' }, /시작 시간/);
  invalid({ timeMode: 'start', start_time: '09:00', end_time: '10:00' }, /종료 시간/);
  invalid({ timeMode: 'end', end_time: '' }, /종료 시간/);
  invalid({ timeMode: 'end', start_time: '09:00', end_time: '10:00' }, /시작 시간/);
  invalid({ timeMode: 'none', start_time: '09:00' }, /시간 미정/);
  invalid({ timeMode: 'none', end_time: '10:00' }, /시간 미정/);
  invalid({ timeMode: 'unknown' }, /시간 형식/);
});

test('strict time syntax rejects overflow, unpadded, fractional, and non-time values', () => {
  for (const time of ['24:00', '12:60', '9:00', '09:0', '09:00:60', '09:00:00.123', '09:00Z', ' 09:00', '오전 9:00', ' ', 900]) invalid({ start_time: time }, /시간/);
  valid({ start_time: '23:59:59' });
});

test('same-day times require a strictly later end with normalized second precision', () => {
  valid({ start_time: '09:00', end_time: '09:00:01' });
  valid({ start_time: '09:00:59', end_time: '09:01' });
  invalid({ start_time: '09:00', end_time: '09:00' }, /종료 시간/);
  invalid({ start_time: '09:00:00', end_time: '09:00' }, /종료 시간/);
  invalid({ start_time: '09:00:30', end_time: '09:00' }, /종료 시간/);
  invalid({ start_time: '22:00', end_time: '08:00' }, /종료 시간/);
  valid({ dateMode: 'range', end_date: '2026-12-05', start_time: '22:00', end_time: '08:00' });
  valid({ end_date: '2026-12-05', start_time: '22:00:59', end_time: '08:00:00' });
});

test('validation is pure for successful and failed frozen entries', () => {
  for (const payload of [entry({ title: '  가람 휴가  ', start_time: '09:00:00' }), entry({ date: '2026-02-30' })]) {
    const before = JSON.stringify(payload);
    Object.freeze(payload);
    getLeaveBatchEntryError(payload);
    assert.equal(JSON.stringify(payload), before);
  }
});
