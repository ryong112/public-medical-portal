/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the shared Deno logic with the installed TypeScript compiler. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const helpers = {};
const filename = path.join(__dirname, '..', 'supabase', 'functions', 'analyze-whiteboard', 'wrapped-lines.ts');
vm.runInNewContext(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: helpers, Map, Set });
const { reconcileWrappedPhotoLines, suggestMatchedWrappedPhotoLines } = helpers;

const row = (source_text, overrides = {}) => ({
  date: '2026-11-04', end_date: null, start_time: null, end_time: null, title: source_text,
  schedule_type: 'internal', ink_color: 'blue', person_labels: [], warnings: [], source_text, ...overrides,
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const whole = (upper, lower, overrides = {}) => row(`${upper.source_text}\n${lower.source_text}`, {
  title: `${upper.title} ${lower.title}`, line_layout: 'wrapped', ...overrides,
});

test('confirmed visual wrapping replaces split lines in either direction, keeping observed timing', () => {
  const upper = row('4 현장 점검', { title: '현장 점검', start_time: '09:00', person_labels: ['민수'], warnings: ['원문 확인'], cell_line: 1 });
  const lower = row('및 회의 안내 자료 준비', { cell_line: 2 });
  const complete = whole(upper, lower, { cell_line: 1 });
  for (const [first, second, firstCollapsed, secondCollapsed] of [
    [[complete], [upper, lower], 0, 1],
    [[upper, lower], [complete], 1, 0],
  ]) {
    const result = reconcileWrappedPhotoLines(first, second);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].title, complete.title);
    assert.equal(result.rows[0].source_text, complete.source_text);
    assert.equal(result.rows[0].start_time, '09:00');
    assert.deepEqual(plain(result.rows[0].person_labels), ['민수']);
    assert.deepEqual(plain(result.rows[0].warnings), ['원문 확인']);
    assert.deepEqual([...result.consumedFirst], first.map((_, i) => i));
    assert.deepEqual([...result.consumedSecond], second.map((_, i) => i));
    assert.equal(result.collapsedFirst, firstCollapsed);
    assert.equal(result.collapsedSecond, secondCollapsed);
    assert.equal(result.autoMergedCount, 1);
  }
});

test('unconfirmed boundary preserves exactly two rows with a single paired manual choice', () => {
  const upper = row('현장 점검');
  const lower = row('회의 안내 자료');
  for (const composite of [
    whole(upper, lower, { line_layout: 'uncertain' }),
    whole(upper, lower, { line_layout: undefined }),
    row('현장 점검 회의 안내 자료', { line_layout: 'wrapped' }),
    whole(upper, lower, { requires_confirmation: true }),
  ]) {
    for (const [first, second] of [[[composite], [upper, lower]], [[upper, lower], [composite]]]) {
      const result = reconcileWrappedPhotoLines(first, second);
      assert.equal(result.autoMergedCount, 0);
      assert.deepEqual(Array.from(result.rows, (item) => item.title), [upper.title, lower.title]);
      const [a, b] = Array.from(result.rows, (item) => item.wrap_choice);
      assert.ok(a.group_key);
      assert.deepEqual(plain([a.part, b.part]), ['first', 'second']);
      assert.equal(a.group_key, b.group_key);
      assert.equal(a.title, composite.title);
      assert.equal(b.source_text, composite.source_text);
      assert.ok(result.rows.every((item) => item.requires_confirmation && item.warnings.length > 0));
    }
  }
});

test('a composite title cannot discard the location or session number present in the fragments', () => {
  const upper = row('방문재활');
  const lower = row('프로그램 양구 3회기');
  const expected = '방문재활 프로그램 양구 3회기';
  const dropped = whole(upper, lower, { title: '방문재활 프로그램' });
  const automatic = reconcileWrappedPhotoLines([upper, lower], [dropped]);
  assert.equal(automatic.rows[0].title, expected);
  assert.equal(automatic.autoMergedCount, 1);
  const ambiguous = reconcileWrappedPhotoLines([{ ...dropped, line_layout: 'uncertain' }], [upper, lower]);
  assert.ok(ambiguous.rows.every((item) => item.wrap_choice.title === expected));
  const equivalent = whole(upper, lower, { title: '방문재활 - 프로그램 양구 3회기' });
  const formatted = reconcileWrappedPhotoLines([equivalent], [upper, lower]);
  assert.equal(formatted.rows[0].title, equivalent.title);
  const numbered = row('4 회기 자료', { title: '4 회기 자료' });
  assert.equal(reconcileWrappedPhotoLines([whole(upper, numbered, { title: '방문재활 자료' })], [upper, numbered]).rows[0].title,
    '방문재활 4 회기 자료');
  const location = row('프로그램 양구 3회기', { title: '3회기' });
  assert.equal(reconcileWrappedPhotoLines([whole(upper, location, { title: expected })], [upper, location]).rows[0].title, expected);
});

