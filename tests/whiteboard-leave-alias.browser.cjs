/* eslint-disable @typescript-eslint/no-require-imports -- Synthetic local-only photo review regression; all remote requests are mocked. */
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseUrl = process.env.WHITEBOARD_TEST_URL || 'http://127.0.0.1:3177';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname));
const members = [
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_name: '가람', handle: 'synthetic-garam' },
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_name: '나래', handle: 'synthetic-narae' },
];
const invalidId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const photo = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640"><rect width="960" height="640" fill="white"/><text x="20" y="80">Synthetic 2026-12</text></svg>');
const photoRow = (part, label, date, extra = {}) => ({ title: `${part === 'am' ? '오전' : '오후'}반차-${label}`, source_text: `${part === 'am' ? '오전' : '오후'}반차-${label}`, date, end_date: null, start_time: '07:30', end_time: '17:45', schedule_type: 'leave', absence_type: 'annual', annual_leave_part: part, confidence: 0.96, ink_color: 'orange', color_confidence: 0.96, warnings: [], person_labels: [label], ...extra });

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
  context.setDefaultNavigationTimeout(60000);
  const userId = '11111111-1111-4111-8111-111111111111';
  const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
  const writes = [], corrections = [], errors = [], unexpected = [], screenshots = [];
  let analysis = { schedules: [], visible_months: ['2026-12'], analysis_warnings: [] };
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/rpc/portal_release_status') && route.request().method() === 'GET') return reply({ last_release: 2026122901, connected: true, pending: false, push: false });
    if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-12-01T00:00:00Z' } });
    if (url.pathname.includes('/functions/v1/analyze-whiteboard')) return reply(analysis);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const rpc = url.pathname.split('/').at(-1);
      if (rpc === 'get_device_access_status') return reply({ status: 'approved', user_id: userId, is_admin: false });
      if (rpc === 'list_team_members') return reply(members);
      if (rpc === 'get_my_team_member') return reply(members[0]);
      if (rpc === 'team_responsibility_available') return reply(true);
      if (rpc === 'list_my_team_notifications' || rpc === 'list_important_schedules') return reply([]);
      if (rpc === 'save_whiteboard_corrections') { corrections.push(request.postDataJSON()); return reply(0); }
      unexpected.push(rpc); return reply({ message: 'Unexpected RPC blocked by local fixture' }, 403);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (request.method() !== 'GET') {
        if (!url.pathname.endsWith('/schedules')) { unexpected.push(request.method() + ' ' + url.pathname); return reply({}, 403); }
        writes.push({ method: request.method(), body: request.postDataJSON() });
      }
      return reply([]);
    }
    if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
    if (url.origin === new URL(baseUrl).origin) return route.continue();
    return route.abort();
  });
  await context.routeWebSocket((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (socket) => socket.close());
  const page = await context.newPage(); page.setDefaultTimeout(18000);
  page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => void dialog.dismiss());
  await page.clock.setFixedTime(new Date('2026-12-01T01:00:00Z'));
  const rows = () => page.locator('[data-whiteboard-draft]');
  const open = async (items) => {
    analysis = { schedules: items, visible_months: ['2026-12'], analysis_warnings: [] };
    await page.getByRole('button', { name: /화이트보드 가져오기|사진 분석/ }).click();
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'synthetic-board.svg', mimeType: 'image/svg+xml', buffer: photo });
    await page.getByRole('button', { name: '일정 분석 시작', exact: true }).click();
    await page.getByRole('heading', { name: '추출된 일정 확인', exact: true }).waitFor();
  };
  const assertPreset = async (row, part, title) => {
    assert.equal(await row.getByLabel('일정 제목', { exact: true }).inputValue(), title);
    assert.equal(await row.getByLabel('연차 구분', { exact: true }).inputValue(), part);
    assert.equal(await row.getByLabel('시작 시간', { exact: true }).inputValue(), part === 'am' ? '09:00' : '13:00');
    assert.equal(await row.getByLabel('종료 시간', { exact: true }).inputValue(), part === 'am' ? '12:00' : '18:00');
    assert.equal(await row.getByLabel('시작 시간', { exact: true }).evaluate((input) => input.readOnly), true);
    assert.equal(await row.getByLabel('종료 시간', { exact: true }).evaluate((input) => input.readOnly), true);
  };
  const save = async (count) => {
    const before = writes.length;
    await page.getByRole('button', { name: `선택 일정 ${count}건 반영`, exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(writes.length, before + 1, 'one explicit apply sends one mocked insert');
    assert.equal(writes.at(-1).method, 'POST'); return writes.at(-1).body;
  };
  const assertSaved = (item, part, member) => {
    assert.deepEqual({ title: item.title, type: item.schedule_type, absence: item.absence_type, start: item.start_time, end: item.end_time, ids: item.attendee_member_ids, names: item.attendee_names }, { title: `${part === 'am' ? '오전' : '오후'}반차) ${member.display_name}`, type: 'leave', absence: 'annual', start: part === 'am' ? '09:00' : '13:00', end: part === 'am' ? '12:00' : '18:00', ids: [member.id], names: [member.display_name] });
  };
  try {
    await page.goto(baseUrl); await page.locator('[data-dashboard-root]').waitFor();
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();
    await open([photoRow('am', '람', '2026-12-04', { suggested_attendee_member_ids: [members[0].id] }), photoRow('pm', '래', '2026-12-05', { suggested_attendee_member_ids: [members[1].id] })]);
    assert.equal(await rows().count(), 2);
    await assertPreset(rows().nth(0), 'am', '오전반차) 가람'); await assertPreset(rows().nth(1), 'pm', '오후반차) 나래');
    assert.equal(await rows().nth(0).getByRole('checkbox', { name: '가람', exact: true }).isChecked(), true);
    assert.equal(await rows().nth(1).getByRole('checkbox', { name: '나래', exact: true }).isChecked(), true);
    assert.match(await rows().nth(0).locator('[data-whiteboard-leave-alias]').innerText(), /람.*가람/u);
    assert.match(await rows().nth(1).locator('[data-whiteboard-leave-alias]').innerText(), /래.*나래/u);
    assert.equal(writes.length, 0, 'analysis and trusted suggestions never write before reviewer confirmation');
    let inserted = await save(2); assertSaved(inserted[0], 'am', members[0]); assertSaved(inserted[1], 'pm', members[1]);

    await open([photoRow('am', '솔', '2026-12-06', { suggested_attendee_member_ids: [invalidId] }), photoRow('pm', '은', '2026-12-07', { requires_confirmation: true, warnings: ['사진 표기가 모호합니다. 참석 팀원을 직접 확인해 주세요.'] })]);
    assert.equal(await rows().getByRole('checkbox', { checked: true }).count(), 0, 'unknown IDs and ambiguous aliases never bind roster members automatically');
    assert.equal(await page.locator('[data-whiteboard-leave-alias]').count(), 0);
    assert.equal(await page.getByRole('button', { name: '선택 일정 0건 반영', exact: true }).isDisabled(), true);
    assert.match(await rows().first().innerText(), /현재 명부에서 확인할 수 없습니다/u);
    await rows().nth(0).getByRole('checkbox', { name: '가람', exact: true }).check();
    await rows().nth(1).getByRole('checkbox', { name: '나래', exact: true }).check();
    await assertPreset(rows().nth(0), 'am', '오전반차) 가람'); await assertPreset(rows().nth(1), 'pm', '오후반차) 나래');
    for (const row of await rows().all()) await row.getByRole('button', { name: '일정 선택', exact: true }).click();
    const screenshot = path.join(os.tmpdir(), 'my-portal-whiteboard-leave-alias-review.png');
    await page.screenshot({ path: screenshot }); screenshots.push(screenshot);
    inserted = await save(2); assertSaved(inserted[0], 'am', members[0]); assertSaved(inserted[1], 'pm', members[1]);
    assert.ok(inserted.every((item) => !item.attendee_member_ids.includes(invalidId)));
    assert.equal(corrections.length, 0, 'alias resolution and roster selection never become spelling memory');
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['trusted alias suggestions validate against the active roster', 'morning and afternoon titles and readonly presets', 'no writes before confirmation', 'unknown IDs and ambiguous aliases remain unbound', 'explicit reviewer roster selection resolves ambiguous half days', 'one POST per apply with canonical title and stable recipient IDs', 'alias decisions never poison spelling memory'], screenshots }, null, 2));
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-6500)); console.error('Browser errors:', errors); throw error;
  } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
