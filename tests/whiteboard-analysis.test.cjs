/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the Deno helper with Node's existing test runner and installed TypeScript compiler. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const dir = path.join(__dirname, '..', 'supabase', 'functions', 'analyze-whiteboard');
const load = (name, imports = {}) => {
  const exports = {};
  const code = ts.transpileModule(readFileSync(path.join(dir, name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, Date, Map, Set, JSON, require: (id) => {
    assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
    return imports[id];
  } });
  return exports;
};
const { normalizePhotoAnalysis, relevantSpellingHints, reconcilePhotoAnalyses, flagColorDisagreements, validDate, buildPhotoPrompt, buildPhotoReviewPrompt, withSpellingReviewSuggestions } = load('analysis.ts', {
  './title.ts': load('title.ts'),
  './spelling.ts': load('spelling.ts'),
  './wrapped-lines.ts': load('wrapped-lines.ts'),
});
const row = (overrides = {}) => ({
  title: '정책결정회의', date: '2026-11-04', end_date: null,
  start_time: null, end_time: null, absence_type: 'annual',
  source_text: '4 정책결정회의', ink_color: 'blue', color_confidence: 0.95,
  is_urgent: false, confidence: 0.9, warnings: [], ...overrides,
});
const photo = (schedules = [row()], overrides = {}) => ({
  visible_months: [{ month: '2026-11', evidence: '2026년 11월' }],
  visible_schedule_count: schedules.length, schedules, analysis_warnings: [], ...overrides,
});

test('visible ink controls category even when the title suggests a meeting or old category suggests a trip', () => {
  for (const ink_color of ['blue', 'cyan']) {
    const analysis = normalizePhotoAnalysis(photo([row({ ink_color, schedule_type: 'business_trip' })]));
    assert.equal(analysis.schedules[0].schedule_type, 'internal');
    assert.equal(relevantSpellingHints(analysis, [{
      ai_title: '정책결정회의', corrected_title: '정책결정회의',
      ai_schedule_type: 'internal', corrected_schedule_type: 'business_trip',
    }]).length, 0);
  }
  for (const [ink_color, category] of [['red', 'meeting'], ['purple', 'meeting'], ['green', 'business_trip'], ['orange', 'leave']]) {
    assert.equal(normalizePhotoAnalysis(photo([row({ ink_color })])).schedules[0].schedule_type, category);
  }
});

test('red and purple stars are not urgent, even when the model suggests urgency', () => {
  for (const ink_color of ['red', 'purple', 'magenta']) {
    const result = normalizePhotoAnalysis(photo([row({ ink_color, source_text: '★중요 간담회★', is_urgent: true })])).schedules[0];
    assert.equal(result.schedule_type, 'meeting');
    assert.equal(result.is_urgent, false);
  }
});

test('dated short absence marks win over the ink colour, preserve the label and never fabricate a range', () => {
  const result = normalizePhotoAnalysis(photo([
    row({ title: '', source_text: '15 휴-슬', date: '2026-12-15', end_date: '2026-12-18', ink_color: 'red', is_urgent: true }),
    row({ title: '연차-희', source_text: '18연 - 희', date: '2026-12-18', ink_color: 'unknown' }),
    row({ title: '휴가 사용 안내 회의', source_text: '18 휴가 사용 안내 회의', date: '2026-12-18', ink_color: 'purple' }),
  ], { visible_months: [{ month: '2026-12', evidence: '12월' }] })).schedules;
  assert.deepEqual(Array.from(result, (item) => [item.title, item.date, item.schedule_type, item.end_date, item.is_urgent]), [
    ['휴가', '2026-12-15', 'leave', null, false], ['연차', '2026-12-18', 'leave', null, false],
    ['휴가 사용 안내 회의', '2026-12-18', 'meeting', null, false],
  ]);
  assert.deepEqual(Array.from(result[0].person_labels), ['슬']);
  assert.deepEqual(Array.from(result[1].person_labels), ['희']);
  assert.equal(result[0].source_text, '15 휴-슬');
});

test('unions four date cells with identical bottom-edge memos without retaining stale missing-count messages', () => {
  const dec = { visible_months: [{ month: '2026-12', evidence: '12월' }], visible_schedule_count: 4 };
  const leave = (day) => row({ title: '휴가', source_text: '휴-슬', date: `2026-12-${day}`, ink_color: 'red' });
  const result = reconcilePhotoAnalyses(
    normalizePhotoAnalysis(photo([leave(15), leave(17)], dec)),
    normalizePhotoAnalysis(photo([leave(16), leave(17), leave(18), leave(18)], dec)),
  );
  assert.deepEqual(Array.from(result.schedules, (item) => item.date), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
  assert.ok(result.schedules.every((item) => item.schedule_type === 'leave' && item.end_date === null));
  assert.equal(result.visible_schedule_count, 4);
  assert.match(result.schedules[0].warnings.join(' '), /첫 판독에만/u);
  assert.match(result.schedules[1].warnings.join(' '), /재검수에서 추가로/u);
  assert.doesNotMatch(result.analysis_warnings.join(' '), /빠진 일정/u);
});

test('the same date and raw evidence with conflicting times produces one flagged row', () => {
  const result = reconcilePhotoAnalyses(
    normalizePhotoAnalysis(photo([row({ start_time: '11:00', end_date: '2026-11-06', confidence: 0.94 })])),
    normalizePhotoAnalysis(photo([row({ start_time: '12:00', end_date: '2026-11-08', confidence: 0.55 })])),
  );
  assert.equal(result.schedules.length, 1);
  assert.equal(result.schedules[0].start_time, '11:00');
  assert.equal(result.schedules[0].end_date, '2026-11-06');
  assert.equal(result.schedules[0].requires_confirmation, true);
  assert.match(result.schedules[0].warnings.join(' '), /시간 또는 종료일이 다르게/u);
});

test('keeps separately timed or separately named same-date entries with similarly cleaned titles', () => {
  const early = row({ start_time: '10:00', source_text: '10:00 정책결정회의' });
  const late = row({ start_time: '16:00', source_text: '16:00 정책결정회의' });
  const firstLeave = row({ title: '휴가', source_text: '휴-슬', ink_color: 'red' });
  const secondLeave = row({ title: '휴가', source_text: '휴-희', ink_color: 'red' });
  const result = reconcilePhotoAnalyses(
    normalizePhotoAnalysis(photo([early, late, firstLeave])),
    normalizePhotoAnalysis(photo([late, secondLeave, early])),
  );
  assert.equal(result.schedules.length, 4);
  assert.equal(new Set(result.schedules.map((item) => item.source_text)).size, 4);
});

test('ambiguous dates can be restored only when the source line is unique across both readings', () => {
  const lead = row({ source_text: '휴-슬', title: '휴가', ink_color: 'red' });
  const corrected = row({ date: '2026-11-18', source_text: '휴-슬', title: '휴가', ink_color: 'red' });
  const unknown = normalizePhotoAnalysis(photo([row({ ...lead, date: null })]));
  const recovered = reconcilePhotoAnalyses(unknown, normalizePhotoAnalysis(photo([corrected])));
  assert.equal(recovered.schedules.length, 1);
  assert.equal(recovered.schedules[0].date, '2026-11-18');
  assert.doesNotMatch(recovered.schedules[0].warnings.join(' '), /날짜를 확인/u);
  const ambiguous = reconcilePhotoAnalyses(unknown, normalizePhotoAnalysis(photo([lead, corrected])));
  assert.deepEqual(Array.from(ambiguous.schedules, (item) => item.date), ['2026-11-04', '2026-11-18', null]);
});

test('ambiguous blue-green ink does not become a business trip automatically', () => {
  for (const [ink_color, color_confidence] of [['teal', 0.95], ['unknown', 1], ['green', 0.5]]) {
    const result = normalizePhotoAnalysis(photo([row({ ink_color, color_confidence })])).schedules[0];
    assert.equal(result.schedule_type, 'unclassified');
    assert.match(result.warnings.join(' '), /색상/u);
  }
});

test('cross-pass blue-green disagreements require confirmation in either direction', () => {
  for (const [before, after] of [['blue', 'green'], ['green', 'cyan']]) {
    const initial = normalizePhotoAnalysis(photo([row({ ink_color: before })]));
    const reviewed = normalizePhotoAnalysis(photo([row({ ink_color: after })]));
    const result = flagColorDisagreements(initial, reviewed).schedules[0];
    assert.equal(result.schedule_type, 'unclassified');
    assert.ok(result.color_confidence <= 0.7);
    assert.match(result.warnings.join(' '), /파란색과 초록색/u);
    assert.equal(result.requires_confirmation, true);
  }
});

test('consistent blue ink remains internal after verification', () => {
  const initial = normalizePhotoAnalysis(photo());
  const reviewed = normalizePhotoAnalysis(photo([row({ ink_color: 'cyan' })]));
  assert.equal(flagColorDisagreements(initial, reviewed).schedules[0].schedule_type, 'internal');
});

test('a next-month date outside the photo evidence is cleared for manual confirmation', () => {
  const result = normalizePhotoAnalysis(photo([row({ date: '2026-12-04' })])).schedules[0];
  assert.equal(result.date, null);
  assert.match(result.warnings.join(' '), /2026-12-04/u);
  const actualNextMonth = normalizePhotoAnalysis(photo([row({ date: '2026-12-04' })], {
    visible_months: [{ month: '2026-12', evidence: '2026년 12월' }],
  }));
  assert.equal(actualNextMonth.schedules[0].date, '2026-12-04');
});

test('four distinct schedules written in the same date cell remain four schedules', () => {
  const schedules = ['정책결정회의', '방문재활', '의료지원', '홍천 출장'].map((title) => row({ title, source_text: `4 ${title}` }));
  const result = normalizePhotoAnalysis(photo(schedules));
  assert.equal(result.schedules.length, 4);
  assert.equal(new Set(result.schedules.map((item) => item.title)).size, 4);
  assert.equal(result.visible_schedule_count, 4);
});

test('missing visual source does not create a photo event', () => {
  const result = normalizePhotoAnalysis(photo([row({ source_text: '' })]));
  assert.equal(result.schedules.length, 0);
  assert.match(result.analysis_warnings.join(' '), /빠진 일정/u);
});

test('a photo count larger than extracted rows is visibly flagged', () => {
  const result = normalizePhotoAnalysis(photo([row()], { visible_schedule_count: 4 }));
  assert.match(result.analysis_warnings.join(' '), /4건/u);
  assert.match(result.analysis_warnings.join(' '), /직접 추가/u);
});

test('invalid and ambiguous dates or times stay empty rather than rolling into another month', () => {
  for (const date of ['', '2026-02-29', '2026-02-30', '2026-13-01', '0000-01-01']) assert.equal(validDate(date), null, date);
  assert.equal(validDate('2028-02-29'), '2028-02-29');
  const result = normalizePhotoAnalysis(photo([row({ start_time: '24:00', end_time: '09:60', end_date: '2026-11-03' })])).schedules[0];
  assert.equal(result.start_time, null);
  assert.equal(result.end_time, null);
  assert.equal(result.end_date, null);
});

test('only relevant unambiguous spelling hints reach verification; dates, categories and historical events do not', () => {
  const analysis = normalizePhotoAnalysis(photo([row({ title: '방문재난', source_text: '4 방문재난' })]));
  const hints = relevantSpellingHints(analysis, [
    { ai_title: '방문재난', corrected_title: '방문재활', source_text: '2026-12-04 방문재활', ai_schedule_type: 'business_trip', corrected_schedule_type: 'internal' },
    { ai_title: '다음달회의', corrected_title: '다음 달 회의', source_text: '2026-12-15 다음달회의' },
  ]);
  assert.equal(JSON.stringify(hints), JSON.stringify([{ misread: '방문재난', spelling: '방문재활' }]));
  assert.equal(relevantSpellingHints(analysis, [
    { ai_title: '방문재난', corrected_title: '방문재활' },
    { ai_title: '방문재난', corrected_title: '방문재단' },
  ]).length, 0);
});

test('the image month takes precedence and prompt prohibits inventing future recurrence rows', () => {
  const prompt = buildPhotoPrompt('2026-11-03', '2026-11');
  assert.match(prompt, /사진에 적힌 월이 기준 월보다 우선/u);
  assert.match(prompt, /반복 확장하지 마십시오/u);
  assert.match(prompt, /4개 일정은 반드시 4개 항목/u);
  assert.match(prompt, /아래쪽 표선 바로 위/u);
  assert.match(prompt, /칸마다 별도의 하루 일정/u);
  assert.match(prompt, /is_urgent는 항상 false/u);
  const review = buildPhotoReviewPrompt('2026-11-03', '2026-11', normalizePhotoAnalysis(photo()), [{ misread: '방문재난', spelling: '방문재활' }]);
  assert.match(review, /작은 휴가·연차 약어를 독립적으로/u);
  assert.match(review, /<1차 날짜별 건수>\{"2026-11-04":1\}/u);
  assert.match(review, /방문재활/u);
});

test('photo names are separated from titles while source, region and session numbers remain intact', () => {
  const original = '방문재활(홍천) ③-희,예';
  const result = normalizePhotoAnalysis(photo([row({ title: original, source_text: original, person_labels: ['희', '예'] })])).schedules[0];
  assert.equal(result.title, '방문재활(홍천) ③');
  assert.equal(result.source_text, original);
  assert.deepEqual(Array.from(result.person_labels), ['희', '예']);
  assert.equal(normalizePhotoAnalysis(photo([row({ title: '학교적응-강릉', person_labels: ['강릉'] })])).schedules[0].title, '학교적응-강릉');
  const prompt = buildPhotoPrompt('2026-11-13', '2026-11');
  assert.match(prompt, /회기 숫자·③ 기호·지역·기관명은 반드시 그대로/u);
  assert.match(prompt, /팀원 ID·참석자를 추정하거나 자동 배정하지 않습니다/u);
});

test('a split vs wrapped reading reconciles to one item without a missing-count warning', () => {
  const first = row({ title: '학교적응', source_text: '학교적응', cell_line: 1 });
  const second = row({ title: '지원 프로그램 양구 3회기', source_text: '지원 프로그램 양구 3회기', cell_line: 2 });
  const split = normalizePhotoAnalysis(photo([first, second]));
  const combined = normalizePhotoAnalysis(photo([row({ title: '학교적응 지원 프로그램 양구 3회기',
    source_text: `${first.source_text}\n${second.source_text}`, cell_line: 1, line_layout: 'wrapped' })]));
  for (const [a, b] of [[split, combined], [combined, split]]) {
    const result = reconcilePhotoAnalyses(a, b);
    assert.equal(result.schedules.length, 1);
    assert.equal(result.visible_schedule_count, 1);
    assert.equal(result.schedules[0].title, '학교적응 지원 프로그램 양구 3회기');
    assert.doesNotMatch(result.analysis_warnings.join(' '), /빠진 일정/u);
  }
});

test('matching split readings with a visual continuation cue preserve a single two-row review choice', () => {
  const first = row({ title: '현장 평가', source_text: '현장 평가', cell_line: 1 });
  const second = row({ title: '사전 준비', source_text: '사전 준비', cell_line: 2 });
  const a = normalizePhotoAnalysis(photo([first, second]));
  const b = normalizePhotoAnalysis(photo([first, { ...second, continues_previous: true, line_layout: 'uncertain' }]));
  const result = reconcilePhotoAnalyses(a, b);
  assert.equal(result.schedules.length, 2);
  assert.equal(result.schedules[0].wrap_choice.group_key, result.schedules[1].wrap_choice.group_key);
  assert.equal(result.schedules[0].wrap_choice.part, 'first');
  assert.equal(result.schedules[1].wrap_choice.part, 'second');
  assert.ok(result.schedules.every((item) => item.requires_confirmation));
  assert.ok(reconcilePhotoAnalyses(a, a).schedules.every((item) => !item.wrap_choice));
});

test('a learned spelling can replace only the anchored raw line independently confirmed on the photo', () => {
  const old = '방문재활-흥천';
  const known = '방문재활-홍천';
  const hints = [{ misread: old, spelling: known, kind: 'contextual' }];
  const first = row({ title: old, source_text: old, start_time: '11:00', cell_line: 1 });
  const second = row({ title: known, source_text: known, start_time: '11:00', cell_line: 1 });
  const a = normalizePhotoAnalysis(photo([first]));
  const run = (changes) => reconcilePhotoAnalyses(a, normalizePhotoAnalysis(photo([{ ...second, ...changes }])), hints);
  const verified = run({ spelling_review: 'confirmed' });
  assert.equal(verified.schedules.length, 1);
  assert.equal(verified.schedules[0].title, known);
  assert.equal(verified.schedules[0].start_time, '11:00');
  const unclear = run({ spelling_review: 'unclear' });
  assert.equal(unclear.schedules.length, 1);
  assert.equal(unclear.schedules[0].title, old);
  assert.equal(run({ spelling_review: 'confirmed', cell_line: 2 }).schedules.length, 2);
  assert.equal(run({ spelling_review: 'confirmed', start_time: '14:00' }).schedules.length, 2);

  const fromMemory = relevantSpellingHints(a, [{ ai_title: '방문재활-녹천', corrected_title: known }]);
  assert.equal(withSpellingReviewSuggestions(unclear, fromMemory).schedules[0].spelling_suggestion, known);
  assert.equal(withSpellingReviewSuggestions(unclear, fromMemory).schedules[0].title, old);
  const distinct = normalizePhotoAnalysis(photo([first, { ...second, start_time: '14:00', cell_line: 2 }]));
  assert.ok(withSpellingReviewSuggestions(distinct, fromMemory).schedules.every((item) => !item.spelling_suggestion));
});
