/* eslint-disable @typescript-eslint/no-require-imports -- Headless local QA. All document data, permission and uploads are simulated. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const origin = new URL(process.env.WINDOWS_TEST_URL || 'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const user = '11111111-1111-4111-8111-111111111111';
const token = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ sub: user, exp: 2100000000, role: 'authenticated' })).toString('base64url') + '.local-test-only';
const request = 'abcdabcd-1111-4aaa-8333-222222222222';
const exe = fs.readFileSync(path.resolve(__dirname,'../release/DPHS-Documents-Setup.exe'));
const expectedHash = createHash('sha256').update(exe).digest('hex');
const screenshot = async (dialog,name) => {
  if (process.env.NAS_PREVIEW_DIR) await dialog.screenshot({ path: path.join(process.env.NAS_PREVIEW_DIR,'windows-'+name+'.png'), animations: 'disabled' });
};

(async () => {
  const browser = await chromium.launch({ headless:true });
  const errors = [];
  try {
    const fixture = async (options = {}) => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 830 }, acceptDownloads:true, serviceWorkers: 'block' });
      const state = { last_release: 0, dismissals:0, push: false, pending: false, connected:false, confirmed:0, downloads:0, reads:0, invited:0, unlinked:0, denied:false, ...options };
      await ctx.routeWebSocket('**/*', socket => socket.close());
      await ctx.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), rpc = url.pathname.split('/').at(-1);
        const reply = json => route.fulfill({ json });
        if (url.pathname === '/api/korean-holidays') return reply({ holidays: [] });
        if (url.pathname === '/api/windows-installer') {
          assert.equal(req.method(),'POST');
          assert.equal(req.headers().authorization, 'Bearer ' + token);
          state.downloads++;
          return route.fulfill({ body: exe, contentType: 'application/octet-stream', headers: { 'X-File-SHA256': state.badDigest ? 'bad' : expectedHash } });
        }
        if (url.origin === origin && ['GET','HEAD'].includes(req.method())) return route.continue();
        if (url.pathname.startsWith('/auth/v1/')) return reply({ access_token:token, token_type:'bearer',refresh_token:'local-test',
          expires_in:3600,expires_at:2100000000,user:{ id:user,aud:'authenticated',role:'authenticated',is_anonymous:true,created_at:'2026-11-01T00:00:00Z' } });
        if (url.pathname.startsWith('/rest/v1/rpc/')) {
          if (rpc === 'get_device_access_status') return reply({ status: state.unapproved ? 'pending' : 'approved', user_id:user, is_admin:false });
          if (rpc === 'get_my_team_member') return reply(null);
          if (rpc === 'team_responsibility_available') return reply(true);
          if (rpc === 'portal_release_status') {
            assert.equal(req.method(),'GET');
            state.invited++;
            return reply({ last_release:state.last_release, connected:state.connected, pending:state.pending,push:state.push,challenge:null });
          }
          if (rpc === 'dismiss_portal_release') {
            assert.equal(req.method(),'POST');
            assert.deepEqual(req.postDataJSON(),{ p_release:2026122901 });
            state.dismissals++;
            if (state.offline) return route.fulfill({ status:503,json:{message:'test network interruption'} });
            state.last_release=2026122901;
            return reply(true);
          }
          if (rpc === 'windows_status') {
            state.invited++;
            const challenge = req.method() === 'POST' && req.postDataJSON()?.p_request === request ? 'AB1234' : null;
            if (state.pending && state.ready) { state.pending = false; state.connected = true; state.push = false; }
            return reply({ connected:state.connected,pending:state.pending,push:state.push,challenge });
          }
          if (rpc === 'document_push_subscribe') {
            assert.deepEqual(req.postDataJSON(), { p_endpoint:'https://fcm.googleapis.com/wp/local-test', p_client_key:'X'.repeat(87),p_client_auth:'Y'.repeat(22) });
            state.push = true;
            return reply(true);
          }
          if (rpc === 'document_push_unsubscribe') { state.push = false; return reply(true); }
          if (rpc === 'windows_confirm') {
            assert.deepEqual(req.postDataJSON(),{ p_challenge:'AB1234',p_request:request });
            state.confirmed++;
            state.pending = true;
            return reply(true);
          }
          if (rpc === 'windows_unlink') { state.unlinked++; state.connected=false; return reply(true); }
          return reply([]);
        }
        if (url.pathname.startsWith('/rest/v1/') && req.method()==='GET') {
          if (rpc === 'files') {
            await new Promise(r => setTimeout(r,120));
            return reply([{id:331, name:'한글 파일.txt',url:'storage://files/local-fixture',category:'팀회의',size:13,created_at:'2026-11-10T01:00:00Z'}]);
          }
          if (rpc === 'categories') return reply([{id:901,name:'팀회의',order_index:1}]);
          return reply([]);
        }
        if (url.pathname.endsWith('/files/local-fixture') && req.method()==='GET') {
          state.reads++;
          return route.fulfill({ contentType:'application/octet-stream',body:Buffer.from('자료 열기') });
        }
        errors.push('Blocked '+req.method()+' '+url.pathname);
        return route.abort();
      });
      await ctx.addInitScript(({ desktop, subscription, permission, denial }) => {
        const platform = desktop ? 'Win32' : 'Linux armv8l';
        Object.defineProperty(navigator,'platform',{ value:platform });
        Object.defineProperty(navigator,'userAgent',{ value:desktop?'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131.0':'Mozilla/5.0 (Android 10; Mobile)' });
        window.__permissions=0;
        window.__subscriptions=0;
        let exists = subscription || localStorage.getItem('test-subscription') === 'yes';
        const sub = {
          toJSON:()=>({endpoint:'https://fcm.googleapis.com/wp/local-test',keys:{p256dh:'X'.repeat(87),auth:'Y'.repeat(22)}}),
          options:{},unsubscribe:async()=>{ exists=false;localStorage.removeItem('test-subscription');return true; }
        };
        const registration = { active:{scriptURL:location.origin+'/document-notifications.js'},getNotifications:async()=>[],pushManager:{
          getSubscription: async()=>exists?sub:null,
          subscribe:async args=>{
            if (!args.userVisibleOnly || args.applicationServerKey.length!==65) throw Error('invalid public key');
            exists=true;window.__subscriptions++;localStorage.setItem('test-subscription','yes');return sub;
          },
        }};
        Object.defineProperty(window,'Notification',{ value: { permission: exists?'granted':permission, requestPermission: async () => {
          window.__permissions++; return (Notification.permission=denial?'denied':'granted');
        }}});
        Object.defineProperty(window,'PushManager',{value:class {}});
        Object.defineProperty(navigator,'serviceWorker',{value:{register:async()=>registration,getRegistration:async()=>registration,ready:Promise.resolve(registration)}});
      }, { desktop:!options.mobile,subscription:!!options.push, permission:'default',denial:!!options.denied });
      const page = await ctx.newPage();
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
      page.setDefaultTimeout(10000);
      const modal = page.locator('[data-windows-documents]');
      const click = name => modal.getByRole('button',{name,exact:true}).click();
      const header = () => page.locator('header:visible').first().getByRole('button',{name:'Windows 문서함 설정',exact:true}).click();
      const home = async () => {
        await page.goto(origin);
        await page.locator('[data-dashboard-root]').waitFor();
        await page.waitForTimeout(370);
      };
      return {ctx,state,modal,page,click,header,home};
    };
    {
      const {ctx,state,modal,page,click,header,home} = await fixture();
      await home();
      await modal.getByText('새 자료를 더 빨리 확인하세요').waitFor();
      assert.equal(await modal.getByText('전광판 운영 종료').count(),1);
      assert.equal(await page.evaluate(()=>window.__permissions),0);
      await screenshot(modal,'invite');
      await click('알림 켜기');
      await modal.getByText('새 자료 알림이 켜졌어요').waitFor();
      assert.equal(state.push,true); assert.equal(state.downloads,0);
      assert.deepEqual(await page.evaluate(()=>[window.__permissions,window.__subscriptions]),[1,1]);
      await click('닫기');
      await home();
      assert.equal(await modal.count(),0);
      await header();
      await click('탐색기 우클릭 업로드 설치');
      await screenshot(modal,'install');
      const pending = page.waitForEvent('download');
      await click('설치 파일 받기');
      const file = await pending;
      assert.equal(file.suggestedFilename(),'DPHS-Documents-Setup.exe');
      assert.equal(createHash('sha256').update(fs.readFileSync(await file.path())).digest('hex'),expectedHash);
      await file.delete();
      await page.goto(origin+'/#windows-pair='+request);
      await modal.getByText('AB1234').waitFor();
      await screenshot(modal,'pair');
      assert.ok(!page.url().includes('windows-pair'));
      assert.equal(state.confirmed,0);
      await click('코드가 같아요 · 연결');
      await modal.getByText('PC에서 연결을 마무리하고 있어요').waitFor();
      assert.equal(state.confirmed,1);
      state.ready=true;
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await modal.getByText('연결이 완료됐어요').waitFor();
      await click('닫기');
      await home();
      assert.equal(await modal.count(),0,'installed browser never prompted');
      await header(); await click('연결 해제'); await click('연결 해제 확인');
      await modal.getByText('새 자료를 알림으로 받을까요?').waitFor();
      assert.equal(state.unlinked,1);
      await ctx.close();
    }
    {
      const {ctx,state,modal,page,click,header,home} = await fixture({ denied:true, badDigest:true });
      await home(); await click('알림 켜기');
      await modal.getByText(/알림이 차단/).waitFor();
      assert.equal(state.push,false);
      await click('우클릭 업로드 설치 안내');
      await click('설치 파일 받기');
      await modal.getByRole('alert').waitFor();
      assert.equal(state.downloads,1);
      await click('돌아가기'); await click('나중에');
      await home(); assert.equal(await modal.count(),0);
      await header(); await click('이 PC에서 다시 보지 않기');
      await home(); assert.equal(await modal.count(),0);
      assert.equal(await page.evaluate(()=>window.__permissions),0);
      await ctx.close();
    }
    for (const opts of [{unapproved:true},{pending:true},{connected:true},{push:true},{mobile:true}]) {
      opts.last_release=2026122901;
      const {ctx,state,modal,page} = await fixture(opts);
      await page.goto(origin);
      if (!opts.unapproved) await page.locator('[data-dashboard-root]').waitFor();
      await page.waitForTimeout(500);
      assert.equal(await modal.count(),0,JSON.stringify(opts));
      if (opts.unapproved) assert.equal(state.invited,0);
      assert.equal(state.downloads,0);
      await ctx.close();
    }
    {
      const {ctx,state,page,modal,home,click}=await fixture();
      await home();
      await modal.getByText('최근 바뀐 일정·문서 기능').click();
      await modal.getByText('회의 자료와 대행 업무').waitFor();
      await screenshot(modal,'notes-open');
      await click('확인했어요');
      await page.waitForTimeout(150);
      assert.equal(state.dismissals,1);
      await home();
      assert.equal(await modal.count(),0);
      assert.equal(state.invited,1);
      await page.getByRole('button',{name:/^개인 알림/}).click();
      await page.getByRole('button',{name:'문서함 패치노트'}).click();
      await modal.getByText('새 자료를 더 빨리 확인하세요').waitFor();
      await page.keyboard.press('Escape');
      await modal.waitFor({state:'detached'});
      await home();
      assert.equal(await modal.count(),0);
      assert.equal(state.downloads,0);
      await ctx.close();
    }
    {
      const {ctx,page,state,modal,home,click} = await fixture({mobile:true,offline:true});
      await page.setViewportSize({width:390,height:844});
      await home();
      await modal.waitFor();
      assert.equal(await modal.getByRole('button',{name:'알림 켜기'}).count(),0);
      await screenshot(modal,'notes-mobile');
      await page.setViewportSize({width:320,height:568});
      await screenshot(modal,'notes-small');
      assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
      await click('패치노트 닫기');
      await page.waitForTimeout(130);
      state.offline=false;
      await home();
      assert.equal(await modal.count(),0);
      assert.equal(state.last_release,2026122901);
      await ctx.close();
    }
    {
      const {ctx,modal,home,click}=await fixture({connected:true});
      await home();
      await modal.getByText('연결됨').waitFor();
      assert.equal(await modal.getByRole('button',{name:'알림 켜기'}).count(),0);
      assert.equal(await modal.getByText('우클릭 업로드 설치 안내').count(),0);
      await click('확인했어요');
      await ctx.close();
    }
    {
      const {ctx,state,page,modal}=await fixture();
      await page.goto(origin+'/?view=files&document=331');
      await page.getByRole('dialog',{name:/한글 파일.txt/}).waitFor();
      await page.getByText('자료 열기',{exact:true}).waitFor();
      assert.equal(state.reads,1);
      assert.equal(await modal.count(),0);
      assert.ok(!page.url().includes('document='));
      await ctx.close();
    }
    assert.deepEqual(errors,[]);
    console.log('OK Windows invite, notification grant/denial, opt-outs, approved download, verification, pairing, duplicate suppression, revoke, preview');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
