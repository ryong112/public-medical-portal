/* eslint-disable @typescript-eslint/no-require-imports -- Verify reader labels without a browser or production data. */
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const modules = new Map();
function load(relative) {
  if (modules.has(relative)) return modules.get(relative);
  const source = readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const current = { exports: {} };
  vm.runInNewContext(compiled, { module: current, exports: current.exports, require: name => {
    if (!name.startsWith('.') && !name.startsWith('@/')) return require(name);
    const base = name.startsWith('@/') ? name.slice(2) : path.join(path.dirname(relative), name);
    const file = [base, `${base}.ts`, `${base}.tsx`].find(candidate => existsSync(path.join(__dirname, '..', candidate)));
    return load(file);
  } });
  modules.set(relative, current.exports);
  return current.exports;
}
const dashboard = load('lib/dashboard-schedules.ts');
const kiosk = load('lib/kiosk-schedules.ts');
const annual = load('lib/annual-leave-part.ts');
const category = load('lib/schedule-category.ts');

function calendarHelpers() {
  const file = path.join(__dirname, '..', 'app/page.tsx');
  const syntax = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const wanted = new Set(['formatScheduleTitle', 'getCalendarScheduleTypeLabel']);
  const declarations = [];
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && wanted.has(node.name.text)) declarations.push(`const ${node.name.text} = ${node.initializer.getText(syntax)};`);
    ts.forEachChild(node, visit);
  };
  visit(syntax);
  assert.equal(declarations.length, 2);
  const current = { exports: {} };
  const source = `${declarations.join('\n')} module.exports = { formatScheduleTitle, getCalendarScheduleTypeLabel };`;
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(compiled, { module: current, exports: current.exports, ...annual, ...category,
    getAbsenceTypeLabel: dashboard.getAbsenceTypeLabel,
    formatCalendarLeaveTitle: load('lib/leave-schedule-title.ts').formatCalendarLeaveTitle,
  });
  return current.exports;
}
const calendar = calendarHelpers();

test('dashboard and kiosk label explicit annual half days without changing their stored subtype', () => {
  for (const [title, label] of [['오전반차) 김직원', '오전반차'], ['오후 반차） 이직원', '오후반차'], ['휴가) 오후반차) 박직원', '오후반차']]) {
    const schedule = { title, absence_type: 'annual' };
    assert.equal(dashboard.getAbsenceTypeLabel(schedule), label);
    assert.equal(kiosk.getKioskAbsenceLabel(schedule), label);
    assert.equal(schedule.absence_type, 'annual');
  }
  for (const reader of [dashboard.getAbsenceTypeLabel, kiosk.getKioskAbsenceLabel]) {
    assert.equal(reader({ title: '오전반차 안내회의', absence_type: 'annual' }), '연차');
    assert.equal(reader({ title: '오후반차) 김직원', absence_type: 'early_am' }), '오전 조퇴');
    assert.equal(reader({ title: '오전반차) 김직원', absence_type: 'outing' }), '외출');
  }
});

test('calendar titles have only one half-day caption and matching detail badges', () => {
  const person = 'Jose\u0301';
  for (const [title, expected] of [[`오전반차) ${person}`, `오전반차 · ${person}`], [`휴가) 오전반차) ${person}`, `오전반차 · ${person}`], [`오후 반차） ${person}`, `오후반차 · ${person}`]]) {
    const schedule = { title, schedule_type: 'leave', absence_type: 'annual' };
    assert.equal(calendar.formatScheduleTitle(schedule), expected);
    assert.equal(calendar.getCalendarScheduleTypeLabel(schedule), expected.startsWith('오전') ? '오전반차' : '오후반차');
  }
  assert.equal(calendar.formatScheduleTitle({ title: '김직원', schedule_type: 'leave', absence_type: 'annual' }), '연차 · 김직원');
  assert.equal(calendar.getCalendarScheduleTypeLabel({ title: '김직원', schedule_type: 'leave', absence_type: 'annual' }), '연차');
  assert.equal(calendar.getCalendarScheduleTypeLabel({ title: '기관회의', schedule_type: 'meeting' }), '회의');
  assert.equal(calendar.formatScheduleTitle({ title: '회의) 기관회의', schedule_type: 'meeting' }), '회의 · 기관회의');
  assert.equal(calendar.formatScheduleTitle({ title: '출장 보고서', schedule_type: 'internal' }), '내부일정 · 출장 보고서');
});

test('kiosk separates half-day labels from people while preserving ordinary title text', () => {
  assert.equal(kiosk.cleanKioskTitle('오전반차) 김직원'), '김직원');
  assert.equal(kiosk.cleanKioskTitle('휴가) 오후반차) 이직원'), '이직원');
  assert.equal(kiosk.cleanKioskTitle('회의) 오전반차) 제도 안내'), '오전반차) 제도 안내');
  assert.equal(kiosk.cleanKioskTitle('오전반차 관련 협의'), '오전반차 관련 협의');
});

test('leave draft chips display the half label once next to the unchanged person name', () => {
  const LeaveBatchDrafts = load('app/components/leave-batch-drafts.tsx').default;
  const html = renderToStaticMarkup(React.createElement(LeaveBatchDrafts, {
    items: [
      { title: '오전반차) 김직원', date: '2026-12-03', absenceType: 'annual' },
      { title: '휴가) 오후반차) 이직원', date: '2026-12-04', absenceType: 'annual' },
      { title: '박직원', date: '2026-12-05', absenceType: 'annual' },
    ], activeIndex: 0, onSelect: () => {}, onRemove: () => {},
  }));
  assert.match(html, /aria-label="1번째 휴가 선택, 오전반차 김직원,/u);
  assert.match(html, /aria-label="2번째 휴가 선택, 오후반차 이직원,/u);
  assert.match(html, /aria-label="3번째 휴가 선택, 연차 박직원,/u);
  assert.doesNotMatch(html, /연차 오전반차|연차 오후반차|오전반차 오전반차|오후반차 오후반차/u);
});
