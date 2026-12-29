import { supabase } from '@/lib/supabase';

// VAPID application server public key. The corresponding private key stays in Edge Function secrets.
const publicKey = 'BKUkDKE5PmKXVFH8YTHxZaf_FZjVlseUzc5X288oE3c-N7FmZcXuTrFw7eD5hCMab-m5xr2WxHa4Ipi_b75HKPs';
const worker = '/document-notifications.js';
export function canUsePush() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function keyBytes() {
  const encoded = publicKey.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(encoded + '='.repeat((4 - encoded.length % 4) % 4)), c => c.charCodeAt(0));
}

export async function currentSubscription() {
  if (!canUsePush() || Notification.permission !== 'granted') return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration?.active?.scriptURL === location.origin + worker ? registration.pushManager.getSubscription() : null;
}

export async function enableDocumentPush() {
  if (!canUsePush()) throw new Error('unsupported');
  // The permission request must happen directly inside the button click.
  const decision = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (decision !== 'granted') throw new Error(decision);
  await navigator.serviceWorker.register(worker, { scope: '/', updateViaCache: 'none' });
  let timeout = 0;
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error('timeout')), 15000); }),
  ]).finally(() => window.clearTimeout(timeout));
  let sub = await registration.pushManager.getSubscription();
  const key = keyBytes();
  if (sub?.options.applicationServerKey) {
    const previous = new Uint8Array(sub.options.applicationServerKey);
    if (previous.length !== key.length || previous.some((v, i) => v !== key[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  const existing = !!sub;
  sub ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try {
    const { endpoint, keys } = sub.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('subscription');
    const { data, error } = await supabase.rpc('document_push_subscribe', {
      p_endpoint: endpoint, p_client_key: keys.p256dh, p_client_auth: keys.auth,
    });
    if (error || data !== true) throw new Error('save');
  } catch (error) {
    if (!existing) await sub.unsubscribe().catch(() => false);
    throw error;
  }
}

export async function removeBrowserSubscription() {
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (registration?.active?.scriptURL !== location.origin + worker) return;
  const sub = await registration.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
  for (const alert of await registration.getNotifications()) alert.close();
}

export async function disableDocumentPush() {
  const { data, error } = await supabase.rpc('document_push_unsubscribe');
  if (error || data !== true) throw new Error('disable');
  await removeBrowserSubscription().catch(() => undefined);
}
