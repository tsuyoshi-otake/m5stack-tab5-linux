// scenario.js -- the script of the film, as a timeline of events.
//
// What the panel shows is not drawn by hand.  It is console output replayed
// through the VT emulator, from three sources:
//   * data/boot-tab5.log       the kernel messages of a real Tab5 boot (serial
//                              capture of build B74);
//   * data/capture-shell.json  a session typed key by key on a board running
//                              the same root filesystem (tools/capture-serial.py):
//                              the shell, vi and MicroPython answers are real;
//   * data/capture-m5config.json  the repository's m5-config drawing its
//                              touch menu (tools/capture-m5config.py).
// Lines that depend on the board or on the moment (the host name in uname,
// the wake reason after Deep Sleep) are composed from the formats the code
// prints and from recorded runs; each such place is marked STAGED below.
import { keyFor } from './keys.js';

export const FPS = 30;

const hexBytes = (h) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const toBytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------------------------------------------------------------- camera ----
// target (mm), dist, az/el (deg), fov, shift (fraction of the frame), focus,
// aperture (lens radius, mm), glow (strength of the key-press highlight)
const pose = (o) => ({
  target: [0, 10, -8], dist: 345, az: 0, el: 54, fov: 22, shift: [0, 0], focus: null, aperture: 1.0,
  roll: 0, glow: 0.85, ...o,
});
const P = {
  hero1: pose({ target: [0, 8, -6], dist: 560, az: -38, el: 22, fov: 24, shift: [0.2, 0.02], aperture: 4.5, focus: [0, 12, 12] }),
  hero2: pose({ target: [0, 8, -6], dist: 500, az: -24, el: 27, fov: 24, shift: [0.2, 0.02], aperture: 4.5, focus: [0, 12, 12] }),
  device: pose({ target: [0, 10, -5], dist: 392, az: -5, el: 55, shift: [-0.118, 0.0], focus: [0, 12, -22] }),
  device2: pose({ target: [0, 10, -5], dist: 382, az: -1.5, el: 56, shift: [-0.118, 0.0], focus: [0, 12, -22] }),
  screen: pose({ target: [0, 12, -29], dist: 308, az: -3.5, el: 57, shift: [-0.166, 0], focus: [0, 12, -40], aperture: 0.9 }),
  screen2: pose({ target: [0, 12, -30], dist: 298, az: -1, el: 58, shift: [-0.166, 0], focus: [0, 12, -40], aperture: 0.9 }),
  keys1: pose({ target: [-6, 12, 22], dist: 176, az: -36, el: 23, fov: 30, aperture: 1.25, focus: [-6, 13.5, 26], glow: 0.6 }),
  keys2: pose({ target: [6, 12, 20], dist: 166, az: -24, el: 25, fov: 30, aperture: 1.25, focus: [4, 13.5, 26], glow: 0.6 }),
  ssh: pose({ target: [0, 10, -9], dist: 500, az: 9, el: 50, shift: [-0.225, 0.01], aperture: 1.6 }),
  ssh2: pose({ target: [0, 10, -9], dist: 486, az: 12, el: 51, shift: [-0.225, 0.01], aperture: 1.6 }),
  sleep1: pose({ target: [0, 10, -9], dist: 400, az: -16, el: 40, shift: [-0.1, 0.0], aperture: 2.2, focus: [0, 12, -20] }),
  sleep2: pose({ target: [0, 10, -9], dist: 380, az: -9, el: 46, shift: [-0.11, 0.0], aperture: 2.0, focus: [0, 12, -20] }),
  outro1: pose({ target: [0, 8, -6], dist: 450, az: -12, el: 36, fov: 24, shift: [0.2, 0.02], aperture: 4, focus: [0, 12, 0] }),
  outro2: pose({ target: [0, 8, -6], dist: 540, az: -30, el: 25, fov: 24, shift: [0.2, 0.02], aperture: 4.5, focus: [0, 12, 0] }),
};

