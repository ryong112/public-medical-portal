/* eslint-disable @typescript-eslint/no-require-imports -- Local browser test with synthetic data and no remote traffic. */
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const origin = new URL(process.env.PORTAL_WORKSPACE_TEST_URL || 'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const userId = '11111111-1111-4111-8111-111111111111';
const teammateId = '22222222-2222-4222-8222-222222222222';
const member = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_name: '김하늘', handle: '하늘' };
const teammate = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_name: '이서현', handle: '서현' };
const third = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', display_name: '박지우', handle: '지우' };
const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-fixture`;
const today = '2026-11-25';
const createSchedule = (id, date, title, schedule_type, values = {}) => ({
  id, date, title, schedule_type, end_date: null, start_time: '10:00', end_time: '11:00',
  is_notice: false, is_urgent: false, is_todo: false, is_completed: false,
  owner_name: member.display_name, owner_member_id: member.id, attendee_names: [teammate.display_name],
  attendee_member_ids: [teammate.id], location: '', linked_file_ids: [], ...values,
});
const schedules = [
  createSchedule(10, today, '지역 연계 간담회', 'internal', { start_time: '14:00', end_time: '15:00', location: '본관 2층 회의실', linked_file_ids: [21] }),
  createSchedule(11, today, '내년도 운영계획 초안 확인', 'general', { start_time: '16:00', end_time: '17:00', is_todo: true }),
  createSchedule(12, today, '연차 · 이서현', 'leave', { owner_name: teammate.display_name, owner_member_id: teammate.id, attendee_member_ids: [teammate.id], start_time: null, end_time: null, absence_type: 'annual' }),
  createSchedule(13, '2026-11-26', '방문재활 사례 회의', 'meeting', { owner_name: teammate.display_name, owner_member_id: teammate.id, is_notice: true, location: '재활센터 교육실', start_time: '13:30', end_time: '14:30' }),
  createSchedule(14, '2026-11-27', '지역 협력기관 현장 방문', 'business_trip', { start_time: '09:30', end_time: null, location: '협력기관' }),
  createSchedule(15, '2026-11-30', '월간 실적 취합', 'internal'),
  createSchedule(16, '2026-12-01', '팀회의', 'meeting'),
  createSchedule(17, '2026-12-03', '정책결정회의', 'meeting'),
  createSchedule(18, '2026-12-10', '확대간부회의', 'meeting'),
  createSchedule(19, '2026-11-26', '교육 자료 검토', 'internal', { start_time: '09:30', end_time: '10:30', is_todo: true }),
  createSchedule(20, '2026-11-26', '사업 실적 보고', 'general', { start_time: '16:30', end_time: '17:00', location: '본관 3층' }),
  ...[
    ['27', '박지우', 'early', '15:30', '18:00'],
    ['27', '한지원', 'outing', '16:00', '16:30'],
    ['30', '김하늘', 'annual', '09:00', '18:00'],
  ].map(([day, name, type, start, end], index) => createSchedule(41 + index, `2026-11-${day}`, name, 'leave', {
    owner_name: name, owner_member_id: null, attendee_names: [name], attendee_member_ids: [],
    start_time: start, end_time: end, absence_type: type,
  })),
];
const folders = [
  ['26년 팀회의', 12], ['26년 팀회의록', 14], ['26년 정책결정회의', 24],
  ['26년 확대간부회의', 10], ['26년 월례회의', 12], ['공공어린이재활운영단(2주에 한 번)', 11],
  ['협의회 공유자료', 3], ['운영위원회 공유자료', 11], ['원인행위파일 공유', 5],
  ['부서운영 계획서', 2], ['여러공유파일', 3],
];
const categories = folders.map(([name], index) => ({ id: index + 1, name, order_index: index }));
const documents = folders.flatMap(([category, count], index) => Array.from({ length: count }, (_, i) => {
  const linked = index === 0 && i === 0;
  const id = linked ? 21 : 100 * (index + 1) + i;
  return {
    id, category, name: linked ? '지역 연계 간담회 자료.hwp' : `${category} 자료 ${i + 1}.hwp`,
    url: `storage://files/demo-${id}.hwp`, size: 30944, created_at: '2026-11-24T03:00:00Z',
  };
}));
const messages = [
  [30, '공용 자료 정리 기준을 업무 매뉴얼에 추가했습니다.', teammate, '2026-11-24T07:35:00Z'],
  [31, '내일 쓰는 안내문은 회의 자료 폴더에 올려뒀어요.', teammate, '2026-11-25T00:14:00Z'],
  [32, '파일명 맨 앞에 날짜만 넣으면 찾기 쉬울 것 같아요.', teammate, '2026-11-25T00:15:00Z'],
  [33, '좋습니다. 오늘 올리는 자료부터 맞춰둘게요.', member, '2026-11-25T00:19:00Z'],
  [34, '@하늘 간담회 자료에 참고할 내용도 같이 넣었습니다.', teammate, '2026-11-25T00:27:00Z'],
].map(([id, content, sender, created_at]) => ({ id, content, sender_id: sender === member ? userId : teammateId, sender_member_id: sender.id, sender_display_name: sender.display_name, mentioned_member_ids: id === 34 ? [member.id] : [], created_at }));

