// main.js -- loads the recorded material, builds the timeline and exposes
//   window.demo = { ready, duration, fps, gpu, renderAt(t) }
// which tools/render.mjs drives frame by frame.
//
// In a browser:  index.html?t=31.5        one frame
//                index.html?play=1&spp=2  the film in real time (a preview:
//                                          few samples, frames are dropped)
// Other parameters: w, h (frame size), spp (samples per frame), scale.
import { buildScenario } from './scenario.js';
import { Player } from './player.js';

const q = new URLSearchParams(location.search);
const width = Number(q.get('w') ?? 1920);
const height = Number(q.get('h') ?? 1080);
const spp = Number(q.get('spp') ?? 8);
// scale: the picture is drawn at w*scale x h*scale; the words keep their
// layout (the page stays w x h CSS pixels).  For quick drafts.
const scale = Number(q.get('scale') ?? 1);

window.demo = { ready: false };

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

async function main() {
  const stage = document.getElementById('stage');
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  if (!navigator.webdriver) {
    const fit = () => {
      stage.style.transform = `scale(${Math.min(innerWidth / width, innerHeight / height)})`;
    };
    addEventListener('resize', fit);
    fit();
  }
  const [bootLog, shell, m5cfg, motd] = await Promise.all([
    text('data/boot-tab5.log'),
    text('data/capture-shell.json').then(JSON.parse),
    text('data/capture-m5config.json').then(JSON.parse),
    text('repo/linux/m3-lab/rootfs-overlay-tab5/etc/motd'),
  ]);
  const timeline = buildScenario({ bootLog, shell, m5cfg, motd });
  // The fonts come with the page (src/overlay.css), so that the film looks the
  // same on every machine.  The key legends are drawn on a canvas, which does
  // not wait for a font: load them before anything is drawn.
  for (const font of ['600 60px "Inter Variable"', '700 20px "Inter Variable"', '400 16px "Cascadia Mono Variable"']) {
    const faces = await document.fonts.load(font);
    if (!faces.length) throw new Error(`font not loaded: ${font} (npm install?)`);
  }
  await document.fonts.ready;
  const canvas = document.getElementById('view');
  const player = new Player({
    canvas, overlayRoot: document.getElementById('overlay'), timeline,
    width: Math.round(width * scale), height: Math.round(height * scale), spp,
  });
  const gl = player.studio.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const frame = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  Object.assign(window.demo, {
    duration: timeline.duration,
    fps: timeline.fps,
    chapters: timeline.chapters,
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
    player,
    async renderAt(t) {
      player.renderAt(t);
      await frame(); // let the compositor take the canvas and the words on it
    },
    ready: true,
  });

  if (q.has('play')) {
    const t0 = performance.now() - Number(q.get('t') ?? 0) * 1000;
    const loop = () => {
      player.renderAt(((performance.now() - t0) / 1000) % timeline.duration);
      requestAnimationFrame(loop);
    };
    loop();
  } else if (!navigator.webdriver) {
    player.renderAt(Number(q.get('t') ?? 0));
  }
}

main().catch((e) => {
  console.error(e);
  window.demo.error = String(e?.stack ?? e);
});
