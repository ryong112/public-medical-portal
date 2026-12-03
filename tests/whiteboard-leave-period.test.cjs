/* eslint-disable @typescript-eslint/no-require-imports -- Run the same TypeScript helpers without browser dependencies. */
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const modules = new Map();
function requireTypeScript(filename) {
  if (modules.has(filename)) return modules.get(filename);
  const exports = {};
  modules.set(filename, exports);
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(output, {
    exports,
    require: (specifier) => requireTypeScript(path.resolve(path.dirname(filename), `${specifier}.ts`)),
  });
  return exports;
}
const { groupConsecutiveWhiteboardLeaves, getWhiteboardLeavePeriodIdentity } =
  requireTypeScript(path.join(__dirname, '..', 'lib', 'whiteboard-leave-period.ts'));
const leave = (date, person = '슬', overrides = {}) => ({
  id: `${date}-${person}`, title: '휴가', date, end_date: null, start_time: '', end_time: '',
  schedule_type: 'leave', absence_type: 'annual', source_text: `휴-${person}`, person_labels: [person],
  confidence: 0.93, color_confidence: 0.95, warnings: [],
  ...overrides,
});
const plain = (value) => JSON.parse(JSON.stringify(value));

test('15–17 for the same named leave becomes one period even with other people and meetings interspersed', () => {
  const first = leave('2026-12-15', '슬', { warnings: ['첫 확인'] });
  const meeting = leave('2026-12-16', '예', { title: '정책결정회의', schedule_type: 'meeting' });
  const result = groupConsecutiveWhiteboardLeaves([
    first, leave('2026-12-15', '룡'), meeting,
    leave('2026-12-16', '슬', { confidence: 0.8, color_confidence: 0.77, warnings: ['첫 확인', '둘째 확인'] }),
    leave('2026-12-16', '룡'), leave('2026-12-17', '슬'), leave('2026-12-17', '예'),
  ]);
  assert.equal(result.length, 4);
  assert.equal(result[0].id, first.id);
  assert.equal(result[0].date, '2026-12-15');
  assert.equal(result[0].end_date, '2026-12-17');
  assert.deepEqual(plain(result[0].grouped_leave_days), ['2026-12-15', '2026-12-16', '2026-12-17']);
  assert.equal(result[0].source_text, '2026-12-15 · 휴-슬\n2026-12-16 · 휴-슬\n2026-12-17 · 휴-슬');
  assert.deepEqual(plain(result[0].warnings), ['첫 확인', '둘째 확인']);
  assert.equal(result[0].confidence, 0.8);
  assert.equal(result[0].color_confidence, 0.77);
  assert.equal(result[1].end_date, '2026-12-16');
  assert.equal(result[2], meeting);
  assert.equal(result[3].id, '2026-12-17-예');
  assert.equal(result[3].end_date, null);
  assert.equal(first.end_date, null, 'input rows are untouched');
});

test('missing dates are never filled, even when people and labels match', () => {
  const result = groupConsecutiveWhiteboardLeaves([
    leave('2026-12-15'), leave('2026-12-16'), leave('2026-12-18'), leave('2026-12-20'), leave('2026-12-21'),
  ]);
  assert.deepEqual(plain(result.map((row) => [row.date, row.end_date])), [
    ['2026-12-15', '2026-12-16'], ['2026-12-18', null], ['2026-12-20', '2026-12-21'],
  ]);
});

test('슬, 룡, 예, 챔, 혜, 란, 라 are grouped only by the exact repeated photo name', () => {
  const names = ['슬', '룡', '예', '챔', '혜', '란', '라'];
  const dates = ['2026-12-15', '2026-12-16'];
  for (const first of names) {
    for (const second of names) {
      const rows = [leave(dates[0], first), leave(dates[1], second)];
      const result = groupConsecutiveWhiteboardLeaves(rows);
      if (first !== second) assert.deepEqual(Array.from(result), rows, `${first} ≠ ${second}`);
      else {
        assert.equal(result.length, 1, first);
        assert.deepEqual(plain(result[0].grouped_leave_days), dates, first);
        assert.deepEqual(plain(result[0].person_labels), [first], first);
      }
    }
  }
  const alternating = [leave('2026-12-15', '란'), leave('2026-12-16', '라'), leave('2026-12-17', '란')];
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(alternating)), alternating);
});

