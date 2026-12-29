export interface WindowsStatus {
  connected: boolean;
  pending: boolean;
  push: boolean;
  challenge: string | null;
}

export const WINDOWS_DOWNLOAD = 'DPHS-Documents-Setup.exe';

export function readWindowsStatus(value: unknown): WindowsStatus | null {
  if (!value || typeof value !== 'object') return null;
  const fields = value as Partial<WindowsStatus>;
  if (typeof fields.connected !== 'boolean' || typeof fields.pending !== 'boolean') return null;
  return {
    connected: fields.connected, pending: fields.pending, push: fields.push === true,
    challenge: typeof fields.challenge === 'string' && /^[0-9A-F]{6}$/.test(fields.challenge) ? fields.challenge : null,
  };
}

export function pairingId(hash: string) {
  return /^#windows-pair=([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.exec(hash)?.[1] ?? null;
}

export function desktopWindows(agent: string, platform: string) {
  return /Windows NT (?:1[0-9]|[2-9][0-9])\./.test(agent) && !/Android|Mobile|Phone|iPhone|iPad/i.test(agent)
    && /^Win/i.test(platform);
}

export function showWindowsInvite(status: WindowsStatus, reminder: string | null, now: number) {
  return !status.connected && !status.pending && !status.push && reminder !== 'never' && !(Number(reminder) > now);
}

export async function saveInstaller(accessToken: string) {
  const response = await fetch('/api/windows-installer', {
    method: 'POST', headers: { Authorization: 'Bearer ' + accessToken }, redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(response.status === 403 ? '승인된 문서함에서 다시 시도해 주세요.' : '설치 파일을 받지 못했습니다.');
  const bytes = await response.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2,'0')).join('');
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (digest !== response.headers.get('X-File-SHA256') || head[0] !== 77 || head[1] !== 90) throw new Error('파일 확인에 실패했습니다.');
  const download = document.createElement('a');
  download.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  download.download = WINDOWS_DOWNLOAD;
  document.body.appendChild(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(download.href), 60000);
  return digest;
}
