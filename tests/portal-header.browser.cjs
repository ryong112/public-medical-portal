/* eslint-disable @typescript-eslint/no-require-imports -- Optional local-only Playwright regression; remote traffic is fully mocked. */
// Run a local dev server first and set PLAYWRIGHT_MODULE if Playwright is not installed in this repository.
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseUrl = process.env.HEADER_TEST_URL || 'http://127.0.0.1:3000';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname), 'Header QA must only open the local application');

const externalLinks = [
  ['홍보물품 반출대장', 'https://docs.google.com/spreadsheets/d/1yz_fMbsVe0__VJWe6F0ObbrV2jvnRotqi03-mrnnZUc/edit?usp=sharing'],
  ['실적공유', 'https://docs.google.com/spreadsheets/d/1lDD-otVP5s7h-94deku3hLRF4buztn0lO0MBqzNN17M/edit?usp=sharing'],
];
const categories = [
  { id: 501, name: '26년 팀회의', order_index: 0 },
  { id: 504, name: '26년 팀회의록', order_index: 1 },
  { id: 502, name: '26년 정책결정회의', order_index: 2 },
  { id: 505, name: '26년 확대간부회의', order_index: 3 },
  { id: 506, name: '26년 월례회의', order_index: 4 },
  { id: 507, name: '공공어린이재활운영단(2주에 한 번)', order_index: 5 },
  { id: 503, name: '공유자료', order_index: 6 },
];
const event = (id, title, overrides = {}) => ({ id, title, date: '2026-11-13', end_date: null, start_time: '10:00', end_time: '11:00', schedule_type: 'internal', is_notice: false, is_urgent: false, is_todo: false, is_completed: false, owner_name: '김담당', attendee_names: [], location: '회의실', linked_file_ids: [], ...overrides });
const normalSchedules = [
  event(1, '정책결정회의', { schedule_type: 'meeting', start_time: '09:00' }),
  event(2, '협력기관 업무협의', { start_time: '14:00', end_time: '15:00' }),
  event(3, '현장 의료지원 방문', { date: '2026-11-14', schedule_type: 'business_trip' }),
  event(4, '방문 일정 확인', { date: '2026-11-16', is_todo: true }),
  event(5, '확대간부', { date: '2026-11-26', schedule_type: 'internal', start_time: '17:00', end_time: null }),
];
const notice = event(10, '11월 부서 운영자료 제출 안내', { date: '2026-11-16', is_notice: true, start_time: null, end_time: null });

