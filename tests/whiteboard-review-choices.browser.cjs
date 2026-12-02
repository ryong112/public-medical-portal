/* eslint-disable @typescript-eslint/no-require-imports -- Optional local-only Chromium regression. */
// All API/auth/function requests are mocked. Never reads or writes production data.
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseUrl = process.env.WHITEBOARD_TEST_URL || 'http://127.0.0.1:3177';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname), 'Must run locally');
const memberA = { id: '11111111-1111-4111-8111-111111111112', display_name: '가람', handle: 'garam' };
const memberB = { id: '11111111-1111-4111-8111-111111111113', display_name: '나래', handle: 'narae' };
const photo = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640"><rect width="960" height="640" fill="white"/><text x="20" y="80">2026-12</text></svg>');
const row = (overrides = {}) => ({
  title: '지멱사회보장협의체', source_text: '지멱사회보장협의체', date: '2026-12-04', end_date: null,
  start_time: '09:00', end_time: '10:00', schedule_type: 'internal', absence_type: 'annual',
  confidence: 0.95, ink_color: 'blue', color_confidence: 0.95, warnings: [], person_labels: [], ...overrides,
});
const pair = (overrides = [{}, {}]) => [
  row({ title: '공공보건의료', source_text: '공공보건의료', schedule_type: 'meeting', ink_color: 'purple', end_time: '',
    requires_confirmation: true, wrap_choice: { group_key: 'pair-1', title: '공공보건의료 계획 수립 회의', source_text: '공공보건의료\n계획 수립 회의', part: 'first' }, ...overrides[0] }),
  row({ title: '계획 수립 회의', source_text: '계획 수립 회의', schedule_type: 'unclassified', ink_color: 'purple', start_time: '',
    requires_confirmation: true, wrap_choice: { group_key: 'pair-1', title: '공공보건의료 계획 수립 회의', source_text: '공공보건의료\n계획 수립 회의', part: 'second' }, ...overrides[1] }),
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Seoul' });
  const writes = [];
  const errors = [];
  let analysis = { schedules: [], visible_months: ['2026-12'], analysis_warnings: [] };
  const userId = '11111111-1111-4111-8111-111111111111';
  const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-12-01T00:00:00Z' } });
    if (url.pathname.includes('/functions/v1/analyze-whiteboard')) return reply(analysis);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
      if (url.pathname.endsWith('/list_team_members')) return reply([memberA, memberB]);
      if (url.pathname.endsWith('/get_my_team_member')) return reply(memberA);
      if (url.pathname.endsWith('/team_responsibility_available')) return reply(true);
      if (url.pathname.endsWith('/save_whiteboard_corrections')) writes.push({ pathname: url.pathname, body: request.postDataJSON() });
      return reply([]);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (request.method() !== 'GET') writes.push({ pathname: url.pathname, body: request.postDataJSON() });
      return reply([]);
    }
    if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
    return route.abort();
  });
  await context.routeWebSocket((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (socket) => socket.close());
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-01T01:00:00Z'));
  const rows = page.locator('[data-whiteboard-draft]');
  const inserted = () => writes.filter((write) => write.pathname === '/rest/v1/schedules').flatMap((write) => write.body);
  const corrections = () => writes.filter((write) => write.pathname.endsWith('/save_whiteboard_corrections'));
  const open = async (schedules) => {
    writes.length = 0;
    analysis = { schedules, visible_months: ['2026-12'], analysis_warnings: [] };
    await page.getByRole('button', { name: /화이트보드 가져오기|사진 분석/ }).click();
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'board.svg', mimeType: 'image/svg+xml', buffer: photo });
    await page.getByRole('button', { name: '일정 분석 시작' }).click();
    await page.getByRole('heading', { name: '추출된 일정 확인' }).waitFor();
  };
  const save = async (count) => {
    await page.getByRole('button', { name: `선택 일정 ${count}건 반영`, exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  const close = () => page.getByRole('button', { name: '닫기', exact: true }).click();
  try {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: '일정 공유', exact: true }).click();

    await open([row({ spelling_suggestion: '지역사회보장협의체' })]);
    await rows.getByLabel('가람', { exact: true }).check();
    await page.getByRole('button', { name: '맞춤법 제안 적용' }).click();
    assert.equal(await rows.getByLabel('일정 제목', { exact: true }).inputValue(), '지역사회보장협의체');
    assert.equal(await page.locator('[data-whiteboard-spelling-suggestion]').count(), 0);
    await save(1);
    assert.equal(inserted().length, 1);
    assert.deepEqual({ title: inserted()[0].title, date: inserted()[0].date, start_time: inserted()[0].start_time, end_time: inserted()[0].end_time, schedule_type: inserted()[0].schedule_type, attendee_member_ids: inserted()[0].attendee_member_ids }, { title: '지역사회보장협의체', date: '2026-12-04', start_time: '09:00', end_time: '10:00', schedule_type: 'internal', attendee_member_ids: [memberA.id] });
    assert.equal(corrections().length, 1);
    assert.equal(corrections()[0].body.p_corrections[0].corrected_title, '지역사회보장협의체');

    await open([row({ spelling_suggestion: '지역사회보장협의체' })]);
    await page.getByRole('button', { name: '맞춤법 제안 닫기' }).click();
    assert.equal(await rows.getByLabel('일정 제목', { exact: true }).inputValue(), '지멱사회보장협의체');
    assert.equal(await page.locator('[data-whiteboard-spelling-suggestion]').count(), 0);
    await close();
    await open([row({ spelling_suggestion: '지역사회보장협의체' })]);
    await rows.getByLabel('일정 제목', { exact: true }).fill('직접 고친 협의체');
    assert.equal(await page.locator('[data-whiteboard-spelling-suggestion]').count(), 0);
    await close();

    await open(pair());
    assert.equal(await page.locator('[data-whiteboard-wrap-decision]').count(), 1);
    assert.equal(await rows.count(), 2);
    assert.ok(await page.getByRole('button', { name: '선택 일정 0건 반영', exact: true }).isDisabled());
    assert.ok((await rows.getByRole('button', { name: '일정 선택', exact: true }).all()).length === 2);
    assert.ok(await rows.first().getByRole('button', { name: '일정 선택', exact: true }).isDisabled());
    await rows.first().getByLabel('가람', { exact: true }).check();
    await rows.last().getByLabel('나래', { exact: true }).check();
    assert.ok(await page.getByRole('button', { name: '선택 일정 0건 반영', exact: true }).isDisabled());
    await page.getByRole('button', { name: '한 건으로 합치기', exact: true }).click();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.getByLabel('일정 제목', { exact: true }).inputValue(), '공공보건의료 계획 수립 회의');
    assert.ok((await rows.getByText('공공보건의료\n계획 수립 회의', { exact: true }).textContent()).includes('\n'));
    await save(1);
    assert.equal(inserted().length, 1);
    assert.equal(inserted()[0].start_time, '09:00');
    assert.equal(inserted()[0].end_time, '10:00');
    assert.equal(inserted()[0].schedule_type, 'meeting');
    assert.deepEqual(new Set(inserted()[0].attendee_member_ids), new Set([memberA.id, memberB.id]));
    assert.equal(corrections().length, 0, 'Joining fragments must not poison spelling memory');

    await open(pair([{ end_time: '10:00' }, { start_time: '11:00', end_time: '12:00', schedule_type: 'meeting' }]));
    assert.ok(await page.getByRole('button', { name: '한 건으로 합치기', exact: true }).isDisabled());
    await page.getByRole('button', { name: '두 건으로 유지', exact: true }).click();
    assert.equal(await page.locator('[data-whiteboard-wrap-decision]').count(), 0);
    await save(2);
    assert.deepEqual(inserted().map((item) => [item.title, item.start_time, item.end_time]), [['공공보건의료', '09:00', '10:00'], ['계획 수립 회의', '11:00', '12:00']]);
    assert.equal(corrections().length, 0);

    await open(pair());
    await rows.first().getByRole('button', { name: '이 일정 제외', exact: true }).click();
    assert.equal(await rows.count(), 1);
    assert.ok(await page.getByRole('button', { name: '한 건으로 합치기', exact: true }).isDisabled());
    assert.ok(await page.getByRole('button', { name: '선택 일정 0건 반영', exact: true }).isDisabled());
    await page.getByRole('button', { name: '이 일정만 유지', exact: true }).click();
    await save(1);
    assert.equal(inserted()[0].title, '계획 수립 회의');

    await open(pair());
    await rows.first().getByLabel('일정 제목', { exact: true }).fill('지역 공공보건의료');
    await rows.first().getByLabel('일정 날짜', { exact: true }).fill('2026-12-05');
    assert.ok(await page.getByRole('button', { name: '한 건으로 합치기', exact: true }).isDisabled());
    await rows.first().getByLabel('일정 날짜', { exact: true }).fill('2026-12-04');
    await page.getByRole('button', { name: '한 건으로 합치기', exact: true }).click();
    assert.equal(await rows.getByLabel('일정 제목', { exact: true }).inputValue(), '지역 공공보건의료 계획 수립 회의');
    await close();

    await open([...pair(), row({ title: '독립 일정', source_text: '독립 일정', start_time: '', end_time: '' })]);
    await save(1);
    assert.equal(inserted().length, 1);
    assert.equal(inserted()[0].title, '독립 일정');

    await page.setViewportSize({ width: 320, height: 800 });
    await open(pair([{ spelling_suggestion: '공공보건 의료' }, {}]));
    assert.ok(await page.getByRole('dialog').evaluate((element) => element.scrollWidth <= element.clientWidth), 'Review choices fit at 320px');
    await page.locator('[data-whiteboard-wrap-decision]').scrollIntoViewIfNeeded();
    const screenshot = path.join(os.tmpdir(), 'my-portal-whiteboard-review-choices-320.png');
    await page.screenshot({ path: screenshot });
    await close();
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, cases: ['one-click spelling with metadata preserved', 'dismiss and edit remove suggestion', 'one decision per two OCR fragments', 'unresolved rows cannot be selected', 'explicit merge preserves times/type/people/raw source', 'merge does not save false spelling memory', 'conflicting fields require keep', 'orphan requires explicit choice', 'edited fragments survive merging', 'only resolved selected rows register', '320px layout'], screenshot }));
  } catch (error) {
    console.error(await page.locator('body').innerText());
    console.error('Browser errors:', errors);
    throw error;
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