test('unknown names, incompatible kinds, dates and timed or unverified rows stay separate', () => {
  const first = leave('2026-12-15', '예');
  for (const overrides of [
    { source_text: '휴가' },
    { source_text: '휴-슬', person_labels: ['예'] },
    { title: '반차', source_text: '반차-예' },
    { absence_type: 'early' },
    { start_time: '14:00' },
    { end_time: '10:00' },
    { end_date: '2026-12-17' },
    { confidence: 0.72 },
    { requires_confirmation: true },
    { outside_photo_month: true },
    { is_manual: true },
    { source_text: '17일 휴-예' },
    { date: '2026-12-32' },
    { source_text: '휴-예,슬', person_labels: ['예', '슬'] },
  ]) {
    const second = leave('2026-12-16', '예', overrides);
    const result = groupConsecutiveWhiteboardLeaves([first, second]);
    assert.deepEqual(Array.from(result), [first, second], JSON.stringify(overrides));
  }
});

test('same nickname with multiple observations on one day stops the period at that date', () => {
  const rows = [
    leave('2026-12-15'), leave('2026-12-16'), leave('2026-12-16', '슬', { id: 'possibly distinct', requires_confirmation: true }),
    leave('2026-12-17'), leave('2026-12-18'),
  ];
  const result = groupConsecutiveWhiteboardLeaves(rows);
  assert.deepEqual(Array.from(result.slice(0, 3)), rows.slice(0, 3));
  assert.equal(result[3].end_date, '2026-12-18');
});

test('covering ranges stay intact and prevent grouping overlapping daily observations', () => {
  const official = leave('2026-12-14', '슬', { end_date: '2026-12-16' });
  const rows = [official, leave('2026-12-15'), leave('2026-12-16'), leave('2026-12-17')];
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(rows)), rows);
});

test('month and year boundaries are consecutive only when every day was actually read', () => {
  for (const dates of [
    ['2026-12-31', '2027-01-01'], ['2028-02-28', '2028-02-29', '2028-03-01'],
  ]) {
    const result = groupConsecutiveWhiteboardLeaves(dates.map((date) => leave(date)));
    assert.equal(result.length, 1);
    assert.deepEqual(plain(result[0].grouped_leave_days), dates);
    assert.equal(result[0].end_date, dates.at(-1));
  }
  assert.equal(groupConsecutiveWhiteboardLeaves(['2028-02-28', '2028-03-01'].map((date) => leave(date))).length, 2);
});

test('name evidence is read from the actual memo and not the model alone', () => {
  for (const [text, kind, person] of [
    ['휴-슬', '휴가', '슬'], ['휴가 — 룡', '휴가', '룡'], ['★ 12월 17일 연－예 ★', '휴가', '예'],
    ['2026-12-18 휴-슬', '휴가', '슬'],
  ]) assert.deepEqual(plain(getWhiteboardLeavePeriodIdentity(text)), { kind, person });
  assert.equal(getWhiteboardLeavePeriodIdentity('휴가', ['슬']), null);
  assert.equal(getWhiteboardLeavePeriodIdentity('휴-슬', ['룡']), null);
  assert.equal(getWhiteboardLeavePeriodIdentity('연차 안내 회의'), null);
  assert.equal(getWhiteboardLeavePeriodIdentity('휴-춘천', ['춘천']), null);
});

test('trusted half-day observations are never merged with consecutive full or half leave', () => {
  for (const half of [
    { annual_leave_part: 'am' },
    { annual_leave_part: 'pm' },
    { title: '오전반차) 슬' },
    { title: '휴가) 오후반차) 슬' },
  ]) {
    const rows = [leave('2026-12-15'), leave('2026-12-16', '슬', half), leave('2026-12-17')];
    assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(rows)), rows, JSON.stringify(half));
  }
  const halfDays = [leave('2026-12-15', '슬', { annual_leave_part: 'am' }), leave('2026-12-16', '슬', { annual_leave_part: 'am' })];
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(halfDays)), halfDays);
});