const asShare = (schedule, status, read, overrides = {}) => ({
  schedule_id: schedule.id, title: schedule.title, date: schedule.date, end_date: schedule.end_date,
  start_time: schedule.start_time, end_time: schedule.end_time, location: schedule.location,
  attendee_count: schedule.attendee_member_ids.length, file_count: schedule.linked_file_ids.length,
  status, revision: status === 'published' ? 1 : 2, read, source_available: status !== 'cancelled',
  can_withdraw: schedule.owner_member_id === member.id, ...overrides,
});
const captures = [];
const screenshotOptions = { animations: 'disabled', style: 'nextjs-portal { display: none !important }' };
const capture = async (page, name) => {
  const target = path.join(os.tmpdir(), `my-portal-workspace-${name}.png`);
  await page.screenshot({ path: target, ...screenshotOptions });
  captures.push(target);
};

async function previewHome(page, label, size) {
  const sidebar = page.getByRole('complementary', { name: '문서 분류', exact: true });
  const banner = page.locator('[data-dashboard-root] > header');
  const dayHeadings = page.locator('[data-dashboard-day] > header');
  const headings = dayHeadings.locator('h3');
  const colors = await headings.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
  assert.equal(new Set(colors).size, 2, 'today has a distinct title color');
  assert.match(await headings.first().innerText(), /오늘 일정/);
  assert.match(await headings.last().innerText(), /내일 일정/);
  const photo = banner.locator('img').first();
  const sky = banner.locator('img').last();
  const motion = banner.getByRole('button', { name: /구름 애니메이션/ });
  assert.equal(await photo.evaluate(async (image) => {
    await image.decode();
    const url = new URL(image.currentSrc);
    return url.origin === location.origin && url.searchParams.get('url') === '/hospital-front.jpg'
      && image.naturalWidth > 0 && image.getAnimations().length === 0;
  }), true, 'the local hospital facade loads and stays still');
  assert.equal(await sky.isVisible(), false, 'reduced motion leaves just the original photograph');
  assert.equal(await motion.isVisible(), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await motion.waitFor();
  assert.equal(await motion.locator('svg').count(), 0, 'no pause icon covers the photograph');
  assert.equal(await motion.evaluate(button => getComputedStyle(button).backgroundColor), 'rgba(0, 0, 0, 0)');
  const frame = () => sky.evaluate(async (image) => {
    await image.decode();
    const [animation] = image.getAnimations();
    await animation.ready;
    return getComputedStyle(image).transform;
  });
  const waitForDrift = async () => {
    const initial = await frame();
    await page.waitForFunction(previous =>
      getComputedStyle(document.querySelector('[data-dashboard-root] > header img:last-child')).transform !== previous, initial);
  };
  await waitForDrift();
  await motion.click();
  const paused = await frame();
  await page.waitForTimeout(170);
  assert.equal(await frame(), paused, 'pause freezes the clouds in place');
  await motion.click();
  await waitForDrift();
  await page.mouse.move(1, 1);
  if (label === 'pc') {
    const firstFolder = sidebar.getByRole('button', { name: '📁 26년 팀회의', exact: true });
    await firstFolder.hover();
    assert.equal(await firstFolder.getByText('12', { exact: true }).count(), 0);
    assert.ok(await sidebar.getByRole('button', { name: '🏠 전체 문서 보기' }).getByText(String(documents.length)).isVisible());
    await page.mouse.move(1, 1);
    const foldersShown = sidebar.getByRole('button', { name: /^📁 /u });
    assert.equal(await foldersShown.count(), folders.length);
    assert.equal(await foldersShown.getByText(/^\d+$/u).count(), 0, 'no per-folder document totals');
    assert.deepEqual(await sidebar.getByRole('heading', { level: 3 }).allTextContents(), ['회의·운영 자료', '공유 자료']);
    const visibleNames = () => foldersShown.evaluateAll((rows) => rows.map((row) => row.title));
    const names = folders.map(([name]) => name);
    assert.deepEqual(await visibleNames(), names);
    const search = sidebar.getByLabel('분류 검색', { exact: true });
    const meetings = sidebar.getByRole('button', { name: '회의·운영 자료' });
    await meetings.click();
    assert.deepEqual(await visibleNames(), names.slice(6), 'only the five shared folders remain');
    await search.fill('26년 정책');
    assert.equal(await foldersShown.count(), 1);
    assert.equal(await foldersShown.first().getAttribute('aria-keyshortcuts'), null);
    assert.ok((await foldersShown.first().innerText()).includes('26년 정책결정회의'));
    await search.clear();
    assert.equal(await firstFolder.isVisible(), false, 'clearing search restores collapsed sections');
    await meetings.click();
    const shared = sidebar.getByRole('button', { name: '공유 자료', exact: true });
    await shared.click();
    assert.deepEqual(await visibleNames(), names.slice(0, 6), 'the biweekly group belongs with the meetings');
    await shared.click();
    await shared.blur();
    await page.mouse.move(1, 1);
    assert.equal(await sidebar.getByText(/^12월 \d+일.+예정$/u).count(), 3);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await foldersShown.evaluateAll((rows) => rows.every((row) =>
      row.scrollWidth <= row.clientWidth + 1 && row.getBoundingClientRect().height >= 44
    )), true, 'long folder names wrap without clipping');
  } else {
    for (const day of ['today', 'tomorrow']) {
      assert.equal(await page.locator(`[data-dashboard-day="${day}"] [data-schedule-id]`).count(), 3,
        'all three sample rows fit on a 390×844 phone');
    }
    const tiles = page.locator('[data-dashboard-week-date]');
    assert.equal(await tiles.count(), 7);
    assert.equal(await tiles.evaluateAll((days) => days.every((day) => {
      const date = day.querySelector('time strong').getBoundingClientRect();
      const count = day.querySelector('[data-empty]').getBoundingClientRect();
      return date.bottom <= count.top && count.bottom <= day.getBoundingClientRect().bottom;
    })), true, 'each mobile date has a separate count below it');
  }
  await page.evaluate(() => document.fonts.ready);
  await capture(page, `home-${label}`);
  const dir = process.env.NAS_PREVIEW_DIR;
  if (!dir) return;
  const output = (name) => ({ ...screenshotOptions, path: path.join(dir, `nas-${name}.png`) });
  await page.screenshot(output(`home-${label}`));
  if (label === 'pc') {
    await page.setViewportSize({ width: 1840, height: 960 });
    await page.evaluate(() => document.fonts.ready);
    await page.locator('[data-context-carousel="absence"][data-context-carousel-capacity="4"]').waitFor();
    assert.equal(await page.locator('[data-context-carousel="absence"] [data-context-carousel-row]').count(), 4);
    await page.screenshot(output('home-wide'));
    await sidebar.screenshot(output('folders'));
    await banner.screenshot(output('banner'));
    const large = sidebar.getByRole('button', { name: '큰 글씨' });
    await large.click();
    assert.ok(await sidebar.getByText('팀회의', { exact: true }).first().evaluate(node => parseFloat(getComputedStyle(node).fontSize) >= 20));
    await page.mouse.move(1, 1);
    await sidebar.screenshot(output('folders-large'));
    await large.click();
    await large.blur();
    assert.ok(await sidebar.getByRole('button', { name: '📁 여러공유파일' }).evaluate((button) =>
      button.getBoundingClientRect().bottom <= button.closest('[aria-busy]').getBoundingClientRect().bottom + 1
    ), 'all eleven folders fit on a wide desktop');
    await page.setViewportSize(size);
  } else {
    await page.getByRole('button', { name: '분류 메뉴', exact: true }).click();
    await sidebar.getByRole('button', { name: '분류 메뉴 닫기' }).waitFor();
    await sidebar.screenshot(output('folders-mobile'));
    assert.ok(await sidebar.getByRole('button', { name: '📁 여러공유파일' }).evaluate((button) =>
      button.getBoundingClientRect().bottom <= button.closest('[aria-busy]').getBoundingClientRect().bottom + 1
    ), 'all eleven folders fit on a 390px phone');
    await sidebar.getByRole('button', { name: '분류 메뉴 닫기' }).click();
  }
}

