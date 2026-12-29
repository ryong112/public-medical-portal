import { MAX_PREVIEW_BYTES } from './document-preview';

export function createOfflineReader(runtime: typeof import('@zrimo/viewer')) {
  const assetBaseUrl = new URL('/preview-runtime/zrimo/', window.location.origin);
  return  runtime.ViewerClient.create({
    assetBaseUrl,
    adapters: [runtime.createOfficeAdapter(), runtime.createPdfAdapter(), runtime.createCsvAdapter()],
    fontPolicy: { mode: 'offline' },
    fetch(input, init) {
      const url = new URL(input instanceof Request ? input.url : input, assetBaseUrl);
      if (!url.href.startsWith(assetBaseUrl.href)) throw new Error('External viewer resource');
      return fetch(url, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    },
    limits: {
      maxInputBytes: MAX_PREVIEW_BYTES, maxExpandedOfficeBytes: 180 * 1024 * 1024,
      maxZipEntryBytes: MAX_PREVIEW_BYTES, maxDocumentUnits: 2000,
      maxDecodedPixels: 32000000, maxCsvCells: 250000, maxOperationMs: 30000,
    },
  });
}

// Only immutable compiled code survives closing the dialog. Each worker creates
// a separate WASM instance and owns all the bytes and state of its document.
let compiledHancom: WebAssembly.Module | undefined;
export async function getHancomEngine(signal: AbortSignal) {
  if (compiledHancom) return compiledHancom;
  const response = await fetch('/preview-runtime/rhwp/rhwp_bg.wasm.gz', { signal, credentials: 'omit' });
  if (!response.ok || !response.body) throw new Error('Hancom viewer unavailable');
  // Some hosts set Content-Encoding for .gz and the browser decodes it already.
  const stream = response.headers.get('Content-Encoding')?.includes('gzip')
    ? response.body : response.body.pipeThrough(new DecompressionStream('gzip'));
  const engine = await WebAssembly.compileStreaming(new Response(stream, { headers: { 'Content-Type': 'application/wasm' } }));
  if (!signal.aborted) compiledHancom = engine;
  return engine;
}
