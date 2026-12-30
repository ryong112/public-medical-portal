/* eslint-disable @typescript-eslint/no-require-imports -- Local browser test. All remote traffic is mocked. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const origin = new URL(process.env.PORTAL_TEST_URL || 'http://127.0.0.1:3000').origin;
assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
const userId = '11111111-1111-4111-8111-111111111111';
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-fixture`;
const JSZip = require('jszip');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const group = '공공어린이재활운영단(2주에 한 번)';
const downloadPath = '/storage/v1/object/authenticated/files/';
const categories = ['27년 팀회의', '27년 팀회의록', '27년 정책결정회의', '27년 확대간부회의', '27년 월례회의', group, '공유 자료', group + ' 별첨']
  .map((name, index) => ({ name, id: index + 1, order_index: index }));
const doc = (id, category = group, created_at = '2026-12-28T00:00:00Z', version_no = 1, key = 'file-' + id) => ({
  id, name: '안건-' + id + '.hwp', category, created_at, version_no, size: key.length, url: 'storage://files/' + key,
});
const files = [
  doc(1, group, '2025-12-31T15:00:00Z', 2), doc(2, group, '2026-12-31T14:59:59Z'),
  doc(3, group, '2026-12-31T15:00:00Z'), doc(4, group, '2025-12-31T14:59:59Z'), doc(5, group, null),
  doc(6, categories[0].name), doc(7, categories[7].name), doc(8, '공유 자료', undefined, 2),
];
const versions = [
  { file_id: 1, version_no: 1, name: '초안.hwp', url: 'storage://files/previous-1', size: 10 },
  // A retained document also refers to file-2 via a previous version.
  { file_id: 8, version_no: 1, name: '참고.hwp', url: 'storage://files/file-2', size: 6 },
];
const objects = new Set([...files, ...versions].map(file => file.url.slice('storage://files/'.length)));
const rows = { files, categories, document_versions: versions };
const writes = [], errors = [];
let failZip = true;
let storageFailure = false;
let projectOrigin;
const dates = ['gte.2026-01-01T00:00:00+09:00', 'lt.2027-01-01T00:00:00+09:00'];

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 936 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), pathname = url.pathname, method = req.method();
      const reply = (json, status = 200) => route.fulfill({ json, status });
      if (pathname === '/api/korean-holidays') return reply({ holidays: [] });
      if (pathname.startsWith('/auth/v1/')) return reply({
        access_token: token, token_type: 'bearer', refresh_token: 'local-fixture', expires_in: 3600, expires_at: 2100000000,
        user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' },
      });
      if (pathname.endsWith('/get_device_access_status')) {
        projectOrigin = url.origin;
        return reply({ status: 'approved', user_id: userId, is_admin: true });
      }
      if (pathname.endsWith('/portal_release_status')) return reply({ last_release: 2026122901, connected: true, pending: false, push: false });
      if (pathname.endsWith('/get_my_team_member')) return reply(null);
      if (pathname.startsWith('/rest/v1/rpc/')) return reply([]);
      if (pathname.startsWith('/rest/v1/') && method === 'GET') {
        const items = rows[pathname.split('/').at(-1)] ?? [];
        return route.fulfill({ json: items, headers: { 'access-control-expose-headers': 'content-range',
          'content-range': (items.length ? '0-' + (items.length-1) : '*') + '/' + items.length } });
      }
      if (method === 'GET' && pathname.startsWith(downloadPath)) {
        const key = pathname.slice(downloadPath.length);
        if ((failZip && key === 'previous-1') || !objects.has(key)) return reply({}, 404);
        return route.fulfill({ body: Buffer.from(key), contentType: 'application/octet-stream' });
      }
      if (method === 'DELETE' && pathname === '/rest/v1/files') {
        const params = url.searchParams;
        const ids = params.get('id').slice(4, -1).split(',').map(Number);
        if (ids.includes(15)) {
          // Replace the second document between the preflight read and the DELETE.
          const changed = files.find(file => file.id === 15);
          versions.push({ file_id: 15, version_no: 1, name: changed.name, url: changed.url, size: changed.size });
          Object.assign(changed, { version_no: 2, url: 'storage://files/new-15' });
          objects.add('new-15');
        }
        const removed = files.filter(file => ids.includes(file.id) && params.get('category') === 'eq.' + file.category
          && params.get('version_no') === 'eq.' + file.version_no);
        writes.push(['records', removed.map(file => file.id), params.getAll('created_at')]);
        for (const file of removed) {
          files.splice(files.indexOf(file), 1);
          for (const version of versions.filter(row => row.file_id === file.id)) versions.splice(versions.indexOf(version), 1);
        }
        return reply(removed.map(({ id }) => ({ id })));
      }
      if (method === 'DELETE' && pathname === '/storage/v1/object/files') {
        const { prefixes } = req.postDataJSON();
        writes.push(['objects', [...prefixes].sort()]);
        if (storageFailure) return reply([]);
        return reply(prefixes.filter(key => objects.delete(key)).map(name => ({ name })));
      }
      if (method === 'HEAD' && pathname.startsWith('/storage/v1/object/files/')) {
        return route.fulfill({ status: objects.has(pathname.split('/').at(-1)) ? 200 : 404 });
      }
      if (method === 'PATCH' && pathname === '/rest/v1/categories') {
        const row = categories.find(c => url.searchParams.get('id') === 'eq.' + c.id && url.searchParams.get('name') === 'eq.' + c.name);
        if (!row) return reply([]);
        writes.push(['rename', row.name, req.postDataJSON().name]);
        Object.assign(row, req.postDataJSON());
        return reply([{ id: row.id }]);
      }
      if (url.origin === origin && ['GET','HEAD'].includes(method)) return route.continue();
      if (pathname.startsWith('/rest/') || pathname.startsWith('/storage/')) errors.push(method + ' ' + pathname);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-12-30T02:00:00Z'));
    await page.goto(origin);
    await page.locator('[data-dashboard-root]').waitFor();
    const modal = page.getByRole('dialog', { name: '2026년 회의 문서 정리' });
    const btn = name => modal.getByRole('button', { name, exact: true });
    const open = async () => {
      await page.getByLabel('관리 메뉴', { exact: true }).click();
      await page.getByRole('button', { name: '연도 문서 정리', exact: true }).click();
      await modal.waitFor();
    };
    const zip = async (button, filename, expected) => {
      const [file] = await Promise.all([page.waitForEvent('download'), button.click()]).catch(async err => {
        throw new Error((await modal.getByRole('alert').allTextContents()).join(' ') || err.message, { cause: err });
      });
      assert.equal(file.suggestedFilename(), filename);
      const data = await JSZip.loadAsync(await readFile(await file.path()), { checkCRC32: true });
      const entries = await Promise.all(Object.values(data.files).map(async entry => [entry.name, await entry.async('string')]));
      assert.deepEqual(Object.fromEntries(entries), expected);
      await file.delete();
    };
    const screenshot = async label => {
      if (process.env.NAS_PREVIEW_DIR) await modal.screenshot({ path: path.join(process.env.NAS_PREVIEW_DIR, label + '.png'), animations: 'disabled' });
    };
    const groupZip = '2026년_' + group + '_전체문서.zip';
    const contents = { '안건-1.hwp': 'file-1', '이전본_1_v1_초안.hwp': 'previous-1', '안건-2.hwp': 'file-2' };
    const input = modal.getByRole('textbox');
    const execute = btn('2026년 문서 정리 실행');
    // A former team category predating the rename RPC, plus five working copies
    // uploaded after the annual job. Fetch these legacy links via authenticated Storage.
    const oldName = '26년도 팀회의(정책결정 주 월요일 10시)';
    assert.ok(projectOrigin);
    const initialFiles = files.splice(0);
    const initialVersions = versions.splice(0);
    const copies = [0, 2, 3, 4, 5].map(index => doc(20 + index, categories[index].name));
    const oldKeys = Array.from({ length: 15 }, (_, i) => 'old-' + (101 + i) + '.hwp');
    const oldFiles = oldKeys.map((key, i) => ({
      ...doc(101 + i, oldName, '2026-07-24T08:41:00Z', 1, key),
      url: projectOrigin + '/storage/v1/object/public/files/' + key,
    }));
    copies[0].name = oldFiles[0].name;
    files.push(...copies, ...oldFiles);
    const liveKeys = copies.map(file => file.url.slice('storage://files/'.length));
    for (const key of [...oldKeys, ...liveKeys]) objects.add(key);
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    await open();
    const oldTab = btn('2026년 이전 분류 자료');
    const currentTab = btn('2026년 현재 분류');
    const oldExecute = btn('이전 분류 15건 정리');
    await modal.getByRole('heading', { name: oldName }).waitFor();
    assert.equal(await oldTab.getAttribute('aria-pressed'), 'true');
    assert.equal(await modal.getByRole('article').count(), 1);
    assert.ok(await input.isDisabled());
    await screenshot('yearly-detached');
    await modal.locator('summary').click();
    assert.equal(await modal.getByRole('listitem').count(), 15);
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot('yearly-detached-mobile');
    assert.ok(await modal.evaluate(el => [...el.querySelectorAll('article, [role=group]'), el].every(e => e.scrollWidth <= e.clientWidth)));
    await page.setViewportSize({ width: 1440, height: 936 });
    await modal.locator('summary').click();
    const oldZip = oldName + '_전체문서.zip';
    const oldEntries = Object.fromEntries(oldFiles.map((file, i) => [file.name, oldKeys[i]]));
    await zip(btn('ZIP 다운로드'), oldZip, oldEntries);
    await input.fill('2026년 문서 정리');
    assert.ok(await oldExecute.isDisabled());
    await input.fill('2026년 이전 분류 정리');
    assert.ok(await oldExecute.isEnabled());
    await currentTab.click();
    await modal.getByRole('heading', { name: group }).waitFor();
    assert.equal(await modal.getByRole('article').count(), 1);
    assert.ok(await input.isDisabled() && await execute.isDisabled());
    await oldTab.click();
    assert.equal(await input.inputValue(), '');
    await input.fill('2026년 이전 분류 정리');
    // Concurrent restoration of the exact old folder invalidates the job.
    categories.push({ name: oldName, id: 99, order_index: 99 });
    await oldExecute.click();
    await modal.getByText(/내용이 바뀌었습니다/).waitFor();
    assert.deepEqual(writes, []);
    assert.ok(await input.isDisabled());
    await btn('닫기').click();
    categories.pop();
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    await open();
    await zip(btn('ZIP 다운로드'), oldZip, oldEntries);
    await input.fill('2026년 이전 분류 정리');
    assert.deepEqual(writes, []);
    await oldExecute.click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(writes, [['records', oldFiles.map(file => file.id), []], ['objects', oldKeys]]);
    assert.deepEqual(files, copies);
    assert.ok(liveKeys.every(key => objects.has(key)) && oldKeys.every(key => !objects.has(key)));
    assert.equal(categories[0].name, '27년 팀회의');
    await open();
    assert.equal(await oldTab.count(), 0);
    assert.ok(await input.isDisabled() && await execute.isDisabled());
    await btn('닫기').click();
    files.splice(0, files.length, ...initialFiles);
    versions.push(...initialVersions);
    writes.length = 0;
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();

    await open();
    await modal.getByRole('heading', { name: group }).waitFor();
    assert.equal(await modal.getByRole('article').count(), 1);
    assert.match(await modal.innerText(), /등록일 미확인 문서 3건/);
    assert.ok(await input.isDisabled());
    await screenshot('yearly-group');
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot('yearly-mobile');
    assert.equal(await modal.evaluate(element => element.scrollWidth > element.clientWidth), false);
    await page.setViewportSize({ width: 1440, height: 936 });
    await btn('ZIP 다운로드').click();
    await modal.getByRole('alert').waitFor();
    assert.ok(await input.isDisabled());
    assert.deepEqual(writes, []);
    failZip = false;
    await zip(btn('다시 다운로드'), groupZip, contents);
    await input.fill('2026년 문서 정리');
    assert.ok(await execute.isEnabled());
    files.push(doc(9));
    objects.add('file-9');
    // Even when the change has not reached the UI, revalidate against the backend.
    await execute.click();
    await modal.getByText(/내용이 바뀌었습니다/).waitFor();
    assert.deepEqual(writes, []);
    assert.ok(await execute.isDisabled());
    await zip(btn('다시 다운로드'), groupZip, { ...contents, '안건-9.hwp': 'file-9' });
    await input.fill('2026년 문서 정리');
    assert.deepEqual(writes, []);
    await execute.click();
    await modal.waitFor({ state: 'detached' });
    assert.equal(categories[5].name, group);
    assert.deepEqual(writes, [['records', [1], dates], ['records', [2,9], dates], ['objects', ['file-1', 'file-9', 'previous-1']]]);
    assert.deepEqual(files.map(row => row.id), [3,4,5,6,7,8]);
    assert.equal(versions.length, 1);
    assert.ok(objects.has('file-2'));
    await open();
    assert.ok(await input.isDisabled());
    assert.ok(await execute.isDisabled());
    await btn('닫기').click();

    // A normal year-end run backs up the two folders independently.
    const team = '26년 팀회의';
    categories[0].name = team;
    files.find(f => f.id === 6).category = team;
    files.push(doc(10));
    objects.add('file-10');
    writes.length = 0;
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    await open();
    const articles = modal.getByRole('article');
    await articles.nth(1).waitFor();
    await zip(articles.first().getByRole('button'), team + '_전체문서.zip', { '안건-6.hwp': 'file-6' });
    assert.ok(await input.isDisabled());
    await zip(articles.last().getByRole('button'), groupZip, { '안건-10.hwp': 'file-10' });
    await input.fill('2026년 문서 정리');
    assert.deepEqual(writes, []);
    await execute.click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(writes, [['records',[6],[]], ['objects',['file-6']], ['rename',team,'27년 팀회의'],
      ['records',[10],dates], ['objects',['file-10']]]);
    assert.equal(categories[5].name, group);

    // Storage may acknowledge a request without removing the object. Retry just
    // the storage step, and honor new references created while it was pending.
    writes.length = 0;
    files.push(doc(11), doc(12));
    objects.add('file-11').add('file-12');
    storageFailure = true;
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    await open();
    await zip(btn('ZIP 다운로드'), groupZip, { '안건-11.hwp': 'file-11', '안건-12.hwp': 'file-12' });
    await input.fill('2026년 문서 정리');
    await execute.click();
    const retry = btn('저장 파일만 다시 정리');
    await retry.waitFor();
    assert.ok(await execute.isDisabled());
    await btn('닫기').click();
    files.push(doc(13, '공유 자료', undefined, 1, 'file-12'));
    storageFailure = false;
    await open();
    await retry.click();
    // The button label changes as soon as retry begins. Wait for the confirmed result.
    await input.waitFor();
    assert.deepEqual(writes, [['records',[11,12],dates], ['objects',['file-11','file-12']], ['objects',['file-11']]]);
    assert.equal(objects.has('file-11'), false);
    assert.equal(objects.has('file-12'), true);
    assert.ok(await execute.isDisabled());
    await btn('닫기').click();
    writes.length = 0;
    files.push(doc(14), doc(15));
    objects.add('file-14').add('file-15');
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    await open();
    await zip(btn('ZIP 다운로드'), groupZip, { '안건-14.hwp': 'file-14', '안건-15.hwp': 'file-15' });
    await input.fill('2026년 문서 정리');
    await execute.click();
    await modal.getByText(/정리를 중단했습니다/).waitFor();
    assert.deepEqual(writes, [['records',[14],dates], ['objects',['file-14']]]);
    assert.ok(objects.has('file-15') && objects.has('new-15'));
    assert.ok(await execute.isDisabled());
    await zip(btn('다시 다운로드'), groupZip, { '안건-15.hwp': 'new-15', '이전본_15_v1_안건-15.hwp': 'file-15' });
    assert.deepEqual(errors, []);
    console.log('OK 15 legacy files, five retained copies, restored category, ZIP contents, failed download, concurrent change, admin confirmation, deletion, shared paths and rollover.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
