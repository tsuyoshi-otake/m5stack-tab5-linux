// vt.js -- the part of the Linux virtual console (drivers/tty/vt/vt.c) that
// the demo's byte streams use, kept close to the kernel's own rules so a
// recorded session looks on the model as it does on the Tab5 panel:
//
//   * 16 palette slots, redefinable with ESC ] P n rrggbb, reset with ESC ] R
//     (m5-config and the text_color presets rely on both);
//   * attributes built the way build_attr() does: bold flips the bright bit
//     of the foreground, blink flips the bright bit of the background (fbcon
//     shows blink as a bright background), half-bright and underline replace
//     the foreground with slot 8 / slot 15, reverse swaps the 3-bit colours;
//   * erase and scroll fill with the current colours, as the VT does.
//
// No DOM here: screen.js draws a Vt into a canvas.

export const STOCK_PALETTE = [
  0x000000, 0xaa0000, 0x00aa00, 0xaa5500, 0x0000aa, 0xaa00aa, 0x00aaaa, 0xaaaaaa,
  0x555555, 0xff5555, 0x55ff55, 0xffff55, 0x5555ff, 0xff55ff, 0x55ffff, 0xffffff,
];

// text_color presets of linux/m3-lab/rootfs-overlay-tab5/usr/lib/board/textcolor.sh:
// NORMAL BRIGHT DIM [BACKGROUND]; slot 0 background, 1-7 normal, 8 dim, 9-F bright.
export const TEXT_COLORS = {
  green: [0x2bd62b, 0x47ff47, 0x177317],
  amber: [0xd67200, 0xff941a, 0x733d00],
  orange: [0xd65400, 0xff741a, 0x732d00],
  cyan: [0x2bbcd6, 0x47e3ff, 0x176573],
  blue: [0x598bd6, 0x79aeff, 0x304a73],
  pink: [0xd65ca7, 0xff7ccd, 0x73325a],
  red: [0xd63636, 0xff5353, 0x731d1d],
  lcd: [0x11100d, 0x090907, 0x2d271b, 0x4e422c],
};

export function presetPalette(name) {
  const p = TEXT_COLORS[name];
  if (!p) return STOCK_PALETTE.slice();
  const [normal, bright, dim, bg = 0] = p;
  const pal = new Array(16);
  pal[0] = bg;
  for (let i = 1; i < 8; i++) pal[i] = normal;
  pal[8] = dim;
  for (let i = 9; i < 16; i++) pal[i] = bright;
  return pal;
}

// Code page 437 for the upper half: the kernel's built-in fonts carry no
// Unicode table of their own and are addressed through this mapping.
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const UNI2GLYPH = new Map();
for (let i = 0; i < CP437_HIGH.length; i++) UNI2GLYPH.set(CP437_HIGH.codePointAt(i), 0x80 + i);

function glyphOf(cp) {
  if (cp >= 0x20 && cp < 0x7f) return cp;
  const g = UNI2GLYPH.get(cp);
  return g === undefined ? 0xfe : g;
}

export class Vt {
  constructor(cols = 80, rows = 22, palette = STOCK_PALETTE) {
    this.cols = cols;
    this.rows = rows;
    this.defaultPalette = palette.slice();
    this.ch = new Uint8Array(cols * rows);
    this.fg = new Uint8Array(cols * rows);
    this.bg = new Uint8Array(cols * rows);
    this.decoder = new TextDecoder('utf-8');
    this.version = 0; // bumps on every visible change
    this.activity = 0; // time of the last output, for the cursor blink phase
    this.hardReset();
  }

  hardReset() {
    this.palette = this.defaultPalette.slice();
    this.x = 0;
    this.y = 0;
    this.top = 0;
    this.bottom = this.rows - 1;
    this.needWrap = false;
    this.cursorVisible = true;
    this.autowrap = true;
    this.saved = null;
    this.state = 'ground';
    this.params = '';
    this.resetAttr();
    this.fillRange(0, this.cols * this.rows);
    this.version++;
  }

