/* eslint-disable @typescript-eslint/no-require-imports -- Optional browser smoke test; use an installed Playwright module through PLAYWRIGHT_MODULE. */
// Run against a local dev server: node tests/whiteboard-import.browser.cjs
// Every Supabase request is mocked. This test never reads or changes live data.
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const baseUrl = process.env.WHITEBOARD_TEST_URL || 'http://127.0.0.1:3000';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname), 'Browser test must run locally');
const baseSchedule = {
  title: '의료지원', date: '2026-11-04', end_date: null, start_time: '10:00', end_time: '11:00',
  schedule_type: 'internal', absence_type: 'annual', is_urgent: false, is_notice: false, is_todo: false, is_completed: false,
};
const photoRow = (overrides = {}) => ({
  ...baseSchedule, source_text: '4일 의료지원 10:00', ink_color: 'blue', color_confidence: 0.95, confidence: 0.92, warnings: [], ...overrides,
});
const photo = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640"><rect width="960" height="640" fill="white"/><text x="40" y="60" font-size="32">2026-11</text><text x="40" y="130" fill="blue" font-size="28">4 10:00 schedule</text></svg>');
const largePhoto = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3550" height="2400"><rect width="3550" height="2400" fill="white"/><path d="M0 1200H3550M0 1900H3550M0 2390H3550M800 1200V2390M1600 1200V2390M2400 1200V2390" stroke="black" stroke-width="8"/><text x="830" y="1878" fill="orangered" font-size="38">휴-가</text><text x="1630" y="1878" fill="orangered" font-size="38">휴-가</text></svg>');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul' });
  const writes = [];
  const requests = [];
  const errors = [];
  const failures = [];
  let analysis = { schedules: [], visible_months: ['2026-11'], analysis_warnings: [] };
  let stalledAnalysis;
  let failNextUpdate = false;
  const userId = '11111111-1111-4111-8111-111111111111';
  const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
  const existing = [
    { ...baseSchedule, id: 1, date: '2026-12-04', title: '다음달 미리 등록한 일정' },
    { ...baseSchedule, id: 2, title: '야간 기간 일정', date: '2026-11-05', end_date: '2026-11-07', start_time: '22:00:00', end_time: '09:00:00', is_urgent: true },
    { ...baseSchedule, id: 3, title: '휴가', date: '2026-11-22', schedule_type: 'leave', start_time: null, end_time: null },
  ];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/rpc/portal_release_status') && route.request().method() === 'GET') return reply({ last_release: 2026122901, connected: true, pending: false, push: false });
    if (url.pathname.startsWith('/auth/v1/')) return reply({
      access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000,
      user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' },
    });
    if (url.pathname.includes('/functions/v1/analyze-whiteboard')) {
      requests.push(request.postDataJSON());
      if (stalledAnalysis) {
        const stalled = stalledAnalysis;
        stalledAnalysis = null;
        await stalled;
        return route.abort();
      }
      return reply(analysis);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
      if (url.pathname.endsWith('/list_important_schedules')) return reply([]);
      if (['list_team_members', 'get_my_team_member', 'list_my_team_notifications'].some((rpc) => url.pathname.endsWith('/' + rpc))) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Team identity unavailable in legacy fixture' }) });
      writes.push({ pathname: url.pathname, body: request.postDataJSON() });
      return reply(0);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (request.method() !== 'GET') {
        if (failNextUpdate && request.method() === 'PATCH') {
          failNextUpdate = false;
          return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: '일시적인 오류' }) });
        }
        writes.push({ pathname: url.pathname, query: url.search, body: request.postDataJSON() });
        return reply([]);
      }
      return reply(url.pathname.endsWith('/schedules') ? existing : []);
    }
    if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    return route.abort();
  });
  await context.routeWebSocket((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (socket) => socket.close());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => failures.push({ url: request.url(), error: request.failure()?.errorText }));
  await page.clock.setFixedTime(new Date('2026-11-03T01:00:00Z'));
  try {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();
    const openAndAnalyze = async (inputPhoto = photo) => {
      await page.getByRole('button', { name: /화이트보드 가져오기|사진 분석/ }).click();
      await page.locator('input[type="file"]').first().setInputFiles({ name: 'board.svg', mimeType: 'image/svg+xml', buffer: inputPhoto });
      await page.getByText('빨강·보라 · 회의', { exact: true }).waitFor();
      await page.getByRole('button', { name: '일정 분석 시작' }).click();
      await page.getByRole('heading', { name: '추출된 일정 확인' }).waitFor();
    };

    // Clipboard import, a stalled analysis and a malformed response must all
    // leave the picture available for a successful retry without any writes.
    await page.getByRole('button', { name: /화이트보드 가져오기|사진 분석/ }).click();
    await page.getByRole('dialog').evaluate((dialog, svg) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([svg], 'board.svg', { type: 'image/svg+xml' }));
      dialog.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, photo.toString());
    const start = page.getByRole('button', { name: '일정 분석 시작' });
    let release;
    stalledAnalysis = new Promise((resolve) => { release = resolve; });
    const stalled = page.waitForRequest('**/functions/v1/analyze-whiteboard');
    await start.click();
    await stalled;
    await page.getByRole('button', { name: '분석 취소' }).click();
    release();
    analysis = {};
    await start.click();
    await page.getByText(/분석 결과를 읽지 못했습니다/).waitFor();
    analysis = { schedules: [photoRow({ requires_confirmation: true })], visible_months: ['2026-11'] };
    await start.click();
    await page.getByRole('button', { name: '확인 필요한 일정 1건' }).click();
    assert.ok(await page.getByRole('button', { name: '선택 일정 0건 반영' }).isDisabled());
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    assert.equal(writes.length, 0);

    // Zero results must still allow direct addition and focus the new title.
    analysis = { schedules: [], visible_months: ['2026-11'], analysis_warnings: [] };
    await openAndAnalyze();
    assert.ok(!requests.at(-1).reviewDetailBase64);
    assert.equal(await page.getByRole('button', { name: '일정 추가', exact: true }).count(), 1);
    await page.getByRole('button', { name: '일정 추가', exact: true }).click();
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).count(), 1);
    await page.getByLabel('일정 제목', { exact: true }).fill('사진에서 누락된 일정');
    await page.getByRole('button', { name: '이 일정 제외' }).click();
    assert.equal(await page.getByRole('button', { name: '일정 추가', exact: true }).count(), 1);
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    assert.equal(writes.length, 0);

    // Four separate rows survive; next month's DB event never appears in review.
    analysis = {
      schedules: [photoRow(), photoRow({ title: '두번째 일정', start_time: '11:00', end_time: '12:00' }), photoRow({ title: '세번째 일정', start_time: '', end_time: '' }), photoRow({ title: '네번째 일정', start_time: '', end_time: '', confidence: 0.6 })],
      visible_months: ['2026-11'], visible_schedule_count: 4, analysis_warnings: [],
    };
    await openAndAnalyze();
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).count(), 4);
    assert.ok((await page.getByLabel('일정 제목', { exact: true }).evaluateAll((inputs) => inputs.map((input) => input.value))).every((title) => !title.includes('다음달')));
    assert.equal(await page.getByText('파랑 · 내부일정', { exact: true }).count(), 4);
    assert.equal(requests.at(-1).targetMonth, '2026-11');
    // Review filter changes visibility only, never silently drops selected rows.
    await page.getByRole('button', { name: '확인 필요한 일정 1건' }).click();
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).count(), 1);
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).inputValue(), '네번째 일정');
    assert.equal(await page.getByRole('button', { name: '선택 일정 4건 반영' }).count(), 1);
    await page.getByRole('button', { name: '전체 4건', exact: true }).click();
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).count(), 4);
    await page.screenshot({ path: path.join(os.tmpdir(), 'my-portal-whiteboard-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel('일정 제목', { exact: true }).last().scrollIntoViewIfNeeded();
    const addBox = await page.getByRole('button', { name: '일정 추가', exact: true }).boundingBox();
    assert.ok(addBox && addBox.y + addBox.height <= 844 && addBox.y >= 0, 'Add stays in the mobile viewport');
    assert.ok(await page.getByLabel('일정 제목', { exact: true }).first().evaluate((el) => getComputedStyle(el).fontSize === '16px'));
    assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth), 'Mobile form does not overflow horizontally');
    const screenshot = path.join(os.tmpdir(), 'my-portal-whiteboard-mobile.png');
    await page.screenshot({ path: screenshot });
    await page.getByRole('button', { name: '일정 추가', exact: true }).click();
    await page.getByRole('button', { name: '변경 0건', exact: true }).click();
    assert.equal(await page.getByLabel('일정 제목', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '선택 일정 5건 반영' }).click();
    await page.getByText(/5번째 일정의 제목/).waitFor();
    assert.ok(await page.locator('[data-whiteboard-draft]').last().evaluate((row) => row === document.activeElement));
    assert.equal(writes.length, 0);
    await page.getByLabel('일정 제목', { exact: true }).last().fill('직접 보완한 다섯번째 일정');
    const manualStart = page.getByLabel('시작 시간', { exact: true }).last();
    await manualStart.fill('2577');
    await manualStart.press('Tab');
    assert.equal(await manualStart.getAttribute('aria-invalid'), 'true');
    await page.getByRole('button', { name: '변경 0건', exact: true }).click();
    await page.getByRole('button', { name: '선택 일정 5건 반영' }).click();
    await page.getByText(/5번째 일정의 시간을 확인/).waitFor();
    assert.equal(writes.length, 0);
    assert.equal(await manualStart.inputValue(), '2577');
    await manualStart.fill('1630');
    await manualStart.press('Tab');
    assert.equal(await manualStart.inputValue(), '4:30');
    assert.ok(await manualStart.evaluate((el) => el.closest('label').innerText.includes('오후')));
    const manualEnd = page.getByLabel('종료 시간', { exact: true }).last();
    await manualEnd.fill('1800');
    await manualEnd.press('Enter');
    await manualEnd.fill('');
    await manualEnd.press('Tab');
    assert.equal(await manualEnd.inputValue(), '');
    await page.getByRole('button', { name: '선택 일정 5건 반영' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.length, 5);
    assert.equal(writes[0].body[4].start_time, '16:30');
    assert.equal(writes[0].body[4].end_time, null);
    assert.ok(writes[0].body.every((item) => item.date.startsWith('2026-11')));

    // Inherited range end dates must reach both validation and update payload.
    analysis = { schedules: [photoRow({ title: '야간 기간 일정', date: '2026-11-05', start_time: '23:00', end_time: '09:00', is_urgent: false })], visible_months: ['2026-11'], analysis_warnings: [] };
    await openAndAnalyze();
    await page.getByRole('button', { name: '긴급 예', exact: true }).waitFor();
    await page.getByRole('button', { name: '선택 일정 1건 반영' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(writes.at(-1).body.end_date, '2026-11-07');
    assert.equal(writes.at(-1).query, '?id=eq.2');
    assert.ok(!Object.hasOwn(writes.at(-1).body, 'is_urgent'), 'ordinary import updates preserve existing urgency on the server');

    // Legacy outputs still sometimes mark colored or starred rows as urgent.
    analysis = {
      schedules: [
        ...['15', '16', '17', '18'].map((day) => photoRow({ title: '휴가', source_text: '휴-가', date: '2026-11-' + day, start_time: null, end_time: null, ink_color: 'orange', schedule_type: 'leave', is_urgent: true })),
        photoRow({ title: '협의회', source_text: '*협의회', date: '2026-11-16', schedule_type: 'meeting', ink_color: 'red', is_urgent: true }),
        photoRow({ title: '운영 회의', source_text: '★운영 회의', date: '2026-11-17', schedule_type: 'meeting', ink_color: 'purple', is_urgent: true, requires_confirmation: true, warnings: ['시간이 다르게 읽혔습니다.'] }),
      ],
      visible_months: ['2026-11'], analysis_warnings: [],
    };
    await openAndAnalyze(largePhoto);
    const detail = Buffer.from(requests.at(-1).reviewDetailBase64, 'base64');
    assert.equal(detail.subarray(0, 2).toString('hex'), 'ffd8');
    assert.ok(detail.length <= 1024 * 1024);
    const rows = page.locator('[data-whiteboard-draft]');
    assert.equal(await rows.getByRole('button', { name: '긴급 아니오', exact: true }).count(), 3);
    assert.equal(await rows.getByText('보라 필기', { exact: true }).count(), 1);
    const period = rows.filter({ has: page.locator('[data-whiteboard-leave-period]') });
    assert.equal(await period.count(), 1);
    await period.getByText('11.15~11.18 · 기간 휴가', { exact: true }).waitFor();
    assert.equal(await period.getByLabel('시작 날짜', { exact: true }).inputValue(), '2026-11-15');
    assert.equal(await period.getByLabel('종료 날짜', { exact: true }).inputValue(), '2026-11-18');
    await rows.last().getByRole('button', { name: '긴급 아니오', exact: true }).click();
    await rows.last().getByLabel('시작 시간', { exact: true }).fill('10:30');
    await page.getByRole('button', { name: '선택 일정 2건 반영' }).waitFor();
    await rows.last().getByRole('button', { name: '일정 선택', exact: true }).click();
    await page.getByRole('button', { name: '선택 일정 3건 반영' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.deepEqual(writes.at(-1).body.map((item) => item.is_urgent), [false, false, true]);
    assert.deepEqual(writes.at(-1).body.filter((item) => item.schedule_type === 'leave').map(({ date, end_date }) => [date, end_date]), [['2026-11-15', '2026-11-18']]);
    assert.equal(writes.at(-1).body.at(-1).start_time, '10:30');
    assert.ok(writes.at(-1).body.every((item) => item.is_notice === false));

    analysis = {
      schedules: ['21', '22', '23'].map((day) => photoRow({ title: '휴가', source_text: '휴-나', date: '2026-11-' + day, start_time: null, end_time: null, ink_color: 'orange', schedule_type: 'leave' })),
      visible_months: ['2026-11'], analysis_warnings: [],
    };
    const writesBeforeOverlap = writes.length;
    await openAndAnalyze();
    await page.getByText('11.21~11.23 · 기간 휴가', { exact: true }).waitFor();
    await page.getByText('기존 휴가와 기간이 겹침', { exact: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: '선택 일정 0건 반영' }).isDisabled());
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    assert.equal(writes.length, writesBeforeOverlap);

    // A successful insert followed by a failed update must not insert twice.
    analysis = {
      schedules: [photoRow({ title: '지역 연계 점검' }), photoRow({ title: '야간 기간 일정', date: '2026-11-05', start_time: '23:00', end_time: '09:00' })],
      visible_months: ['2026-11'],
    };
    failNextUpdate = true;
    await openAndAnalyze();
    await page.getByRole('button', { name: '선택 일정 2건 반영' }).click();
    await page.getByRole('alert').filter({ hasText: '1건을 반영했습니다' }).waitFor();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.getByLabel('일정 제목', { exact: true }).inputValue(), '야간 기간 일정');
    await page.getByRole('button', { name: '선택 일정 1건 반영' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(writes.length, writesBeforeOverlap + 2);
    assert.equal(writes.at(-2).body[0].title, '지역 연계 점검');
    assert.equal(writes.at(-1).query, '?id=eq.2');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['zero-result add', 'last-delete add', 'four photo rows', 'future-month isolation', 'review filter preserves selections', 'mobile fixed actions', 'manual addition saved', 'existing overnight range and urgency preserved', 'JPEG zoom of large photo', 'adjacent short leave notes save as one date range', 'red and purple not urgent', 'manual urgency toggle', 'overlapping pre-existing leave is not selected by default'], screenshot }, null, 2));
  } catch (error) {
    console.error(await page.locator('body').innerText());
    console.error('Browser errors:', errors);
    console.error('Failed requests:', failures);
    throw error;
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
