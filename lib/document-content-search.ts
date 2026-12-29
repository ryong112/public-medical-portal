import { downloadDocumentBlob } from './document-access';
import { createOfflineReader, getHancomEngine } from './document-engines';
import { checkHancomFile, decodeKoreanText, INVALID_FORMAT, MAX_PREVIEW_BYTES } from './document-preview';
import { normalizeTerm } from './portal-search';

export type ContentHit = { page: number; excerpt: string };

async function pagesFromWorker(bytes: Uint8Array, ppt: boolean, signal: AbortSignal) {
  const engine = ppt ? undefined : await getHancomEngine(signal);
  signal.throwIfAborted();
  const worker = new Worker(ppt ? '/ppt-preview.worker.mjs' : '/hancom-preview.worker.mjs', { type: 'module' });
  let cancel: () => void;
  try {
    return await new Promise<string[]>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      worker.onmessage = event => Array.isArray(event.data.pages) ? resolve(event.data.pages) : reject(new Error(INVALID_FORMAT));
      worker.onerror = () => reject(new Error(INVALID_FORMAT));
      worker.postMessage({ bytes, index: 0, engine, extract: true }, [bytes.buffer]);
    });
  } finally {
    signal.removeEventListener('abort', cancel!);
    worker.terminate();
  }
}

function excerpt(text: string, term: string) {
  const value = text.replace(/\s+/gu, ' ').trim();
  const exact = value.toLowerCase().indexOf(term);
  // A Korean phrase may be split across several text runs, lines or table cells.
  let index = exact;
  if (index < 0) {
    const offset = normalizeTerm(value).indexOf(term);
    let left = 0, right = value.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (normalizeTerm(value.slice(0,mid)).length <= offset) left = mid + 1;
      else right = mid;
    }
    index = Math.max(0, left - 1);
  }
  return (index > 36 ? '…' : '') + value.slice(Math.max(0, index - 36), index + 76) + (value.length > index + 76 ? '…' : '');
}

export async function searchContent(file: { name: string; url?: unknown; size?: unknown }, terms: string[], cancel: AbortSignal) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(30000)]);
  signal.throwIfAborted();
  const text = ['txt', 'md', 'log', 'json', 'csv', 'tsv'].includes(ext);
  const limit = text ? 4 * 1024 * 1024 : MAX_PREVIEW_BYTES;
  if ((Number(file.size) || 0) > limit || !file.url || !terms.length) throw new Error(INVALID_FORMAT);
  const blob = await downloadDocumentBlob(file.url, signal, limit);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();

  let hit: ContentHit | undefined;
  let total = 0;
  const pending = new Set(terms);
  function check(value: string, page: number) {
    signal.throwIfAborted();
    total += value.trim().length;
    if (total > 4 * 1024 * 1024) throw new Error('Text size limit');
    const haystack = normalizeTerm(value);
    for (const token of pending) {
      if (!haystack.includes(token)) continue;
      hit ??= { page, excerpt: excerpt(value, token) };
      pending.delete(token);
    }
    return pending.size === 0;
  }
  if (text) check(decodeKoreanText(bytes), 1);
  else if (['hwp', 'hwpx', 'ppt', 'pps'].includes(ext)) {
    const ppt = ext.startsWith('pp');
    if (!ppt) checkHancomFile(bytes, ext);
    const pages = await pagesFromWorker(bytes, ppt, signal);
    pages.some((content, i) => check(content, i + 1));
  } else {
    const runtime = await import('@zrimo/viewer');
    signal.throwIfAborted();
    const fileName = file.name.replace(/\.ppsm$/i, '.pptm');
    const format = runtime.formatFromFileName(fileName);
    if (!format || format === 'svg' || runtime.detectFormat(bytes, { fileName }).format !== format) throw new Error(INVALID_FORMAT);
    const client = createOfflineReader(runtime);
    try {
      const viewer = client.createViewer({ ui: false });
      await viewer.load(bytes, { fileName, signal });
      const count = viewer.getDocumentInfo().pageCount;
      for (let i = 0; i < count; i++) {
        if (check(await viewer.getPageText(i, signal), i + 1)) break;
      }
    } finally { await client.destroy().catch(() => undefined); }
  }
  if (!total) throw new Error('No searchable text');
  return pending.size === 0 ? hit : undefined;
}