(async () => {
  const browser = await chromium.launch({ headless: true });
  const screenshots = [], measurements = [], checks = [], errors = [], unexpectedWrites = [], blockedExternal = [];
  const userId = '11111111-1111-4111-8111-111111111111';
  const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: 2100000000, role: 'authenticated' })).toString('base64url')}.local-test-only`;
  const createPage = async (isAdmin, withNotice = false) => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    const state = { withNotice, notices: [notice] };
    await context.route('**/*', async (route) => {
      const request = route.request(), url = new URL(request.url());
      const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token: token, refresh_token: 'local-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 2100000000, user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, created_at: '2026-11-01T00:00:00Z' } });
      if (url.pathname.endsWith('/get_device_access_status')) return reply({ status: 'approved', user_id: userId, is_admin: isAdmin });
      if (request.method() === 'POST' && url.pathname.startsWith('/rest/v1/rpc/')) {
        const rpc = url.pathname.slice('/rest/v1/rpc/'.length);
        if (isAdmin && ['list_device_access', 'list_team_member_devices'].includes(rpc)) return reply([]);
        if (['list_team_members', 'list_my_team_notifications', 'list_important_schedules'].includes(rpc)) return reply([]);
        if (rpc === 'get_my_team_member') return reply(null);
        if (rpc === 'team_responsibility_available') return reply(true);
        if (rpc === 'get_team_chat_notice_state') return reply({ notice: null, collapsed: false, hidden: false });
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        if (request.method() !== 'GET') {
          unexpectedWrites.push(`${request.method()} ${url.pathname}`);
          return reply({ message: 'Read-only header QA blocks all mutation requests' }, 403);
        }
        if (url.pathname.endsWith('/categories')) return reply(categories);
        if (url.pathname.endsWith('/schedules')) return reply(state.withNotice ? [...normalSchedules, ...state.notices] : normalSchedules);
        if (url.pathname.endsWith('/files')) return reply([{ id: 1, name: '11월 팀회의 자료.pdf', category: '26년 팀회의', size: 1234, created_at: '2026-11-12T01:00:00Z', url: 'https://portal-test.invalid/header-fixture.pdf' }]);
        if (url.pathname.endsWith('/messages')) return reply([{ id: 1, content: '운영자료 확인 부탁드립니다.', sender_id: 'fixture-sender', created_at: '2026-11-13T00:30:00Z' }]);
        return reply([]);
      }
      if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
      if (url.origin === new URL(baseUrl).origin) return route.continue();
      blockedExternal.push(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort();
    });
    await context.routeWebSocket((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (socket) => socket.close());
    await context.addInitScript(() => {
      // This browser visited the schedule calendar before the last two entries.
      if (window.top === window) localStorage.setItem('last_seen_schedule_id', '2');
      // The kiosk is deliberately NOT launched in this header-only test.
      window.__headerQaPopupCalls = [];
      window.open = (...args) => { window.__headerQaPopupCalls.push(args.map(String)); return { focus() {} }; };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => void dialog.dismiss());
    await page.clock.setFixedTime(new Date('2026-11-13T01:00:00Z'));
    await page.goto(baseUrl);
    await page.locator('[data-dashboard-root]').waitFor();
    await page.getByRole('button', { name: '📁 공유자료', exact: true }).waitFor({ state: 'attached' });
    await page.locator('header').first().getByRole('button', { name: '개인 알림', exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    return { page, context, state };
  };
  const capture = async (page, name) => {
    const file = path.join(os.tmpdir(), `my-portal-header-${name}.png`);
    const style = await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
    try { await page.screenshot({ path: file }); screenshots.push(file); }
    finally { await style.evaluate((element) => element.remove()); }
  };
  const fitHeader = async (page, width, label) => {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    await page.waitForFunction(() => {
      const aside = document.querySelector('main > aside');
      if (!aside) return true;
      const bounds = aside.getBoundingClientRect();
      return innerWidth >= 1280 ? bounds.left >= -0.5 : bounds.right <= 1;
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const geometry = await page.locator('header').first().evaluate((header) => {
      const rect = (node) => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height }; };
      const visible = (node) => node.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }) && !(node.tagName !== 'SUMMARY' && node.closest('details:not([open])')) && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
      return { viewport: innerWidth, document: document.documentElement.scrollWidth, header: rect(header), parts: [...header.children].filter(visible).map((node) => ({ label: node.getAttribute('aria-label') || node.tagName, ...rect(node) })), actions: [...header.querySelectorAll('a, button, summary')].filter(visible).map((node) => ({ label: node.getAttribute('aria-label') || node.textContent, ...rect(node) })) };
    });
    assert.ok(geometry.document <= width + 1, `${label}: document has no horizontal overflow`);
    for (const action of geometry.actions) assert.ok(action.left >= -1 && action.right <= width + 1 && action.top >= geometry.header.top && action.bottom <= geometry.header.bottom + 1, `${label}: action stays inside header: ${JSON.stringify(action)}`);
    for (let index = 1; index < geometry.parts.length; index++) assert.ok(geometry.parts[index - 1].right <= geometry.parts[index].left + 1, `${label}: header groups do not overlap: ${JSON.stringify(geometry.parts)}`);
    measurements.push({ label, ...geometry });
  };
  let page;
  try {
    const admin = await createPage(true);
    page = admin.page;
    const sidebar = page.getByRole('complementary', { name: '문서 분류' });
    const policy = sidebar.getByRole('button', { name: '📁 26년 정책결정회의', exact: true });
    await policy.locator('[data-countdown="D-Day"]').waitFor();
    assert.equal(await policy.locator('time').getAttribute('datetime'), '2026-11-13');
    const executives = sidebar.getByRole('button', { name: '📁 26년 확대간부회의', exact: true });
    assert.equal(await executives.locator('time').getAttribute('datetime'), '2026-11-26');
    assert.equal(await executives.locator('[data-countdown]').innerText(), 'D-13');
    assert.equal(await sidebar.getByRole('button', { name: '📁 26년 팀회의록', exact: true }).locator('[data-countdown]').count(), 0);
    const header = () => page.locator('header').first();
    const internal = () => header().getByRole('navigation', { name: '포털 기능' });
    const desktop = () => header().locator('[aria-label="포털 바로가기"]');
    for (const width of [1280, 1366, 1600, 1920]) {
      await fitHeader(page, width, `admin-${width}-no-notice`);
      for (const [name, href] of externalLinks) {
        const link = desktop().getByRole('link', { name: `${name} (새 탭)`, exact: true });
        assert.ok(await link.isVisible(), `${width}: ${name} remains visible`);
        assert.equal(await link.getAttribute('href'), href);
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
        assert.ok(await link.locator('svg.lucide-arrow-up-right').count(), 'External link shows the outbound arrow');
      }
      assert.equal(await header().getByText('진행 중인 주요 공지사항이 없습니다.', { exact: true }).isVisible(), false, 'No empty notice placeholder is visible');
      await capture(page, `${width}-dashboard`);
    }
    checks.push('1280/1366/1600/1920 desktop groups fit; exact external URLs, new-tab safety and outbound indicators remain visible');

    const meetingCues = await Promise.all(categories.slice(0, 6).map(({ name }) =>
      page.getByRole('button', { name: '📁 ' + name, exact: true }).locator('svg').first().evaluate(icon =>
        ({ glyph: icon.getAttribute('class'), color: getComputedStyle(icon).color }))));
    assert.equal(new Set(meetingCues.map(cue => cue.glyph)).size, 6);
    assert.equal(new Set(meetingCues.map(cue => cue.color)).size, 6);
    const links = desktop().getByRole('link');
    const fills = await links.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
    assert.equal(new Set(fills).size, 2, 'external destinations have different backgrounds');
    const arrow = links.first().locator('svg.lucide-arrow-up-right');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await links.first().hover();
    await arrow.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    assert.notEqual(await arrow.evaluate(node => getComputedStyle(node).transform), 'none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await arrow.evaluate(node => getComputedStyle(node).transform), 'none');
    await page.mouse.move(1, 1);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    assert.equal(await internal().locator('[aria-pressed="true"]').count(), 0);
    assert.equal(await internal().getByText('새 일정 있음', { exact: true }).count(), 1);
    assert.equal(await internal().getByText('읽지 않은 메시지 있음', { exact: true }).count(), 1);
    assert.equal(await header().locator('[class*="animate-bounce"]').count(), 0, 'Unread indicators never bounce');
    await internal().getByRole('button', { name: '일정 공유', exact: true }).click();
    assert.equal(await internal().getByRole('button', { name: '일정 공유', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await internal().locator('[aria-pressed="true"]').count(), 1);
    await internal().getByRole('button', { name: '정보공유방', exact: true }).click();
    const chat = page.getByRole('dialog', { name: '정보공유방', exact: true });
    await chat.getByRole('textbox', { name: '공유방 메시지 작성', exact: true }).waitFor();
    await chat.getByRole('log', { name: '정보공유방 메시지', exact: true }).getByText('운영자료 확인 부탁드립니다.', { exact: true }).waitFor();
    assert.equal(await internal().getByRole('button', { name: '정보공유방', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await internal().locator('[aria-pressed="true"]').count(), 1, 'Only chat is accented while chat is open');
    assert.equal(await internal().getByText('읽지 않은 메시지 있음', { exact: true }).count(), 0);
    await internal().getByRole('button', { name: '정보공유방', exact: true }).click();
    await chat.waitFor({ state: 'hidden' });
    await internal().getByRole('button', { name: '일정 공유', exact: true }).click();
    await page.locator('[data-dashboard-root]').waitFor();
    await internal().getByRole('button', { name: '손)일정확인', exact: true }).click();
    assert.equal(await internal().getByRole('button', { name: '손)일정확인', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await internal().locator('[aria-pressed="true"]').count(), 1);
    await internal().getByRole('button', { name: '손)일정확인', exact: true }).click();
    await page.locator('[data-dashboard-root]').waitFor();
    await internal().getByRole('button', { name: '일정 공유', exact: true }).click();
    assert.ok(await executives.locator('[data-countdown="D-13"]').isVisible());
    await header().getByRole('button', { name: '문서함 홈으로 이동' }).click();
    await page.locator('[data-dashboard-root]').waitFor();
    checks.push('Internal navigation, calendar/home toggles, chat accent priority and quiet unread indicators work');

    await header().getByRole('button', { name: '통합 검색', exact: true }).click();
    const search = page.getByRole('dialog', { name: '통합 검색', exact: true });
    await search.waitFor();
    await search.getByRole('textbox', { name: '통합 검색어', exact: true }).fill('팀회의');
    await search.getByText('11월 팀회의 자료.pdf', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    await header().getByRole('button', { name: '빠른 일정 입력', exact: true }).click();
    const quick = page.getByRole('dialog', { name: '빠른 일정 입력', exact: true });
    await quick.waitFor();
    await quick.getByRole('button', { name: '닫기', exact: true }).click();
    await quick.waitFor({ state: 'detached' });
    await header().getByRole('button', { name: '전광판 모드', exact: true }).click({ trial: true });
    assert.match(await header().getByRole('button', { name: '전광판 모드', exact: true }).getAttribute('title'), /F8/);
    await header().getByRole('button', { name: '화면 나가기 (기기 승인 유지)', exact: true }).focus();
    assert.ok(await header().getByRole('button', { name: '화면 나가기 (기기 승인 유지)', exact: true }).evaluate((node) => node === document.activeElement));
    assert.deepEqual(await page.evaluate(() => window.__headerQaPopupCalls), [], 'Header-only QA never launches a kiosk or opens an external tab');
    checks.push('Search returns mocked files; quick input opens; kiosk and exit are accessible without activating either');

    const adminSummary = header().locator('summary[aria-label="관리 메뉴"]');
    const adminDetails = adminSummary.locator('..');
    await adminSummary.click();
    for (const name of ['변경 이력', '승인 기기 관리', '연도 문서 정리']) assert.ok(await adminDetails.getByRole('button', { name, exact: true }).isVisible());
    await capture(page, 'admin-menu');
    await page.keyboard.press('Escape');
    assert.equal(await adminDetails.getAttribute('open'), null);
    assert.ok(await adminSummary.evaluate((node) => node === document.activeElement), 'Escape restores admin summary focus');
    await adminSummary.click();
    await header().getByRole('heading', { name: '공공의료지원과 문서함', exact: true }).click();
    assert.equal(await adminDetails.getAttribute('open'), null, 'Outside click closes admin menu');
    for (const [name, heading] of [['변경 이력', '변경 이력'], ['승인 기기 관리', '기기·팀원 관리'], ['연도 문서 정리', '2026년 회의 문서 정리']]) {
      await adminSummary.click();
      await adminDetails.getByRole('button', { name, exact: true }).click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
      assert.equal(await adminDetails.getAttribute('open'), null, `${name} closes the admin dropdown`);
      await page.getByRole('button', { name: '닫기', exact: true }).click();
    }
    checks.push('Admin dropdown exposes all three tools; callbacks open read-only views; Escape/outside-click/focus restoration work');

    admin.state.withNotice = true;
    await page.reload();
    await page.locator('[data-dashboard-root]').waitFor();
    for (const width of [1280, 1366, 1600, 1920]) {
      await fitHeader(page, width, `admin-${width}-notice`);
      if (width >= 1536) {
        assert.ok(await header().getByText(notice.title, { exact: false }).isVisible(), `${width}: real notice content is visible`);
        await header().getByText('D-3', { exact: true }).waitFor();
        await capture(page, `${width}-notice`);
        if (width === 1920) await header().screenshot({ path: path.join(os.tmpdir(), 'nas-notice-header.png'), animations: 'disabled' });
      }
    }
    await header().getByText(notice.title, { exact: false }).hover();
    await header().getByText('진행 중인 모든 부서 공지 (1건)', { exact: true }).waitFor();
    assert.equal(await header().getByText('1/1', { exact: true }).count(), 0);
    await page.mouse.move(1, 1);
    checks.push('Empty notice strip is hidden; populated notice and hover list remain available without overlap');

    const longTitle = '공공어린이재활운영단 정기회의 및 유관기관 협력 사업 운영계획 검토를 위한 사전 자료 제출 안내';
    admin.state.notices = [
      { ...notice, id: 11, date: '2026-11-12', end_date: '2026-11-14', title: longTitle },
      { ...notice, id: 12, date: '2026-11-13', title: '부서 업무 협의회' },
      { ...notice, id: 13, date: '2026-11-14', title: '내년도 사업계획 검토' },
      notice,
    ];
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    const strip = header().getByRole('button', { name: /공지사항/ });
    await strip.waitFor();
    await page.mouse.move(1, 1);
    await fitHeader(page, 1536, 'long-notice');
    await strip.getByText('1/4', { exact: true }).waitFor();
    await page.waitForTimeout(6300);
    assert.ok(await strip.getByText('1/4', { exact: true }).isVisible(), 'reduced motion keeps the first notice in place');
    await strip.evaluate(button => {
      button.addEventListener('animationstart', event => {
        const track = event.target;
        if (track.dataset.moving !== 'true') return;
        button.dataset.slideChecked = String(track.querySelectorAll('[data-imminent]').length === 2
          && parseFloat(getComputedStyle(track).animationDuration) >= 0.4);
      });
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await strip.getByText('2/4', { exact: true }).waitFor();
    await strip.locator('[data-moving="false"]').waitFor();
    assert.equal(await strip.getAttribute('data-slide-checked'), 'true', 'the outgoing and incoming notices slide with their own date badges');
    assert.equal(await strip.locator('[data-imminent]').count(), 1, 'outgoing notice is removed after the slide');
    assert.ok(await strip.getByText('D-Day', { exact: true }).isVisible());
    checks.push('Notice position, smooth title and D-Day transitions, and reduced-motion mode work');
    await strip.focus();
    const expanded = header().getByText('진행 중인 모든 부서 공지 (4건)', { exact: true });
    await expanded.waitFor();
    const panel = expanded.locator('..');
    const wrapped = panel.getByText(longTitle, { exact: false });
    assert.ok(await wrapped.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && getComputedStyle(node).whiteSpace !== 'nowrap'));
    for (const label of ['D-Day', 'D-1', '진행 중', 'D-3']) {
      const badge = panel.getByText(label, { exact: true });
      await badge.waitFor();
      assert.equal(await badge.getAttribute('data-imminent'), String(['D-Day', 'D-1'].includes(label)));
    }
    await page.screenshot({ path: path.join(os.tmpdir(), 'nas-notice-open.png'), clip: { x: 0, y: 0, width: 1536, height: 445 }, animations: 'disabled' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expanded.waitFor({ state: 'hidden' });
    assert.ok(await strip.evaluate(button => button === document.activeElement));
    await strip.hover();
    await panel.getByText('부서 업무 협의회', { exact: false }).click();
    const noticeDetail = page.getByRole('dialog', { name: '일정 상세', exact: true });
    await noticeDetail.getByText('부서 업무 협의회', { exact: false }).waitFor();
    await noticeDetail.getByRole('button', { name: '닫기', exact: true }).click();
    checks.push('Long titles wrap in notice list, D-Day and D-1 stand out, keyboard and detail navigation work');

    const regular = await createPage(false);
    page = regular.page;
    await fitHeader(page, 1366, 'non-admin-1366');
    assert.equal(await header().locator('summary[aria-label="관리 메뉴"]').count(), 0);
    assert.equal(await header().getByRole('button', { name: '변경 이력', exact: true }).count(), 0);
    await capture(page, '1366-non-admin');
    await fitHeader(page, 390, 'mobile-390');
    assert.equal(await desktop().isVisible(), false);
    assert.ok(await header().getByRole('button', { name: '일정 공유', exact: true }).isVisible());
    assert.ok(await header().getByRole('button', { name: '문서함', exact: true }).isVisible());
    const mobileCalendar = header().getByRole('button', { name: '일정 공유', exact: true });
    await mobileCalendar.click();
    assert.equal(await mobileCalendar.getAttribute('aria-pressed'), 'true');
    await mobileCalendar.click();
    await page.locator('[data-dashboard-root]').waitFor();
    const more = header().locator('summary[aria-label="더보기 메뉴"]');
    await more.click();
    const mobileMenu = more.locator('..');
    for (const [name, href] of externalLinks) assert.equal(await mobileMenu.getByRole('link', { name: `${name} (새 탭)`, exact: true }).getAttribute('href'), href);
    assert.equal(await mobileMenu.getByRole('button', { name: '변경 이력', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await capture(page, '390-mobile');
    checks.push('Non-admin tools are hidden; 390px keeps the existing mobile actions and links');

    assert.deepEqual(unexpectedWrites, [], 'No database/storage mutation is attempted');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    console.log(JSON.stringify({ passed: true, checks, unexpectedWrites, blockedExternal, screenshots, measurements }, null, 2));
  } catch (error) {
    if (page) {
      console.error((await page.locator('body').innerText()).slice(0, 5000));
      await capture(page, 'failure').catch(() => {});
    }
    console.error('Browser errors:', errors);
    console.error('Screenshots:', screenshots);
    throw error;
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