// --------------------------------------------------------------- builder ----
class Builder {
  constructor(seed) {
    this.t = 0;
    this.rand = rng(seed);
    this.term = []; // {t, text | bytes | reset}
    this.backlight = [{ t: 0, v: 0 }];
    this.keys = []; // {id, t0, t1}
    this.leds = []; // {led, t0, t1, rgb}
    this.taps = []; // {t, x, y} panel pixels
    this.cams = []; // {t, pose, cut, ease}
    this.looks = []; // {t, fade}
    this.captions = []; // {t0, t1, kicker, title, sub}
    this.cards = []; // {t0, t1, kicker, title, sub, url, chips}
    this.badges = []; // {t0, t1, text, progress}
    this.pc = { t0: Infinity, t1: -Infinity, events: [] }; // the PC's terminal window
    this.chapters = [];
    this.symHold = null;
  }

  wait(s) {
    this.t += s;
    return this;
  }

  out(data, at = this.t) {
    const ev = { t: at };
    if (typeof data === 'string') ev.text = data;
    else ev.bytes = data;
    this.term.push(ev);
  }

  reset(at = this.t) {
    this.term.push({ t: at, reset: true });
  }

  light(v, at = this.t, ramp = 0) {
    const last = this.backlight[this.backlight.length - 1];
    if (ramp > 0) this.backlight.push({ t: at, v: last.v });
    else this.backlight.push({ t: at - 1e-4, v: last.v });
    this.backlight.push({ t: at + ramp, v });
  }

  // Camera keyframes.  cam(t, pose): be at `pose` at t, moving there from the
  // keyframe before (ease 'smooth' or 'linear'), or jumping there with `cut`.
  // hold(t): stay at the previous keyframe's pose until t -- a move starts here.
  cam(t, p, { cut = false, ease = 'smooth' } = {}) {
    this.cams.push({ t, pose: p, cut, ease });
  }

  hold(t) {
    this.cams.push({ t, pose: null, cut: false, ease: 'linear' });
  }

  // One key of the A164 goes down now; returns the moment the character is sent.
  key(ch) {
    const k = keyFor(ch);
    if (!k) throw new Error(`the Tab5 Keyboard cannot type ${JSON.stringify(ch)}`);
    let t = this.t;
    if (k.mod === 'sym') {
      // `sym` is held for the blue characters; it stays down across a run of them.
      if (!this.symHold || this.symHold.t1 < t - 0.03) {
        this.symHold = { id: 'sym', t0: t, t1: t };
        this.keys.push(this.symHold);
        t += 0.085;
      }
      this.keys.push({ id: k.key, t0: t, t1: t + 0.07 });
      this.symHold.t1 = t + 0.125;
    } else if (k.mod === 'aa') {
      // `Aa` tapped: the next letter is upper case, and the left LED says so.
      this.keys.push({ id: 'aa', t0: t, t1: t + 0.07 });
      this.leds.push({ led: 0, t0: t + 0.03, t1: t + 0.19, rgb: [0.05, 0.2, 1.0] });
      t += 0.15;
      this.keys.push({ id: k.key, t0: t, t1: t + 0.07 });
    } else {
      this.keys.push({ id: k.key, t0: t, t1: t + 0.075 });
    }
    this.t = t;
    return t;
  }

  // The pause to the next key: `mean` seconds, with a typist's unevenness.
  beat(mean, ch = '') {
    let d = mean * (0.62 + 0.76 * this.rand());
    if (ch === ' ' || ch === 'enter') d *= 1.25;
    if (this.rand() < 0.04) d += mean * 1.6;
    this.t += d;
  }

  // A command typed at the shell prompt: the tty echoes each character.
  typeShell(text, mean = 0.1) {
    for (const ch of text) {
      const t = this.key(ch);
      this.out(ch, t + 0.014);
      this.beat(mean, ch);
    }
  }

  enter() {
    const t = this.key('enter');
    this.out('\r\n', t + 0.014);
    return t;
  }

  caption(t0, t1, kicker, title, sub, layout = 'side') {
    this.captions.push({ t0, t1, kicker, title, sub, layout });
  }

  chapter(name) {
    this.chapters.push({ t: this.t, name });
  }

  // ---- the PC terminal of the SSH scene
  pcOut(text, at = this.t, typed = false) {
    this.pc.events.push({ t: at, text, typed });
  }

  pcType(text, mean = 0.085) {
    for (const ch of text) {
      this.pcOut(ch, this.t, true);
      this.beat(mean, ch);
    }
  }

