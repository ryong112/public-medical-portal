/* eslint-disable @typescript-eslint/no-require-imports -- Read-only TypeScript helper tests with Node's built-in runner. */
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const cache = new Map();
function load(relative) {
  if (cache.has(relative)) return cache.get(relative);
  const source = readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const current = { exports: {} };
  vm.runInNewContext(output, { exports: current.exports, module: current, require: (name) => {
    if (!name.startsWith('.') && !name.startsWith('@/')) return require(name);
    const base = name.startsWith('@/') ? name.slice(2) : path.join(path.dirname(relative), name);
    const target = [base, `${base}.ts`, `${base}.tsx`].find(file => existsSync(path.join(__dirname, '..', file)));
    return load(target);
  } });
  cache.set(relative, current.exports); return current.exports;
}
const helpers = load('lib/absence-calendar.ts');
const leave = (id, date, fields = {}) => ({ id, date, title: '휴가) 김직원', schedule_type: 'leave', start_time: null, end_time: null, ...fields });

test('absence names prefer explicit ownership and strip repeated legacy prefixes', () => {
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { owner_name: '박담당', title: '휴가) 다른이름' }))), ['박담당']);
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { title: '휴가) 휴가-희, 롱 / 희' }))), ['희', '롱']);
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { title: '오후 조퇴) 박팀원 (조퇴)' }))), ['박팀원']);
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { title: '휴가) 오후반차-희' }))), ['희']);
});

test('photographed absence titles use selected participant names instead of the operator or cleaned title', () => {
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { title: '휴가', owner_name: '업무 담당자', attendee_names: ['김직원', '이직원'] }))), ['김직원', '이직원']);
  assert.deepEqual(Array.from(helpers.getAbsencePeople(leave(1, '2026-11-12', { title: '휴가' }))), ['이름 미상']);
});

test('stable participant IDs count equal names separately and repeated schedules only once per person', () => {
  const members = [{ id: 'member-a', display_name: '김민수', handle: 'minsu-a' }, { id: 'member-b', display_name: '김민수', handle: 'minsu-b' }];
  const schedules = [leave(1, '2026-11-12', { title: '휴가', attendee_member_ids: ['member-a', 'member-b'], attendee_names: ['김민수'] }), leave(2, '2026-11-12', { title: '조퇴', absence_type: 'early', attendee_member_ids: ['member-a'], attendee_names: ['김민수'] })];
  assert.deepEqual(Array.from(helpers.getAbsencePeople(schedules[0], members)), ['김민수 (@minsu-a)', '김민수 (@minsu-b)']);
  const day = helpers.buildAbsenceMonth(schedules, '2026-11', members).days.find((item) => item.date === '2026-11-12');
  assert.equal(day.people.length, 2);
  assert.equal(helpers.collectAbsencePersonEntries(schedules, members).length, 2);
  assert.equal(helpers.getAbsencePersonEntries(schedules[0], members)[0].key, 'member:member-a');
});

test('inactive selected IDs retain a single stored label and never infer an ID from a matching legacy name', () => {
  const selected = leave(1, '2026-11-12', { title: '휴가', attendee_member_ids: ['inactive-a', 'inactive-b'], attendee_names: ['동명이인'] });
  assert.equal(helpers.getAbsencePersonEntries(selected).length, 2);
  assert.deepEqual(Array.from(helpers.getAbsencePeople(selected)), ['동명이인', '동명이인']);
  const legacy = helpers.getAbsencePersonEntries(leave(2, '2026-11-12', { title: '휴가', attendee_names: ['김직원'] }), [{ id: 'member-a', display_name: '김직원', handle: 'kim' }]);
  assert.equal(legacy[0].key, 'name:김직원');
});

test('upcoming headcount counts people rather than absence entries or repeated dates', () => {
  const schedules = [
    leave(1, '2026-11-12', { attendee_member_ids: ['member-a', 'member-b'] }),
    leave(2, '2026-11-13', { attendee_member_ids: ['member-a'] }),
    leave(3, '2026-11-14', { attendee_member_ids: ['member-b'], absence_type: 'early_pm' }),
    leave(4, '2026-11-15', { attendee_member_ids: ['member-a'] }),
    leave(5, '2026-11-30', { attendee_member_ids: ['member-b'] }),
  ];
  const result = helpers.getUpcomingAbsenceHeadcount(schedules);
  assert.equal(result.people, 2);
  assert.equal(result.hasUnknown, false);
});

