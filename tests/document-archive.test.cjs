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
const { createDocumentArchive, documentSnapshot } = helpers;
const fixture = (name, index) => ({ name, id: index, url: 'file-' + index, category: '26년 팀회의', size: 123 });

test('a backup remains valid after sorting, and changes when any backed up field or row changes', () => {
  const files = ['회의.pdf', '회의.hwp'].map(fixture);
  const version = documentSnapshot(files);
  assert.equal(documentSnapshot([...files].reverse()), version);
  assert.notEqual(documentSnapshot([...files, files[0]]), version);
  assert.notEqual(documentSnapshot(files.slice(1)), version);
  for (const change of [{ id: 2 }, { name: '회의1.pdf' }, { url: 'replacement' }, { category: '25년 팀회의' }, { size: 0 }]) {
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
