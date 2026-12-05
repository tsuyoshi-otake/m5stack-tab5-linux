// mkaudio.mjs OUT.wav -- the sound track: the click of every key of the
// timeline, a soft touch for every tap on the glass, the PC's keyboard in the
// SSH scene, and a very quiet room.  All of it is synthesised here from the
// same timeline the picture is drawn from, so sound and picture agree.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildScenario } from '../src/scenario.js';
import { KEYS, KB_W } from '../src/keys.js';

const RATE = 48000;
const out = process.argv[2];
if (!out) throw new Error('usage: node tools/mkaudio.mjs OUT.wav');

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const tl = buildScenario({
  bootLog: rd('../data/boot-tab5.log'),
  shell: JSON.parse(rd('../data/capture-shell.json')),
  m5cfg: JSON.parse(rd('../data/capture-m5config.json')),
  motd: rd('../../linux/m3-lab/rootfs-overlay-tab5/etc/motd'),
});

const n = Math.ceil(tl.duration * RATE);
const L = new Float32Array(n);
const R = new Float32Array(n);
let seed = 0x5eed1234;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

// A burst of noise through a two-pole band-pass, with an exponential decay.
function click({ t, freq, q, decay, gain, pan = 0, thump = 0 }) {
  const i0 = Math.round(t * RATE);
  const len = Math.round(decay * 7 * RATE);
  const w = (2 * Math.PI * freq) / RATE;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < len && i0 + i < n; i++) {
    if (i0 + i < 0) continue;
    const s = i / RATE;
    const x = (rand() * 2 - 1) * Math.exp(-s / decay);
    const y = b0 * x - b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    // the body of the key bottoming out
    const low = thump ? thump * Math.sin(2 * Math.PI * 190 * s) * Math.exp(-s / 0.012) : 0;
    const v = y * 3.2 + low;
    L[i0 + i] += v * gl;
    R[i0 + i] += v * gr;
  }
}

// the Tab5 Keyboard: small tactile domes
for (const k of tl.keys) {
  const key = KEYS.get(k.id);
  const pan = ((key.x / KB_W) * 2 - 1) * 0.35;
  const big = k.id === 'enter' || k.id === 'space' ? 0.85 : 1;
  const v = 0.75 + 0.25 * rand();
  click({ t: k.t0, freq: 2500 * big * (0.92 + 0.16 * rand()), q: 1.6, decay: 0.006, gain: 0.2 * v, pan, thump: 0.5 });
  click({ t: k.t1, freq: 3300 * big * (0.92 + 0.16 * rand()), q: 2.2, decay: 0.004, gain: 0.085 * v, pan });
}
// a finger on the glass
for (const p of tl.taps) {
  click({ t: p.t, freq: 420, q: 0.8, decay: 0.014, gain: 0.2, pan: -0.1, thump: 0.9 });
}
// the PC's keyboard, further away
for (const e of tl.pc.events) {
  if (!e.typed) continue;
  const v = 0.7 + 0.3 * rand();
  click({ t: e.t, freq: 1500 * (0.9 + 0.2 * rand()), q: 1.1, decay: 0.009, gain: 0.07 * v, pan: 0.55, thump: 0.35 });
  click({ t: e.t + 0.07 + 0.03 * rand(), freq: 2100, q: 1.4, decay: 0.006, gain: 0.03 * v, pan: 0.55 });
}
// the room: low noise, so the track is never dead silent
let lp = 0;
for (let i = 0; i < n; i++) {
  lp += 0.02 * ((rand() * 2 - 1) - lp);
  const fade = Math.min(1, i / RATE, (n - i) / RATE);
  L[i] += lp * 0.012 * fade;
  R[i] += lp * 0.012 * fade;
}

const wav = Buffer.alloc(44 + n * 4);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + n * 4, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(n * 4, 40);
let peak = 0;
for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const norm = peak > 0.5 ? 0.5 / peak : 1;
for (let i = 0; i < n; i++) {
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), 44 + i * 4);
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), 46 + i * 4);
}
writeFileSync(out, wav);
console.log(`${out}: ${tl.duration.toFixed(2)} s, ${tl.keys.length} keys, ${tl.taps.length} taps, peak ${(peak * norm).toFixed(2)}`);
