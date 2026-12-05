// cast-dump.mjs CAPTURE.json [preset]
// Debug helper: replay a capture (capture-serial.py or capture-m5config.py)
// through the Vt and print the screen text after every step that draws more
// than a few bytes.
import { readFileSync } from 'node:fs';
import { Vt, presetPalette } from '../src/vt.js';

const [file, preset = 'amber', every = ''] = process.argv.slice(2);
const cap = JSON.parse(readFileSync(file, 'utf8'));
const vt = new Vt(80, 22, presetPalette(preset));
let n = 0;
for (const st of cap.steps) {
  if (st.mark) {
    console.log(`##### mark ${st.mark}`);
    continue;
  }
  const bufs = st.chunks ? st.chunks.map((c) => Buffer.from(c[1], 'hex')) : [Buffer.from(st.out, 'hex')];
  const data = Buffer.concat(bufs);
  vt.write(data, 0);
  n++;
  const label = st.ev ?? st.key;
  let timing = `${st.first_ms}..${st.last_ms}ms`;
  if (st.chunks) {
    // bursts: chunks closer than 60 ms belong together
    const bursts = [];
    for (const [t, hex] of st.chunks) {
      const b = bursts[bursts.length - 1];
      if (b && t - b.end < 60) {
        b.end = t;
        b.bytes += hex.length / 2;
      } else bursts.push({ start: t, end: t, bytes: hex.length / 2 });
    }
    timing = bursts.map((b) => `${Math.round(b.start)}ms:${b.bytes}b`).join(' ');
  }
  if (data.length > 40 || every === 'all') {
    console.log(`===== step ${n} [${label}] ${st.note ?? ''}  (${data.length} bytes; ${timing})`);
    console.log(vt.text().split('\n').map((l, i) => `${String(i).padStart(2)}|${l}`).join('\n'));
    console.log(`     cursor ${vt.y},${vt.x} palette ${vt.palette.map((c) => c.toString(16).padStart(6, '0')).join(' ')}`);
  }
}
