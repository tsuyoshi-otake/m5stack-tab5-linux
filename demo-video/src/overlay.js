// overlay.js -- the words on top of the picture: opening and closing cards,
// the caption of each chapter, the small "time-lapse" note, and the terminal
// window of the PC in the SSH scene.  Everything is positioned from the time
// alone (no CSS transitions), so a frame looks the same whenever it is drawn.

const ease = (x) => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};

// 0..1 presence of something shown from t0 to t1
function presence(t, t0, t1, tin = 0.5, tout = 0.4) {
  if (t <= t0 || t >= t1) return 0;
  return Math.min(ease((t - t0) / tin), ease((t1 - t) / tout));
}

function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

const PC_LINES = 28;

export class Overlay {
  constructor(root, timeline) {
    this.tl = timeline;
    this.scrimR = el('div', 'scrim-right', root);
    this.scrimL = el('div', 'scrim-left', root);
    this.captions = timeline.captions.map((c) => {
      const box = el('div', `caption${c.layout === 'under' ? ' under' : ''}`, root);
      el('div', 'kicker', box, c.kicker);
      el('div', 'title', box, c.title);
      el('div', 'sub', box, c.sub);
      return { c, box };
    });
    this.cards = timeline.cards.map((c) => {
      const box = el('div', 'card', root);
      if (c.kicker) el('div', 'kicker', box, c.kicker);
      el('div', 'title', box, c.title);
      if (c.sub) el('div', 'sub', box, c.sub);
      if (c.url) el('div', 'url', box, c.url);
      if (c.chips) {
        const chips = el('div', 'chips', box);
        for (const s of c.chips) el('span', '', chips, s);
      }
      return { c, box };
    });
    this.badges = timeline.badges.map((b) => {
      const box = el('div', 'badge', root, b.text);
      let fill = null;
      if (b.progress) fill = el('i', '', el('div', 'bar', box));
      return { b, box, fill };
    });
    this.pc = el('div', 'pc', root);
    const bar = el('div', 'bar', this.pc);
    el('b', '', bar);
    el('b', '', bar);
    el('b', '', bar);
    el('span', '', bar, timeline.pc.title ?? 'Terminal');
    this.pcText = el('pre', '', this.pc);
    this.pcShown = null;
  }

  static show(box, p, dy = 16) {
    box.style.opacity = p.toFixed(4);
    box.style.transform = p > 0 && p < 1 ? `translateY(${((1 - p) * dy).toFixed(2)}px)` : 'none';
  }

  update(t) {
    let right = 0;
    let left = 0;
    for (const { c, box } of this.captions) {
      const p = presence(t, c.t0, c.t1);
      Overlay.show(box, p);
      right = Math.max(right, p);
    }
    for (const { c, box } of this.cards) {
      const p = presence(t, c.t0, c.t1, 0.9, 0.6);
      Overlay.show(box, p, 22);
      left = Math.max(left, p);
    }
    for (const { b, box, fill } of this.badges) {
      Overlay.show(box, presence(t, b.t0, b.t1, 0.3, 0.3), 0);
      if (fill) fill.style.width = `${(100 * Math.min(1, Math.max(0, (t - b.t0) / (b.t1 - b.t0 - 0.3)))).toFixed(2)}%`;
    }
    this.scrimR.style.opacity = right.toFixed(4);
    this.scrimL.style.opacity = left.toFixed(4);

    const pc = this.tl.pc;
    const p = presence(t, pc.t0, pc.t1, 0.55, 0.45);
    Overlay.show(this.pc, p, 26);
    if (p > 0) {
      let text = '';
      let n = 0;
      for (const ev of pc.events) {
        if (ev.t > t) break;
        text += ev.text;
        n++;
      }
      const lines = text.split('\n');
      const shown = lines.slice(Math.max(0, lines.length - PC_LINES)).join('\n');
      // the cursor: steady while output is fresh, then blinking
      const last = n ? pc.events[n - 1].t : pc.t0;
      const on = t - last < 0.5 || Math.floor((t - last) / 0.53) % 2 === 0;
      const key = `${n}:${on}`;
      if (key !== this.pcShown) {
        this.pcShown = key;
        this.pcText.textContent = shown;
        const cur = el('span', on ? 'cur' : '', this.pcText, ' ');
        void cur;
      }
    }
  }
}
