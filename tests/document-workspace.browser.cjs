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
const categories = ['26년 팀회의', '25년 팀회의', '연간 사업계획', '운영 자료', '운영 자료(별첨)', '지역 협력', '공통 서식'];
const files = [
  ['12월 팀회의 안건.hwpx', 0, 142400],
  ['지역 재활사업 운영계획.pdf', 2, 3102000],
  ['월별 실적 집계표.xlsx', 3, 59417],
  ['11월 팀회의 안건.hwp', 0, 65240],
  ['기관 방문 사진.jpg', 5, 4015400],
  ['월별 실적 집계표.xlsx', 4, 85056],
  ['연간 사업 결과보고.pdf', 1, 925472],
  ['공통 양식 모음.zip', 6, 1523000],
  ['참고 자료.txt', -1, null],
].map(([name, category, size], i) => ({
  id: i + 1, name, category: categories[category] ?? null, size,
  created_at: `2026-12-${String(14 - i).padStart(2, '0')}T01:00:00Z`, url: `storage://files/file-${i + 1}`,
}));
const rows = { categories: categories.map((name, i) => ({ id: i + 1, name, order_index: i })), files };
let failPage = false;
const writes = [];

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    await context.route('**/*', (route) => {
      const req = route.request(), url = new URL(req.url());
      const reply = (data, headers = {}) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data), headers });
      if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
      if (url.pathname.startsWith('/auth/v1/')) return reply({
        access_token: token, token_type: 'bearer', refresh_token: 'local-fixture', expires_in: 3600, expires_at: 2100000000,
        user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' },
      });
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: true });
      if (url.pathname.endsWith('/get_my_team_member')) return reply(null);
      if (url.pathname.startsWith('/rest/v1/rpc/')) return reply([]);
      if (url.pathname.startsWith('/rest/v1/') && req.method() === 'GET') {
        const all = rows[url.pathname.split('/').at(-1)] || [];
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (failPage && all === files && offset === 3) return route.fulfill({ status: 400, json: { message: 'Test page unavailable' } });
        const data = all.slice(offset, offset + Math.min(3, Number(url.searchParams.get('limit') ?? all.length)));
        return reply(data, { 'access-control-expose-headers': 'content-range', 'content-range': `${data.length ? offset + '-' + (offset + data.length - 1) : '*'}/${all.length}` });
      }
      if (req.method() === 'GET' && url.pathname.startsWith('/storage/v1/object/authenticated/files/')) {
        return route.fulfill({ body: Buffer.from(url.pathname.split('/').at(-1)), contentType: 'application/octet-stream' });
      }
      if (url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/storage/')) writes.push(req.method() + ' ' + url.pathname);
      if (url.origin === origin) return route.continue();
      return route.abort();
    });
    await context.routeWebSocket((url) => url.origin !== origin && !['localhost', '127.0.0.1'].includes(url.hostname), (socket) => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-12-14T01:00:00Z'));
    await page.goto(origin);
    await page.locator('[data-dashboard-root]').waitFor();
    const button = (name) => page.getByRole('button', { name, exact: true });
    const table = page.locator('tr[data-document-file-id]');
    const ids = () => table.evaluateAll((entries) => entries.map((row) => Number(row.dataset.documentFileId)));
    const download = async (trigger, expected) => {
      const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
      const zip = await JSZip.loadAsync(await readFile(await file.path()), { checkCRC32: true });
      const contents = await Promise.all(Object.values(zip.files).map((entry) => entry.async('string')));
      assert.deepEqual(contents.sort(), expected.map((id) => 'file-' + id).sort());
      return Object.keys(zip.files).sort();
    };
    const preview = async (name) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition)
          .map((animation) => animation.finished.catch(() => undefined)));
      });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      if (process.env.NAS_PREVIEW_DIR) await page.screenshot({ path: path.join(process.env.NAS_PREVIEW_DIR, name + '.png') });
    };
    await button('🏠 전체 문서 보기').click();
    await button('전체 9개 ZIP 다운로드').waitFor();
    const library = page.getByRole('region', { name: '공유 문서함' });
    const columns = library.getByRole('columnheader');
    assert.deepEqual(await columns.allTextContents(), ['문서 이름', '분류', '등록일', '크기', '관리']);
    assert.equal(await table.first().getByRole('cell').nth(1).innerText(), categories[0]);
    await library.getByText('업로드 위치 일반').waitFor();
    assert.deepEqual(await ids(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await page.mouse.move(1, 1);
    await preview('nas-pc');
    const search = page.getByLabel('파일명 검색');
    await search.fill('운영 자료 집계표');
    assert.deepEqual(await ids(), [3, 6]);
    assert.deepEqual(await download(button('검색 결과 2개 ZIP 다운로드'), [3, 6]),
      ['월별 실적 집계표 (2).xlsx', '월별 실적 집계표.xlsx']);
    await table.first().getByRole('checkbox').check();
    await download(button('선택 1개 ZIP 다운로드'), [3]);
    await search.fill('');
    await page.getByRole('group', { name: '파일 형식' }).getByRole('button', { name: /한글/ }).click();
    assert.deepEqual(await ids(), [1, 4]);
    await page.getByLabel('문서 정렬').selectOption('old');
    assert.deepEqual(await ids(), [4, 1]);
    await button('📁 운영 자료').click();
    assert.deepEqual(await ids(), [3]);
    await button('📁 26년 팀회의').click();
    assert.deepEqual(await ids(), [1, 4]);
    await page.getByLabel('새 분류 이름').fill('26년 팀회의 ');
    await button('분류 추가').click();
    await page.getByText('같은 이름의 분류가 이미 있습니다.').waitFor();
    await page.getByLabel('새 분류 이름').fill('');

    failPage = true;
    await button('문서 새로고침').click();
    await page.getByText(/마지막으로 확인한 목록입니다/).waitFor();
    assert.deepEqual(await ids(), [1, 4]);
    assert.ok(await button('전체 2개 ZIP 다운로드').isDisabled());
    failPage = false;
    await button('다시 시도').click();
    await page.getByText(/마지막으로 확인한 목록입니다/).waitFor({ state: 'hidden' });
    assert.ok(await button('전체 2개 ZIP 다운로드').isEnabled());

    await page.getByLabel('관리 메뉴', { exact: true }).click();
    await button('연도 문서 정리').click();
    const dialog = page.getByRole('dialog', { name: '2026년 회의 문서 정리' });
    await dialog.getByRole('article').waitFor();
    assert.equal(await dialog.getByRole('article').count(), 1);
    await download(dialog.getByRole('button', { name: /ZIP 다운로드/ }), [1, 4]);
    await dialog.getByRole('textbox').fill('2026년 문서 정리');
    assert.ok(await button('2026년 문서 정리 실행').isEnabled());
    files.push({ ...files[0], id: 10, name: '추가 안건.hwp', url: 'storage://files/file-10' });
    await dialog.getByRole('button', { name: '새로고침' }).click();
    await dialog.getByText(/문서가 변경됐습니다/).waitFor();
    assert.ok(await button('2026년 문서 정리 실행').isDisabled());
    await dialog.getByRole('button', { name: '닫기' }).click();

    await button('🏠 전체 문서 보기').click();
    await table.first().getByRole('checkbox').check();
    const first = (await ids())[0];
    files.splice(files.findIndex((file) => file.id === first), 1);
    await button('문서 새로고침').click();
    await button('선택 해제').waitFor();
    assert.ok(await button('선택 0개 ZIP 다운로드').isDisabled());
    await button('선택 해제').click();

    const meeting = '26년 확대간부회의';
    rows.categories.splice(2, 0, { id: 8, name: meeting });
    rows.categories.forEach((row, index) => { row.order_index = index; });
    const slides = Array.from({ length: 10 }, (_, i) => ({
      id: 11 + i, name: `2026년_${10 - i}월_공공의료지원과.${i === 1 ? 'PPTX' : 'ppt'}`,
      category: meeting, size: 292000, created_at: `2026-11-${24 - i}T01:00:00Z`, url: `storage://files/file-${11 + i}`,
    }));
    files.push(...slides);
    await button('문서 새로고침').click();
    const filters = page.getByRole('group', { name: '파일 형식' });
    const filter = (name, count) => filters.getByRole('button', { name: new RegExp(`^${name}\\s*${count}$`) });
    await filter('PPT', 10).waitFor();
    await filter('기타', 2).click();
    assert.deepEqual((await ids()).sort(), [8, 9]);
    await button(`📁 ${meeting}`).click();
    await filter('전체', 10).waitFor();
    assert.deepEqual(await columns.allTextContents(), ['문서 이름', '등록일', '크기', '관리']);
    assert.equal(await table.first().getByRole('cell').count(), 4);
    assert.equal(await filters.getByRole('button').count(), 7);
    for (const name of ['한글', 'PDF', '엑셀', '이미지', '기타']) {
      assert.ok(await filters.getByRole('button', { name, exact: true }).isVisible(), name + ' should remain available without a zero badge');
    }
    await filters.getByRole('button', { name: '기타', exact: true }).click();
    await library.getByText('표시할 문서가 없습니다.').waitFor();
    await filter('PPT', 10).click();
    assert.equal(await filter('PPT', 10).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await ids(), slides.map(file => file.id));
    assert.equal(await table.locator('svg.lucide-presentation').count(), 10);
    await page.mouse.move(1, 1);
    await preview('nas-ppt');
    await search.fill('9월');
    await filter('PPT', 1).waitFor();
    assert.deepEqual(await ids(), [12]);
    await download(button('검색 결과 1개 ZIP 다운로드'), [12]);
    await search.clear();
    await search.blur();
    await filter('PPT', 10).waitFor();
    for (const [width, height] of [[320, 568], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const cards = page.locator('article[data-document-file-id]');
      await cards.first().waitFor();
      assert.equal(await cards.count(), 10);
      assert.equal(await cards.getByText(meeting, { exact: true }).count(), 0, 'mobile cards omit repeated folder names');
      assert.ok(await filters.evaluate(group => group.scrollWidth <= group.clientWidth + 1));
      if (width === 390) await preview('nas-ppt-mobile');
      else assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await cards.last().scrollIntoViewIfNeeded();
      const bounds = await cards.last().boundingBox();
      assert.ok(bounds.y < height && bounds.y + bounds.height > 0, 'last document can be reached by scrolling');
      await cards.first().scrollIntoViewIfNeeded();
      await page.getByRole('region', { name: '공유 문서함' }).evaluate((element) => element.scrollTop = 0);
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Document workspaces passed · pages, filters, ZIP contents, refresh recovery, yearly backup invalidation, selection and mobile.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
