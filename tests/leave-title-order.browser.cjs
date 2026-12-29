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
    if (url.pathname.endsWith('/rpc/portal_release_status') && route.request().method() === 'GET') return reply({ last_release: 2026122901, connected: true, pending: false, push: false });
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
        if (request.method() === 'PATCH') {
          const item = schedules.find((schedule) => schedule.id === Number((url.searchParams.get('id') || '').replace('eq.', '')));
          if (item) Object.assign(item, body);
        }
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
  const cell = (date) => page.locator(`[data-calendar-date="${date}"]`);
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
  const assertAnnualFixedTime = async (start = '09:00', end = '18:00') => {
    const fixed = form().locator('[data-annual-leave-fixed-time]');
    assert.equal(await fixed.isVisible(), true, 'annual leave displays its fixed workday interval');
    assert.ok((await fixed.innerText()).includes(start)); assert.ok((await fixed.innerText()).includes(end));
    assert.equal(await form().getByRole('button', { name: '시간 미정', exact: true }).count(), 0, 'annual leave hides the time-mode controls');
    assert.equal(await form().getByLabel('시작 시간 직접 입력', { exact: true }).count(), 0);
    assert.equal(await form().getByLabel('종료 시간 직접 입력', { exact: true }).count(), 0);
  };
  const halfDay = () => form().locator('[aria-label="반차 시간대"]');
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
        assert.match(await leave.getAttribute('title'), new RegExp(`${periodLabel}.*연차 · 기간 연차`));
      }
      await capture(`order-${viewport.width}x${viewport.height}`);
    }
    await openNew();
    const ownerPicker = form().getByRole('combobox', { name: '담당 팀원', exact: true });
    const attendeePicker = form().getByRole('combobox', { name: '참석 팀원', exact: true });
    assert.equal(await ownerPicker.evaluate((element, attendeeId) => Boolean(element.compareDocumentPosition(document.getElementById(attendeeId)) & Node.DOCUMENT_POSITION_FOLLOWING), await attendeePicker.getAttribute('id')), true, 'responsible member precedes attendees in DOM and keyboard order');
    assert.ok((await ownerPicker.boundingBox()).y < (await attendeePicker.boundingBox()).y, 'responsible member is visually above attendees');
    await form().getByRole('button', { name: '시간 미정', exact: true }).click();
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await assertAnnualFixedTime();
    await choose('참석 팀원', attendee);
    await page.waitForFunction(() => document.querySelector('dialog[open] input[name="title"]')?.value === '휴가) 이지영');
    await choose('담당 팀원', owner);
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수');
    assert.equal(await form().locator('input[name="title"]').getAttribute('data-leave-auto-title'), 'true');
    assert.equal(await form().locator('input[name="title"]').evaluate((input) => input.readOnly), true);
    await halfDay().getByRole('button', { name: '오전', exact: true }).click();
    await assertAnnualFixedTime('09:00', '12:00');
    assert.equal(await form().locator('input[name="title"]').inputValue(), '오전반차) 김민수');
    assert.equal(await halfDay().getByRole('button', { name: '오전', exact: true }).getAttribute('aria-pressed'), 'true');
    await halfDay().getByRole('button', { name: '오전', exact: true }).click();
    await assertAnnualFixedTime();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수', 'pressing the selected half-day toggle returns to full annual leave');
    await halfDay().getByRole('button', { name: '오후', exact: true }).click();
    await assertAnnualFixedTime('13:00', '18:00');
    await form().getByRole('button', { name: '연차', exact: true }).click();
    await assertAnnualFixedTime();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수', 'pressing the parent annual option also returns to full leave');
    await capture('automatic-owner-title');
    let saved = await save();
    assert.equal(saved.title, '김민수', 'storage keeps only the person name rather than a duplicate leave prefix');
    assert.equal(saved.start_time, '09:00'); assert.equal(saved.end_time, '18:00', 'annual leave saves the fixed workday interval without time entry');
    assert.equal(saved.owner_member_id, owner.id); assert.deepEqual(saved.attendee_member_ids, [attendee.id]);
    await cards().getByText('연차 · 김민수', { exact: true }).waitFor();
    assert.equal(await cards().getByText(/연차 · (?:연차 ·|휴가\)) 김민수/).count(), 0);

    await openNew(); await form().getByRole('button', { name: '시간 미정', exact: true }).click();
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await assertAnnualFixedTime();
    await choose('참석 팀원', attendee);
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 이지영');
    await form().getByRole('button', { name: '조퇴', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '조퇴) 이지영');
    assert.equal(await form().locator('[data-annual-leave-fixed-time]').count(), 0);
    assert.equal(await form().getByRole('button', { name: '시간 미정', exact: true }).getAttribute('aria-pressed'), 'true', 'leaving annual restores the prior no-time mode');
    await form().getByRole('button', { name: '시작만', exact: true }).click();
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).fill('1315');
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).press('Tab');
    await form().getByRole('button', { name: '연차', exact: true }).click();
    await assertAnnualFixedTime();
    await form().getByRole('button', { name: '외출', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '외출) 이지영');
    assert.match(await form().getByLabel('시작 시간 직접 입력', { exact: true }).inputValue(), /^(?:13|1):15$/u, 'outing retains the editable early-leave time through an annual detour');
    saved = await save();
    assert.equal(saved.title, '이지영'); assert.equal(saved.owner_member_id, null);
    assert.deepEqual(saved.attendee_member_ids, [attendee.id]); assert.equal(saved.absence_type, 'outing');
    assert.equal(saved.start_time, '13:15'); assert.equal(saved.end_time, null);
    await cards().getByText('외출 · 이지영', { exact: true }).waitFor();

    await openNew(); await form().locator('input[name="title"]').fill('업무 원문 보존');
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).fill('0810');
    await form().getByLabel('시작 시간 직접 입력', { exact: true }).press('Tab');
    await form().getByLabel('종료 시간 직접 입력', { exact: true }).fill('0940');
    await form().getByLabel('종료 시간 직접 입력', { exact: true }).press('Tab');
    await choose('담당 팀원', owner);
    await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await assertAnnualFixedTime();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '휴가) 김민수');
    await form().getByRole('button', { name: '회의', exact: true }).click();
    assert.equal(await form().locator('input[name="title"]').inputValue(), '업무 원문 보존');
    assert.equal(await form().locator('input[name="title"]').evaluate((input) => input.readOnly), false);
    saved = await save(); assert.equal(saved.title, '업무 원문 보존'); assert.equal(saved.schedule_type, 'meeting');
    assert.equal(saved.start_time, '08:10'); assert.equal(saved.end_time, '09:40', 'work times survive an annual-leave type switch');
    assert.equal(saved.owner_member_id, owner.id);

    await openNew(); await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await choose('담당 팀원', attendee);
    await form().getByRole('button', { name: '기간 일정', exact: true }).click();
    await form().getByLabel('시작일', { exact: true }).fill('2026-11-15');
    await form().getByLabel('종료일', { exact: true }).fill('2026-11-17');
    await assertAnnualFixedTime();
    saved = await save();
    assert.deepEqual([saved.date, saved.end_date, saved.start_time, saved.end_time], ['2026-11-15', '2026-11-17', '09:00', '18:00'], 'multi-day annual leave uses the same fixed daily interval');
    await openNew(); await form().getByRole('button', { name: '휴가 (연차·조퇴·외출)', exact: true }).click();
    await choose('담당 팀원', owner);
    await form().getByLabel('일정 날짜', { exact: true }).fill('2026-11-18');
    await halfDay().getByRole('button', { name: '오전', exact: true }).click();
    await assertAnnualFixedTime('09:00', '12:00');
    saved = await save();
    assert.deepEqual([saved.title, saved.schedule_type, saved.absence_type, saved.start_time, saved.end_time], ['오전반차) 김민수', 'leave', 'annual', '09:00', '12:00']);
    await cell('2026-11-18').locator('[data-calendar-day-number]').click();
    const morningCard = cards().filter({ hasText: '오전반차 · 김민수' });
    await morningCard.getByText('오전반차 · 김민수', { exact: true }).waitFor();
    assert.doesNotMatch(await morningCard.innerText(), /(?:휴가|오전반차)\s*[)·]\s*오전반차/u, 'calendar renders the half-day prefix exactly once');
    await morningCard.click();
    await page.getByRole('dialog', { name: '일정 상세', exact: true }).getByRole('button', { name: '일정 수정', exact: true }).click();
    await form().waitFor();
    await assertAnnualFixedTime('09:00', '12:00');
    assert.equal(await halfDay().getByRole('button', { name: '오전', exact: true }).getAttribute('aria-pressed'), 'true', 'editing a saved half day restores the selected subtype');
    assert.equal(await form().locator('input[name="title"]').inputValue(), '김민수', 'editing keeps the existing name editable without an embedded category prefix');
    assert.equal(await form().getByText('오전반차)', { exact: true }).count(), 1, 'the title area displays the manual half-day prefix next to its editable name');
    await halfDay().getByRole('button', { name: '오후', exact: true }).click();
    await assertAnnualFixedTime('13:00', '18:00');
    await capture('afternoon-half-edit');
    saved = await save();
    assert.deepEqual([saved.title, saved.schedule_type, saved.absence_type, saved.start_time, saved.end_time], ['오후반차) 김민수', 'leave', 'annual', '13:00', '18:00']);
    await cards().getByText('오후반차 · 김민수', { exact: true }).waitFor();
    await assertGrouped(cards(), 'list after intended full-day and half-day saves');
    assert.equal(writes.length, 6); assert.ok(writes.slice(0, 5).every((write) => write.method === 'POST')); assert.equal(writes[5].method, 'PATCH');
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['work before all leave subtypes in calendar grid and right list', 'period leave segments remain below period work', 'responsible member picker precedes attendees visually and in DOM order', 'owner takes precedence over selected attendee', 'annual leave hides editable time controls and saves 09:00–18:00', 'morning and afternoon half-day toggles and full-day reset', 'half-day title and exact hours persist through calendar and edit', 'early leave and outing restore editable times', 'multi-day annual leave retains the fixed interval', 'participant fallback and subtype-specific preview', 'saved names never duplicate category prefix', 'non-leave manual title, time and owner preserved'], screenshots }, null, 2));
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-6000)); console.error('Browser errors:', errors); throw error;
  } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
