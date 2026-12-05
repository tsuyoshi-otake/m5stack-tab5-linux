// player.js -- puts the timeline of scenario.js on the model: what the panel
// shows, which keys are down, where a finger touches the glass, where the
// camera is.  renderAt(t) draws the frame for time t and depends on t alone.
import * as THREE from 'three';
import { Studio } from './studio.js';
import { buildDevice, panelToWorld, TAB_H } from './device.js';
import { KB_H, KEY_RISE, KEY_TRAVEL, KEY_W, KEY_D } from './keys.js';
import { Vt, presetPalette } from './vt.js';
import { PanelPainter, PANEL_W, PANEL_H } from './screen.js';
import { Overlay } from './overlay.js';

const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (u) => u * u * u * (u * (u * 6 - 15) + 10);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

function lerpPose(a, b, u) {
  const v3 = (p, q) => [lerp(p[0], q[0], u), lerp(p[1], q[1], u), lerp(p[2], q[2], u)];
  return {
    target: v3(a.target, b.target),
    focus: v3(a.focus ?? a.target, b.focus ?? b.target),
    dist: lerp(a.dist, b.dist, u),
    az: lerp(a.az, b.az, u),
    el: lerp(a.el, b.el, u),
    fov: lerp(a.fov, b.fov, u),
    roll: lerp(a.roll ?? 0, b.roll ?? 0, u),
    aperture: lerp(a.aperture, b.aperture, u),
    glow: lerp(a.glow ?? 0.6, b.glow ?? 0.6, u),
    shift: [lerp(a.shift[0], b.shift[0], u), lerp(a.shift[1], b.shift[1], u)],
  };
}

function softDot(size, inner) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, size * inner, size / 2, size / 2, size / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

// The highlight of a pressed key: the key's outline, filled, with a soft edge.
function keyGlowTexture(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.filter = `blur(${w * 0.045}px)`;
  g.fillStyle = '#fff';
  g.beginPath();
  g.roundRect(w * 0.2, h * 0.2, w * 0.6, h * 0.6, w * 0.13);
  g.fill();
  return new THREE.CanvasTexture(c);
}

function ringTexture(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  g.strokeStyle = '#fff';
  g.lineWidth = size * 0.045;
  g.filter = `blur(${size * 0.008}px)`;
  g.beginPath();
  g.arc(size / 2, size / 2, size * 0.45, 0, Math.PI * 2);
  g.stroke();
  return new THREE.CanvasTexture(c);
}

const SCREEN_GAIN = 1.12; // panel white against the lit set
const BLACK_LEVEL = 0.0042; // what an LCD lets through where it is black

export class Player {
  constructor({ canvas, overlayRoot, timeline, width, height, spp }) {
    this.tl = timeline;
    this.fps = timeline.fps;
    this.studio = new Studio(canvas, { width, height, spp });
    this.dev = buildDevice();
    this.studio.scene.add(this.dev.root);
    this.overlay = new Overlay(overlayRoot, timeline);

    // the panel
    this.vt = new Vt(80, 22, presetPalette('amber'));
    this.painter = new PanelPainter(this.vt);
    this.ctx = this.dev.screenCanvas.getContext('2d');
    this.image = this.ctx.createImageData(PANEL_W, PANEL_H);
    this.termIndex = 0;
    this.lastT = -1;
    const black = { value: BLACK_LEVEL };
    this.dev.screenMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uBlack = black;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uBlack;')
        .replace('#include <emissivemap_fragment>', `
          #ifdef USE_EMISSIVEMAP
            vec4 emissiveColor = texture2D( emissiveMap, vEmissiveMapUv );
            totalEmissiveRadiance *= emissiveColor.rgb + vec3( 0.82, 0.88, 1.0 ) * uBlack;
          #endif`);
    };
    this.dev.screenMaterial.emissiveIntensity = 0;

