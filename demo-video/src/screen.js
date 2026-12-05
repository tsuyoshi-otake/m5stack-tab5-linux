// screen.js -- draws a Vt the way fbcon does on the Tab5 panel: 80 x 22 cells
// of the kernel's Terminus 16x32 font on a 1280 x 720 landscape picture, the
// 16 px below the last text row left in the background colour, and the VT's
// underline cursor (two pixel rows, 200 ms on / 200 ms off).
import { FONT_B64, FONT_W, FONT_H } from '../data/ter16x32.js';

function b64bytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export const FONT = b64bytes(FONT_B64);
export const PANEL_W = 1280;
export const PANEL_H = 720;
const BLINK_MS = 200;

export class PanelPainter {
  constructor(vt) {
    this.vt = vt;
    this.pixels = new Uint32Array(PANEL_W * PANEL_H);
    this.lastVersion = -1;
    this.lastCursorOn = null;
    this.rgba = new Uint32Array(16);
  }

  cursorOn(timeMs) {
    if (!this.vt.cursorVisible) return false;
    const dt = Math.max(0, timeMs - this.vt.activity);
    return Math.floor(dt / BLINK_MS) % 2 === 0;
  }

  // paint(timeMs) -> true when the pixels changed
  paint(timeMs) {
    const vt = this.vt;
    const cur = this.cursorOn(timeMs);
    if (vt.version === this.lastVersion && cur === this.lastCursorOn) return false;
    this.lastVersion = vt.version;
    this.lastCursorOn = cur;
    for (let i = 0; i < 16; i++) {
      const c = vt.palette[i];
      // little-endian RGBA for a Uint32 view of ImageData
      this.rgba[i] = 0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | (c >> 16);
    }
    const px = this.pixels;
    px.fill(this.rgba[0]);
    const { cols, rows } = vt;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const g = vt.ch[i];
        const fg = this.rgba[vt.fg[i]];
        const bg = this.rgba[vt.bg[i]];
        const isCursor = cur && x === vt.x && y === vt.y;
        if (g === 0x20 && bg === this.rgba[0] && !isCursor) continue;
        const gbase = g * FONT_H * 2;
        let o = y * FONT_H * PANEL_W + x * FONT_W;
        for (let r = 0; r < FONT_H; r++) {
          let bits = (FONT[gbase + r * 2] << 8) | FONT[gbase + r * 2 + 1];
          if (isCursor && r >= FONT_H - 2) bits ^= 0xffff;
          for (let b = 0; b < FONT_W; b++) px[o + b] = bits & (0x8000 >> b) ? fg : bg;
          o += PANEL_W;
        }
      }
    }
    return true;
  }

  // Average colour of the picture (linear-ish 0..1 RGB), for the light the
  // panel throws on its surroundings.
  average() {
    const px = this.pixels;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < px.length; i += 97) {
      const v = px[i];
      r += v & 0xff;
      g += (v >> 8) & 0xff;
      b += (v >> 16) & 0xff;
      n++;
    }
    return [r / n / 255, g / n / 255, b / n / 255];
  }
}
