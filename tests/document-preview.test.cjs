/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the pure preview guards without mounting a browser UI. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadHelpers(filename, requireMock = () => ({})) {
  const source = readFileSync(path.join(__dirname, '..', filename), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const helpers = {};
  vm.runInNewContext(compiled, { exports: helpers, require: requireMock, URL, TextDecoder, process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://portal-test.invalid' } } });
  return helpers;
}
const access = loadHelpers('lib/document-access.ts');
const mockedImports = (name) => name === '@/lib/document-access' ? access : {};
const { getDocumentPreviewKind, formatDocumentSize } = loadHelpers('app/components/document-library.tsx', mockedImports);
const { getVerifiedDocumentMime, decodeKoreanText, readArchiveDirectory, checkHancomFile } = loadHelpers('lib/document-preview.ts');

test('preview uses a fixed set of portal document formats and excludes active content', () => {
  for (const name of ['report.pdf', 'REPORT.PDF']) assert.equal(getDocumentPreviewKind({ name, url: 'storage://files/file' }), 'pdf');
  for (const name of ['image.png', 'image.JPG', 'image.jpeg', 'image.webp', 'image.gif']) assert.equal(getDocumentPreviewKind({ name, url: 'https://portal-test.invalid/storage/v1/object/public/files/image' }), 'image');
  for (const [kind, names] of Object.entries({
    ppt: ['회의.ppt', '회의.PPT', '공유.pps', '공유.PpS'],
    document: ['회의.PPTX', '회의.pptm', '공유.ppsx', '샘플.ppsm', '문서.DOC', '문서.docx', '시트.xls', '시트.xlsx', '명단.csv', '스캔.tiff'],
    hwp: ['회의.hwp', '문서.hwpx'], text: ['텍스트.txt', '메모.md'], archive: ['모음.ZIP'], media: ['영상.mp4', '소리.mp3'],
  })) for (const name of names) assert.equal(getDocumentPreviewKind({ name, url: 'storage://files/file' }), kind);
  for (const name of ['image.svg', 'page.html', 'page.htm', 'file.pdf.exe', 'pdf', 'hwp', 'file.js', 'fake.docx.url']) assert.equal(getDocumentPreviewKind({ name, url: 'storage://files/file' }), null, name);
});

test('unsafe, relative, malformed and credential-bearing URLs cannot become inline previews', () => {
  for (const url of ['javascript:alert(1)', 'data:application/pdf,abc', 'blob:https://files.example/id', 'file:///tmp/report.pdf', '/report.pdf', '//files.example/report.pdf', 'not a URL', 'https://user:password@portal-test.invalid/storage/v1/object/public/files/report.pdf', 'https://files.example/storage/v1/object/public/files/report.pdf']) assert.equal(getDocumentPreviewKind({ name: 'report.pdf', url }), null, url);
});

test('actual format signatures must agree with the allowed extension', () => {
  const bytes = (text) => Uint8Array.from(Buffer.from(text));
  assert.equal(getVerifiedDocumentMime(bytes('%PDF-1.7'), 'pdf'), 'application/pdf');
  assert.equal(getVerifiedDocumentMime(Uint8Array.from([0xff, 0xd8, 0xff]), 'jpg'), 'image/jpeg');
  assert.equal(getVerifiedDocumentMime(Uint8Array.from([0xff, 0xd8, 0xff]), 'jpeg'), 'image/jpeg');
  assert.equal(getVerifiedDocumentMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'png'), 'image/png');
  assert.equal(getVerifiedDocumentMime(bytes('GIF89a'), 'gif'), 'image/gif');
  assert.equal(getVerifiedDocumentMime(bytes('GIF87a'), 'gif'), 'image/gif');
  assert.equal(getVerifiedDocumentMime(bytes('RIFFxxxxWEBP'), 'webp'), 'image/webp');
  assert.equal(getVerifiedDocumentMime(bytes('%PDF-1.7'), 'png'), null);
  assert.equal(getVerifiedDocumentMime(bytes('<html><script>'), 'pdf'), null);
  assert.equal(getVerifiedDocumentMime(bytes('<svg onload='), 'png'), null);
  assert.equal(getVerifiedDocumentMime(bytes('RIFFxxxxWAVE'), 'webp'), null);
  assert.equal(getVerifiedDocumentMime(bytes(''), 'jpg'), null);
});

test('legacy missing metadata is explicit and zero-byte files are not treated as unknown', () => {
  assert.equal(formatDocumentSize(null), '크기 정보 없음');
  assert.equal(formatDocumentSize(undefined), '크기 정보 없음');
  assert.equal(formatDocumentSize(-1), '크기 정보 없음');
  assert.equal(formatDocumentSize(NaN), '크기 정보 없음');
  assert.equal(formatDocumentSize(0), '0 B');
  assert.equal(formatDocumentSize(1024), '1.0 KB');
  assert.equal(formatDocumentSize(1024 * 1024), '1.0 MB');
});

test('media must match its signature and Korean text supports UTF-8, UTF-16 and CP949', () => {
  assert.equal(getVerifiedDocumentMime(Buffer.from('RIFFxxxxWAVE'), 'wav'), 'audio/wav');
  assert.equal(getVerifiedDocumentMime(Buffer.from('xxxxftypmp42'), 'mp4'), 'video/mp4');
  assert.equal(getVerifiedDocumentMime(Buffer.from('xxxxftypavif'), 'mp4'), null);
  assert.equal(getVerifiedDocumentMime(Buffer.from('xxxxftypheic'), 'heic'), 'image/heic');
  assert.equal(getVerifiedDocumentMime(Buffer.from('xxxxftypmp42'), 'heic'), null);
  assert.equal(getVerifiedDocumentMime(Buffer.from('<script>'), 'mp3'), null);
  assert.equal(decodeKoreanText(Buffer.from('공공의료지원과')), '공공의료지원과');
  assert.equal(decodeKoreanText(Buffer.from('\uFEFF공공의료지원과', 'utf16le')), '공공의료지원과');
  assert.equal(decodeKoreanText(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])), '한글');
  assert.throws(() => decodeKoreanText(Buffer.from('a\0b')), /확장자/);
});

test('ZIP previews list only directory metadata and HWPX requires a Hancom section', async () => {
  const JSZip = require('jszip');
  const zip = new JSZip();
  zip.file('폴더/문서.txt', '한글');
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const padding = Buffer.concat([Buffer.alloc(7), bytes]);
  const files = readArchiveDirectory(padding.subarray(7));
  assert.equal(files.length, 1);
  assert.equal(files[0].name, '폴더/문서.txt');
  assert.equal(files[0].size, 6);
  assert.throws(() => checkHancomFile(bytes, 'hwpx'), /확장자/);
  assert.throws(() => checkHancomFile(bytes, 'hwp'), /확장자/);
  assert.throws(() => readArchiveDirectory(bytes.slice(0, -1)), /손상/);
  assert.throws(() => readArchiveDirectory(Buffer.from('not a zip')), /손상/);
  zip.file('Contents/section0.xml', '<xml />');
  const hwpx = await zip.generateAsync({ type: 'nodebuffer' });
  checkHancomFile(hwpx, 'hwpx');
  hwpx.writeUInt32LE(0xffffffff, hwpx.length - 6);
  assert.throws(() => readArchiveDirectory(hwpx), /손상/);
});
