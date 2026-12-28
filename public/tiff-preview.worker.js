// Decode one scan at a time, including JPEG- and CCITT-compressed fax pages.
importScripts('./preview-runtime/pako/pako_inflate.min.js', './preview-runtime/utif/UTIF.js');

let original;
let pages;
self.onmessage = async ({ data: { bytes, index } }) => {
  try {
    if (bytes) {
      original = bytes.buffer;
      const view = new DataView(original);
      const little = view.getUint16(0) === 0x4949;
      if ((!little && view.getUint16(0) !== 0x4d4d) || view.getUint16(2, little) !== 42) throw new Error();
      // Avoid cyclic directories before handing off to the TIFF parser.
      const offsets = new Set();
      let offset = view.getUint32(4, little);
      while (offset) {
        if (offsets.has(offset)) throw new Error();
        if (offsets.size >= 2000) return self.postMessage({ error: 'limit' });
        offsets.add(offset);
        offset = view.getUint32(offset + 2 + view.getUint16(offset, little) * 12, little);
      }
      if (!offsets.size) throw new Error();
      pages = self.UTIF.decode(original).filter(page => page.t256 && page.t257);
    }
    const page = { ...pages[index] };
    const w = page.t256[0], h = page.t257[0];
    if (w * h > 32000000 || w > 32767 || h > 32767) return self.postMessage({ error: 'limit' });
    if (![1, 3, 4, 5, 6, 7, 8, 32773, 32809].includes(page.t259?.[0] ?? 1)) throw new Error();
    self.UTIF.decodeImage(original, page, pages);
    const canvas = new OffscreenCanvas(w, h);
    const rgba = new Uint8ClampedArray(self.UTIF.toRGBA8(page));
    canvas.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
    const image = await canvas.convertToBlob();
    self.postMessage({ index, count: pages.length, image });
  } catch {
    self.postMessage({ error: 'invalid' });
  }
};
