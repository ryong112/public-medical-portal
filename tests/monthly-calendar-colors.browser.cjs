/* eslint-disable @typescript-eslint/no-require-imports -- Local Playwright regression with synthetic data. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const baseUrl = process.env.MONTHLY_CALENDAR_TEST_URL || 'http://127.0.0.1:3000';
const isLoopback = (url) => ['127.0.0.1', 'localhost'].includes(url.hostname);
assert.ok(isLoopback(new URL(baseUrl)), 'Monthly calendar browser test must run locally');

const userId = '11111111-1111-4111-8111-111111111111';
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
const user = { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' };
const schedules = [3, 10, 21].map((day, index) => ({
  id: index + 1,
  title: `테스트 공지 ${day}`,
  date: `2026-12-${String(day).padStart(2, '0')}`,
  end_date: null, start_time: '10:00', end_time: '11:00',
  schedule_type: 'meeting', absence_type: 'annual',
  is_notice: true, is_urgent: day === 10, is_todo: false, is_completed: false,
}));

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

    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-12-01T01:00:00Z'));
    await page.goto(baseUrl);
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();
    const dayNumber = (day) => page.locator(`[data-calendar-day-number="2026-12-${String(day).padStart(2, '0')}"]`);
    const cell = (day) => page.getByRole('button', { name: `12월 ${day}일, 일정 1건`, exact: true });
    await dayNumber(2).waitFor();
    await page.locator('[title="테스트 성탄절"]').waitFor();

    const color = (day) => dayNumber(day).evaluate((node) => getComputedStyle(node).color);
    const hasColorClass = (day, name) => dayNumber(day).evaluate((node, className) => node.classList.contains(className), name);
    const neutralWeekday = await color(2);
    assert.ok(await hasColorClass(2, 'text-slate-800'));
    for (const day of [3, 10, 21]) {
      await cell(day).waitFor();
      assert.equal(await color(day), neutralWeekday, `December ${day} notice or urgency must not change the date number`);
      assert.ok(await hasColorClass(day, 'text-slate-800'), `December ${day} remains an ordinary weekday`);
    }
    for (const day of [3, 21]) {
      await cell(day).getByText('공지', { exact: true }).waitFor();
    }
    await cell(10).locator('svg.lucide-siren').waitFor();
    assert.ok(await hasColorClass(5, 'text-blue-500'), 'Saturday is blue');
    assert.ok(await hasColorClass(6, 'text-red-500'), 'Sunday is red');
    assert.ok(await hasColorClass(25, 'text-red-600'), 'Synthetic public holiday is red');
    for (const day of [5, 6, 25]) assert.notEqual(await color(day), neutralWeekday, `December ${day} uses a weekend or holiday color`);

    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedWrites, []);
    console.log('Monthly calendar colors: notice/urgent weekdays neutral; Saturday blue; Sunday and holiday red; notice and urgency markers retained.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
