// Use the actual slide list and drawing records of PowerPoint 97–2003 files.
// The generic text conversion also includes master prompts and speaker notes.
import { parsePpt, renderSlideSvg } from './preview-runtime/ppt/pptjs.mjs';

const mb = 1024 * 1024;
let deck;
let slideText;

function visibleText(shapes, lines = []) {
  for (const shape of shapes) {
    if (shape.hidden) continue;
    if (shape.children) visibleText(shape.children, lines);
    for (const paragraph of shape.text?.paragraphs ?? []) {
      const line = paragraph.runs.map(run => run.text).join('').trim();
      if (line) lines.push(line);
    }
  }
  return lines;
}

self.onmessage = ({ data: { bytes, index, query, extract } }) => {
  try {
    if (bytes) {
      deck = parsePpt(bytes, { limits: {
        maxFileBytes: 50 * mb, maxStreamBytes: 50 * mb, maxAssetBytes: 96 * mb,
        maxTextLength: 4 * mb, maxSlides: 2000, maxShapes: 100000,
      } });
      slideText = deck.slides.map(slide => visibleText(slide.shapes).join('\n'));
    }
    if (extract) return self.postMessage({ pages: slideText });
    if (typeof query === 'string') {
      const term = query.trim().normalize().toLowerCase();
      const matches = [];
      slideText.forEach((text, i) => {
        if (term && text.normalize().toLowerCase().includes(term)) matches.push(i);
      });
      self.postMessage({ query, matches });
      return;
    }
    const count = deck.slides.length;
    const slide = deck.slides[index];
    if (!slide || !Number.isInteger(index)) throw new Error('Invalid slide');
    if (slide.size.width * slide.size.height > 32000000) return self.postMessage({ error: 'limit' });
    const svg = renderSlideSvg(deck, index, {
      fieldLocale: 'ko-KR', textOutput: 'svg', mediaControls: false,
    });
    // Use only as an image. Never insert document markup into the app.
    const image = new Blob([svg], { type: 'image/svg+xml' });
    if (image.size > 48 * mb) return self.postMessage({ error: 'limit' });
    self.postMessage({ index, count, image, text: slideText[index], aspect: slide.size.width / slide.size.height });
  } catch (error) {
    const code = error?.code ?? '';
    self.postMessage({ error: /ENCRYPT|PASSWORD/.test(code) ? 'encrypted' : /LIMIT/.test(code) ? 'limit' : 'invalid' });
  }
};
