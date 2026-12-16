import fs from 'node:fs'; import path from 'node:path'; import v8 from 'node:v8'; import { execSync } from 'node:child_process';
import { parseFontBuffer, buildEntry, ttcFaceCount } from '../src/core/fontIndex.mjs';
const files = fs.readdirSync('fonts/bundled').map((f) => ({ file: path.resolve('fonts/bundled', f), source: 'bundled' }));
for (const f of execSync('fc-list --format="%{file}\\n"').toString().split('\n').filter(Boolean)) if (/\.(ttf|otf|ttc)$/i.test(f)) files.push({ file: f, source: 'system' });
const t0 = Date.now(); const entries = []; let fail = 0;
for (const { file, source } of files) {
  const buf = fs.readFileSync(file);
  const n = ttcFaceCount(buf);
  for (let k = 0; k < Math.min(n, 4); k++) {
    try { const font = parseFontBuffer(buf, k); const e = buildEntry(font, { file, face: k, source }); if (e.charCount >= 10) entries.push(e); }
    catch (err) { fail++; }
  }
}
console.log('entries', entries.length, 'fail', fail, 'ms', Date.now() - t0);
fs.writeFileSync('/tmp/gw-index.bin', v8.serialize(entries));
console.log('bytes', fs.statSync('/tmp/gw-index.bin').size);
