/* eslint-disable @typescript-eslint/no-require-imports -- Isolated browser fixtures. */
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const JSZip = require('jszip');

const origin = new URL(process.env.DOCUMENT_TEST_URL || 'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const userId = '11111111-1111-4111-8111-111111111111';
const token = 'local.preview.fixture';
const session = { access_token: token, token_type: 'bearer', refresh_token: 'local-preview', expires_in: 3600,
  expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true } };

async function samples() {
  const { default: init, HwpDocument } = await import('@rhwp/core');
  globalThis.measureTextWidth = (_, value) => value.length * 12;
  await init({ module_or_path: await readFile(path.resolve(__dirname, '../node_modules/@rhwp/core/rhwp_bg.wasm')) });
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, '팀회의 공개 테스트 자료');
  const zip = new JSZip();
  zip.file('자료/목차.txt', '목차');
  const files = [
    ['회의자료 1.hwp', Buffer.from(doc.exportHwp())],
    ['회의자료 2.hwpx', Buffer.from(doc.exportHwpx())],
    ['명단.csv', Buffer.from('팀,건수\n회의,16')],
    ['메모.txt', Buffer.from('<script>alert(1)</script>')],
    ['자료집.zip', await zip.generateAsync({ type: 'nodebuffer' })],
    ['암호.hwp', Buffer.from(doc.exportHwpWithPassword('test-only'))],
    ['과대.pdf', Buffer.from('too large')],
    ['파일.html', Buffer.from('<html/>')],
  ];
  doc.free();
  return files.map(([name, body], i) => ({ body, row: {
    id: i + 1, name, category: '공유 자료', url: 'storage://files/fixture-' + i,
    size: name === '과대.pdf' ? 51 * 1024 ** 2 : body.length,
    created_at: new Date(Date.UTC(2026, 10, 23 - i)).toISOString(),
  } }));
}

(async () => {
  const files = await samples();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    let approved = false;
    const reads = [], runtime = [], errors = [], other = [];
    await context.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      const reply = json => route.fulfill({ json });
      if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
      if (url.origin === origin) {
        if (url.pathname.startsWith('/preview-runtime/')) runtime.push(url.pathname);
        return route.continue();
      }
      if (url.pathname.startsWith('/auth/v1/')) return reply(session);
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: approved ? 'approved' : 'pending', user_id: userId, is_admin: false });
      if (url.pathname.endsWith('/get_my_team_member')) return reply(null);
      if (url.pathname.startsWith('/rest/v1/')) {
        if (url.pathname.endsWith('/files')) {
          assert.ok(approved);
          return reply(files.map(file => file.row));
        }
        return reply([]);
      }
      if (url.pathname.startsWith('/storage/v1/object/authenticated/files/fixture-')) {
        const i = Number(url.pathname.split('-').at(-1));
        assert.equal(req.method(), 'GET');
        assert.equal(req.headers().authorization, 'Bearer ' + token);
        reads.push(i);
        return route.fulfill({ body: files[i].body, contentType: 'application/octet-stream' });
      }
      other.push(url.origin);
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    const dialog = name => page.getByRole('dialog', { name, exact: true });
    const button = name => page.getByRole('button', { name, exact: true });
    const open = async name => {
      await page.getByText(name, { exact: true }).filter({ visible: true }).first().click();
      await dialog(name).waitFor();
      return dialog(name);
    };
    const close = async () => { await button('미리보기 닫기').click(); };

    await page.goto(origin + '/?view=files');
    await page.getByText('관리자 승인을 기다리고 있습니다.').waitFor();
    assert.equal(await page.getByLabel('파일명 검색').count(), 0);
    approved = true;
    await page.reload();
    await page.getByRole('heading', { name: '전체 문서', exact: true }).waitFor();
    const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel="manifest"]').href)).json());
    assert.deepEqual(manifest.shortcuts.map(option => option.url), ['/?view=files', '/?view=calendar']);
    assert.equal(manifest.display, 'standalone');
    assert.deepEqual(runtime, []);
    assert.deepEqual(reads, []);
    await open('과대.pdf');
    await page.getByRole('alert').filter({ hasText: '50 MB' }).waitFor();
    await close();
    await open('파일.html');
    assert.equal(await dialog('파일.html').locator('iframe, object, embed, img').count(), 0);
    await close();
    assert.deepEqual(reads, []);

    await page.keyboard.press('Control+k');
    await page.getByLabel('통합 검색어').fill('회의자료');
    await page.locator('[data-search-group="문서"] [data-search-result]').first().click();
    const first = dialog('회의자료 1.hwp');
    await first.getByRole('img').waitFor();
    assert.deepEqual(reads, [0]);
    await button('본문 보기').click();
    await first.getByText('팀회의 공개 테스트 자료').waitFor();
    await button('다음 파일').click();
    const second = dialog('회의자료 2.hwpx');
    await second.getByRole('img').waitFor();
    assert.ok(await button('다음 파일').isDisabled());
    assert.deepEqual(reads, [0, 1]);
    assert.equal(runtime.filter(url => url.endsWith('.wasm.gz')).length, 1);
    await page.keyboard.press('Escape');
    await second.waitFor({ state: 'detached' });

    const csv = await open('명단.csv');
    await csv.locator('canvas').first().waitFor();
    await csv.getByRole('searchbox').fill('회의');
    await page.keyboard.press('Enter');
    await csv.getByText('1/1', { exact: true }).waitFor();
    await close();
    const memo = await open('메모.txt');
    await memo.locator('pre').getByText('<script>alert(1)</script>').waitFor();
    assert.equal(await memo.locator('script').count(), 0);
    await close();
    const archive = await open('자료집.zip');
    await archive.getByText('자료/목차.txt').waitFor();
    await close();
    const encrypted = await open('암호.hwp');
    await encrypted.getByRole('alert').filter({ hasText: '암호' }).waitFor();
    await close();
    await page.goto(origin + '/?view=calendar');
    await button('이 날짜에 일정 추가').waitFor();
    assert.deepEqual(other, []);
    assert.deepEqual(errors, []);
    console.log('OK: approval, shortcuts, scoped previews, Korean text, sheets, archive and size/format guards');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