test('an ambiguous same-day half observation prevents collapsing the matching full-day observations', () => {
  const rows = [leave('2026-12-15'), leave('2026-12-16'), leave('2026-12-16', '슬', { annual_leave_part: 'am' })];
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(rows)), rows);
});

test('the same handwritten alias does not merge different or only partly known member identities', () => {
  const first = leave('2026-12-15', '슬', { attendee_member_ids: ['member-a'] });
  const other = leave('2026-12-16', '슬', { attendee_member_ids: ['member-b'] });
  const unknown = leave('2026-12-16', '슬');
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves([first, other])), [first, other]);
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves([first, unknown])), [first, unknown]);
  const same = leave('2026-12-16', '슬', { attendee_member_ids: ['member-a', 'member-a'] });
  const merged = groupConsecutiveWhiteboardLeaves([first, same]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].end_date, '2026-12-16');
});

test('휴 and 연 shorthand share the same annual grouping across mixed normalized titles', () => {
  for (const firstMarker of ['휴', '휴가', '연', '연차']) {
    for (const secondMarker of ['휴', '휴가', '연', '연차']) {
      const rows = [
        leave('2026-12-15', '슬', { title: '휴가', source_text: `${firstMarker}-슬`, attendee_member_ids: ['member-a'] }),
        leave('2026-12-16', '슬', { title: '연차', source_text: `${secondMarker}-슬`, attendee_member_ids: ['member-a', 'member-a'] }),
      ];
      const result = groupConsecutiveWhiteboardLeaves(rows);
      assert.equal(result.length, 1, `${firstMarker} → ${secondMarker}`);
      assert.equal(result[0].end_date, '2026-12-16');
      assert.equal(result[0].absence_type, 'annual');
      assert.equal(result[0].schedule_type, 'leave');
      assert.deepEqual(plain(result[0].grouped_leave_days), ['2026-12-15', '2026-12-16']);
      assert.equal(rows[0].end_date, null, 'source rows are unchanged');
    }
  }
});

test('mixed annual shorthand preserves identity, date, half-day and ambiguity safeguards', () => {
  const first = leave('2026-12-15', '슬', { source_text: '휴-슬', attendee_member_ids: ['member-a'] });
  for (const second of [
    leave('2026-12-16', '룡', { source_text: '연-룡', attendee_member_ids: ['member-a'] }),
    leave('2026-12-16', '슬', { source_text: '연-슬', attendee_member_ids: ['member-b'] }),
    leave('2026-12-16', '슬', { source_text: '연-슬' }),
    leave('2026-12-17', '슬', { source_text: '연-슬', attendee_member_ids: ['member-a'] }),
    leave('2026-12-16', '슬', { source_text: '연-슬', attendee_member_ids: ['member-a'], annual_leave_part: 'am' }),
    leave('2026-12-16', '슬', { source_text: '연-슬', attendee_member_ids: ['member-a'], absence_type: 'early' }),
  ]) assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves([first, second])), [first, second]);
  const repeated = [first, leave('2026-12-15', '슬', { source_text: '연-슬', attendee_member_ids: ['member-a'] }), leave('2026-12-16', '슬', { source_text: '연-슬', attendee_member_ids: ['member-a'] })];
  assert.deepEqual(Array.from(groupConsecutiveWhiteboardLeaves(repeated)), repeated, 'two same-day observations are not silently collapsed');
  const acrossYear = [leave('2026-12-31', '슬', { source_text: '휴-슬' }), leave('2027-01-01', '슬', { source_text: '연-슬' })];
  assert.equal(groupConsecutiveWhiteboardLeaves(acrossYear)[0].end_date, '2027-01-01');
});