async function verifyFolderOrder(page) {
  const sidebar = page.getByRole('complementary', { name: '문서 분류', exact: true });
  const folder = (name) => sidebar.getByRole('button', { name: '📁 ' + name, exact: true });
  const rows = sidebar.getByRole('button', { name: /^📁 /u });
  const order = () => rows.evaluateAll((buttons) => buttons.map((item) => item.title));
  const mock = categories.map((item) => ({ ...item }));
  const endpoint = '**/rest/v1/categories?*';
  await page.route(endpoint, async (route) => {
    const req = route.request();
    if (req.method() === 'PATCH') {
      const id = new URL(req.url()).searchParams.get('id');
      const category = mock.find((item) => 'eq.' + item.id === id);
      category.order_index = req.postDataJSON().order_index;
      return route.fulfill({ json: [category] });
    }
    return route.fulfill({ json: [...mock].sort((a, b) => a.order_index - b.order_index) });
  });
  try {
    const original = await order();
    const [first, second] = original.slice(5, 7);
    const ready = () => sidebar.locator('[aria-busy="false"]').waitFor();
    await folder(first).press('Alt+ArrowDown');
    await ready();
    assert.deepEqual((await order()).slice(5, 7), [second, first], 'Alt+Down crosses a section heading');
    await folder(first).dragTo(folder(second));
    await ready();
    assert.deepEqual(await order(), original, 'dragging across sections restores the document order');
  } finally {
    await page.unroute(endpoint);
  }
}