  finish() {
    const byT = (a, b) => a.t - b.t;
    // a stable sort keeps the order of events that share a time
    this.term = this.term.map((e, i) => [e, i]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map((e) => e[0]);
    this.backlight.sort(byT);
    this.cams.sort(byT);
    for (let i = 1; i < this.cams.length; i++) if (!this.cams[i].pose) this.cams[i].pose = this.cams[i - 1].pose;
    this.looks.sort(byT);
    this.taps.sort(byT);
    this.pc.events.sort(byT);
    return {
      fps: FPS, duration: this.t, term: this.term, backlight: this.backlight, keys: this.keys, leds: this.leds,
      taps: this.taps, cams: this.cams, looks: this.looks, captions: this.captions, cards: this.cards,
      badges: this.badges, pc: this.pc, chapters: this.chapters,
    };
  }
}

// ------------------------------------------------------------------ boot ----
// The panel during a boot: dark while the boot shim runs, then -- when fbcon
// takes the console -- everything the kernel has logged so far in one go, then
// the remaining messages as they come.  From the start of init the kernel log
// goes to the second console, and the shell prompt appears on this one.
function boot(B, lines, { quick = false } = {}) {
  const k = quick ? 0.55 : 1;
  B.reset();
  B.light(1, B.t, 0.1);
  B.wait(1.1 * k);
  const at = lines.findIndex((l) => l.startsWith('Console: switching to colour frame buffer'));
  const backlog = lines.slice(0, at + 1);
  const live = lines.slice(at + 1);
  const burst = (quick ? 0.9 : 1.5) / backlog.length;
  for (const l of backlog) {
    B.out(`${l}\r\n`);
    B.wait(burst);
  }
  for (const l of live) {
    let d = 0.022 + 0.03 * B.rand();
    if (/mmc|SDIO|cfg80211|VFS: Mounted|Freeing unused|ALSA|rtc-/.test(l)) d += 0.1 + 0.16 * B.rand();
    B.wait(d * k);
    B.out(`${l}\r\n`);
  }
  B.wait(1.0 * k);
  B.out('~ # ');
}

function bootLines(text, { wake = false } = {}) {
  // The serial capture has the two console-handover lines twice (the old and
  // the new serial console both print them); the panel shows them once.
  let lines = text.split(/\r?\n/).filter((l) => l.length)
    .filter((l, i, all) => !(l === all[i - 1] && l.startsWith('printk: legacy ')));
  // STAGED: this capture was taken with no keyboard on the dock; with the A164
  // attached the driver logs the line below (recorded in the v0.6.0 validation).
  lines = lines.map((l) => (l.includes('tab5-keyboard: absent, watching for attach')
    ? 'tab5-keyboard 1-006d: tab5-keyboard: attached, fw 0x01, polling at 40 Hz' : l));
  if (wake) {
    // STAGED: the boot after a timer wake differs in these lines.  The format is
    // the kernel's, the numbers are those of the recorded `deepsleep 10` run.
    lines = lines.map((l) => {
      if (l.startsWith('sleep: wake_reason=')) return 'sleep: wake_reason=timer slept_ms=11236 button=0 skipped=none';
      const m = l.match(/^(rtc-ds1307 .*setting system clock to )(\d{4}-\d\d-\d\dT)(\d\d):(\d\d):(\d\d) UTC \((\d+)\)$/);
      if (m) {
        const add = 164; // the time the film's session took, about
        const s = Number(m[3]) * 3600 + Number(m[4]) * 60 + Number(m[5]) + add;
        const two = (v) => String(v).padStart(2, '0');
        return `${m[1]}${m[2]}${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)} UTC (${Number(m[6]) + add})`;
      }
      return l;
    });
  }
  return lines;
}

// --------------------------------------------------- recorded shell session ----
function shellSegments(capture) {
  const seg = {};
  let cur = null;
  for (const st of capture.steps) {
    if (st.mark) {
      cur = [];
      seg[st.mark] = cur;
    } else if (cur) cur.push(st);
  }
  return seg;
}

// Replays captured keystrokes: every key is pressed on the model, and the
// bytes the board answered with follow after the delay that was measured.
function replayShell(B, steps, { mean, substitute = (s) => s, onLine = () => {} }) {
  let line = '';
  let mode = 'shell'; // shell | vi | insert
  for (const st of steps) {
    const isEnter = st.key === 'enter';
    if (mode === 'shell' && line === '' && !isEnter) B.wait(0.35);
    if (st.key === ':' && mode === 'vi') B.wait(0.4);
    const t = B.key(st.key);
    const bytes = toBytes(substitute(latin1(hexBytes(st.out))));
    const first = Math.min(st.first_ms ?? 0, 300) / 1000;
    const last = Math.min(st.last_ms ?? 0, 900) / 1000;
    const nl = bytes.indexOf(0x0a);
    if (last - first > 0.03 && nl >= 0 && nl < bytes.length - 1) {
      B.out(bytes.slice(0, nl + 1), t + 0.014 + first);
      B.out(bytes.slice(nl + 1), t + 0.014 + last);
    } else {
      B.out(bytes, t + 0.014 + first);
    }
    if (isEnter) {
      const typed = line;
      line = '';
      if (mode === 'insert') B.wait(0.16 + 0.1 * B.rand());
      else {
        if (mode === 'vi') mode = 'shell'; // :wq
        else if (typed.startsWith('vi ')) mode = 'vi';
        B.wait(Math.max(last, 0.05));
        onLine(typed, mode);
      }
    } else if (st.key === 'esc') {
      mode = 'vi';
      line = '';
      B.wait(0.45);
    } else {
      if (mode === 'vi' && st.key === 'i' && line === '') {
        mode = 'insert';
        B.wait(0.5);
      } else {
        line += st.key;
        B.beat(mode === 'insert' ? mean * 0.92 : mean, st.key);
      }
    }
  }
}

// ----------------------------------------------------- recorded m5-config ----
// Each step is one event (a tap or a key) and the chunks the menu drew after
// it, with their times.  The recording ran on a PC, where the script's forks
// take far longer than its drawing, so gaps are capped; the order and content
// of what is drawn is untouched.
function playChunks(B, chunks, t0, { cap = 0.3, lead = 0.07 } = {}) {
  let t = t0;
  let prev = null;
  for (const [ms, hex] of chunks) {
    const gap = prev === null ? Math.min(ms / 1000, lead) : Math.min((ms - prev) / 1000, cap);
    t += Math.max(gap, 0);
    prev = ms;
    B.out(hexBytes(hex), t);
  }
  return t;
}

function replayMenu(B, steps, { onStep = () => {} }) {
  for (const st of steps) {
    if (st.ev === 'start' || st.ev === 'end') continue;
    let t;
    let pause = 0.5;
    if (st.ev.startsWith('T ')) {
      const [, row, col] = st.ev.split(' ').map(Number);
      t = B.t;
      B.taps.push({ t, x: (col + 0.5) * 16, y: (row + 0.5) * 32 });
      pause = 1.05;
    } else {
      const ch = st.ev.slice(2);
      t = B.key(ch === 'enter' ? 'enter' : ch);
      pause = ch === 'enter' ? 0.9 : 0;
    }
    const saving = st.chunks.some(([, hex]) => latin1(hexBytes(hex)).includes('saving'));
    const end = playChunks(B, st.chunks, t + 0.02, { cap: saving ? 0.5 : 0.28 });
    if (st.ev.startsWith('K ') && st.ev !== 'K enter') {
      B.t = t;
      B.beat(0.085);
      B.t = Math.max(B.t, end);
    } else {
      B.t = end + pause;
    }
    onStep(st, end);
  }
}

// ------------------------------------------------------------------ film ----
export function buildScenario({ bootLog, shell, m5cfg, motd }) {
  const B = new Builder(20261205);
  const seg = shellSegments(shell);
  const version = bootLog.match(/^Linux version (\S+) .*?(#\d+ SMP .*)$/m);
  // STAGED: the session was typed on the sibling board; uname on the Tab5 has
  // its own host name and the build stamp of its kernel (taken from its boot log).
  const unameFix = (s) => s.replace(
    /Linux \S+ \S+ #\d+ SMP .*? (riscv32 GNU\/Linux)/,
    `Linux tab5 ${version[1]} ${version[2]} $1`,
  );

  // ---------------------------------------------------------- 1. intro
  B.chapter('intro');
  B.looks.push({ t: 0, fade: 0 }, { t: 0.9, fade: 1 });
  B.cam(0, P.hero1, { cut: true });
  B.cards.push({
    t0: 0.7, t1: 4.7, kicker: 'm5stack-tab5-linux', title: 'Linux on the M5Stack Tab5',
    sub: 'Native RISC-V Linux 7.2 on the ESP32-P4: no MMU, both cores, a shell on the panel',
  });
  B.t = 5.0;

  // ----------------------------------------------------------- 2. boot
  B.chapter('boot');
  const bootT = B.t;
  B.cam(bootT + 0.3, P.hero2, { ease: 'linear' });
  B.cam(bootT + 2.7, P.device);
  boot(B, bootLines(bootLog));
  B.badges.push({ t0: bootT + 0.4, t1: B.t + 0.2, text: 'time-lapse' });
  B.caption(bootT + 2.35, B.t + 1.0, 'Boot', 'Power on to a shell',
    'Linux 7.2 boots on the ESP32-P4, and its messages scroll by on the 5-inch panel');
  B.wait(1.3);

  // ------------------------------------------------------------ 3. SMP
  B.chapter('smp');
  const smpT = B.t;
  B.hold(smpT - 0.9);
  B.cam(smpT + 1.2, P.screen);
  replayShell(B, seg.smp, { mean: 0.105, substitute: unameFix, onLine: () => B.wait(1.25) });
  B.caption(smpT - 0.1, B.t + 0.5, 'SMP', 'Both cores at work',
    'A dual-core SMP kernel: nproc counts the two RISC-V cores of the ESP32-P4');
  B.wait(0.9);

  // --------------------------------------------------- 4. vi + MicroPython
  B.chapter('vi');
  const viT = B.t;
  B.hold(viT - 0.3);
  B.cam(viT + 1.3, P.device2);
  const firstKey = B.keys.length;
  replayShell(B, seg.vi, {
    mean: 0.115,
    onLine: (typed, mode) => B.wait(mode === 'vi' ? 0.9 : 0.55),
  });
  const viEnd = B.t;
  // A look at the keyboard while the middle of the program is typed.
  const typed = B.keys.slice(firstKey);
  const k0 = typed[Math.floor(typed.length * 0.36)].t0;
  const k1 = typed[Math.floor(typed.length * 0.62)].t0;
  B.cam(k0 - 0.01, P.device, { ease: 'linear' });
  B.cam(k0, P.keys1, { cut: true });
  B.cam(k1 - 0.01, P.keys2, { ease: 'linear' });
  B.cam(k1, P.device2, { cut: true });
  B.hold(viEnd - 1.6);
  B.cam(viEnd + 0.2, P.screen);
  B.wait(0.5);
  replayShell(B, seg.python, { mean: 0.1, onLine: () => B.wait(0.4) });
  B.cam(B.t + 1.0, P.screen2, { ease: 'linear' });
  const viCaption = ['Edit and run', 'Write code on the device', 'BusyBox vi and MicroPython, typed on the Tab5 Keyboard'];
  B.caption(viT + 0.2, k0 - 0.05, ...viCaption);
  B.caption(k1 + 0.05, B.t + 2.0, ...viCaption);
  B.wait(2.3);

  // ------------------------------------------------------- 5. m5-config
  B.chapter('m5-config');
  const cfgT = B.t;
  B.hold(cfgT - 0.2);
  B.cam(cfgT + 1.4, P.device2);
  B.typeShell('m5-config', 0.1);
  const tEnter = B.enter();
  const start = m5cfg.steps.find((s) => s.ev === 'start');
  B.t = playChunks(B, start.chunks, tEnter + 0.25, { cap: 0.25 }) + 1.3;
  let onSta = false;
  let lastDraw = B.t;
  replayMenu(B, m5cfg.steps, {
    onStep: (st, end) => {
      lastDraw = end;
      // stay a moment on the screen that shows the board on the home network
      if (st.note === 'pick sta') onSta = true;
      else if (onSta && st.note === 'continue') {
        B.wait(1.7);
        onSta = false;
      }
    },
  });
  B.t = lastDraw + 0.18;
  B.out('/tmp # ');
  B.caption(cfgT + 0.2, B.t + 0.7, 'm5-config', 'Settings by touch',
    'Join your Wi-Fi in a few taps: network name, passphrase, station mode. Saved to flash.');
  B.cam(B.t, P.device, { ease: 'linear' });
  B.wait(1.0);

  // ------------------------------------------------------------ 6. SSH
  B.chapter('ssh');
  const sshT = B.t;
  B.hold(sshT);
  B.cam(sshT + 1.6, P.ssh);
  B.pc.t0 = sshT + 0.8;
  B.pcOut('laptop:~$ ', B.pc.t0);
  B.t = sshT + 1.8;
  B.pcType('ssh m5@192.168.1.23');
  B.wait(0.25);
  B.pcOut('\n');
  B.wait(0.75);
  B.pcOut("m5@192.168.1.23's password: ");
  B.wait(1.25);
  B.pcOut('\n');
  B.wait(0.55);
  B.pcOut(motd.endsWith('\n') ? motd : `${motd}\n`); // the board's /etc/motd
  B.pcOut('~ $ ');
  B.wait(1.6);
  B.pcType('hostname');
  B.wait(0.2);
  B.pcOut('\n');
  B.wait(0.12);
  B.pcOut('tab5\n~ $ ');
  B.wait(0.8);
  B.pcType('python3 /tmp/hello.py');
  B.wait(0.25);
  B.pcOut('\n');
  B.wait(0.3);
  // the answer the board gave to the same program in the recorded session
  B.pcOut('Hello from micropython\nCPUs online: 0-1\n~ $ ');
  B.wait(2.5);
  B.cam(B.t, P.ssh2, { ease: 'linear' });
  B.pc.t1 = B.t;
  B.caption(sshT + 0.8, B.t - 0.1, 'SSH', 'Log in over Wi-Fi',
    'A Dropbear SSH server is running once the board is on the network', 'under');
  B.pc.title = 'laptop: ssh m5@192.168.1.23';
  B.wait(0.4);

  // ----------------------------------------------------- 7. Deep Sleep
  B.chapter('sleep');
  const slT = B.t;
  B.cam(slT + 1.5, P.device2);
  B.wait(1.3);
  B.typeShell('deepsleep 10', 0.105);
  const tSleep = B.enter();
  B.out('Deep Sleep: timer 10000 ms; rebooting now\r\n', tSleep + 0.3);
  B.t = tSleep + 1.25;
  B.light(0);
  B.reset();
  const dark0 = B.t;
  B.hold(dark0 - 0.2);
  B.cam(dark0 + 1.6, P.sleep1);
  B.wait(3.4);
  B.badges.push({ t0: dark0 + 0.5, t1: B.t, text: 'asleep for 10 s', progress: true });
  const wakeT = B.t;
  B.cam(wakeT - 0.1, P.sleep2, { ease: 'linear' });
  boot(B, bootLines(bootLog, { wake: true }), { quick: true });
  B.cam(wakeT + 2.4, P.screen);
  B.badges.push({ t0: wakeT + 0.2, t1: B.t + 0.1, text: 'time-lapse' });
  B.wait(0.9);
  B.typeShell('cat /sys/kernel/board/wake_reason', 0.085);
  const tCat = B.enter();
  // STAGED: what the file holds after a timer wake (recorded on the serial console)
  B.out('timer\r\n~ # ', tCat + 0.09);
  B.t = tCat + 0.1;
  B.caption(slT + 0.6, B.t + 2.2, 'Deep Sleep', 'Sleep, wake on a timer',
    'deepsleep 10 powers the chip down; ten seconds later it boots again and knows why it woke');
  B.wait(2.6);
  B.cam(B.t, P.screen2, { ease: 'linear' });

  // ---------------------------------------------------------- 8. outro
  B.chapter('outro');
  const outT = B.t;
  B.cam(outT + 0.01, P.outro1, { cut: true });
  B.cards.push({
    t0: outT + 0.5, t1: outT + 6.2, kicker: 'Open source, GPL-2.0', title: 'm5stack-tab5-linux',
    url: 'github.com/tsuyoshi-otake/m5stack-tab5-linux',
    chips: ['SMP', 'Wi-Fi', 'SSH', 'vi', 'MicroPython', 'm5-config', 'touch', 'Tab5 Keyboard', 'Deep Sleep'],
  });
  B.t = outT + 6.4;
  B.cam(B.t, P.outro2, { ease: 'linear' });
  B.looks.push({ t: B.t - 0.9, fade: 1 }, { t: B.t - 0.05, fade: 0 });
  return B.finish();
}