  setDefaultPalette(palette, applyNow = true) {
    this.defaultPalette = palette.slice();
    if (applyNow) {
      this.palette = palette.slice();
      this.version++;
    }
  }

  resetAttr() {
    this.cfg = 7; // colour part, ANSI numbering 0-7
    this.cbg = 0;
    this.intensity = 1; // 0 half-bright, 1 normal, 2 bold
    this.blink = false;
    this.underline = false;
    this.reverse = false;
    this.italic = false;
  }

  // build_attr(): -> [fg slot 0-15, bg slot 0-15]
  attr(forErase = false) {
    let fg = this.cfg;
    let bg = this.cbg;
    let fgBright = 0;
    let bgBright = 0;
    if (!forErase) {
      if (this.italic) fg = 2;
      else if (this.underline) {
        fg = 7;
        fgBright = 8; // vc_ulcolor = 15
      } else if (this.intensity === 0) {
        fg = 0;
        fgBright = 8; // vc_halfcolor = 8
      }
      if (this.reverse) [fg, bg] = [bg, fg];
    }
    if (this.blink) bgBright ^= 8;
    if (!forErase && this.intensity === 2) fgBright ^= 8;
    return [fg | fgBright, bg | bgBright];
  }

  fillRange(from, to) {
    const [f, b] = this.attr(true);
    this.ch.fill(0x20, from, to);
    this.fg.fill(f, from, to);
    this.bg.fill(b, from, to);
  }

  scrollUp(top, bottom, n = 1) {
    const c = this.cols;
    n = Math.min(n, bottom - top + 1);
    for (const a of [this.ch, this.fg, this.bg]) a.copyWithin(top * c, (top + n) * c, (bottom + 1) * c);
    this.fillRange((bottom + 1 - n) * c, (bottom + 1) * c);
  }

  scrollDown(top, bottom, n = 1) {
    const c = this.cols;
    n = Math.min(n, bottom - top + 1);
    for (const a of [this.ch, this.fg, this.bg]) a.copyWithin((top + n) * c, top * c, (bottom + 1 - n) * c);
    this.fillRange(top * c, (top + n) * c);
  }

  lineFeed() {
    if (this.y === this.bottom) this.scrollUp(this.top, this.bottom, 1);
    else if (this.y < this.rows - 1) this.y++;
    this.needWrap = false;
  }

  reverseLineFeed() {
    if (this.y === this.top) this.scrollDown(this.top, this.bottom, 1);
    else if (this.y > 0) this.y--;
    this.needWrap = false;
  }

  putGlyph(g) {
    if (this.needWrap) {
      this.x = 0;
      this.lineFeed();
    }
    const i = this.y * this.cols + this.x;
    const [f, b] = this.attr();
    this.ch[i] = g;
    this.fg[i] = f;
    this.bg[i] = b;
    if (this.x === this.cols - 1) this.needWrap = this.autowrap;
    else this.x++;
  }

  // write(bytes | string, time): feed console output
  write(data, time = 0) {
    const s = typeof data === 'string' ? data : this.decoder.decode(data, { stream: true });
    for (const chr of s) this.feed(chr.codePointAt(0));
    this.activity = time;
    this.version++;
  }

  feed(cp) {
    switch (this.state) {
      case 'ground':
        return this.ground(cp);
      case 'esc':
        return this.esc(cp);
      case 'csi':
        if (cp >= 0x40 && cp <= 0x7e) {
          this.state = 'ground';
          this.csi(String.fromCodePoint(cp));
        } else if (cp === 0x1b) {
          this.state = 'esc';
        } else if (cp >= 0x20) {
          this.params += String.fromCodePoint(cp);
        } else {
          this.ground(cp, true);
        }
        return;
      case 'skip1':
        this.state = 'ground';
        return;
      case 'osc': // ESC ] : P nrrggbb, R, or a foreign OSC to swallow
        if (this.params === '') {
          if (cp === 0x52) {
            this.palette = this.defaultPalette.slice();
            this.state = 'ground';
            return;
          }
          if (cp === 0x50) {
            this.params = 'P';
            return;
          }
          this.params = 'x';
          return;
        }
        if (this.params[0] === 'P') {
          this.params += String.fromCodePoint(cp);
          if (this.params.length === 8) {
            const slot = parseInt(this.params[1], 16);
            const rgb = parseInt(this.params.slice(2), 16);
            if (!Number.isNaN(slot) && !Number.isNaN(rgb)) this.palette[slot] = rgb;
            this.state = 'ground';
          }
          return;
        }
        if (cp === 0x07 || cp === 0x9c) this.state = 'ground';
        else if (cp === 0x1b) this.state = 'skip1';
        return;
      default:
        this.state = 'ground';
    }
  }