test('upcoming tiles group by the same identity as the count, keeping every date accessible in order', () => {
  const members = [{ id: 'a', display_name: '김직원' }, { id: 'b', display_name: '박직원' }];
  const result = helpers.groupUpcomingAbsences([
    leave(11, '2026-11-12', { attendee_names: ['김직원', '최직원'] }),
    leave(12, '2026-11-13', { attendee_member_ids: ['a', 'b'] }),
    leave(13, '2026-11-14', { owner_member_id: 'a', absence_type: 'early' }),
    leave(14, '2026-11-15', { owner_name: '이직원' }),
  ], members);
  assert.equal(result.people, 4);
  assert.deepEqual(Array.from(result.groups, group => [group.label, ...Array.from(group.items, item => item.id)]),
    [['김직원', 11, 12, 13], ['최직원', 11], ['박직원', 12], ['이직원', 14]]);
  assert.equal(new Set(result.groups.map(group => group.id)).size, 4);
});

test('upcoming headcount excludes ID-less unknown labels but retains unknown member IDs', () => {
  const unknown = leave(1, '2026-11-12', { title: '휴가' });
  const normalizedUnknown = leave(2, '2026-11-13', { title: '휴가', attendee_names: ['이름　미상'] });
  const onlyUnknown = helpers.getUpcomingAbsenceHeadcount([unknown, normalizedUnknown]);
  assert.equal(onlyUnknown.people, 0);
  assert.equal(onlyUnknown.hasUnknown, true);
  const { groups } = helpers.groupUpcomingAbsences([unknown, normalizedUnknown]);
  assert.equal(groups.length, 1);
  assert.deepEqual(Array.from(groups[0].items, item => item.id), [1, 2]);
  const knownAndUnknown = helpers.getUpcomingAbsenceHeadcount([
    unknown,
    leave(3, '2026-11-14', { title: '휴가', attendee_member_ids: ['inactive-a', 'inactive-b'], attendee_names: ['이름 미상'] }),
  ]);
  assert.equal(knownAndUnknown.people, 2);
  assert.equal(knownAndUnknown.hasUnknown, true);
  const idOnly = helpers.getUpcomingAbsenceHeadcount([leave(4, '2026-11-15', { title: '휴가', attendee_member_ids: ['inactive-a'] })]);
  assert.equal(idOnly.people, 1);
  assert.equal(idOnly.hasUnknown, false);
  const empty = helpers.getUpcomingAbsenceHeadcount([]);
  assert.equal(empty.people, 0);
  assert.equal(empty.hasUnknown, false);
});

test('upcoming headcount merges an exact NFKC legacy name only with its uniquely identified roster member', () => {
  const schedules = [
    leave(1, '2026-11-12', { attendee_member_ids: ['member-a'] }),
    leave(2, '2026-11-13', { title: '휴가', attendee_names: ['Ａlice'] }),
    leave(3, '2026-11-14', { title: '휴가', attendee_names: ['Alice'] }),
  ];
  const members = [{ id: 'member-a', display_name: 'Alice' }];
  assert.equal(helpers.getUpcomingAbsenceHeadcount(schedules, members).people, 1);
  assert.equal(helpers.getUpcomingAbsenceHeadcount(schedules, members).hasUnknown, false);
  // The existing monthly/calendar aggregation must not acquire this new merge.
  assert.equal(helpers.collectAbsencePersonEntries(schedules, members).length, 2);
  assert.equal(helpers.getAbsencePersonEntries(schedules[1], members)[0].key, 'name:Alice');
});

test('upcoming headcount does not guess identities when the roster is absent, different or ambiguous', () => {
  const identified = leave(1, '2026-11-12', { attendee_member_ids: ['member-a'] });
  const legacy = leave(2, '2026-11-13', { title: '휴가', attendee_names: ['김민수'] });
  assert.equal(helpers.getUpcomingAbsenceHeadcount([identified, legacy]).people, 2);
  assert.equal(helpers.getUpcomingAbsenceHeadcount([identified, legacy], [{ id: 'member-b', display_name: '김민수' }]).people, 2);
  const homonyms = [{ id: 'member-a', display_name: '김민수' }, { id: 'member-b', display_name: '김민수' }];
  const bothIdentified = leave(3, '2026-11-14', { attendee_member_ids: ['member-a', 'member-b'] });
  assert.equal(helpers.getUpcomingAbsenceHeadcount([bothIdentified], homonyms).people, 2);
  assert.equal(helpers.getUpcomingAbsenceHeadcount([bothIdentified, legacy], homonyms).people, 3);
  const initials = leave(4, '2026-11-15', { title: '휴가', attendee_names: ['ㄱㅁㅅ'] });
  assert.equal(helpers.getUpcomingAbsenceHeadcount([identified, initials], [{ id: 'member-a', display_name: '김민수' }]).people, 2);
});

