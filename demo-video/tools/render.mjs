// render.mjs -- renders the demo with headless Chrome.
//
//   node tools/render.mjs --still 12.5,40 [--spp 32] [--query cam=hero]
//       one PNG per time (seconds) into out/still-<time>.png
//   node tools/render.mjs [--from S] [--to S] [--spp 16] [--out out/tab5-demo.mp4]
//       every frame, piped to ffmpeg as it is drawn
//   node tools/render.mjs --scale 0.5 --step 2 --spp 4 --out out/draft.mp4
//       a quick draft: half size, every second frame
//   --sound  also writes <out>-sound.mp4 with the key and tap sounds
//   --angle d3d11|swiftshader|vulkan|metal  the WebGL backend (see below)
//
// Environment: CHROME (path of the browser), FFMPEG (default: ffmpeg).
//
// The page is deterministic: window.demo.renderAt(t) draws the frame for time
// t and nothing in it runs off the wall clock, so a frame can be drawn again
// and comes out the same.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startServer } from './serve.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, dflt = null) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);

const CHROME = process.env.CHROME ?? [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => existsSync(p));
if (!CHROME) throw new Error('Chrome not found; set CHROME to its path');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
// How Chrome draws WebGL.  Windows: Direct3D on the GPU.  Elsewhere the safe
// choice is SwiftShader, which needs no GPU at all (a cloud machine); with a
// GPU, `--angle vulkan` (Linux) or `--angle metal` (macOS) is much faster.
const angle = opt('angle', process.platform === 'win32' ? 'd3d11' : 'swiftshader');

const width = Number(opt('width', 1920));
const height = Number(opt('height', 1080));
const spp = Number(opt('spp', 16));
const scale = Number(opt('scale', 1)); // 0.5: a half-size draft
const step = Number(opt('step', 1)); // 2: every second frame, at half the frame rate
const query = opt('query', '');

const { server, port } = await startServer(0);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: { width, height, deviceScaleFactor: scale },
  args: [
    `--window-size=${width},${height}`,
    `--use-angle=${angle}`,
    ...(angle === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist', '--enable-gpu']),
    // Chrome's sandbox does not start in most containers; the only page is our own
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    ...(opt('chrome-args', '') ? opt('chrome-args').split(' ') : []),
  ],
});
let failed = false;
try {
  const page = await browser.newPage();
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || m.type() === 'warn' || flag('verbose')) console.log(`[page ${m.type()}] ${t}`);
  });
  page.on('pageerror', (e) => {
    failed = true;
    console.log(`[page error] ${e.stack ?? e.message ?? e}`);
  });
  await page.goto(`http://127.0.0.1:${port}/index.html?w=${width}&h=${height}&spp=${spp}&scale=${scale}${query ? `&${query}` : ''}`);
  await page.waitForFunction('window.demo && (window.demo.ready || window.demo.error)', { timeout: 120000 });
  const info = await page.evaluate(() => ({
    error: window.demo.error ?? null, duration: window.demo.duration, fps: window.demo.fps, gpu: window.demo.gpu,
  }));
  if (info.error) throw new Error(`page: ${info.error}`);
  console.log(`gpu: ${info.gpu}; duration ${info.duration.toFixed(2)} s at ${info.fps} fps, ${spp} spp`);

  const draw = async (t) => {
    await page.evaluate((time) => window.demo.renderAt(time), t);
    return page.screenshot({ type: 'png', optimizeForSpeed: true });
  };

  mkdirSync(resolve(ROOT, 'out'), { recursive: true });
  const still = opt('still');
  if (still) {
    for (const s of still.split(',')) {
      const t = Number(s);
      const png = await draw(t);
      const name = resolve(ROOT, 'out', `${opt('name', 'still')}-${t.toFixed(2).padStart(6, '0')}.png`);
      writeFileSync(name, png);
      console.log(name);
    }
  } else {
    const fps = info.fps;
    const from = Math.round(Number(opt('from', 0)) * fps);
    const to = Math.min(Math.round(Number(opt('to', info.duration)) * fps), Math.round(info.duration * fps));
    const out = resolve(ROOT, opt('out', 'out/tab5-demo.mp4'));
    mkdirSync(dirname(out), { recursive: true });
    const ff = spawn(FFMPEG, [
      '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps / step), '-c:v', 'png', '-i', '-',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', opt('crf', '15'), '-pix_fmt', 'yuv420p',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', out,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((ok, bad) => {
      ff.on('exit', (code) => (code === 0 ? ok() : bad(new Error(`ffmpeg exit ${code}`))));
      ff.on('error', bad);
    });
    const t0 = Date.now();
    let n = 0;
    for (let f = from; f < to; f += step) {
      const png = await draw(f / fps);
      if (!ff.stdin.write(png)) await new Promise((ok) => ff.stdin.once('drain', ok));
      n++;
      if (n % 60 === 0 || f + step >= to) {
        const per = (Date.now() - t0) / 1000 / n;
        console.log(`frame ${f + 1}/${to}  ${per.toFixed(2)} s/frame  eta ${Math.round((per * (to - f - 1)) / step)} s`);
      }
      if (failed) throw new Error('the page reported an error');
    }
    ff.stdin.end();
    await done;
    console.log(out);
    if (flag('sound')) {
      // the same film with the synthesised key and tap sounds (tools/mkaudio.mjs)
      const wav = out.replace(/\.mp4$/, '.wav');
      const withSound = out.replace(/\.mp4$/, '-sound.mp4');
      const run = (cmd, argv) => new Promise((ok, bad) => {
        spawn(cmd, argv, { stdio: 'inherit' }).on('exit', (c) => (c === 0 ? ok() : bad(new Error(`${cmd} exit ${c}`))));
      });
      await run(process.execPath, [resolve(ROOT, 'tools/mkaudio.mjs'), wav]);
      await run(FFMPEG, [
        '-y', '-loglevel', 'error', '-i', out, '-ss', String(from / fps), '-t', String((to - from) / fps), '-i', wav,
        '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', withSound,
      ]);
      console.log(withSound);
    }
  }
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exitCode = 1;
