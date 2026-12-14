/* eslint-disable @typescript-eslint/no-require-imports -- Node's CommonJS test runner loads the TypeScript helper without adding a test dependency. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const modules = new Map();
function load(filename) {
  if (modules.has(filename)) return modules.get(filename);
  const exports = {};
  modules.set(filename, exports);
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(compiled, { exports, Date, Set, JSON, require: (specifier) => load(path.resolve(path.dirname(filename), `${specifier}.ts`)) });
  return exports;
}
const helpers = load(path.join(__dirname, '..', 'lib', 'whiteboard-import.ts'));
const { checkWhiteboardLeavePeriod, compareWhiteboardSchedule, getPhotoExistingSchedules, getWhiteboardImportError, isWhiteboardDate, isWhiteboardTime } = helpers;
test('highlights the second conflicting edit before one update can overwrite the other', () => {
  const first = schedule({ updateId: 14 });
  const second = schedule({ updateId: 14, start_time: '09:00', end_time: '11:00' });
  const issue = helpers.getWhiteboardImportIssue([first, second]);
  assert.equal(issue.index, 1);
  assert.match(issue.message, /같은 기존 일정/u);
  assert.equal(helpers.getWhiteboardImportIssue([first, { ...second, updateId: 15 }]), null);
});
const schedule = (overrides = {}) => ({
  title: '정책결정회의', date: '2026-11-04', end_date: null,
  start_time: '10:00', end_time: '11:00', schedule_type: 'meeting',
  absence_type: 'annual', is_urgent: false, ...overrides,
});

test('photo comparison includes exact dates only, leaving unrelated future months and recurrences alone', () => {
  const existing = [schedule({ id: 1 }), schedule({ id: 2, date: '2026-12-04' }), schedule({ id: 3, date: '2026-11-11' })];
  assert.deepEqual(getPhotoExistingSchedules(existing, ['2026-11-04']).map((item) => item.id), [1]);
  assert.equal(compareWhiteboardSchedule(schedule({ date: '2026-11-05' }), existing).matched, null);
});

test('manual entries use the same duplicate protection as photo entries', () => {
  const draft = schedule({ is_manual: true, title: '회의） 정책결정회의' });
  assert.equal(compareWhiteboardSchedule(draft, [schedule({ id: 1 })]).status, 'duplicate');
});

test('database second precision does not create a false change', () => {
  assert.equal(compareWhiteboardSchedule(schedule(), [schedule({ id: 1, start_time: '10:00:00', end_time: '11:00:00' })]).status, 'duplicate');
});

test('an OCR draft does not propose removing urgency unless the reviewer chooses it', () => {
  const existing = schedule({ id: 1, is_urgent: true });
  assert.equal(compareWhiteboardSchedule(schedule({ is_urgent: undefined }), [existing]).status, 'duplicate');
  assert.deepEqual(Array.from(compareWhiteboardSchedule(schedule({ is_urgent: undefined, start_time: '09:00' }), [existing]).changedFields), ['시작 시간']);
  assert.deepEqual(Array.from(compareWhiteboardSchedule(schedule({ is_urgent: false }), [existing]).changedFields), ['긴급 표시']);
});

test('missing photo end date does not shorten a known multi-day event', () => {
  const existing = schedule({ id: 1, end_date: '2026-11-06' });
  const result = compareWhiteboardSchedule(schedule({ start_time: '09:00' }), [existing]);
  assert.equal(result.status, 'changed');
  assert.equal(result.matched.end_date, '2026-11-06');
  assert.deepEqual(Array.from(result.changedFields), ['시작 시간']);
  assert.equal(compareWhiteboardSchedule(schedule(), [existing]).status, 'duplicate');
});

test('an explicit photo end date is compared', () => {
  const result = compareWhiteboardSchedule(schedule({ end_date: '2026-11-07' }), [schedule({ id: 1, end_date: '2026-11-06' })]);
  assert.equal(result.status, 'changed');
  assert.deepEqual(Array.from(result.changedFields), ['종료 날짜']);
});

test('ambiguous same-title events are not silently overwritten', () => {
  const result = compareWhiteboardSchedule(schedule({ start_time: '12:00' }), [schedule({ id: 1 }), schedule({ id: 2, start_time: '13:00' })]);
  assert.equal(result.status, 'new');
  assert.equal(result.matched, null);
});

test('strict calendar validation rejects rollover dates and accepts leap day', () => {
  for (const value of ['', '2026-02-29', '2026-11-31', '2026-13-01', '0000-01-01', '2026-1-04']) assert.equal(isWhiteboardDate(value), false, value);
  assert.equal(isWhiteboardDate('2028-02-29'), true);
});

test('time validation accepts missing and valid times but rejects malformed hours/minutes', () => {
  for (const value of ['', '00:00', '23:59']) assert.equal(isWhiteboardTime(value), true, value);
  for (const value of ['24:00', '10:60', '9:30', '10:30:00']) assert.equal(isWhiteboardTime(value), false, value);
});

test('import validates missing fields, bad dates, date order, and same-day time order', () => {
  for (const draft of [schedule({ title: ' ' }), schedule({ date: '' }), schedule({ date: '2026-11-31' }), schedule({ end_date: '2026-11-03' }), schedule({ end_time: '09:00' }), schedule({ start_time: '24:00' })]) {
    assert.equal(typeof getWhiteboardImportError([draft]), 'string');
  }
  assert.equal(getWhiteboardImportError([schedule({ end_date: '2026-11-05', end_time: '09:00' })]), null);
});

test('duplicate drafts in one import are rejected, but distinct same-day times remain valid', () => {
  assert.match(getWhiteboardImportError([schedule(), schedule({ title: '회의) 정책결정회의' })]), /중복/u);
  assert.equal(getWhiteboardImportError([schedule(), schedule({ start_time: '13:00', end_time: '14:00' })]), null);
});

test('absence subtype changes are visible without affecting other categories', () => {
  const existing = schedule({ id: 1, schedule_type: 'leave', absence_type: 'annual' });
  const result = compareWhiteboardSchedule(schedule({ schedule_type: 'leave', absence_type: 'outing' }), [existing]);
  assert.deepEqual(Array.from(result.changedFields), ['휴가 구분']);
  assert.equal(compareWhiteboardSchedule(schedule({ absence_type: 'outing' }), [schedule({ id: 2 })]).status, 'duplicate');
});

test('explicit attendee IDs make participant-only changes actionable without guessing names', () => {
  const existing = schedule({ id: 1, attendee_member_ids: ['member-a'] });
  assert.equal(compareWhiteboardSchedule(schedule(), [existing]).status, 'duplicate', 'legacy schemas do not erase stored IDs');
  assert.equal(compareWhiteboardSchedule(schedule({ attendee_member_ids: ['member-a'] }), [existing]).status, 'duplicate');
  const changed = compareWhiteboardSchedule(schedule({ attendee_member_ids: ['member-b'] }), [existing]);
  assert.equal(changed.status, 'changed');
  assert.deepEqual(Array.from(changed.changedFields), ['참석 팀원']);
});

test('same-title photo rows distinguish explicit stable attendee sets but not their ordering', () => {
  assert.equal(getWhiteboardImportError([schedule({ attendee_member_ids: ['a'] }), schedule({ attendee_member_ids: ['b'] })]), null);
  assert.match(getWhiteboardImportError([schedule({ attendee_member_ids: ['a', 'b'] }), schedule({ attendee_member_ids: ['b', 'a', 'a'] })]), /중복/u);
});

test('grouped photo leave never silently replaces a previously registered overlapping leave', () => {
  const leave = schedule({ title: '휴가', date: '2026-12-15', end_date: '2026-12-17', schedule_type: 'leave', start_time: null, end_time: null });
  const prior = { ...leave, id: 3, date: '2026-12-16', end_date: null, attendee_member_ids: ['one'] };
  assert.equal(checkWhiteboardLeavePeriod(leave, [prior]).kind, 'review');
  assert.equal(checkWhiteboardLeavePeriod({ ...leave, attendee_member_ids: ['one'] }, [prior]).kind, 'same-person-overlap');
  assert.equal(checkWhiteboardLeavePeriod({ ...leave, attendee_member_ids: ['two'] }, [prior]).kind, 'review');
  assert.equal(checkWhiteboardLeavePeriod(leave, [{ ...prior, date: '2026-12-18' }]), null);
  assert.equal(checkWhiteboardLeavePeriod(leave, [{ ...prior, schedule_type: 'meeting' }]), null);
});

test('an existing full-day range covering the same chosen team member is excluded from import', () => {
  const draft = schedule({ title: '휴가', date: '2026-12-15', end_date: '2026-12-17', schedule_type: 'leave', start_time: null, end_time: null, attendee_member_ids: ['one'] });
  const existing = { ...draft, id: 8, date: '2026-12-14', end_date: '2026-12-18' };
  const result = checkWhiteboardLeavePeriod(draft, [existing]);
  assert.equal(result.kind, 'duplicate');
  assert.equal(result.matched.id, 8);
});

test('photo full leave matches the same explicit member through a manual owner ID without guessing a name', () => {
  const draft = schedule({ title: '휴가', schedule_type: 'leave', start_time: null, end_time: null, attendee_member_ids: ['member-a'] });
  const manual = { ...draft, id: 10, title: '다른 표시 이름', attendee_member_ids: undefined, owner_member_id: 'member-a' };
  const duplicate = compareWhiteboardSchedule(draft, [manual]);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.matched.id, 10);
  assert.equal(compareWhiteboardSchedule(draft, [{ ...manual, owner_member_id: 'member-b' }]).status, 'new');
  assert.equal(compareWhiteboardSchedule(draft, [{ ...manual, attendee_member_ids: ['member-b'] }]).status, 'new', 'selected participants override the operator/owner');
  assert.equal(compareWhiteboardSchedule(draft, [{ ...manual, title: '외출', absence_type: 'outing' }]).status, 'new', 'ID-only matching does not turn another leave kind into annual leave');
  const period = checkWhiteboardLeavePeriod({ ...draft, end_date: '2026-11-06' }, [{ ...manual, date: '2026-11-03', end_date: '2026-11-07' }]);
  assert.equal(period.kind, 'duplicate');
});

test('half leave never targets a full day, the other half or a different identified person', () => {
  const draft = schedule({ title: '오전반차) 김직원', schedule_type: 'leave', absence_type: 'annual', start_time: '09:00', end_time: '12:00', attendee_member_ids: ['member-a'] });
  const same = { ...draft, id: 20 };
  assert.equal(compareWhiteboardSchedule(draft, [same]).status, 'duplicate');
  assert.equal(compareWhiteboardSchedule({ ...draft, start_time: '09:30' }, [same]).status, 'changed');
  for (const existing of [
    { ...same, title: '김직원' },
    { ...same, title: '오후반차) 김직원' },
    { ...same, attendee_member_ids: ['member-b'] },
    { ...same, attendee_member_ids: ['member-a', 'member-b'] },
    { ...same, attendee_member_ids: undefined, owner_member_id: undefined },
    { ...same, schedule_type: 'meeting' },
  ]) {
    const result = compareWhiteboardSchedule(draft, [existing]);
    assert.equal(result.status, 'new', JSON.stringify(existing));
    assert.equal(result.matched, null);
  }
  assert.equal(compareWhiteboardSchedule({ ...draft, schedule_type: 'meeting' }, [same]).status, 'new');
  assert.equal(compareWhiteboardSchedule({ ...draft, title: '김직원' }, [same]).status, 'new', 'a full-day observation cannot update an existing half');
  assert.equal(compareWhiteboardSchedule({ ...draft, attendee_member_ids: undefined }, [{ ...same, attendee_member_ids: undefined }]).status, 'new', 'half days require stable identity before matching');
});

test('trusted half metadata protects identity even before the client persists the title prefix', () => {
  const raw = schedule({ title: '휴가', schedule_type: 'leave', absence_type: 'annual', annual_leave_part: 'am', attendee_member_ids: ['member-a'], start_time: '09:00', end_time: '12:00' });
  const existing = { ...raw, id: 30, title: '오전반차) 김직원', annual_leave_part: undefined, attendee_member_ids: undefined, owner_member_id: 'member-a' };
  assert.equal(compareWhiteboardSchedule(raw, [existing]).status, 'duplicate');
  assert.equal(compareWhiteboardSchedule(raw, [{ ...existing, title: '오후반차) 김직원' }]).status, 'new');
  assert.equal(compareWhiteboardSchedule(raw, [{ ...existing, title: '김직원' }]).status, 'new');
  const untrustedFull = { ...raw, annual_leave_part: undefined };
  assert.equal(compareWhiteboardSchedule(untrustedFull, [existing]).status, 'new');
});

test('range coverage cannot classify any half as a duplicate of full leave or vice versa', () => {
  const full = schedule({ title: '휴가', date: '2026-12-15', end_date: '2026-12-17', schedule_type: 'leave', start_time: null, end_time: null, attendee_member_ids: ['one'] });
  const half = { ...full, title: '오전반차) 김직원' };
  assert.equal(checkWhiteboardLeavePeriod(full, [{ ...half, id: 40 }]).kind, 'same-person-overlap');
  assert.equal(checkWhiteboardLeavePeriod(half, [{ ...full, id: 41 }]).kind, 'same-person-overlap');
  assert.match(getWhiteboardImportError([half]), /반차.*하루/u);
  assert.equal(getWhiteboardImportError([{ ...half, end_date: half.date }]), null);
});

test('separate halves remain separate import drafts while a repeated same half is rejected', () => {
  const draft = schedule({ title: '휴가', schedule_type: 'leave', attendee_member_ids: ['member-a'], annual_leave_part: 'am' });
  assert.equal(getWhiteboardImportError([draft, { ...draft, annual_leave_part: 'pm' }]), null);
  assert.match(getWhiteboardImportError([draft, { ...draft }]), /중복/u);
});
