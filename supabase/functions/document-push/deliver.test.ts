import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import webpush from 'npm:web-push@3.6.7';
import { deliver, validEndpoint } from './deliver.ts';

Deno.test('only browser-operated HTTPS push endpoints', () => {
  for (const address of [
    'https://fcm.googleapis.com/fcm/send/q:i_fJ', 'https://fcm.googleapis.com/wp/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=a', 'https://updates.push.services.mozilla.com/wpush/v2/event',
  ]) assert.ok(validEndpoint(address));
  for (const address of [
    'https://app.invalid/wp/a', 'https://app.invalid/.notify.windows.com/test',
    'http://x.notify.windows.com/w?a', 'https://x.notify.windows.com:444/w?a', 'https://fcm.googleapis.com/',
    'https://user@fcm.googleapis.com/wp/abc', 'https://fcm.googleapis.com/anything',
  ]) assert.equal(validEndpoint(address), false);
});

Deno.test('encrypted Web Push to test transport, expired subscription cleanup and network isolation', async () => {
  const keys = webpush.generateVAPIDKeys();
  const targets = ['https://wns2-par02p.notify.windows.com/w/?token=1', 'https://fcm.googleapis.com/fcm/send/demo',
    'https://updates.push.services.mozilla.com/wpush/v2/example', 'https://example.invalid/upload'].map((endpoint, i) =>
    ({ id: String(i), endpoint, keys: { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } }));
  let calls = 0;
  const result = await deliver({ id: '537', category: '정책결정회의', version: 1, actor: '예시 팀원', targets }, keys, async (url, options) => {
    assert.ok(validEndpoint(String(url)));
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    const headers = new Headers(options?.headers);
    assert.match(headers.get('Authorization') ?? '', /^vapid /i);
    assert.equal(headers.get('Content-Encoding'), 'aes128gcm');
    assert.ok(options?.body instanceof Uint8Array);
    assert.ok(!new TextDecoder().decode(options.body).includes('정책결정회의'));
    calls++;
    if (String(url) === targets[2].endpoint) throw new Error('offline');
    return new Response(null, { status: String(url) === targets[1].endpoint ? 410 : 201 });
  });
  assert.equal(calls,3);
  assert.deepEqual(result,{ sent: 1, expired: ['1'] });
});
