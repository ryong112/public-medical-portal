/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the TypeScript archive helper with Node's test runner. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const JSZip = require('jszip');

const source = readFileSync(path.join(__dirname, '..', 'lib', 'document-archive.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020,
} }).outputText;
const helpers = {};
vm.runInNewContext(compiled, { exports: helpers, require, AbortController, Error });
const cleanup = {};
vm.runInNewContext(ts.transpileModule(readFileSync(path.join(__dirname, '..', 'lib', 'yearly-document-cleanup.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: cleanup });
const { createDocumentArchive, documentSnapshot } = helpers;
const fixture = (name, index) => ({ name, id: index, url: 'file-' + index, category: '26년 팀회의', size: 123 });

test('a backup remains valid after sorting, and changes when any backed up field or row changes', () => {
  const files = ['회의.pdf', '회의.hwp'].map(fixture);
  const version = documentSnapshot(files);
  assert.equal(documentSnapshot([...files].reverse()), version);
  assert.notEqual(documentSnapshot([...files, files[0]]), version);
  assert.notEqual(documentSnapshot(files.slice(1)), version);
  for (const change of [{ id: 2 }, { name: '회의1.pdf' }, { url: 'replacement' }, { category: '25년 팀회의' }, { size: 0 },
    { version_no: 2 }, { created_at: '2026-12-31T15:00:00Z' }]) {
    assert.notEqual(documentSnapshot([{ ...files[0], ...change }, files[1]]), version);
  }
});

test('ZIP keeps every byte when duplicate names, prefixes, separators and case collide on Windows', async () => {
  const files = ['002_a.pdf', 'a.pdf', 'A.PDF', 'a (2).pdf', 'a.pdf', '회의/자료.hwp', '회의_자료.hwp',
    '회의_자료.hwp'.normalize('NFD'), 'CON', 'nul.xls', '...', '문서', '통계'.repeat(126) + '.xlsx'].map(fixture);
  const blob = await createDocumentArchive(files, async (url) => new Blob([url]));
  assert.equal(blob.type, 'application/zip');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
  const names = Object.keys(zip.files);
  assert.equal(names.length, files.length);
  assert.equal(new Set(names.map((name) => name.normalize('NFC').toLowerCase())).size, files.length);
  assert.ok(names.every((name) => !/[\\/]/u.test(name) && !/[. ]$/u.test(name) && name.length <= 255));
  assert.ok(!names.includes('CON') && !names.includes('nul.xls'));
  assert.equal(await zip.file('a.pdf').async('string'), 'file-1');
  const contents = await Promise.all(names.map((name) => zip.file(name).async('string')));
  assert.deepEqual(contents.sort(), files.map((file) => file.url).sort());
});

test('limits downloads to three and reports one progress event per completed file', async () => {
  const files = Array.from({ length: 11 }, (_, index) => fixture('회의.pdf', index));
  let active = 0;
  let peak = 0;
  const progress = [];
  await createDocumentArchive(files, async (url) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return new Blob([url]);
  }, { onProgress: (done, total) => progress.push([done, total]) });
  assert.equal(peak, 3);
  assert.deepEqual(progress, files.map((_, index) => [index + 1, files.length]));
});

test('errors identify the failed file, abort other requests and never deliver a partial ZIP', async () => {
  const files = ['첫째', '오류문서', '셋째', '시작 금지'].map(fixture);
  const started = [];
  const aborted = [];
  await assert.rejects(createDocumentArchive(files, async (url, signal) => {
    started.push(url);
    if (url === 'file-1') throw new Error('연결 오류');
    return new Promise((_, reject) => signal.addEventListener('abort', () => {
      aborted.push(url);
      reject(signal.reason);
    }));
  }), /오류문서.*연결 오류/);
  assert.deepEqual(started, ['file-0', 'file-1', 'file-2']);
  assert.deepEqual(aborted, ['file-0', 'file-2']);
});

test('aborting before, during, and at the end of downloads never yields a ZIP', async () => {
  const files = ['회의', '회의록', '회의요약', '다음'].map(fixture);
  for (const when of ['before', 'during', 'after']) {
    const controller = new AbortController();
    let started = 0;
    if (when === 'before') controller.abort();
    await assert.rejects(createDocumentArchive(files, async (url, signal) => {
      started++;
      if (when === 'during') controller.abort();
      signal.throwIfAborted();
      return new Blob([url]);
    }, {
      signal: controller.signal,
      onProgress: (done, total) => { if (done === total) controller.abort(); },
    }), { name: 'AbortError' });
    assert.equal(started, when === 'before' ? 0 : when === 'during' ? 1 : files.length);
  }
});

test('rejects empty batches and archives exceeding ZIP limits before reading file bodies', async () => {
  await assert.rejects(createDocumentArchive([], assert.fail), /없습니다/);
  await assert.rejects(createDocumentArchive(Array(65535), assert.fail), /나누어/);
  await assert.rejects(createDocumentArchive(['large'].map(fixture), async () => ({
    size: 0xffffffff, arrayBuffer: assert.fail,
  })), /나누어/);
});

test('the recurring operating group is included even when other meetings have rolled over, with Seoul year boundaries', () => {
  const name = '공공어린이재활운영단(2주에 한 번)';
  const categories = [name, '27년 팀회의', '25년 공공어린이재활운영단', '공공어린이재활운영단(공유)', '공공어린이재활운영단 자료', '팀회의']
    .map((name, id) => ({ name, id }));
  const files = ['2025-12-31T14:59:59Z', '2025-12-31T15:00:00Z', '2026-12-31T14:59:59.999999Z',
    '2026-12-31T15:00:00Z', null, 'not a date'].map((created_at, i) => ({ ...fixture('보고.hwp', i), category: name, created_at }));
  files.push({ ...files[1], id: 55, category: '공공어린이재활운영단(공유)' });
  const targets = cleanup.yearlyCleanupTargets(categories, files, 2026);
  assert.equal(targets.length, 1);
  const [one] = targets;
  assert.equal(one.category, categories[0]);
  assert.equal(one.nextCategoryName, null);
  assert.equal(one.registrationYear, 2026);
  assert.equal(one.excluded, 4);
  assert.deepEqual(one.files.map(file => file.id), [1, 2]);
  const next = cleanup.yearlyCleanupTargets(categories, files, 2027);
  assert.deepEqual(next.at(-1).files.map(file => file.id), [3]);
});

test('operating group follows monthly meetings and explicitly dated folders keep the existing rollover rule', () => {
  const names = ['공공어린이재활운영단', '26년 월례회의', '26년 확대간부회의', '26년 정책결정회의', '26년 팀회의록', '26년 팀회의'];
  const targets = cleanup.yearlyCleanupTargets(names.map((name, id) => ({ name, id })), [], 2026);
  assert.deepEqual(targets.map(target => target.kind), ['team', 'minutes', 'policy', 'executives', 'monthly', 'children']);
  for (const name of ['공공 어린이 재활 운영단 (2주에 한 번)', '공공어린이재활운영단（2주에한번）']) {
    const [target] = cleanup.yearlyCleanupTargets([{ name, id: 1 }], [], 2026);
    assert.equal(target.nextCategoryName, null);
  }
  const folder = { id: 2, name: '2026년도 공공어린이재활운영단(2주에 한 번)' };
  const [dated] = cleanup.yearlyCleanupTargets([folder], [{ ...fixture('기록.hwp', 0), category: folder.name }], 2026);
  assert.equal(dated.files.length, 1);
  assert.equal(dated.nextCategoryName, '2027년도 공공어린이재활운영단(2주에 한 번)');
  assert.equal(dated.registrationYear, undefined);
});

test('a detached team label stays available after rollover while all five live reuploads stay separate', () => {
  const old = '26년도 팀회의(정책결정 주 월요일 10시)';
  const recurring = '공공어린이재활운영단(2주에 한 번)';
  const categories = ['27년 팀회의', '27년 팀회의록', '27년 정책결정회의', '27년 확대간부회의', '27년 월례회의', recurring]
    .map((name, id) => ({ name, id }));
  const oldFiles = Array.from({ length: 15 }, (_, id) => ({ ...fixture('안건.hwp', id), category: old }));
  const live = categories.filter(c => c.id !== 1).map(c =>
    ({ ...fixture('안건.hwp', 100 + c.id), category: c.name, created_at: '2026-12-30T02:30:00Z' }));
  const files = [...live, ...oldFiles];
  for (const year of [2026, 2027]) {
    const targets = cleanup.yearlyCleanupTargets(categories, files, year);
    const previous = targets.filter(t => t.detachedYear !== undefined);
    assert.equal(previous.length, 1);
    const [team] = previous;
    assert.equal(team.category.name, old);
    assert.equal(team.kind, 'team');
    assert.equal(team.detachedYear, 2026);
    assert.equal(team.registrationYear, undefined);
    assert.equal(team.nextCategoryName, null);
    assert.deepEqual(Array.from(team.files), oldFiles);
    assert.ok(targets.filter(t => t.detachedYear === undefined).every(t => t.files.every(f => live.includes(f))));
  }
  const restored = cleanup.yearlyCleanupTargets([...categories, { id: 60, name: old }], files, 2026);
  assert.ok(!restored.some(t => t.detachedYear !== undefined));
  assert.equal(restored.find(t => t.category.id === 60).nextCategoryName, '27년도 팀회의(정책결정 주 월요일 10시)');
});

test('only known orphan labels qualify, grouped by exact name and year without guessing from filenames', () => {
  const names = ['26년도 팀회의', '2026년 팀회의', '26년 팀회의록', '2026 정책결정회의', '26년 확대간부회의',
    '2026_월례회의', '26년 공공어린이재활운영단(2주에 한 번)', '2025년 팀회의'];
  const reject = ['팀회의', '26년 팀회의 공유자료', '26년 팀회의(공유)', '26년 타팀회의', '26년 월례회의록',
    '제26회 팀회의', '27년 팀회의', '공공어린이재활운영단(공유)', '공유 자료', null, '전체', '2026년 팀회의(별첨)'];
  const files = [...names, ...reject].map((category, id) => ({ ...fixture('26년도 팀회의.pdf', id), category }));
  const targets = cleanup.yearlyCleanupTargets([], files, 2026);
  assert.deepEqual(Array.from(targets, t => t.category.name).sort(), names.sort());
  assert.equal(new Set(targets.map(t => t.category.id)).size, names.length);
  assert.ok(targets.every(t => t.nextCategoryName === null && t.files.length === 1));
  assert.equal(targets.filter(t => t.detachedYear === 2025).length, 1);
  const group = '공공어린이재활운영단';
  const children = ['2025-12-31T14:59:59Z', '2025-12-31T15:00:00Z', '2026-12-31T15:00:00Z', null]
    .map((created_at, id) => ({ ...fixture('운영단.hwp', id), category: group, created_at }));
  const groups = cleanup.yearlyCleanupTargets([], children, 2026);
  assert.deepEqual(Array.from(groups, t => [t.detachedYear, t.registrationYear, ...t.files.map(f => f.id)]),
    [[2025, 2025, 0], [2026, 2026, 1]]);
});

test('yearly cleanup keeps folders separate, ignores meeting numbers, and disables actions when data is unavailable', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const modalSource = readFileSync(path.join(__dirname, '..', 'app/components/yearly-document-cleanup-modal.tsx'), 'utf8');
  const transpiled = ts.transpileModule(modalSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  const modal = {};
  vm.runInNewContext(transpiled, { exports: modal, require: (name) => {
    if (name === '@/lib/document-archive') return helpers;
    if (name === '@/lib/yearly-document-cleanup') return cleanup;
    if (name === './document-library') return { useDocumentDialog: () => null };
    return require(name);
  } });
  const categories = ['26년 팀회의', '26년 팀회의(분과)', '25년 팀회의', '제26회 팀회의', '팀회의 26일', '2026년도 팀회의록', '2026 정책결정회의']
    .map((name, id) => ({ name, id }));
  const files = categories.map(({ id, name }) => ({ ...fixture('문서.pdf', id), category: name }));
  const markup = renderToStaticMarkup(React.createElement(modal.default, {
    open: true, currentYear: 2026, categories, files, unavailableReason: '자료 확인 중',
    onExecuteCleanup: assert.fail, onDownloadCategoryZip: assert.fail, onClose: assert.fail,
  }));
  assert.match(markup, /자료 확인 중/);
  assert.doesNotMatch(markup, /25년 팀회의|26일|제26회/);
  for (const next of ['27년 팀회의', '27년 팀회의(분과)', '2027년도 팀회의록', '2027 정책결정회의']) {
    assert.ok(markup.includes(next), next);
  }
  assert.equal(markup.match(/문서 1건/g)?.length, 4);
  assert.equal(markup.match(/<article /g)?.length, 4);
  assert.equal(markup.match(/<button disabled=""/g)?.length, 5);
});
