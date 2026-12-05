// check-scenario.mjs -- builds the timeline without a browser, replays the
// console events through the Vt and prints the panel at the end of every
// chapter (or at the times given as arguments).
import { readFileSync } from 'node:fs';
import { buildScenario } from '../src/scenario.js';
import { Vt, presetPalette } from '../src/vt.js';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const tl = buildScenario({
  bootLog: rd('../data/boot-tab5.log'),
  shell: JSON.parse(rd('../data/capture-shell.json')),
  m5cfg: JSON.parse(rd('../data/capture-m5config.json')),
  motd: rd('../../linux/m3-lab/rootfs-overlay-tab5/etc/motd'),
});
console.log(`duration ${tl.duration.toFixed(2)} s; ${tl.term.length} console events, ${tl.keys.length} key presses, ` +
  `${tl.taps.length} taps, ${tl.cams.length} camera keys`);
for (const c of tl.chapters) console.log(`  ${c.t.toFixed(2).padStart(7)}  ${c.name}`);
let bad = 0;
for (let i = 1; i < tl.cams.length; i++) if (tl.cams[i].t <= tl.cams[i - 1].t) { bad++; console.log('camera keys out of order at', tl.cams[i].t); }
for (const c of tl.captions) console.log(`  caption ${c.t0.toFixed(1)}..${c.t1.toFixed(1)}  ${c.kicker}`);
const times = process.argv.slice(2).map(Number);
const stops = times.length ? times : tl.chapters.slice(1).map((c) => c.t - 0.05).concat(tl.duration);
const vt = new Vt(80, 22, presetPalette('amber'));
let i = 0;
for (const stop of stops) {
  for (; i < tl.term.length && tl.term[i].t <= stop; i++) {
    const e = tl.term[i];
    if (e.reset) vt.hardReset();
    else vt.write(e.text ?? e.bytes, e.t * 1000);
  }
  console.log(`----- panel at ${stop.toFixed(2)} s`);
  console.log(vt.text().split('\n').map((l, n) => `${String(n).padStart(2)}|${l}`).join('\n'));
}
process.exitCode = bad ? 1 : 0;