    // highlights on pressed keys
    const dot = softDot(128, 0.12);
    const keyGlow = keyGlowTexture(192, 140);
    this.glows = [];
    for (let i = 0; i < 8; i++) {
      // the plane is 1/0.6 of the key, so the filled part of the texture covers the cap
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(KEY_W / 0.6, KEY_D / 0.6),
        new THREE.MeshBasicMaterial({
          map: keyGlow, color: 0xff8a1c, transparent: true, opacity: 0, depthWrite: false,
          blending: THREE.AdditiveBlending, toneMapped: false,
        }),
      );
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.renderOrder = 5;
      this.dev.kb.add(m);
      this.glows.push(m);
    }

    // touches on the glass
    const ring = ringTexture(256);
    this.ripples = [];
    for (let i = 0; i < 3; i++) {
      const mk = (map, blending) => {
        const m = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({
            map, color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending, toneMapped: false,
            polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8,
          }),
        );
        m.rotation.x = -Math.PI / 2;
        m.visible = false;
        m.renderOrder = 6;
        this.dev.tab.add(m);
        return m;
      };
      this.ripples.push({ ring: mk(ring, THREE.NormalBlending), dot: mk(dot, THREE.NormalBlending) });
    }
    this._v = new THREE.Vector3();

    // cuts: the exposure of a frame must not reach across one
    this.cuts = timeline.cams.filter((k) => k.cut).map((k) => k.t);
  }

  // ---- console
  syncPanel(t) {
    const { term } = this.tl;
    if (t < this.lastT) {
      this.vt.hardReset();
      this.termIndex = 0;
    }
    this.lastT = t;
    for (; this.termIndex < term.length && term[this.termIndex].t <= t; this.termIndex++) {
      const e = term[this.termIndex];
      if (e.reset) this.vt.hardReset();
      else this.vt.write(e.text ?? e.bytes, e.t * 1000);
    }
    if (this.painter.paint(t * 1000)) {
      this.image.data.set(new Uint8ClampedArray(this.painter.pixels.buffer));
      this.ctx.putImageData(this.image, 0, 0);
      this.dev.screenTexture.needsUpdate = true;
    }
    const bl = this.tl.backlight;
    let v = bl[0].v;
    for (let i = 1; i < bl.length; i++) {
      if (t >= bl[i].t) v = bl[i].v;
      else {
        if (t > bl[i - 1].t) v = lerp(bl[i - 1].v, bl[i].v, (t - bl[i - 1].t) / (bl[i].t - bl[i - 1].t));
        break;
      }
    }
    this.dev.screenMaterial.emissiveIntensity = v * SCREEN_GAIN;
  }

  // ---- keyboard
  syncKeys(t, glow) {
    const depth = new Map();
    const lit = new Map();
    for (const k of this.tl.keys) {
      if (t < k.t0 - 0.02 || t > k.t1 + 0.25) continue;
      const down = clamp01((t - k.t0 + 0.02) / 0.03);
      const up = 1 - clamp01((t - k.t1) / 0.05);
      const d = Math.min(smooth(down), smooth(up));
      depth.set(k.id, Math.max(depth.get(k.id) ?? 0, d));
      const g = Math.min(smooth(down), 1 - clamp01((t - k.t1) / 0.22));
      lit.set(k.id, Math.max(lit.get(k.id) ?? 0, g));
    }
    for (const [id, cap] of this.dev.keys) {
      cap.position.y = cap.userData.restY - (depth.get(id) ?? 0) * KEY_TRAVEL;
    }
    let i = 0;
    for (const [id, g] of lit) {
      if (i >= this.glows.length) break;
      const cap = this.dev.keys.get(id);
      const m = this.glows[i++];
      m.visible = g > 0.001 && glow > 0.001;
      m.position.set(cap.position.x, KB_H + KEY_RISE + 0.05 - (depth.get(id) ?? 0) * KEY_TRAVEL, cap.position.z);
      m.material.opacity = g * glow;
    }
    for (; i < this.glows.length; i++) this.glows[i].visible = false;

    this.dev.leds.forEach((m, n) => {
      let rgb = null;
      for (const l of this.tl.leds) if (l.led === n && t >= l.t0 && t < l.t1) rgb = l.rgb;
      if (rgb) m.emissive.setRGB(rgb[0] * 3.2, rgb[1] * 3.2, rgb[2] * 3.2);
      else m.emissive.setRGB(0, 0, 0);
    });
  }

  // ---- touch
  syncTaps(t) {
    const live = this.tl.taps.filter((p) => t >= p.t - 0.06 && t < p.t + 0.6);
    this.ripples.forEach((r, i) => {
      const p = live[i];
      r.ring.visible = !!p;
      r.dot.visible = !!p;
      if (!p) return;
      const u = (t - p.t) / 0.6;
      panelToWorld(p.x, p.y, this._v);
      const y = TAB_H + 0.06;
      // the finger: a soft dot that lands, the ring that spreads from it
      const land = clamp01((t - p.t + 0.06) / 0.06);
      const dotSize = 9.5 * (0.7 + 0.3 * land);
      r.dot.position.set(this._v.x, y, this._v.z);
      r.dot.scale.set(dotSize, dotSize, 1);
      r.dot.material.opacity = 0.62 * land * (1 - clamp01((u - 0.25) / 0.5));
      const grow = u <= 0 ? 0 : 1 - (1 - clamp01(u)) ** 3;
      const ringSize = 8 + 20 * grow;
      r.ring.position.set(this._v.x, y + 0.01, this._v.z);
      r.ring.scale.set(ringSize, ringSize, 1);
      r.ring.material.opacity = u <= 0 ? 0 : 0.85 * (1 - clamp01(u)) ** 1.6;
    });
  }

  // ---- camera
  poseAt(time, ref = time) {
    // stay on the side of a cut that the frame itself is on
    for (const c of this.cuts) {
      if (ref < c && time >= c) time = c - 1e-4;
      else if (ref >= c && time < c) time = c;
    }
    const k = this.tl.cams;
    if (time <= k[0].t) return lerpPose(k[0].pose, k[0].pose, 0);
    for (let i = 1; i < k.length; i++) {
      if (time < k[i].t) {
        const a = k[i - 1];
        const b = k[i];
        if (b.cut) return lerpPose(a.pose, a.pose, 0);
        const u = (time - a.t) / (b.t - a.t);
        return lerpPose(a.pose, b.pose, b.ease === 'linear' ? u : smooth(u));
      }
    }
    const last = k[k.length - 1].pose;
    return lerpPose(last, last, 0);
  }

  lookAt(t) {
    const k = this.tl.looks;
    let fade = 1;
    for (let i = 0; i < k.length; i++) {
      if (t >= k[i].t) fade = k[i].fade;
      else {
        if (i > 0) fade = lerp(k[i - 1].fade, k[i].fade, clamp01((t - k[i - 1].t) / (k[i].t - k[i - 1].t)));
        break;
      }
    }
    return { fade: smooth(clamp01(fade)) };
  }

  renderAt(t) {
    this.syncPanel(t);
    const pose = this.poseAt(t);
    this.syncKeys(t, pose.glow);
    this.syncTaps(t);
    this.overlay.update(t);
    // A wide lens opening close to the subject blurs a lot: such frames take
    // more samples, or the blur shows as separate copies.
    const blur = pose.aperture / pose.dist;
    this.studio.render({
      spp: this.studio.spp * (blur > 0.006 ? 2 : 1),
      poseAt: (dtFrames) => this.poseAt(t + dtFrames / this.fps, t),
      shutter: 0.5,
      look: { ...this.lookAt(t), bloom: 0.2 },
      seed: Math.round(t * this.fps) % 1024,
    });
  }
}
