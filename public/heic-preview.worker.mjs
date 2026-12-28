// Use the standalone decoder without string evaluation. The worker is terminated
// after one photo, so large decoded frames never outlive the preview.
import buildLibheif from './preview-runtime/heic/libheif-without-unsafe-eval.js';

self.onmessage = async ({ data }) => {
  try {
    const lib = await buildLibheif();
    const decoder = new lib.HeifDecoder();
    const images = decoder.decode(await data.arrayBuffer());
    const photo = images.find(item => item.is_primary()) ?? images[0];
    const width = photo.get_width();
    const height = photo.get_height();
    if (width * height > 50000000) return self.postMessage({ error: 'limit' });
    const pixels = new ImageData(width, height);
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
    const frame = await new Promise(resolve => photo.display(pixels, resolve));
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').putImageData(frame, 0, 0);
    const image = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.91 });
    self.postMessage({ image });
  } catch {
    self.postMessage({ error: 'invalid' });
  }
};