test('contradictory cell line positions never resolve as a wrapped schedule', () => {
  const upper = row('현장 점검', { cell_line: 1 });
  const lower = row('회의 안내 자료', { cell_line: 4, continues_previous: true });
  for (const candidate of [whole(upper, lower), whole(upper, lower, { cell_line: 4 })]) {
    const result = reconcileWrappedPhotoLines([candidate], [upper, lower]);
    assert.equal(result.autoMergedCount, 0);
    assert.deepEqual(Array.from(result.rows), [upper, lower]);
    assert.ok(result.rows.every((item) => !item.wrap_choice));
  }
  assert.equal(suggestMatchedWrappedPhotoLines([upper, lower], [upper, lower], new Map([[0, 0], [1, 1]])).size, 0);
  assert.equal(suggestMatchedWrappedPhotoLines([upper, { ...lower, cell_line: 2 }], [{ ...upper, cell_line: undefined }, lower], new Map([[0, 0], [1, 1]])).size, 0);
});

test('independent marks and metadata conflicts retain the separate rows without offering a join', () => {
  const upper = row('현장 점검', { person_labels: ['민수'] });
  for (const lower of [
    row('• 회의 안내 자료'),
    row('② 회의 안내 자료'),
    row('2) 회의 안내 자료'),
    row('13:30 회의 안내 자료'),
    row('오후 2시 회의 안내 자료'),
    row('회의 안내 자료', { start_time: '13:30' }),
    row('회의 안내 자료', { end_time: '13:30' }),
    row('회의 안내 자료', { end_date: '2026-11-06' }),
    row('회의 안내 자료', { person_labels: ['서연'] }),
    row('회의 안내 자료', { ink_color: 'green' }),
    row('회의 안내 자료', { schedule_type: 'meeting' }),
    row('휴-룡', { schedule_type: 'internal' }),
    row('외출', { schedule_type: 'leave' }),
    row('11월 5일 회의 안내 자료'),
  ]) {
    const result = reconcileWrappedPhotoLines([whole(upper, lower)], [upper, lower]);
    assert.equal(result.autoMergedCount, 0, lower.source_text);
    assert.deepEqual(Array.from(result.rows), [upper, lower], lower.source_text);
    assert.ok(result.rows.every((item) => !item.wrap_choice), lower.source_text);
  }
});

test('nonadjacent, changed date, different text, reused matches, and nonunique candidates do not consume rows', () => {
  const upper = row('현장 점검');
  const lower = row('회의 안내 자료');
  const complete = whole(upper, lower);
  for (const [first, second, matchedFirst, matchedSecond] of [
    [[complete], [upper, row('끼어 있는 다른 일정'), lower]],
    [[complete], [upper, { ...lower, date: '2026-11-05' }]],
    [[complete], [upper, row('회의 안내 문서')]],
    [[complete, { ...complete, title: '또 다른 전체' }], [upper, lower]],
    [[complete], [upper, lower, upper, lower]],
    [[complete], [upper, lower], new Set([0])],
    [[complete], [upper, lower], new Set(), new Set([0])],
  ]) {
    const result = reconcileWrappedPhotoLines(first, second, matchedFirst, matchedSecond);
    assert.equal(result.rows.length, 0);
    assert.equal(result.consumedFirst.size + result.consumedSecond.size, 0);
  }
});

test('known repeated cell prefixes, fullwidth forms, and CRLF do not hide exact line associations', () => {
  const upper = row('４ ICT 회의');
  const lower = row('4일 현장 자료 준비');
  const complete = row('2026-11-04 ＩＣＴ 회의\r\n4 현장 자료 준비', { line_layout: 'wrapped' });
  const result = reconcileWrappedPhotoLines([complete], [upper, lower]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.autoMergedCount, 1);
});

test('both passes staying split can expose a manual join only with explicit adjacent continuation evidence', () => {
  const upper = row('현장 방문');
  const lower = row('교육 자료 검토');
  const pairs = new Map([[0, 0], [1, 1]]);
  assert.equal(suggestMatchedWrappedPhotoLines([upper, lower], [upper, lower], pairs).size, 0);
  const explicit = { ...lower, continues_previous: true };
  const result = suggestMatchedWrappedPhotoLines([upper, lower], [upper, explicit], pairs);
  assert.equal(result.size, 2);
  assert.equal(result.get(0).group_key, result.get(1).group_key);
  assert.equal(result.get(0).title, '현장 방문 교육 자료 검토');
  assert.equal(result.get(1).source_text, '현장 방문\n교육 자료 검토');
  assert.equal(result.get(0).part, 'first');
  assert.equal(result.get(1).part, 'second');
  assert.equal(suggestMatchedWrappedPhotoLines([upper, lower], [upper, row('다른 일정'), explicit], new Map([[0, 0], [1, 2]])).size, 0);
  const lowerWithTime = { ...explicit, start_time: '20:00' };
  assert.equal(suggestMatchedWrappedPhotoLines([upper, lower], [upper, lowerWithTime], pairs).size, 0);
  const third = row('초안 제출', { continues_previous: true });
  assert.equal(suggestMatchedWrappedPhotoLines([upper, explicit, third], [upper, explicit, third], new Map([[0, 0], [1, 1], [2, 2]])).size, 0);
});
