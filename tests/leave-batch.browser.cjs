/* eslint-disable @typescript-eslint/no-require-imports -- Local-only Chromium regression with mocked authentication and schedules. */
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseUrl = process.env.LEAVE_TEST_URL || 'http://127.0.0.1:3177';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname));
const userId = '11111111-1111-4111-8111-111111111111';
const members = [
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_name: '김민수', handle: 'minsu' },
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_name: '이지영', handle: 'jiyoung' },
];
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
  context.setDefaultNavigationTimeout(60000);
  const writes = [], unexpected = [], errors = [], screenshots = [], schedules = [];
  let nextId = 100;
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/rpc/portal_release_status') && route.request().method() === 'GET') return reply({ last_release: 2026122901, connected: true, pending: false, push: false });
    if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' } });
    if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
    if (url.pathname.includes('/rest/v1/rpc/')) {
      const rpc = url.pathname.split('/').at(-1);
      if (rpc === 'list_team_members') return reply(members);
      if (rpc === 'get_my_team_member') return reply(members[0]);
      if (rpc === 'team_responsibility_available') return reply(true);
      if (rpc === 'list_my_team_notifications' || rpc === 'list_important_schedules') return reply([]);
      unexpected.push(rpc); return reply({ message: 'Unexpected RPC blocked' }, 403);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.split('/').at(-1);
      if (request.method() !== 'GET') {
        if (table !== 'schedules') { unexpected.push(`${request.method()} ${table}`); return reply({}, 403); }
        const body = request.postDataJSON(); writes.push({ method: request.method(), body });
        if (request.method() === 'POST') schedules.push(...(Array.isArray(body) ? body : [body]).map((item) => ({ id: nextId++, ...item })));
        return reply([]);
      }
      if (table === 'schedules') return reply(schedules);
      if (table === 'categories') return reply([{ id: 1, name: '공유자료', order_index: 0 }]);
      return reply([]);
    }
    if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
    if (url.origin === new URL(baseUrl).origin) return route.continue();
    return route.abort();
  });
  await context.routeWebSocket((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (socket) => socket.close());
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => { void dialog.dismiss(); });
  await page.clock.setFixedTime(new Date('2026-11-13T01:00:00Z'));
  const form = () => page.locator('dialog[open]');
  const title = () => form().locator('input[name="title"]');
  const addAnother = () => form().getByRole('button', { name: /추가 입력/ });
  const select = (index) => form().locator(`[data-leave-batch-select="${index}"]`);
  const chooseOwner = async (member) => {
    await form().getByRole('combobox', { name: '담당 팀원', exact: true }).fill(`@${member.handle}`);
    await form().getByRole('option', { name: new RegExp(`@${member.handle}`) }).click();
  };
  const openNew = async () => { await page.getByRole('button', { name: '이 날짜에 일정 추가', exact: true }).click(); await form().waitFor(); };
  const save = async () => { await form().locator('button[type="submit"]').click(); await form().waitFor({ state: 'hidden' }); };
  const assertAnnualFixedTime = async (start = '09:00', end = '18:00') => {
    const fixed = form().locator('[data-annual-leave-fixed-time]');
    assert.equal(await fixed.isVisible(), true);
    assert.ok((await fixed.innerText()).includes(start)); assert.ok((await fixed.innerText()).includes(end));
    assert.equal(await form().getByRole('button', { name: '시간 미정', exact: true }).count(), 0);
    assert.equal(await form().getByLabel('시작 시간 직접 입력', { exact: true }).count(), 0);
    assert.equal(await form().getByLabel('종료 시간 직접 입력', { exact: true }).count(), 0);
  };
  const capture = async (name) => {
    const file = path.join(os.tmpdir(), `my-portal-leave-batch-${name}.png`);
    await page.screenshot({ path: file }); screenshots.push(file);
  };
  try {
    await page.goto(baseUrl); await page.locator('[data-dashboard-root]').waitFor();
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();
    await openNew();
    assert.equal(await addAnother().count(), 0, 'ordinary schedules have no leave-only extra-input control');
    await title().fill('기존 단건 업무'); await save();
    assert.equal(writes.length, 1); assert.equal(writes[0].body.length, 1);

    await openNew();
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await chooseOwner(members[0]);
    await assertAnnualFixedTime();
    await addAnother().click();
    assert.equal(writes.length, 1, 'extra input does not prematurely write the completed first leave');
    assert.equal(await form().locator('[data-leave-batch-select]').count(), 2);
    assert.equal(await title().inputValue(), '', 'the next leave starts without copying a person');
    assert.equal(await form().getByLabel('일정 날짜', { exact: true }).inputValue(), '2026-11-13');
    assert.equal(await form().getByRole('button', { name: '연차', exact: true }).getAttribute('aria-pressed'), 'true');
    await assertAnnualFixedTime();
    assert.equal(await form().getByRole('list', { name: '담당 팀원 선택됨', exact: true }).count(), 0);
    assert.equal(await form().getByRole('list', { name: '참석 팀원 선택됨', exact: true }).count(), 0);
    await form().locator('button[type="submit"]').click();
    assert.equal(await form().isVisible(), true, 'an unfinished extra leave cannot silently save only the earlier items');
    assert.equal(writes.length, 1, 'blank extra input never writes a partial batch');

    await chooseOwner(members[1]);
    await form().getByLabel('일정 날짜', { exact: true }).fill('2026-11-14');
    await form().getByRole('button', { name: '조퇴', exact: true }).click();
    assert.equal(await form().getByRole('button', { name: '시간 미정', exact: true }).getAttribute('aria-pressed'), 'true', 'a fresh batch item retains its raw no-time mode outside annual leave');
    await form().getByRole('button', { name: '시작만', exact: true }).click();
    const invalidStart = form().getByLabel('시작 시간 직접 입력', { exact: true });
    await invalidStart.fill('1561');
    await addAnother().click();
    assert.equal(await form().locator('[data-leave-batch-select]').count(), 2);
    await select(0).click();
    assert.equal(await select(1).getAttribute('aria-pressed'), 'true');
    await form().locator('button[type="submit"]').click();
    assert.equal(await invalidStart.inputValue(), '1561');
    assert.equal(await invalidStart.getAttribute('aria-invalid'), 'true');
    assert.equal(writes.length, 1, 'invalid time blocks switching, adding and saving a leave batch');
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).fill('1500');
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).press('Tab');
    await select(0).click();
    assert.equal(await title().inputValue(), '휴가) 김민수');
    assert.equal(await form().getByLabel('일정 날짜', { exact: true }).inputValue(), '2026-11-13');
    await assertAnnualFixedTime();
    await select(1).click();
    assert.equal(await title().inputValue(), '조퇴) 이지영');
    assert.equal(await form().getByLabel('일정 날짜', { exact: true }).inputValue(), '2026-11-14');
    assert.match(await form().getByLabel('시작 시간 직접 입력', { exact: true }).inputValue(), /^(?:15|3):00$/u);
    assert.equal(await form().getByText('오후', { exact: true }).count(), 1, 'the restored afternoon input keeps its PM marker');
    await addAnother().click();
    assert.equal(await form().locator('[data-leave-batch-select]').count(), 3);
    await form().locator('[data-leave-batch-remove="2"]').click();
    assert.equal(await form().locator('[data-leave-batch-select]').count(), 2, 'removing the blank third draft retains the two finished leaves');
    await addAnother().click();
    await chooseOwner(members[0]);
    await form().getByLabel('일정 날짜', { exact: true }).fill('2026-11-15');
    const halfDay = () => form().locator('[aria-label="반차 시간대"]');
    await halfDay().getByRole('button', { name: '오전', exact: true }).click();
    await assertAnnualFixedTime('09:00', '12:00');
    assert.equal(await title().inputValue(), '오전반차) 김민수');
    await halfDay().getByRole('button', { name: '오후', exact: true }).click();
    await assertAnnualFixedTime('13:00', '18:00');
    assert.equal(await title().inputValue(), '오후반차) 김민수');
    await select(0).click(); await assertAnnualFixedTime();
    assert.equal(await title().inputValue(), '휴가) 김민수', 'the full-day entry is not changed by another entry half-day selection');
    await select(2).click();
    await assertAnnualFixedTime('13:00', '18:00');
    assert.equal(await halfDay().getByRole('button', { name: '오후', exact: true }).getAttribute('aria-pressed'), 'true');
    await capture('three-full-early-half-drafts');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await form().evaluate((dialog) => {
      const bounds = dialog.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
    }), 'the two-draft form fits a 390px screen without horizontal overflow');
    const footer = await form().locator('footer').boundingBox();
    assert.ok(footer.y >= 0 && footer.y + footer.height <= 844, 'mobile batch save controls remain on screen');
    await capture('three-full-early-half-drafts-mobile-390');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(() => (localStorage.getItem('schedule-draft:2026-11-13') || '').includes('이지영'));
    await form().getByRole('button', { name: '취소', exact: true }).click();
    await form().waitFor({ state: 'hidden' }); assert.equal(writes.length, 1);
    await openNew(); await form().getByRole('button', { name: '복원', exact: true }).click();
    assert.equal(await form().locator('[data-leave-batch-select]').count(), 3, 'cancel and restore preserves full, early and half-day entries');
    await select(0).click(); await assertAnnualFixedTime();
    await select(1).click(); assert.equal(await title().inputValue(), '조퇴) 이지영');
    assert.match(await form().getByLabel('시작 시간 직접 입력', { exact: true }).inputValue(), /^(?:15|3):00$/u);
    await select(2).click();
    assert.equal(await title().inputValue(), '오후반차) 김민수');
    await assertAnnualFixedTime('13:00', '18:00');
    assert.equal(await halfDay().getByRole('button', { name: '오후', exact: true }).getAttribute('aria-pressed'), 'true', 'draft restore keeps the annual half-day selection');
    await form().getByRole('button', { name: '휴가 3건 등록', exact: true }).waitFor();
    await save();
    assert.equal(writes.length, 2, 'the final action sends just one additional request');
    assert.equal(writes[1].method, 'POST'); assert.equal(writes[1].body.length, 3);
    const [first, second, third] = writes[1].body;
    assert.deepEqual([first.title, first.date, first.start_time, first.end_time, first.absence_type, first.owner_member_id], ['김민수', '2026-11-13', '09:00', '18:00', 'annual', members[0].id]);
    assert.deepEqual([second.title, second.date, second.start_time, second.end_time, second.absence_type, second.owner_member_id], ['이지영', '2026-11-14', '15:00', null, 'early', members[1].id]);
    assert.deepEqual([third.title, third.date, third.start_time, third.end_time, third.absence_type, third.owner_member_id], ['오후반차) 김민수', '2026-11-15', '13:00', '18:00', 'annual', members[0].id]);
    assert.ok(writes[1].body.every((item) => item.schedule_type === 'leave' && !/^(휴가|연차|조퇴|외출)\)/u.test(item.title)));
    assert.equal(await page.evaluate(() => localStorage.getItem('schedule-draft:2026-11-13')), null, 'successful batch submission clears its draft');
    await page.locator('[data-calendar-detail-category="leave"]').getByText('연차 · 김민수', { exact: true }).waitFor();
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['ordinary one-item submission unchanged', 'leave-only additional input resets person and defaults to fixed annual hours', 'no partial writes or blank batch submission', 'draft switching preserves independent full-day, early and half-day times', 'remove, cancel and restore preserve half-day selection and title', '390px layout and reachable save controls', 'one final POST array with full annual, editable early and canonical half-day titles'], screenshots }, null, 2));
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-6500)); console.error('Browser errors:', errors); throw error;
  } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