  ground(cp, inSequence = false) {
    switch (cp) {
      case 0x07:
        return;
      case 0x08:
        if (this.x > 0) this.x--;
        this.needWrap = false;
        return;
      case 0x09: {
        const nx = Math.min(this.cols - 1, (this.x | 7) + 1);
        this.x = nx;
        return;
      }
      case 0x0a:
      case 0x0b:
      case 0x0c:
        this.lineFeed();
        return;
      case 0x0d:
        this.x = 0;
        this.needWrap = false;
        return;
      case 0x0e:
      case 0x0f:
        return;
      case 0x1b:
        this.state = 'esc';
        return;
      case 0x7f:
        return;
      default:
        if (cp < 0x20 || inSequence) return;
        this.putGlyph(glyphOf(cp));
    }
  }

  esc(cp) {
    this.state = 'ground';
    switch (String.fromCodePoint(cp)) {
      case '[':
        this.state = 'csi';
        this.params = '';
        return;
      case ']':
        this.state = 'osc';
        this.params = '';
        return;
      case '(':
      case ')':
      case '%':
      case '#':
        this.state = 'skip1';
        return;
      case 'c':
        this.hardReset();
        return;
      case 'D':
        this.lineFeed();
        return;
      case 'E':
        this.x = 0;
        this.lineFeed();
        return;
      case 'M':
        this.reverseLineFeed();
        return;
      case '7':
        this.saveCursor();
        return;
      case '8':
        this.restoreCursor();
        return;
      default:
    }
  }

  saveCursor() {
    this.saved = {
      x: this.x, y: this.y, cfg: this.cfg, cbg: this.cbg, intensity: this.intensity,
      blink: this.blink, underline: this.underline, reverse: this.reverse, italic: this.italic,
    };
  }

  restoreCursor() {
    if (!this.saved) return;
    Object.assign(this, this.saved);
    this.needWrap = false;
  }

  moveTo(x, y) {
    this.x = Math.max(0, Math.min(this.cols - 1, x));
    this.y = Math.max(0, Math.min(this.rows - 1, y));
    this.needWrap = false;
  }

