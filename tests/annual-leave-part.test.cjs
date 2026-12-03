/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TypeScript helper tests. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const source = readFileSync(path.join(__dirname, '..', 'lib/annual-leave-part.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const loaded = { exports: {} };
new Function('module', 'exports', code)(loaded, loaded.exports);
const { ANNUAL_LEAVE_PRESETS, getHalfDayPart, stripHalfDayPrefix, buildAnnualLeaveTitle } = loaded.exports;

test('annual leave presets define the requested labels and exact work-hour ranges', () => {
  assert.deepEqual(ANNUAL_LEAVE_PRESETS, {
    full: { label: '연차', prefix: '휴가', start_time: '09:00', end_time: '18:00' },
    am: { label: '오전반차', prefix: '오전반차', start_time: '09:00', end_time: '12:00' },
    pm: { label: '오후반차', prefix: '오후반차', start_time: '13:00', end_time: '18:00' },
  });
});

test('recognition accepts only a leading explicit half-day label and delimiter', () => {
  for (const title of ['오전반차) 김민수', ' 오전 반차 ） 김민수 ', '오전반차-김민수', '오전 반차:김민수', '오전반차：김민수', '오전반차·김민수', '오전반차—김민수']) assert.equal(getHalfDayPart(title), 'am', title);
  for (const title of ['오후반차) 이지영', '오후 반차）이지영', '오후반차-이지영', '오후반차: 이지영', '오후반차−이지영']) assert.equal(getHalfDayPart(title), 'pm', title);
});

test('ordinary words, names, logs and mid-title mentions never become half-day flags', () => {
  for (const title of ['', '김민수', '오전반차', '오후반차', '오전반차 김민수', '오전반차자) 김민수', '오후반차장) 이지영', '회의) 오전반차 안내', '반차) 오전 회의', '2026-12-03 오후반차) 김민수', '[변경이력] 오전반차) 김민수', '휴가) 오전반차) 김민수', '오전반차 로고 디자인']) assert.equal(getHalfDayPart(title), null, title);
});

test('half-only stripping leaves annual captions, interior punctuation and spacing intact', () => {
  assert.equal(stripHalfDayPrefix('오전반차) José  García · 진료(확인)'), 'José  García · 진료(확인)');
  assert.equal(stripHalfDayPrefix('오후반차-김민수, 이지영'), '김민수, 이지영');
  assert.equal(stripHalfDayPrefix('오전반차) 오후 반차） 김민수'), '김민수');
  assert.equal(stripHalfDayPrefix('휴가) 김민수'), '휴가) 김민수');
  assert.equal(stripHalfDayPrefix('회의) 오후반차 관련 설명'), '회의) 오후반차 관련 설명');
});

test('building persists exactly one selected half-day prefix and is idempotent', () => {
  assert.equal(buildAnnualLeaveTitle('김민수', 'am'), '오전반차) 김민수');
  assert.equal(buildAnnualLeaveTitle('김민수', 'pm'), '오후반차) 김민수');
  assert.equal(buildAnnualLeaveTitle('오전반차) 김민수', 'pm'), '오후반차) 김민수');
  assert.equal(buildAnnualLeaveTitle('오전반차) 오후반차) 김민수', 'am'), '오전반차) 김민수');
  for (const part of ['full', 'am', 'pm']) {
    const once = buildAnnualLeaveTitle('José  García · 진료(확인)', part);
    assert.equal(buildAnnualLeaveTitle(once, part), once);
  }
});

test('a single clear annual caption is removed without deleting arbitrary title text', () => {
  assert.equal(buildAnnualLeaveTitle('휴가) 김민수', 'am'), '오전반차) 김민수');
  assert.equal(buildAnnualLeaveTitle('연차） 이지영', 'pm'), '오후반차) 이지영');
  assert.equal(buildAnnualLeaveTitle('오전반차) 휴가) 김민수', 'full'), '김민수');
  assert.equal(buildAnnualLeaveTitle('휴가) 오후반차) 김민수', 'full'), '김민수');
  assert.equal(buildAnnualLeaveTitle('연차) 김민수', 'full'), '김민수');
  assert.equal(buildAnnualLeaveTitle('휴가 계획 확인', 'full'), '휴가 계획 확인');
  assert.equal(buildAnnualLeaveTitle('연차보고서 검토', 'am'), '오전반차) 연차보고서 검토');
  assert.equal(buildAnnualLeaveTitle('휴가) 연차) 김민수', 'full'), '연차) 김민수');
});

test('full-day conversion removes half-day encoding while preserving accented and decomposed names', () => {
  const name = 'Jose\u0301 García, 李  예림 (가정 사유)';
  assert.equal(buildAnnualLeaveTitle(`오후반차) ${name}`, 'full'), name);
  assert.equal(buildAnnualLeaveTitle(name, 'am'), `오전반차) ${name}`);
  assert.equal(buildAnnualLeaveTitle('  김민수  ', 'full'), '김민수');
});

test('empty titles and empty encoded captions never produce a prefix-only stored title', () => {
  for (const part of ['full', 'am', 'pm']) {
    for (const title of ['', '  \t\n', '오전반차)', '오후반차-', '휴가)', '연차）', '휴가) 오전반차)']) assert.equal(buildAnnualLeaveTitle(title, part), '', `${part}: ${title}`);
  }
});
