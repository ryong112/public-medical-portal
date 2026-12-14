/* eslint-disable @typescript-eslint/no-require-imports -- Local Playwright regression with synthetic data. */
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const baseUrl = process.env.MONTHLY_CALENDAR_TEST_URL || 'http://127.0.0.1:3000';
const isLoopback = (url) => ['127.0.0.1', 'localhost'].includes(url.hostname);
assert.ok(isLoopback(new URL(baseUrl)), 'Monthly calendar browser test must run locally');

const userId = '11111111-1111-4111-8111-111111111111';
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
const user = { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' };
const event = (id, title, start, props = {}) => ({
  id, title, date: '2026-12-14', end_date: null, start_time: start, end_time: null,
  schedule_type: 'meeting', is_notice: false, is_urgent: false, is_completed: false, is_todo: false,
  owner_name: '김하늘', location: '본관 2층 회의실', ...props,
});
const schedules = [
  event(1, '팀 주간 회의', '09:00'),
  event(2, '지원 사업 점검', '10:00'),
  event(3, '자료 정리', '11:00'),
  event(6, '지역 재활기관 방문', '13:00', { date: '2026-12-17', end_date: '2026-12-18', schedule_type: 'business_trip', location: '강릉', owner_name: '이서현' }),
  event(4, '사례 회의', '14:00', { end_time: '15:00' }),
  event(8, '내년도 사업계획 검토', '15:30', { date: '2027-01-05', end_time: '16:30', schedule_type: 'internal' }),
  event(9, '취소된 일정', '15:00', { recurrence_status: 'cancelled' }),
];
const capture = async (page, name) => {
  if (process.env.NAS_PREVIEW_DIR) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(process.env.NAS_PREVIEW_DIR, name + '.png'), animations: 'disabled' });
  }
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    const unexpectedWrites = [], errors = [];
    const readRpcs = {
      get_device_access_status: { status: 'approved', user_id: userId, is_admin: false },
      list_important_schedules: [],
      team_responsibility_available: false,
      list_team_members: [],
      get_my_team_member: null,
      list_my_team_notifications: [],
      get_team_chat_notice_state: null,
    };
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const reply = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user });
      if (url.pathname === '/api/korean-holidays') {
        return reply({ holidays: url.searchParams.get('year') === '2026' ? [{ date: '2026-12-25', name: '테스트 성탄절' }] : [] });
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        const rpc = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.split('/').at(-1) : null;
        if (rpc && Object.hasOwn(readRpcs, rpc)) return reply(readRpcs[rpc]);
        if (request.method() !== 'GET') {
          unexpectedWrites.push(`${request.method()} ${url.pathname}`);
          return route.abort();
        }
        return reply(url.pathname.endsWith('/schedules') ? schedules : []);
      }
      return isLoopback(url) ? route.continue() : route.abort();
    });
    await context.routeWebSocket((url) => !isLoopback(url), (socket) => socket.close());


    const makePage = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(8500);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.clock.setFixedTime(new Date('2026-12-14T01:00:00Z'));
      await page.goto(baseUrl);
      await page.locator('[data-dashboard-root]').waitFor();
      return page;
    };
    const page = await makePage();
    // A new browser must not start with every old schedule marked new.
    await page.waitForFunction(() => localStorage.getItem('portal-schedule-reads-v1'));
    assert.equal(await page.locator('[data-new-schedule-count]').count(), 0);
    schedules.push(event(10, '신규 일정', '17:00'));
    const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
    await refresh();
    await page.locator('[data-new-schedule-count="1"]:visible').waitFor();
    schedules.pop();

    // Simulate an existing browser that had opened the old calendar through ID 3.
    await page.evaluate(() => {
      localStorage.removeItem('portal-schedule-reads-v1');
      localStorage.setItem('last_seen_schedule_id', '3');
    });
    await page.reload();
    const openCalendar = (target) => target.getByRole('button', { name: '일정 공유', exact: true }).click();
    const banner = (count) => page.getByRole('button', { name: '새 일정 ' + count + '건 모아보기' });
    const list = page.getByRole('dialog', { name: /새 일정/ });
    const detail = page.getByRole('dialog', { name: '일정 상세' });
    const closeDetail = async () => {
      await detail.getByRole('button', { name: '닫기', exact: true }).click();
      await detail.waitFor({ state: 'hidden' });
    };
    await page.locator('[data-new-schedule-count="3"]:visible').waitFor();
    await openCalendar(page);
    await banner(3).waitFor();
    assert.equal(await page.locator('[data-new-day-count="1"]').count(), 3, 'include hidden fourth item and both days of a range');
    assert.equal(await page.locator('[data-calendar-detail-category][data-new-schedule]').count(), 1);
    await capture(page, 'new-schedule-calendar');
    await banner(3).click();
    assert.deepEqual(await list.locator('[data-new-schedule-id]').evaluateAll(rows => rows.map(row => Number(row.dataset.newScheduleId))), [8, 6, 4]);
    await capture(page, 'new-schedule-list');
    await page.keyboard.press('Escape');
    await banner(3).waitFor();
    await page.getByRole('banner').getByRole('button', { name: '문서함 홈으로 이동', exact: true }).click();
    await page.locator('[data-new-schedule-count="3"]:visible').waitFor();
    const other = await makePage();
    await other.locator('[data-new-schedule-count="3"]:visible').waitFor();
    await openCalendar(page);
    await banner(3).click();
    await list.locator('[data-new-schedule-id="8"]').click();
    await detail.getByText(/내년도 사업계획 검토/).waitFor();
    await closeDetail();
    await page.locator('[data-calendar-day-number="2027-01-05"]').waitFor();
    await other.locator('[data-new-schedule-count="2"]:visible').waitFor();
    await other.close();
    await page.reload();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('[data-new-schedule-count="2"]:visible').waitFor();
    await openCalendar(page);
    await banner(2).click();
    assert.equal(await list.evaluate(d => d.scrollWidth <= d.clientWidth + 1), true);
    await capture(page, 'new-schedule-mobile');
    await list.getByRole('button', { name: '새 일정 목록 닫기' }).click();
    await page.locator('[data-calendar-detail-category][data-new-schedule]').scrollIntoViewIfNeeded();
    await capture(page, 'new-schedule-mobile-day');
    await page.locator('[data-calendar-detail-category][data-new-schedule]').click();
    await closeDetail();
    await banner(1).waitFor();
    // The user stays on the calendar while another schedule arrives.
    schedules.push(event(11, '당일 현장 회의', '16:30'));
    await refresh();
    await banner(2).click();
    await list.getByText('당일 현장 회의').waitFor();
    await list.getByRole('button', { name: '모두 확인' }).click();
    await page.reload();
    await page.locator('[data-dashboard-day="today"] [data-dashboard-count]').filter({hasText: /^5$/}).waitFor();
    assert.equal(await page.locator('[data-new-schedule-count]').count(), 0);
    schedules.push(event(12, '확인 이후 추가', '17:00'));
    await refresh();
    await page.locator('[data-new-schedule-count="1"]:visible').waitFor();
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedWrites, []);
    console.log('New schedule list, individual reads, other tabs, multiple months, mobile, live refresh and bulk reads passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
