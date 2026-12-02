/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the Deno spelling helper in the local Node test runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = path.join(__dirname, '..', 'supabase', 'functions', 'analyze-whiteboard', 'spelling.ts');
const output = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const helpers = {};
vm.runInNewContext(output, { exports: helpers });
const { buildSpellingHints, getSpellingSuggestion } = helpers;
const pin = (ai_title, corrected_title) => ({ ai_title, corrected_title, source_text: '사진에 없는 일정 및 날짜', ai_schedule_type: 'meeting', corrected_schedule_type: 'internal' });
const dictionary = [pin('방문재난', '방문재활')];
const row = (title, overrides = {}) => ({ title, source_text: title, person_labels: [], schedule_type: 'internal', ...overrides });
const photo = (...schedules) => ({ schedules });
const hints = (schedules, corrections = dictionary) => JSON.parse(JSON.stringify(buildSpellingHints(schedules, corrections)));

test('uses exact spelling evidence inside one row, including a longer title; does not span rows or fields', () => {
  const known = { misread: '방문재난', spelling: '방문재활' };
  assert.deepEqual(hints(photo(row('방문재난 프로그램'))), [known]);
  assert.deepEqual(hints(photo(row('방문재 난 프로그램'))), [known]);
  assert.deepEqual(hints(photo(row('다른 판독', { source_text: '4일 방문재난 09:30' }))), [known]);
  assert.deepEqual(hints(photo(row('방문재'), row('난 프로그램'))), []);
  assert.deepEqual(hints(photo(row('방문재', { source_text: '난 프로그램' }))), []);
});

test('canonical whitespace variants do not create conflicting hints or count duplicates', () => {
  assert.deepEqual(hints(photo(row('방문재난')), [...dictionary, pin('방문 재난', '방문재단')]), []);
  assert.deepEqual(hints(photo(row('방문재한')), [...dictionary, pin('방문 재난', '방문재단')]), []);
  assert.equal(hints(photo(row('방문재난')), [...dictionary, pin('방문 재난', '방문재활')]).length, 1);
});

test('contextual hints preserve the actual title suffix, punctuation and session number', () => {
  const observation = row('방문재한 프로그램 (홍천) ③', { source_text: '09:00 방문재한 프로그램 (홍천) ③-희,예', person_labels: ['희', '예'] });
  const hintsForRow = hints(photo(observation));
  assert.deepEqual(hintsForRow, [{ misread: observation.title, spelling: '방문재활 프로그램 (홍천) ③', kind: 'contextual' }]);
  assert.equal(getSpellingSuggestion(observation, hintsForRow), '방문재활 프로그램 (홍천) ③');
  assert.equal(getSpellingSuggestion(row('방문재한   프로그램 (홍천) ③'), hintsForRow), '방문재활   프로그램 (홍천) ③');
  assert.equal(getSpellingSuggestion(row('다른 방문재한 프로그램 (홍천) ③'), hintsForRow), undefined);
});

test('can derive a narrow word edit from a previously saved longer title', () => {
  assert.deepEqual(hints(photo(row('방문재할 상담')), [pin('방문재난 프로그램 (다른 장소)', '방문재활 프로그램 (다른 장소)')]), [
    { misread: '방문재할 상담', spelling: '방문재활 상담', kind: 'contextual' },
  ]);
});

test('similar short location spellings borrow only exact adjacent schedule context', () => {
  const visitMemory = [pin('방문재활-녹천', '방문재활-홍천')];
  const original = row('방문재활-녹천');
  const exact = hints(photo(original), visitMemory);
  assert.deepEqual(exact, [{ misread: original.title, spelling: '방문재활-홍천' }]);
  assert.equal(getSpellingSuggestion(original, exact), '방문재활-홍천');
  for (const [observed, expected] of [
    ['방문재활-흥천', '방문재활-홍천'],
    ['방문재활 (흥천) ③', '방문재활 (홍천) ③'],
    ['방문재활 흥천', '방문재활 홍천'],
  ]) {
    const item = row(observed);
    const proposals = hints(photo(item), visitMemory);
    assert.deepEqual(proposals, [{ misread: observed, spelling: expected, kind: 'contextual' }]);
    assert.equal(getSpellingSuggestion(item, proposals), expected);
  }
  for (const title of ['녹천', '흥천', '방문운동-흥천', '지역방문재활-흥천', '방문재활-동천', '방문재활-춘천', '방문재활-횡천', '방문재활-황천', '방문재활/흥천', '방문재활\n흥천']) {
    assert.deepEqual(hints(photo(row(title)), visitMemory), [], title);
  }
});

