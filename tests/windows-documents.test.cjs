/* eslint-disable @typescript-eslint/no-require-imports -- Test the private download, web worker and install flow without changing Windows. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname,'..');
const source = file => readFileSync(path.join(root,file),'utf8');
const compile = (file,context={}) => {
  const output = ts.transpileModule(source(file), { compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS} });
  const exports = {};
  vm.runInNewContext(output.outputText, { exports, ...context });
  return exports;
};
const win = compile('lib/windows-documents.ts');
const release = compile('lib/portal-release.ts',{URLSearchParams});
test('one note per member and version, with safe deep links and local fallback',()=>{
  const {portalRelease,releaseSeen,releaseEligible,releaseKey}=release;
  assert.notEqual(releaseKey('a'),releaseKey('b'));
  assert.equal(releaseSeen(0,null),false);
  assert.equal(releaseSeen(portalRelease.id,null),true);
  assert.equal(releaseSeen(portalRelease.id+1,null),true);
  assert.equal(releaseSeen(0,String(portalRelease.id)),true);
  assert.equal(releaseSeen(portalRelease.id-1,String(portalRelease.id-1)),false);
  assert.equal(releaseEligible('?view=calendar',''),true);
  assert.equal(releaseEligible('?view=files&document=331',''),false);
  assert.equal(releaseEligible('','#windows-pair=123'),false);
  assert.equal(releaseEligible('?schedule=31',''),false);
});
const status = { connected:false,pending:false,push:false };
test('a desktop Windows user sees one choice, never a surprise prompt after subscribing or pairing',()=>{
  assert.ok(win.desktopWindows('Windows NT 10.0; Win64; x64','Win32'));
  for (const ua of ['Windows NT 6.1', 'Windows NT 10.0; Mobile', 'Macintosh', 'Android']) assert.ok(!win.desktopWindows(ua,'Win32'));
  assert.equal(win.showWindowsInvite(status,null,1000),true);
  assert.equal(win.showWindowsInvite(status,'1001',1000),false);
  assert.equal(win.showWindowsInvite(status,'never',1000),false);
  assert.equal(win.showWindowsInvite(status,'999',1000),true);
  for (const flag of ['connected','pending','push']) assert.equal(win.showWindowsInvite({...status,[flag]:true},null,1000),false);
  assert.equal(win.readWindowsStatus([]),null);
  assert.equal(win.readWindowsStatus({connected:1,pending:true}),null);
  assert.equal(win.readWindowsStatus({...status,challenge:'<>script'}).challenge,null);
  assert.equal(win.readWindowsStatus({...status,challenge:'A9C98E'}).challenge,'A9C98E');
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal(win.pairingId('#windows-pair='+id),id);
  for (const raw of ['?windows-pair='+id, '#windows-pair='+id+'&evil', '#windows-pair=1']) assert.equal(win.pairingId(raw),null);
});
test('the deployed installer is a Windows binary outside public files with asInvoker privilege',()=>{
  const file=readFileSync(path.join(root,'release',win.WINDOWS_DOWNLOAD));
  assert.equal(file.subarray(0,2).toString(),'MZ');
  const pe=file.readUInt32LE(60);
  assert.equal(file.readUInt32LE(pe),0x4550);
  assert.equal(file.readUInt16LE(pe+24+68),2);
  assert.ok(file.includes(Buffer.from('level="asInvoker"')));
  assert.equal(file.includes(Buffer.from('sb_secret_')),false);
  assert.equal(file.includes(Buffer.from('service_role')),false);
  assert.equal(existsSync(path.join(root,'public',win.WINDOWS_DOWNLOAD)),false);
  assert.ok(source('next.config.ts').includes('release/'+win.WINDOWS_DOWNLOAD));
  assert.equal(existsSync(path.join(root,'app/kiosk/page.tsx')),false);
  assert.doesNotMatch(source('app/page.tsx'),/window\.open\(['"]\/kiosk|dphs-kiosk:/);
});
test('download checks exact approved session, rejects bad tokens, and verifies real packaged length and SHA-256',async()=>{
  const env={NEXT_PUBLIC_SUPABASE_URL:'https://portal.invalid',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'test-client'};
  const auth='Bearer local-test-only-value-12345';
  let called=0;
  const route=compile('app/api/windows-installer/route.ts',{require,Response,URL,AbortSignal,process:{env,cwd:()=>root},
    fetch:async (url,options)=>{
      called++;
      assert.equal(String(url),'https://portal.invalid/rest/v1/rpc/windows_status');
      assert.equal(options.headers.authorization,auth);
      assert.equal(options.headers.apikey,'test-client');
      assert.equal(options.redirect,'error');
      assert.equal(options.cache,'no-store');
      if (called===1) return new Response(null,{status:403});
      return Response.json(called===2?{}:status);
    }});
  const request=authorization=>new Request('https://test.invalid',{method:'POST',headers:{authorization}});
  for(const token of ['', 'Basic test','Bearer short']) assert.equal((await route.POST(request(token))).status,401);
  assert.equal(called,0);
  assert.equal((await route.POST(request(auth))).status,403);
  assert.equal((await route.POST(request(auth))).status,403);
  const res=await route.POST(request(auth));
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  const expected = readFileSync(path.join(root,'release',win.WINDOWS_DOWNLOAD));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),expected);
  const digest=createHash('sha256').update(expected).digest('hex');
  assert.equal(res.headers.get('x-file-sha256'),digest);
  const head=await route.HEAD();
  assert.equal(head.headers.get('x-file-sha256'),digest);
  assert.equal(head.body,null);
  assert.equal(called,3);
});
test('notification payloads render only server-supplied category and uploader, click only opens a local document ID', async()=>{
  const handlers={}, alerts=[],links=[];
  const self={addEventListener:(name,fn)=>{handlers[name]=fn;},location:{origin:'https://portal.invalid'},
    registration:{showNotification:async(title,options)=>{alerts.push({title,options});}},
    clients:{openWindow:async url=>links.push(url)}};
  vm.runInNewContext(source('public/document-notifications.js'),{self,URL});
  assert.deepEqual(Object.keys(handlers).sort(),['notificationclick','push']);
  const send = data => handlers.push({data:{json:()=>data},waitUntil(){}});
  send({id:'https://example.org',actor:'홍',category:'팀회의'});
  send({id:'113',version:2,actor:'담당자',category:'회의\n자료',name:'문서.txt',url:'https://example.org'});
  assert.equal(alerts.length,1);
  assert.match(alerts[0].title,/회의 자료 · 새 버전/);
  assert.match(alerts[0].options.body,/담당자/);
  assert.doesNotMatch(JSON.stringify(alerts),/문서.txt|example.org/);
  const click = id => handlers.notificationclick({ notification:{data:{id},close(){}},waitUntil(){} });
  click('113');click('//example.org');click('33&extra=123');
  assert.deepEqual(links,['https://portal.invalid/?view=files&document=113']);
});