  csi(final) {
    let p = this.params;
    const priv = p.startsWith('?');
    if (priv) p = p.slice(1);
    const n = p === '' ? [] : p.split(';').map((v) => (v === '' ? 0 : parseInt(v, 10) || 0));
    const a = (i, d) => (n[i] ? n[i] : d);
    const c = this.cols;
    const row = this.y * c;
    switch (final) {
      case 'A':
        return this.moveTo(this.x, this.y - a(0, 1));
      case 'B':
      case 'e':
        return this.moveTo(this.x, this.y + a(0, 1));
      case 'C':
      case 'a':
        return this.moveTo(this.x + a(0, 1), this.y);
      case 'D':
        return this.moveTo(this.x - a(0, 1), this.y);
      case 'E':
        return this.moveTo(0, this.y + a(0, 1));
      case 'F':
        return this.moveTo(0, this.y - a(0, 1));
      case 'G':
      case '`':
        return this.moveTo(a(0, 1) - 1, this.y);
      case 'd':
        return this.moveTo(this.x, a(0, 1) - 1);
      case 'H':
      case 'f':
        return this.moveTo(a(1, 1) - 1, a(0, 1) - 1);
      case 'J': {
        const m = n[0] || 0;
        if (m === 0) this.fillRange(row + this.x, c * this.rows);
        else if (m === 1) this.fillRange(0, row + this.x + 1);
        else this.fillRange(0, c * this.rows);
        this.needWrap = false;
        return;
      }
      case 'K': {
        const m = n[0] || 0;
        if (m === 0) this.fillRange(row + this.x, row + c);
        else if (m === 1) this.fillRange(row, row + this.x + 1);
        else this.fillRange(row, row + c);
        this.needWrap = false;
        return;
      }
      case 'L':
        if (this.y >= this.top && this.y <= this.bottom) this.scrollDown(this.y, this.bottom, a(0, 1));
        return;
      case 'M':
        if (this.y >= this.top && this.y <= this.bottom) this.scrollUp(this.y, this.bottom, a(0, 1));
        return;
      case 'P': {
        const k = Math.min(a(0, 1), c - this.x);
        for (const arr of [this.ch, this.fg, this.bg]) arr.copyWithin(row + this.x, row + this.x + k, row + c);
        this.fillRange(row + c - k, row + c);
        return;
      }
      case '@': {
        const k = Math.min(a(0, 1), c - this.x);
        for (const arr of [this.ch, this.fg, this.bg]) arr.copyWithin(row + this.x + k, row + this.x, row + c - k);
        this.fillRange(row + this.x, row + this.x + k);
        return;
      }
      case 'X':
        this.fillRange(row + this.x, row + Math.min(c, this.x + a(0, 1)));
        return;
      case 'r': {
        const t = a(0, 1) - 1;
        const b = a(1, this.rows) - 1;
        if (t < b && b < this.rows) {
          this.top = t;
          this.bottom = b;
          this.moveTo(0, 0);
        }
        return;
      }
      case 's':
        return this.saveCursor();
      case 'u':
        return this.restoreCursor();
      case 'h':
      case 'l':
        if (priv) {
          for (const v of n) {
            if (v === 25) this.cursorVisible = final === 'h';
            if (v === 7) this.autowrap = final === 'h';
          }
        }
        return;
      case 'm':
        return this.sgr(n.length ? n : [0]);
      default:
    }
  }

  sgr(n) {
    for (let i = 0; i < n.length; i++) {
      const v = n[i];
      if (v === 0) this.resetAttr();
      else if (v === 1) this.intensity = 2;
      else if (v === 2) this.intensity = 0;
      else if (v === 3) this.italic = true;
      else if (v === 4) this.underline = true;
      else if (v === 5) this.blink = true;
      else if (v === 7) this.reverse = true;
      else if (v === 21 || v === 22) this.intensity = 1;
      else if (v === 23) this.italic = false;
      else if (v === 24) this.underline = false;
      else if (v === 25) this.blink = false;
      else if (v === 27) this.reverse = false;
      else if (v >= 30 && v <= 37) this.cfg = v - 30;
      else if (v === 38 || v === 48) {
        // 256-colour / truecolour forms: the VT maps them to the nearest of
        // its 16; nothing in the demo uses them, so just step over them.
        if (n[i + 1] === 5) i += 2;
        else if (n[i + 1] === 2) i += 4;
      } else if (v === 39) {
        this.cfg = 7;
        this.underline = false;
      } else if (v >= 40 && v <= 47) this.cbg = v - 40;
      else if (v === 49) this.cbg = 0;
      else if (v >= 90 && v <= 97) {
        this.cfg = v - 90;
        this.intensity = 2;
      } else if (v >= 100 && v <= 107) this.cbg = v - 100; // the VT folds 100-107 onto 40-47
    }
  }

  // Plain text of one row, for tests and debugging.
  rowText(y) {
    let s = '';
    for (let x = 0; x < this.cols; x++) {
      const g = this.ch[y * this.cols + x];
      s += g >= 0x20 && g < 0x7f ? String.fromCharCode(g) : '?';
    }
    return s.replace(/\s+$/, '');
  }

  text() {
    const out = [];
    for (let y = 0; y < this.rows; y++) out.push(this.rowText(y));
    return out.join('\n');
  }
}
