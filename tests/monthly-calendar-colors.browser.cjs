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

for (const [day, type, title, time, end] of [
  [1, 'meeting', '재활센터 운영 회의', '09:30'], [1, 'business_trip', '협력기관 방문', '14:00'],
  [1, 'internal', '교육 자료 검토'], [1, 'leave', '이하늘'], [1, 'leave', '김서연'],
  [4, 'business_trip', '찾아가는 건강 상담', '10:30'], [7, 'internal', '교육 일정 조율'],
  [7, 'meeting', '팀회의', '10:00'], [8, 'business_trip', '방문 재활', '13:30'],
  [7, 'leave', '정지우', null, 9], [9, 'meeting', '정책결정회의', '12:30'],
  [11, 'internal', '연말 실적 취합'], [14, 'meeting', '사업 평가회', '13:00'],
  [15, 'internal', '운영계획 초안 작성'], [15, 'meeting', '간담회', '14:00'], [15, 'leave', '최서진'],
  [16, 'business_trip', '학교 적응 지원', '14:30'], [17, 'internal', '주간 보고'],
  [18, 'meeting', '공공어린이재활운영단 회의', '09:30'], [22, 'internal', '자료 배포'],
  [23, 'business_trip', '의료 지원', '09:00'], [24, 'leave', '김서연'], [28, 'general', '기록물 정리'],
  [29, 'meeting', '월례회의', '16:00'], [31, 'general', '연간 업무 마감'],
]) {
  schedules.push({
    ...schedules[0], id: schedules.length + 1, schedule_type: type, title, is_notice: false,
    date: `2026-12-${String(day).padStart(2, '0')}`, end_date: end ? `2026-12-${String(end).padStart(2, '0')}` : null,
    start_time: time ?? null, end_time: null, location: day === 1 && type === 'meeting' ? '본관 2층 회의실' : '',
  });
}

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
    const cell = (day) => page.locator(`[data-calendar-date="2026-12-${String(day).padStart(2, '0')}"]`);
    await dayNumber(2).waitFor();
    await page.locator('[title="테스트 성탄절"]').waitFor();

    const color = (day) => dayNumber(day).evaluate((node) => getComputedStyle(node).color);
    const hasColorClass = (day, name) => dayNumber(day).evaluate((node, className) => node.classList.contains(className), name);
    const neutralWeekday = await color(2);
    assert.ok(await hasColorClass(2, 'text-slate-800'));
    for (const day of [3, 10, 21]) {
      await cell(day).getByRole('button', { name: `12월 ${day}일, 일정 1건`, exact: true }).waitFor();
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

    const details = page.locator('[data-calendar-detail-category]');
    const busyDay = cell(1);
    const busyDayButton = busyDay.getByRole('button', { name: '12월 1일, 일정 5건', exact: true });
    await busyDayButton.waitFor();
    assert.equal(await busyDay.locator('[data-calendar-category]').count(), 3);
    assert.equal(await details.count(), 5);
    assert.doesNotMatch(await busyDay.innerText(), /시간 미정/);
    const capture = async (name) => {
      if (!process.env.NAS_PREVIEW_DIR) return;
      await page.screenshot({ path: require('node:path').join(process.env.NAS_PREVIEW_DIR, `nas-calendar${name}.png`), animations: 'disabled' });
    };
    const calendar = page.getByRole('region', { name: '일정 공유 달력' });
    const detail = page.getByRole('dialog', { name: '일정 상세' });
    for (const [width, height, name] of [[1902, 913, ''], [1366, 768, '-laptop'], [1280, 768, '-compact'], [390, 844, '-mobile'], [320, 640, '-small']]) {
      await page.setViewportSize({ width, height });
      await page.mouse.move(1, 1);
      await page.evaluate(() => document.fonts.ready);
      await capture(name);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.ok(await calendar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), `calendar fits at ${width}`);
      assert.ok(await busyDay.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), `fit busy day at ${width}`);
      if (width > 640) {
        assert.ok(await busyDay.locator('[data-calendar-category]').evaluateAll((buttons) => buttons.every((button) =>
          parseFloat(getComputedStyle(button).fontSize) >= 12 && button.getBoundingClientRect().bottom <= button.closest('[data-calendar-date]').getBoundingClientRect().bottom)));
        const centers = await calendar.locator('h3, h3 ~ button, [data-schedule-scope], [aria-label="주간 출력"], [aria-label="주간 출력"] + button').evaluateAll(
          (nodes) => nodes.map(node => node.getBoundingClientRect().top + node.offsetHeight / 2));
        assert.equal(centers.length, 7);
        assert.ok(Math.max(...centers) - Math.min(...centers) <= 2, `single calendar toolbar at ${width}`);
        if (width === 1902) {
          await calendar.getByLabel('일정 분류 색상').waitFor();
          await busyDay.getByText('09:30', { exact: true }).waitFor();
        } else if (width === 1280) {
          await calendar.getByRole('button', { name: '유형 안내' }).click();
          const key = calendar.locator('#calendar-key');
          await key.getByText('휴가·조퇴·외출').waitFor();
          await page.keyboard.press('Escape');
          await key.waitFor({ state: 'hidden' });
        }
      } else {
        assert.equal(await busyDay.locator('[data-calendar-dot-category]:visible').count(), 3);
      }
      await dayNumber(18).click();
      await details.getByText(/공공어린이재활운영단 회의/).waitFor();
      assert.ok(!await detail.isVisible(), 'selecting a date only updates the list');
      await dayNumber(1).click();
      assert.equal(await details.count(), 5);
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await cell(18).locator('[data-calendar-category="meeting"]').click();
    await detail.getByText(/공공어린이재활운영단 회의/).first().waitFor();
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.matches('[data-calendar-category="meeting"]'));
    await details.getByText(/공공어린이재활운영단 회의/).waitFor();
    await page.getByRole('button', { name: '다음 달', exact: true }).click();
    await page.locator('[data-calendar-day-number="2027-01-31"]').waitFor();
    await page.getByRole('button', { name: '오늘', exact: true }).click();
    await busyDayButton.waitFor();
    assert.equal(await busyDayButton.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedWrites, []);
    console.log('Monthly calendar colors: notice/urgent weekdays neutral; Saturday blue; Sunday and holiday red; notice and urgency markers retained.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