test('monthly absence board creates separate ID-keyed rows for a multi-participant cleaned title', () => {
  const Board = load('app/components/monthly-absence-board.tsx').default;
  const members = [{ id: 'member-a', display_name: '김민수', handle: 'minsu-a' }, { id: 'member-b', display_name: '김민수', handle: 'minsu-b' }];
  const html = renderToStaticMarkup(React.createElement(Board, { open: true, onClose: () => {}, currentDate: '2026-11-12', members, schedules: [leave(1, '2026-11-12', { title: '휴가', attendee_member_ids: ['member-a', 'member-b'], attendee_names: ['김민수'] })] }));
  assert.ok(html.includes('data-absence-person-key="member:member-a"'));
  assert.ok(html.includes('data-absence-person-key="member:member-b"'));
  assert.ok(html.includes('김민수 (@minsu-a)'));
  assert.ok(html.includes('김민수 (@minsu-b)'));
  assert.ok(!html.includes('이름 미상'));
});
test('month geometry and weekday labels preserve leap days and year boundaries', () => {
  const leap = helpers.buildAbsenceMonth([], '2028-02');
  assert.equal(leap.days.length, 29);
  assert.equal(leap.leadingDays, 2);
  assert.equal(helpers.buildAbsenceMonth([], '2026-11').leadingDays, 0);
  assert.equal(helpers.formatAbsenceDayLabel('2026-11-13'), '11.13(금)');
  assert.equal(helpers.shiftAbsenceMonth('2026-12', 1), '2027-01');
  assert.equal(helpers.shiftAbsenceMonth('2026-01', -1), '2025-12');
  assert.equal(helpers.buildAbsenceMonth([], '2026-13'), null);
});
test('ranged absences mark every intersecting day across months and ignore ordinary work', () => {
  const schedules = [leave(1, '2026-11-30', { end_date: '2026-12-02' }), leave(2, '2026-11-12', { schedule_type: 'meeting', title: '정책결정회의' })];
  const november = helpers.buildAbsenceMonth(schedules, '2026-11');
  const december = helpers.buildAbsenceMonth(schedules, '2026-12');
  assert.equal(november.days.find(day => day.date === '2026-11-30').items.length, 1);
  assert.equal(november.days.find(day => day.date === '2026-11-12').items.length, 0);
  assert.deepEqual(Array.from(december.days.slice(0, 3), day => day.items.length), [1, 1, 0]);
  assert.equal(helpers.formatAbsenceRangeLabel(schedules[0]), '11.30(월)–12.2(수)');
});
test('same person keeps separate absence types without double-counting people', () => {
  const schedules = [leave(1, '2026-11-12', { owner_name: '김직원', absence_type: 'annual' }), leave(2, '2026-11-12', { owner_name: '김직원', absence_type: 'early_pm', start_time: '13:00' }), leave(3, '2026-11-12', { owner_name: '박직원', absence_type: 'outing' })];
  const day = helpers.buildAbsenceMonth(schedules, '2026-11').days.find(day => day.date === '2026-11-12');
  assert.equal(day.items.length, 3);
  assert.equal(day.people.length, 2);
  assert.deepEqual(Array.from(day.items, item => item.id), [2, 1, 3]);
});
test('default date shows today first, then the nearest future absence, without selecting expired leave', () => {
  const schedules = [leave(1, '2026-11-03'), leave(2, '2026-11-13'), leave(3, '2026-11-30')];
  assert.equal(helpers.getDefaultAbsenceDate(schedules, '2026-11', '2026-11-12'), '2026-11-13');
  assert.equal(helpers.getDefaultAbsenceDate([...schedules, leave(4, '2026-11-12')], '2026-11', '2026-11-12'), '2026-11-12');
  assert.equal(helpers.getDefaultAbsenceDate([leave(1, '2026-11-03')], '2026-11', '2026-11-12'), '2026-11-12');
  assert.equal(helpers.getDefaultAbsenceDate([leave(1, '2026-10-03')], '2026-10', '2026-11-12'), '2026-10-03');
});
