// Static modules, workers and PDF assets are served by the portal, even on a clean build.
// Only the viewer chosen by the user is fetched. No document is copied here.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const output = resolve('public/preview-runtime');
const packages = [
  ['@file-viewer/ppt', 'ppt', ['dist/pptjs.mjs', 'LICENSE', 'NOTICE.md']],
  ['@rhwp/core', 'rhwp', ['rhwp.js', 'LICENSE', 'notices']],
  ['@zrimo/viewer', 'zrimo', [
    'dist/assets/legacy', 'dist/assets/pdfjs', 'dist/workers/legacy-converter-worker.js',
    'dist/workers/pdf.worker.min.mjs', 'dist/workers/csv-worker.js',
    'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD_PARTY_NOTICES.md',
  ]],
  ['@silurus/ooxml', 'ooxml', ['LICENSE', 'THIRD_PARTY_NOTICES.md']],
  ['pdfjs-dist', 'pdfjs', ['LICENSE']],
  ['heic-to', 'heic', ['src/lib/libheif-without-unsafe-eval.js', 'LICENSE', 'README.md']],
  ['utif', 'utif', ['UTIF.js', 'LICENSE']],
  ['pako', 'pako', ['dist/pako_inflate.min.js', 'LICENSE']],
];

for (const [name, folder, paths] of packages) {
  await mkdir(resolve(output, folder), { recursive: true });
  await Promise.all(paths.map((file) => cp(
    resolve('node_modules', name, file),
    resolve(output, folder, file.replace(/^(dist|src\/lib)\//, '')),
    { recursive: true },
  )));
}

// A plain public .wasm isn't compressed on every host. The browser streams
// decompression into the compiler and shares only the compiled code across files.
const engine = await readFile(resolve('node_modules/@rhwp/core/rhwp_bg.wasm'));
await writeFile(resolve(output, 'rhwp/rhwp_bg.wasm.gz'), gzipSync(engine, { level: 6 }));
