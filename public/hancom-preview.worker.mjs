// Keep parsing, layout and large image data off the UI thread. Closing the dialog
// terminates this worker and releases the whole document, including the WASM heap.
import init, { HwpDocument } from './preview-runtime/rhwp/rhwp.js';

const context = new OffscreenCanvas(1, 1).getContext('2d');
globalThis.measureTextWidth = (font, text) => {
  context.font = font;
  return context.measureText(text).width;
};

let documentFile;
self.onmessage = async ({ data: { bytes, index, engine, extract } }) => {
  try {
    if (bytes) {
      await init({ module_or_path: engine });
      documentFile = new HwpDocument(bytes);
      documentFile.setRenderCacheLimit(2);
    }
    const count = documentFile.pageCount();
    if (!count || index < 0 || index >= count) throw new Error('invalid page');
    if (count > 2000) return self.postMessage({ error: 'limit' });
    if (extract) {
      const pages = [];
      let length = 0;
      for (let i = 0; i < count; i++) {
        const value = JSON.parse(documentFile.getPageText(i));
        const text = typeof value === 'string' ? value : '';
        length += text.length;
        if (length > 4 * 1024 * 1024) return self.postMessage({ error: 'limit' });
        pages.push(text);
      }
      return self.postMessage({ pages });
    }
    const svg = documentFile.renderPageSvg(index);
    if (svg.length > 16 * 1024 * 1024) return self.postMessage({ error: 'limit' });
    // The library returns a JSON string. Text extraction is optional for scanned pages.
    let text;
    try {
      const value = JSON.parse(documentFile.getPageText(index));
      if (typeof value === 'string' && value.length < 1000000) text = value.trim();
    } catch { /* Page rendering can succeed even if a text run cannot be extracted. */ }
    // The caller uses this only as an image, never as markup in the portal DOM.
    self.postMessage({ index, count, text, source: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) });
  } catch (error) {
    self.postMessage({ error: /password|encrypt|암호|비밀번호/i.test(String(error)) ? 'encrypted' : 'invalid' });
  }
};
