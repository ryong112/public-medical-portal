import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const runtime = 'nodejs';

const fileName = 'DPHS-Documents-Setup.exe';
const common = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const reject = (status: number) => new Response(null, { status, headers: common });

async function readInstaller() {
  const file = await readFile(join(process.cwd(), 'release', fileName));
  if (file.length < 2 || file[0] !== 77 || file[1] !== 90) throw new Error('Invalid Windows release');
  return { file, digest: createHash('sha256').update(file).digest('hex') };
}

// A deployment probe can verify the packaged binary without a portal session or a download.
export async function HEAD() {
  try {
    const { digest } = await readInstaller();
    return new Response(null, { headers: { ...common, 'X-File-SHA256': digest } });
  } catch { return reject(503); }
}

export async function POST(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!authorization?.match(/^Bearer [A-Za-z0-9_.-]{20,8192}$/)) return reject(401);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return reject(503);
  try {
    const permission = await fetch(new URL('/rest/v1/rpc/windows_status', url), {
      method: 'POST', headers: { authorization, apikey: key, 'Content-Type': 'application/json' }, body: '{}',
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!permission.ok) return reject(permission.status >= 500 ? 503 : 403);
    const result = await permission.json();
    if (typeof result?.connected !== 'boolean') return reject(403);
    const { file: exe, digest } = await readInstaller();
    return new Response(new Uint8Array(exe), { headers: {
      ...common, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="' + fileName + '"',
      'Content-Length': String(exe.length), 'X-File-SHA256': digest,
    } });
  } catch { return reject(503); }
}
