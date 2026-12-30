interface ArchiveFile {
  name: string;
  url: string;
}

interface SnapshotFile {
  id: number | string;
  name: string;
  url: unknown;
  size?: number | null;
  category?: string | null;
  version_no?: number;
  created_at?: string | null;
}

/** Ignore list order, but retain duplicates and every field relevant to a backup. */
export function documentSnapshot(files: readonly SnapshotFile[]): string {
  return JSON.stringify(files.map(({ id, name, url, size, category, version_no, created_at }) =>
    JSON.stringify([id, name, url, size, category, version_no, created_at])).sort());
}

function archiveNames(files: readonly ArchiveFile[]) {
  const names = new Set<string>();
  const counts = new Map<string, number>();
  return files.map(({ name }) => {
    // Keep the archive flat and avoid collisions when extracting on Windows.
    const safeName = name.normalize('NFC').replace(/[\\/:*?"<>|]/gu, '_').trim().replace(/[. ]+$/u, '') || '문서';
    const base = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/iu.test(safeName) ? `_${safeName}` : safeName;
    const dot = base.lastIndexOf('.');
    const extension = dot > 0 && base.length - dot <= 20 ? base.slice(dot) : '';
    const stem = base.slice(0, base.length - extension.length);
    const key = base.toLowerCase();
    let occurrence = counts.get(key) ?? 0;
    let candidate: string;
    do {
      const suffix = ++occurrence === 1 ? '' : ` (${occurrence})`;
      const trimmed = stem.slice(0, 255 - suffix.length - extension.length).replace(/[\ud800-\udbff]$/u, '');
      candidate = trimmed + suffix + extension;
    } while (names.has(candidate.toLowerCase()));
    counts.set(key, occurrence);
    names.add(candidate.toLowerCase());
    return candidate;
  });
}

export async function createDocumentArchive(
  files: readonly ArchiveFile[],
  download: (url: string, signal?: AbortSignal) => Promise<Blob>,
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<Blob> {
  options.signal?.throwIfAborted();
  if (!files.length) throw new Error('ZIP으로 받을 문서가 없습니다.');
  // JSZip writes classic ZIP records, with 16-bit counts and 32-bit offsets.
  const tooLarge = '한 번에 압축할 수 있는 크기를 넘었습니다. 문서를 나누어 다운로드해 주세요.';
  if (files.length >= 0xffff) throw new Error(tooLarge);
  const { default: JSZip } = await import('jszip');
  options.signal?.throwIfAborted();
  const zip = new JSZip();
  const names = archiveNames(files);
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', cancel, { once: true });
  let next = 0;
  let done = 0;
  let bytes = 0;

  const worker = async () => {
    while (next < files.length) {
      signal.throwIfAborted();
      const index = next++;
      const file = files[index];
      try {
        const blob = await download(file.url, signal);
        signal.throwIfAborted();
        bytes += blob.size;
        if (bytes >= 0xffffffff) throw new Error(tooLarge);
        const content = await blob.arrayBuffer();
        signal.throwIfAborted();
        zip.file(names[index], content);
      } catch (error) {
        signal.throwIfAborted();
        const reason = error instanceof Error ? error.message : '문서를 불러오지 못했습니다.';
        throw new Error(`‘${file.name}’ 문서를 ZIP에 추가하지 못했습니다. ${reason}`);
      }
      options.onProgress?.(++done, files.length);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker));
    signal.throwIfAborted();
    const stream = zip.generateInternalStream({ type: 'blob', streamFiles: true });
    const archive = await new Promise<Blob>((resolve, reject) => {
      const stop = () => {
        stream.pause();
        reject(signal.reason);
      };
      signal.addEventListener('abort', stop, { once: true });
      stream.accumulate().then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
    signal.throwIfAborted();
    if (archive.size >= 0xffffffff) throw new Error(tooLarge);
    return archive;
  } catch (error) {
    // A broken download must never produce a partial archive marked as complete.
    controller.abort(error);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
}