async function verifyDaily(page, dashboard, writes, versions) {
  const click = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).first().click();
  const form = page.locator('dialog[open]');
  const created = () => writes.filter(([kind]) => kind === 'create').at(-1)[1];
  await click('오늘 일정 등록');
  await form.getByRole('button', { name: '내일', exact: true }).click();
  const title = form.locator('[name=title]');
  await title.fill('1630 팀회의');
  await form.getByText(/오후 4:30/).first().waitFor();
  await title.press('Enter');
  await form.waitFor({ state: 'hidden' });
  assert.deepEqual([created().title, created().date, created().start_time, created().schedule_type],
    ['팀회의', '2026-11-26', '16:30', 'meeting']);

  // The third member has been renamed by an administrator since saving this draft.
  const draft = createSchedule(101, today, '임시 회의', 'meeting', {
    owner_member_id: teammate.id, owner_name: teammate.display_name,
    attendee_member_ids: [third.id], attendee_names: [third.display_name],
  });
  await page.evaluate(row => localStorage.setItem('schedule-draft:' + row.date, JSON.stringify(row)), draft);
  await click('오늘 일정 등록');
  await click('복원');
  for (const field of ['담당 팀원', '참석 팀원']) {
    const input = form.getByRole('combobox', { name: new RegExp(field) });
    await input.click();
    const options = form.getByRole('listbox', { name: field + ' 검색 결과' });
    await options.getByRole('option').first().waitFor();
    assert.match(await options.innerText(), /김하늘/);
    assert.doesNotMatch(await options.innerText(), /박지우|과장/);
    await input.press('Escape');
  }
  await form.getByRole('button', { name: '일정 추가', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  assert.equal(created().owner_member_id, teammate.id);
  assert.deepEqual(created().attendee_member_ids, []);
  assert.deepEqual(created().attendee_names, []);

  await dashboard.locator('[data-dashboard-summary="todo"] button').first().click();
  await click('전체 목록 보기');
  await form.locator('[data-checklist]').click();
  const box = page.getByRole('checkbox', { name: /회의실 예약/ });
  await box.click();
  await page.getByText('1 / 2 완료').waitFor();
  assert.equal(await box.isChecked(), true);
  assert.deepEqual(writes.find(([kind]) => kind === 'checklist')[1].map(line => line.done), [true, false]);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await click('📁 26년 팀회의');
  const name = '지역 연계 간담회 자료.hwp 문서 정보 수정';
  const panel = page.getByRole('dialog', { name: '문서 정보 수정' });
  await click(name);
  const file = panel.locator('input[type=file]');
  await file.setInputFiles({ name: 'wrong.pdf', mimeType: 'application/pdf', buffer: Buffer.from('other') });
  await panel.getByText(/확장자\(.hwp\)/).waitFor();
  await file.setInputFiles({ name: 'new.hwp', mimeType: 'application/hwp', buffer: Buffer.from('replacement') });
  await click('최종본');
  await click('변경 저장');
  await panel.waitFor({ state: 'hidden' });
  await click(name);
  await click('이전 버전 보기');
  await panel.getByRole('button', { name: '복원', exact: true }).click();
  await panel.getByText(/v1 복원/).waitFor();
  await click('변경 저장');
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(versions.map(row => [row.file_id, row.version_no, row.document_state]), [[21, 2, 'final'], [21, 1, null]]);
  assert.deepEqual(writes.filter(([kind]) => kind === 'replace'), [['replace', 21, 2, 11], ['replace', 21, 3, 8]]);
}

async function verify(browser, label, size) {
  const daily = label === 'daily';
  const versions = [];
  const meetingFile = { ...documents[0], document_state: null, version_no: 1 };
  const leave = { ...schedules[2], brief_revision: 1, handoff_member_id: member.id,
    handoff_items: [{ text: '회의실 예약', done: false }, { text: '제출 목록 확인', done: false }] };
  const context = await browser.newContext({ viewport: size, timezoneId: 'Asia/Seoul', serviceWorkers: 'block', reducedMotion: 'reduce', isMobile: label === 'mobile', hasTouch: label === 'mobile' });
  const errors = [], writes = [], unexpected = [];
  const published = [
    asShare(schedules[3], 'changed', false),
    asShare(schedules[4], 'published', false),
    asShare(createSchedule(90, '2026-11-27', '시민회관 안전 점검', 'internal'), 'cancelled', true, { can_withdraw: false }),
  ];
  await context.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.origin === origin) return url.pathname === '/api/korean-holidays' ? reply({ holidays: [] }) : route.continue();
    if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'test-only', expires_in: 3600, expires_at: 2100000000, token_type: 'bearer', user: { id: userId, role: 'authenticated', aud: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' } });
    if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: false });
    if (url.pathname.endsWith('/list_team_members')) return reply([member, teammate, daily ? { ...third, display_name: '박지우 (과장님)' } : third]);
    if (url.pathname.endsWith('/get_my_team_member')) return reply(member);
    if (url.pathname.endsWith('/team_responsibility_available')) return reply(true);
    if (url.pathname.endsWith('/list_my_team_notifications')) return reply([]);
    if (url.pathname.endsWith('/get_team_chat_notice_state')) return reply({ collapsed: false, hidden: false, notice: { id: 'fixture', message_id: 30, content: messages[0].content, author_name: teammate.display_name, created_at: messages[0].created_at, can_remove: false } });
    if (url.pathname.endsWith('/list_important_schedules')) return reply(published);
    if (url.pathname.endsWith('/publish_important_schedule')) {
      const body = req.postDataJSON();
      writes.push(['publish', body]);
      if (body.p_schedule_id !== 10) return reply({ code: '42501' }, 403);
      if (!published.some((entry) => entry.schedule_id === 10)) published.unshift(asShare(schedules[0], 'published', true));
      return reply(true);
    }
    if (url.pathname.endsWith('/mark_important_schedule_read')) {
      const body = req.postDataJSON();
      writes.push(['read', body]);
      const row = published.find((entry) => entry.schedule_id === body.p_schedule_id && entry.revision === body.p_revision);
      if (row) row.read = true;
      return reply(Boolean(row));
    }
    if (daily && req.method() === 'POST' && url.pathname.endsWith('/schedules')) {
      writes.push(['create', [req.postDataJSON()].flat()[0]]);
      return reply(null, 201);
    }
    if (daily && req.method() === 'PATCH' && url.pathname.endsWith('/schedules')) {
      assert.equal(url.searchParams.get('id'), 'eq.' + leave.id);
      assert.equal(url.searchParams.get('handoff_items'), 'eq.' + JSON.stringify(leave.handoff_items));
      Object.assign(leave, req.postDataJSON());
      writes.push(['checklist', leave.handoff_items]);
      return reply(req.headers().accept?.includes('vnd.pgrst.object') ? leave : [leave]);
    }
    if (daily && url.pathname.startsWith('/storage/v1/object/')) {
      if (req.method() === 'POST') return reply({ Key: 'files/mock.hwp', Id: 'test' });
      if (req.method() === 'GET') return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from('original') });
    }
    if (daily && url.pathname.endsWith('/files') && req.method() === 'PATCH') {
      assert.equal(url.searchParams.get('id'), 'eq.' + meetingFile.id);
      assert.equal(url.searchParams.get('version_no'), 'eq.' + meetingFile.version_no);
      versions.unshift({ ...meetingFile, file_id: meetingFile.id, replaced_at: '2026-11-25T03:00:00Z' });
      Object.assign(meetingFile, req.postDataJSON(), { version_no: meetingFile.version_no + 1 });
      writes.push(['replace', meetingFile.id, meetingFile.version_no, meetingFile.size]);
      return reply([{ id: meetingFile.id }]);
    }
    if (daily && url.pathname.endsWith('/document_versions')) return reply(versions);
    if (daily && url.pathname.endsWith('/read_schedule_brief')) return reply({ seen: 2, total: 3 });
    if (url.pathname.startsWith('/rest/v1/') && req.method() === 'GET') {
      const table = url.pathname.split('/').at(-1);
      const items = {
        schedules: daily ? schedules.map(row => row.id === leave.id ? leave : row) : schedules,
        files: daily ? [meetingFile, ...documents.slice(1)] : documents, messages, categories,
      }[table] ?? [];
      const id = url.searchParams.get('id')?.match(/^eq\.(\d+)$/u)?.[1];
      return reply(id ? items.filter((item) => item.id === Number(id)) : items);
    }
    if (req.method() !== 'GET') unexpected.push(`${req.method()} ${url.pathname}`);
    return route.abort();
  });
  await context.routeWebSocket((value) => new URL(value).hostname !== '127.0.0.1' && new URL(value).hostname !== 'localhost', (socket) => socket.close());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-11-25T01:00:00Z'));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const dashboard = page.locator('[data-dashboard-root]');
  try {
    await dashboard.locator('[data-dashboard-summary="absence"]').getByRole('button', { name: /이번 달 휴가 4명/ }).waitFor();
  } catch (error) {
    console.error('Preview setup:', label, errors, await page.locator('body').innerText());
    throw error;
  }
  if (daily) {
    await verifyDaily(page, dashboard, writes, versions);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    return context.close();
  }
  await previewHome(page, label, size);
  if (label === 'pc') await verifyFolderOrder(page);
  await dashboard.getByRole('button', { name: '오늘 일정 등록', exact: true }).click();
  const form = page.locator('dialog[open]');
  assert.equal(await form.getByLabel('일정 날짜', { exact: true }).inputValue(), today);
  await form.getByRole('button', { name: '취소', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '내 일정만', exact: true }).click();
  await dashboard.locator('[data-dashboard-summary="notice"]').getByRole('button', { name: /공지사항 1건/ }).waitFor();
  await dashboard.locator('[data-dashboard-summary="absence"]').getByRole('button', { name: /이번 달 휴가 4명/ }).waitFor();
  assert.equal(await dashboard.locator('[data-dashboard-day="today"] [data-schedule-id="12"]').count(), 0);
  await page.getByRole('button', { name: '전체 일정', exact: true }).click();

  const search = async (query, name) => {
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: '통합 검색' });
    await dialog.getByRole('textbox', { name: '통합 검색어' }).fill(query);
    await dialog.getByRole('button', { name }).click();
  };
  await search('파일명 맨 앞', /파일명 맨 앞/u);
  const room = page.getByRole('dialog', { name: '정보공유방', exact: true });
  await room.locator('[data-team-message-id="32"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('[data-team-message-id="32"]'));
  await capture(page, `chat-${label}`);
  await room.getByRole('tab', { name: /중요 일정/u }).click();
  await room.locator('[data-important-schedule-id="13"]').getByText('일정 변경', { exact: true }).waitFor();
  await room.locator('[data-important-schedule-id="90"]').getByText('취소', { exact: true }).waitFor();
  if (label === 'pc') {
    const drag = async (selector, dx, dy, offset = 12) => {
      const box = await room.locator(selector).boundingBox();
      assert.ok(box);
      const x = box.x + offset, y = box.y + Math.min(box.height / 2, 18);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 12 });
      await page.mouse.up();
    };
    await drag('[data-chat-drag-handle]', -318, -10, 150);
    await drag('[data-chat-resize-handle]', 252, 0);
    assert.ok((await room.boundingBox()).width >= 640);
  }
  await capture(page, `important-${label}`);
  await room.locator('[data-important-schedule-id="13"]').getByRole('button', { name: '일정 보기' }).click();
  const detail = page.getByRole('dialog', { name: '일정 상세' });
  await detail.getByRole('heading', { name: '방문재활 사례 회의' }).waitFor();
  assert.equal(await detail.getByRole('button', { name: '일정 수정' }).count(), 0, 'A different owner manages this published schedule');
  await detail.getByRole('button', { name: '닫기', exact: true }).click();
  await room.getByRole('button', { name: '정보공유방 닫기' }).click();

  await search('간담회 자료.hwp', /지역 연계 간담회 자료.hwp/u);
  const doc = page.getByRole('dialog', { name: '지역 연계 간담회 자료.hwp', exact: true });
  await doc.getByRole('button', { name: /연결된 일정/u }).click();
  await doc.getByRole('list').getByRole('button', { name: /지역 연계 간담회/u }).click();
  await detail.getByRole('heading', { name: '지역 연계 간담회' }).waitFor();
  await detail.getByRole('button', { name: '지역 연계 간담회 자료.hwp' }).click();
  await doc.getByRole('button', { name: '미리보기 닫기' }).click();
  await detail.getByRole('button', { name: '중요 일정에 공유' }).click();
  assert.equal(writes.filter(([kind]) => kind === 'publish').length, 0);
  await detail.getByRole('button', { name: '공유하기', exact: true }).click();
  await room.locator('[data-important-schedule-id="10"]').getByText('지역 연계 간담회', { exact: true }).waitFor();
  assert.deepEqual(writes.filter(([kind]) => kind === 'publish'), [['publish', { p_schedule_id: 10 }]]);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await verify(browser, 'daily', { width: 1440, height: 860 });
    await verify(browser, 'pc', { width: 1440, height: 900 });
    await verify(browser, 'mobile', { width: 390, height: 844 });
    console.log(JSON.stringify({ passed: true, captures }, null, 2));
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
