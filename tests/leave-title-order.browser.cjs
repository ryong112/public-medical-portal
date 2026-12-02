/* eslint-disable @typescript-eslint/no-require-imports -- Local Chromium regression; every backend request is mocked. */
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseUrl = process.env.LEAVE_TEST_URL || 'http://127.0.0.1:3177';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname));

const userId = '11111111-1111-4111-8111-111111111111';
const owner = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_name: '김민수', handle: 'minsu' };
const attendee = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_name: '이지영', handle: 'jiyoung' };
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
const event = (id, title, extra = {}) => ({ id, title, date: '2026-11-13', end_date: null, start_time: '10:00', end_time: '11:00', schedule_type: 'meeting', absence_type: 'annual', is_notice: false, is_urgent: false, is_completed: false, is_todo: false, owner_name: null, owner_member_id: null, attendee_names: [], attendee_member_ids: [], location: null, linked_file_ids: [], ...extra });
const schedules = [
  event(1, '오전 업무', { start_time: '09:00' }),
  event(2, '오후 업무', { schedule_type: 'internal', start_time: '15:00', end_time: '16:00' }),
  event(3, '연차 대상', { schedule_type: 'leave', start_time: '08:00', end_time: '08:30' }),
  event(4, '조퇴 대상', { schedule_type: 'leave', absence_type: 'early_am', start_time: '07:00', end_time: '07:30' }),
  event(5, '외출 대상', { schedule_type: 'leave', absence_type: 'outing', start_time: '06:00', end_time: '06:30' }),
  event(6, '기간 연차', { schedule_type: 'leave', date: '2026-11-12', end_date: '2026-11-14', start_time: null, end_time: null }),
  event(7, '기간 업무', { schedule_type: 'business_trip', date: '2026-11-12', end_date: '2026-11-14', start_time: null, end_time: null }),
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
  context.setDefaultNavigationTimeout(60000);
  const writes = [], unexpected = [], errors = [], screenshots = [];
  let nextId = 100;
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' } });
    if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
    if (url.pathname.includes('/rest/v1/rpc/')) {
      const rpc = url.pathname.split('/').at(-1);
      if (rpc === 'list_team_members') return reply([owner, attendee]);
      if (rpc === 'get_my_team_member') return reply(owner);
      if (rpc === 'team_responsibility_available') return reply(true);
      if (rpc === 'list_my_team_notifications' || rpc === 'list_important_schedules') return reply([]);
      unexpected.push(rpc); return reply({ message: 'Unexpected RPC blocked by local fixture' }, 403);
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
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => { void dialog.dismiss(); });
  await page.clock.setFixedTime(new Date('2026-11-13T01:00:00Z'));
  const cards = () => page.locator('[data-calendar-detail-category]');
  const cell = (date) => page.locator('[role="button"]').filter({ has: page.locator(`[data-calendar-day-number="${date}"]`) });
  const form = () => page.locator('dialog[open]');
  const choose = async (label, member) => {
    await form().getByRole('combobox', { name: label, exact: true }).fill(`@${member.handle}`);
    await form().getByRole('option', { name: new RegExp(`@${member.handle}`) }).click();
  };
  const openNew = async () => { await page.getByRole('button', { name: '이 날짜에 일정 추가', exact: true }).click(); await form().waitFor(); };
  const save = async () => {
    await form().locator('button[type="submit"]').click(); await form().waitFor({ state: 'hidden' });
    const body = writes.at(-1).body; return Array.isArray(body) ? body[0] : body;
  };
  const assertGrouped = async (locator, label) => {
    const types = await locator.evaluateAll((nodes) => nodes.map((node) => node.dataset.calendarCategory || node.dataset.calendarDetailCategory));
    assert.ok(types.length > 0, `${label}: schedule rows are present`);
    const firstLeave = types.indexOf('leave');
    assert.ok(firstLeave < 0 || types.slice(firstLeave).every((type) => type === 'leave'), `${label}: leave never precedes remaining work: ${types.join(',')}`);
    return types;
  };
  const capture = async (name) => {
    const file = path.join(os.tmpdir(), `my-portal-leave-${name}.png`);
    await page.screenshot({ path: file }); screenshots.push(file);
  };
  try {
    await page.goto(baseUrl); await page.locator('[data-dashboard-root]').waitFor();
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-calendar-detail-category]').length === 7);
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      const rightTypes = await assertGrouped(cards(), 'same-day right list');
      assert.deepEqual(rightTypes.slice(0, 3).sort(), ['business_trip', 'internal', 'meeting']);
      assert.equal(rightTypes.filter((type) => type === 'leave').length, 4);
      const gridTypes = await assertGrouped(cell('2026-11-13').locator('[data-calendar-category]'), 'same-day grid');
      assert.ok(gridTypes.slice(0, 3).every((type) => type !== 'leave'), 'the limited grid prioritizes work before earlier-timed leave');
      for (const [date, periodLabel] of [['2026-11-12', '일정 시작'], ['2026-11-14', '일정 종료']]) {
        const periodTypes = await assertGrouped(cell(date).locator('[data-calendar-category]'), `period ${date}`);
        assert.deepEqual(periodTypes, ['business_trip', 'leave'], 'period segments keep leave under work on each covered date');
        const leave = cell(date).locator('[data-calendar-category="leave"]');
        assert.match(await leave.getAttribute('title'), new RegExp(`${periodLabel}.*휴가\\) 기간 연차`));
      }
      await capture(`order-${viewport.width}x${viewport.height}`);
    }
    await openNew();
    const ownerPicker = form().getByRole('combobox', { name: '담당 팀원', exact: true });
    const attendeePicker = form().getByRole('combobox', { name: '참석 팀원', exact: true });
    assert.equal(await ownerPicker.evaluate((element, attendeeId) => Boolean(element.compareDocumentPosition(document.getElementById(attendeeId)) & Node.DOCUMENT_POSITION_FOLLOWING), await attendeePicker.getAttribute('id')), true, 'responsible member precedes attendees in DOM and keyboard order');
    assert.ok((await ownerPicker.boundingBox()).y < (await attendeePicker.boundingBox()).y, 'responsible member is visually above attendees');
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await form().getByRole('button', { name: '시간 미정', exact: true }).click();
    await choose('참석 팀원', attendee);
    await page.waitForFunction(() => document.querySelector('dialog[open] input[name="title"]')?.value === '휴가) 이지영');
    await choose('담당 팀원', owner);
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수');
    assert.equal(await form().locator('input[name="title"]').getAttribute('data-leave-auto-title'), 'true');
    assert.equal(await form().locator('input[name="title"]').evaluate((input) => input.readOnly), true);
    await capture('automatic-owner-title');
    let saved = await save();
    assert.equal(saved.title, '김민수', 'storage keeps only the person name rather than a duplicate leave prefix');
    assert.equal(saved.start_time, null); assert.equal(saved.end_time, null, 'a leave with an automatic name needs no time entry');
    assert.equal(saved.owner_member_id, owner.id); assert.deepEqual(saved.attendee_member_ids, [attendee.id]);
    await cards().getByText('휴가) 김민수', { exact: true }).waitFor();
    assert.equal(await cards().getByText('휴가) 휴가) 김민수', { exact: true }).count(), 0);

    await openNew(); await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await choose('참석 팀원', attendee);
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 이지영');
    await form().getByRole('button', { name: '조퇴', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '조퇴) 이지영');
    await form().getByRole('button', { name: '외출', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '외출) 이지영');
    saved = await save();
    assert.equal(saved.title, '이지영'); assert.equal(saved.owner_member_id, null);
    assert.deepEqual(saved.attendee_member_ids, [attendee.id]); assert.equal(saved.absence_type, 'outing');
    await cards().getByText('외출) 이지영', { exact: true }).waitFor();

    await openNew(); await form().locator('input[name="title"]').fill('업무 원문 보존');
    await choose('담당 팀원', owner);
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수');
    await form().getByRole('button', { name: '회의', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '업무 원문 보존');
    assert.equal(await form().locator('input[name="title"]').evaluate((input) => input.readOnly), false);
    saved = await save(); assert.equal(saved.title, '업무 원문 보존'); assert.equal(saved.schedule_type, 'meeting');
    assert.equal(saved.owner_member_id, owner.id);
    await assertGrouped(cards(), 'list after three intended saves');
    assert.equal(writes.length, 3); assert.ok(writes.every((write) => write.method === 'POST'));
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['work before all leave subtypes in calendar grid and right list', 'period leave segments remain below period work', 'responsible member picker precedes attendees visually and in DOM order', 'owner takes precedence over selected attendee', 'automatic leave name saves without time entry', 'participant fallback and subtype-specific preview', 'saved names never duplicate category prefix', 'non-leave manual title and owner preserved'], screenshots }, null, 2));
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-6000)); console.error('Browser errors:', errors); throw error;
  } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
