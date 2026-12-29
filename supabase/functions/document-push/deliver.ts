import webpush from 'npm:web-push@3.6.7';

export type Target = { id: string; endpoint: string; keys: { p256dh: string; auth: string } };
export type Batch = { id: string; category: string; actor: string; version: number; targets: Target[] };
export type Sender = { privateKey: string; publicKey: string };
const home = 'https://dphs2023.vercel.app/';

export function validEndpoint(endpoint: string) {
  try {
    const uri = new URL(endpoint);
    if (uri.protocol !== 'https:' || uri.username || uri.password || uri.port || uri.hash || !uri.pathname.slice(1)
      || endpoint.length > 2048 || /[\s\\]/u.test(endpoint)) return false;
    return (uri.hostname === 'fcm.googleapis.com' && /^\/(?:fcm\/send|wp)\/[^/]+$/.test(uri.pathname))
      || /^([a-z0-9-]+\.)+notify\.windows\.com$/.test(uri.hostname)
      || /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/.test(uri.hostname);
  } catch { return false; }
}

export async function deliver(batch: Batch, keys: Sender, send = fetch) {
  const expired: string[] = [];
  let sent = 0;
  // Only the title, uploader and document ID are needed. No file name, document URL or access tokens.
  const payload = JSON.stringify({ id: batch.id, category: batch.category, actor: batch.actor, version: batch.version });
  const push = async (target: Target) => {
    if (!validEndpoint(target.endpoint)) return;
    try {
      const details = webpush.generateRequestDetails(target, payload, {
        TTL: 900, urgency: 'normal', contentEncoding: 'aes128gcm', vapidDetails: { subject: home, ...keys },
      });
      const headers = new Headers(details.headers);
      headers.delete('content-length');
      const response = await send(target.endpoint, {
        method: 'POST', headers, body: new Uint8Array(details.body), redirect: 'error',
        signal: AbortSignal.timeout(6000),
      });
      if (response.ok) sent++;
      if (response.status === 410 || response.status === 404) expired.push(target.id);
      await response.body?.cancel();
    } catch { /* Never log push endpoints, subscription secrets or document data. */ }
  };
  for (let start = 0; start < batch.targets.length; start += 8) {
    await Promise.all(batch.targets.slice(start, start + 8).map(push));
  }
  return { sent, expired };
}
