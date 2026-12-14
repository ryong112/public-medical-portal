/* eslint-disable @typescript-eslint/no-require-imports -- Local browser test. All remote traffic is mocked. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const origin = new URL(process.env.PORTAL_TEST_URL || 'http://127.0.0.1:3000').origin;
assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
const userId = '11111111-1111-4111-8111-111111111111';
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-fixture`;
const rows = {
  categories: [{ id: 1, name: '운영자료', order_index: 0 }],
  files: Array.from({ length: 27 }, (_, i) => ({
    id: i + 1, name: `업무 자료-${i + 1}.hwp`, category: '운영자료',
    created_at: '2026-11-25T02:00:00Z', url: `storage://files/file-${i + 1}.hwp`, size: 200,
  })),
  schedules: [{
    id: 40, date: '2026-11-25', title: '정기 협의', schedule_type: 'meeting', owner_name: '김담당',
    attendee_names: ['이서현'], location: '본관', start_time: '13:30', end_time: null,
  }],
  messages: Array.from({ length: 4 }, (_, i) => ({
    id: 70 + i, content: `알림 내용 ${i + 1}`, sender_display_name: '박지우', sender_id: 'fixture',
    created_at: `2026-11-25T0${i}:00:00Z`,
  })),
};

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
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
      if (url.pathname.endsWith('/get_my_team_member')) return reply(null);
      if (url.pathname.startsWith('/rest/v1/rpc/')) return reply([]);
      if (url.pathname.startsWith('/rest/v1/') && req.method() === 'GET') {
        const all = rows[url.pathname.split('/').at(-1)] || [];
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const data = all.slice(offset, offset + Number(url.searchParams.get('limit') ?? all.length));
        return reply(data, { 'content-range': `${data.length ? offset + '-' + (offset + data.length - 1) : '*'}/${all.length}` });
      }
      if (url.origin === origin) return route.continue();
      return route.abort();
    });
    await context.routeWebSocket((url) => url.origin !== origin && !['localhost', '127.0.0.1'].includes(url.hostname), (socket) => socket.close());
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-11-25T01:00:00Z'));
    await page.goto(origin);
    await page.locator('[data-dashboard-root]').waitFor();
    const trigger = page.getByRole('button', { name: '통합 검색', exact: true });
    const dialog = page.getByRole('dialog', { name: '통합 검색', exact: true });
    const input = dialog.getByRole('textbox', { name: '통합 검색어' });
    await trigger.click();
    await dialog.getByText('27건', { exact: true }).waitFor();
    assert.ok(await input.evaluate((node) => node === document.activeElement));
    await dialog.getByText('알림 내용 4', { exact: true }).waitFor();
    assert.match(await dialog.locator('[data-search-group="공유방"] [data-search-result]').first().innerText(), /알림 내용 4/);
    await input.fill('업무자료 hwp');
    assert.equal(await dialog.locator('[data-search-result]').count(), 6);
    const more = dialog.getByRole('button', { name: '문서 더 보기' });
    await more.click();
    await page.waitForFunction(() => document.activeElement.dataset.searchResult === '문서-7');
    await more.click();
    await page.waitForFunction(() => document.activeElement.dataset.searchResult === '문서-27');
    assert.equal(await dialog.locator('[data-search-result]').count(), 27);
    assert.equal(await more.count(), 0);
    await input.fill('본관 이서현 회의');
    await dialog.getByText('정기 협의', { exact: true }).waitFor();
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    assert.ok(await dialog.isVisible());
    await input.fill('여기에없는문장');
    await dialog.getByText('검색 결과가 없습니다.').waitFor();
    await dialog.getByRole('button', { name: '검색어 지우기' }).press('Enter');
    assert.equal(await input.inputValue(), '');
    assert.ok(await input.evaluate((node) => node === document.activeElement));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await trigger.evaluate((node) => node === document.activeElement));

    await page.keyboard.press('Control+k');
    await input.fill('업무자료');
    await input.press('ArrowDown');
    await input.press('Enter');
    await page.getByRole('dialog', { name: '업무 자료-2.hwp', exact: true }).waitFor();
    await page.getByRole('button', { name: '미리보기 닫기' }).click();
    await page.setViewportSize({ width: 320, height: 560 });
    await page.getByLabel('더보기 메뉴', { exact: true }).click();
    await trigger.click();
    await input.fill('박지우');
    await dialog.getByText('알림 내용 4', { exact: true }).waitFor();
    assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom <= innerHeight));
    await dialog.getByRole('button', { name: '통합 검색 닫기' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('Integrated search passed · groups, expansion, newest chat, metadata, IME, keyboard, focus, mobile');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
