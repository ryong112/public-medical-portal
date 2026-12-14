/* eslint-disable @typescript-eslint/no-require-imports -- TypeScript fixtures for the Node test runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const source = readFileSync(path.join(__dirname, '..', 'lib', 'document-folder.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
} });
const helpers = {};
vm.runInNewContext(outputText, { exports: helpers });
const { documentMatches, documentType, folderDocuments, sortDocuments, validateCategoryName } = helpers;

test('folders keep years, parentheses and legacy names separate', () => {
  const records = ['26년 팀회의', '2026년 팀회의', '25년 팀회의', '26년 팀회의(별첨)', '팀회의', '일반', null, undefined].map((category) => ({ category }));
  for (const record of records.slice(0, 6)) assert.deepEqual(folderDocuments(records, record.category), [record]);
  assert.deepEqual(folderDocuments(records, '전체'), records);
});

test('prevent ambiguous category names while allowing a rename on the same ID', () => {
  const categories = [{ id: 5, name: '지원팀 NAS' }];
  assert.equal(validateCategoryName(' 지원팀 NAS ', categories, 5), '지원팀 NAS');
  assert.equal(validateCategoryName(' 지원팀(회의) ', categories), '지원팀(회의)');
  for (const invalid of ['전체', ' ', '지원팀 nas'.normalize('NFD'), '팀\t자료', '가'.repeat(201)]) {
    assert.throws(() => validateCategoryName(invalid, categories));
  }
});

test('Korean search accepts mixed spacing, prefixes, punctuation, normalized Unicode and owner', () => {
  const match = documentMatches('김담당 지역 재활 pDf');
  assert.equal(match('지역_재활.ＰＤＦ'.normalize('NFD'), '방문 일정', '김 담당'), true);
  assert.equal(match('지역-재활.pdf', '방문 일정', '이 담당'), false);
  assert.equal(documentMatches('')('미분류'), true);
});

test('recognize common office formats without misclassifying double extensions', () => {
  for (const [file, label] of [
    ['안건.HWPX', '한글'], ['목록.csv', '엑셀'], ['현황.Xlsm', '엑셀'], ['자료.PDF', 'PDF'],
    ['확대간부회의.ppt', 'PPT'], ['회의.자료.PpTx', 'PPT'], ['발표.PPTM', 'PPT'],
    ['발표.pps', 'PPT'], ['발표.PPSX', 'PPT'], ['발표.ppsm', 'PPT'],
    ['발표.ppt.zip', '기타'], ['결과.pptx.pdf', 'PDF'], ['ppt', '기타'],
    ['방문.heic', '이미지'], ['자료.pdf.zip', '기타'], ['사진', '기타'],
  ]) assert.equal(documentType(file), label);
});

test('all sort modes preserve source order and put unknown dates and sizes last', () => {
  const docs = [
    { name: '문서2', size: null, created_at: 'invalid' }, { name: '문서10', size: 300, created_at: '2026-01-01' },
    { name: '문서1', size: 20, created_at: '2026-09-08' },
  ];
  const original = docs.slice();
  const order = (key) => Array.from(sortDocuments(docs, key), (file) => original.indexOf(file));
  assert.deepEqual(order('recent'), [2, 1, 0]);
  assert.deepEqual(order('old'), [1, 2, 0]);
  assert.deepEqual(order('size'), [1, 2, 0]);
  assert.deepEqual(order('name'), [2, 0, 1]);
  assert.deepEqual(docs, original);
});