test('contextual short edits need a raw literal at the same anchor and cannot change a marked person', () => {
  const visitMemory = [pin('방문재활-녹천', '방문재활-홍천')];
  const verified = row('방문재활-흥천');
  const proposals = hints(photo(verified), visitMemory);
  for (const overrides of [{ source_text: '방문재활-흥 천' }, { source_text: '정기회의-흥천' }, { person_labels: ['흥천'] }]) {
    const item = row(verified.title, overrides);
    assert.deepEqual(hints(photo(item), visitMemory), []);
    assert.equal(getSpellingSuggestion(item, proposals), undefined);
  }
});

test('fuzzy requires complete token, three leading Hangul characters, and corroborating source', () => {
  for (const line of ['정문재한 프로그램', '방문대한 프로그램', '방문재끓 프로그램', '방문재한프로그램', '방문재활 프로그램']) {
    assert.deepEqual(hints(photo(row(line))), [], line);
  }
  assert.deepEqual(hints(photo(row('방문재한', { source_text: '방문 건강행사' }))), []);
  assert.deepEqual(hints(photo(row('방문재한 방문재한'))), [], 'multiple possible change locations stay ambiguous');
  assert.deepEqual(hints(photo(row('자립재한')), [pin('기립재난', '기립재활')]), [], 'no phonetic replacement without identical leading context');
});

test('multiple possible contextual corrections are ignored; exact spelling takes priority', () => {
  const ambiguous = [...dictionary, pin('방문재날', '방문재한')];
  assert.deepEqual(hints(photo(row('방문재날')), ambiguous), [{ misread: '방문재날', spelling: '방문재한' }]);
  assert.deepEqual(hints(photo(row('방문재남')), [...dictionary, pin('방문재날', '방문재할')]), []);
  assert.equal(getSpellingSuggestion(row('방문재한'), [
    { misread: '방문재한', spelling: '방문재활', kind: 'contextual' },
    { misread: '방문재한', spelling: '방문재학', kind: 'contextual' },
  ]), undefined);
});

test('does not suggest changed people, leave labels, digits, times, dates or arbitrary rewrites', () => {
  for (const [before, after] of [
    ['방문재난 ③', '방문재활 ④'],
    ['방문재난 09:30', '방문재활 10:30'],
    ['12월 3일 방문재난', '12월 4일 방문재활'],
    ['십오일 방문재활', '십구일 방문재활'],
    ['김민수 상담', '김민서 상담'],
    ['홍보 간담회', '지역 의료지원 방문'],
  ]) {
    assert.deepEqual(hints(photo(row(before)), [pin(before, after)]), [], before);
  }
  assert.deepEqual(hints(photo(row('방문재난', { person_labels: ['방문재난'] }))), []);
  assert.deepEqual(hints(photo(row('방문재한', { person_labels: ['방문재한'] }))), []);
  assert.deepEqual(hints(photo(row('방문재난', { schedule_type: 'leave' }))), []);
  assert.equal(getSpellingSuggestion(row('방문재한 ③'), [{ misread: '방문재한 ③', spelling: '방문재활 ④', kind: 'contextual' }]), undefined);
  assert.equal(getSpellingSuggestion(row('방문재난'), [{ misread: '방문재난', spelling: '방문재활' }]), '방문재활');
  assert.equal(getSpellingSuggestion(row('방문재난 프로그램'), [{ misread: '방문재난', spelling: '방문재활' }]), undefined, 'exact model hints are broader than whole-title manual proposals');
});
