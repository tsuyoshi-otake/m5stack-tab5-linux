// device.js -- the M5Stack Tab5 with the Tab5 Keyboard (A164) clipped to its
// lower edge, modelled from M5Stack's dimension drawings and product photos.
//
// World frame, millimetres: x to the right, y up, z toward the user.  The
// desk is y = 0.  The Tab5 lies at z in [-80, 0], the keyboard at z in
// [0, 57.95]; both are 128 wide and 12 high, so the glass and the keyboard
// deck form one flat face.  With the keyboard below the screen the camera
// sits in the right bezel and the USB ports are on the left edge -- the
// orientation the console's fbcon=rotate:3 is set up for.
import * as THREE from 'three';
import {
  KB_W, KB_D, KB_H, KEY_W, KEY_D, KEY_RISE, STRIP_Z, STRIP_H, STRIP_X0, STRIP_X1, LEDS, LAYOUT, KEYS,
} from './keys.js';
import { PANEL_W, PANEL_H } from './screen.js';

export const TAB_W = 128;
export const TAB_D = 80;
export const TAB_H = 12;
const TAB_R = 4; // corner radius of the Tab5's outline
// Active area of the 5" 1280x720 panel, and where it sits in the glass.
export const DISPLAY = { w: 110.7, d: 62.3, cx: -64 + 8.2 + 110.7 / 2, cz: -40 };

function rr(w, d, r) {
  const q = typeof r === 'number' ? { tl: r, tr: r, br: r, bl: r } : r;
  const x0 = -w / 2;
  const x1 = w / 2;
  const y0 = -d / 2;
  const y1 = d / 2;
  const s = new THREE.Shape();
  s.moveTo(x0 + q.bl, y0);
  s.lineTo(x1 - q.br, y0);
  if (q.br) s.absarc(x1 - q.br, y0 + q.br, q.br, -Math.PI / 2, 0, false);
  s.lineTo(x1, y1 - q.tr);
  if (q.tr) s.absarc(x1 - q.tr, y1 - q.tr, q.tr, 0, Math.PI / 2, false);
  s.lineTo(x0 + q.tl, y1);
  if (q.tl) s.absarc(x0 + q.tl, y1 - q.tl, q.tl, Math.PI / 2, Math.PI, false);
  s.lineTo(x0, y0 + q.bl);
  if (q.bl) s.absarc(x0 + q.bl, y0 + q.bl, q.bl, Math.PI, 1.5 * Math.PI, false);
  return s;
}

// A slab lying on the desk plane: the shape's +y is the far side (-z), the
// extrusion is the height.  The bevel stays inside the given outline.
function slab(shape, h, bevel, curveSegments = 16) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: h - 2 * bevel,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 5,
    curveSegments,
  });
  g.translate(0, 0, bevel);
  g.rotateX(-Math.PI / 2);
  return g;
}

// After mirroring a geometry without an index: turn its triangles back to face out.
function flipWinding(g) {
  for (const a of Object.values(g.attributes)) {
    const n = a.itemSize;
    for (let i = 0; i < a.count; i += 3) {
      for (let k = 0; k < n; k++) {
        const t = a.array[(i + 1) * n + k];
        a.array[(i + 1) * n + k] = a.array[(i + 2) * n + k];
        a.array[(i + 2) * n + k] = t;
      }
    }
  }
}

function flat(w, d) {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  return g;
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function tex(c, { srgb = true, repeat = null, aniso = 16 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  }
  return t;
}

// Deterministic value noise, for the fine grain of moulded plastic.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function grainTexture(size, seed, contrast, blur) {
  const c = canvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const r = rng(seed);
  for (let i = 0; i < size * size; i++) {
    const v = 128 + (r() - 0.5) * 255 * contrast;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  if (blur) {
    const c2 = canvas(size, size);
    const x2 = c2.getContext('2d');
    x2.filter = `blur(${blur}px)`;
    // draw 3x3 so the blur wraps and the texture tiles
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) x2.drawImage(c, dx * size, dy * size);
    return c2;
  }
  return c;
}

const FONT_UI = '"Inter Variable", "Segoe UI", "Helvetica Neue", Arial, sans-serif';

// One legend strip: the white label above a key row.
function stripCanvas(rowIndex, pxPerMm) {
  const w = Math.round((STRIP_X1 - STRIP_X0) * pxPerMm);
  const h = Math.round(STRIP_H * pxPerMm);
  const c = canvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#f4f4f2';
  g.fillRect(0, 0, w, h);
  g.textBaseline = 'middle';
  const mm = (v) => v * pxPerMm;
  for (const k of LAYOUT[rowIndex]) {
    const key = KEYS.get(k.id);
    const cx = mm(key.x - STRIP_X0);
    const cy = h / 2;
    const lg = k.legend;
    if (typeof lg === 'string') {
      g.fillStyle = '#141414';
      g.font = `700 ${mm(2.25)}px ${FONT_UI}`;
      g.textAlign = k.sym ? 'right' : 'center';
      const x = k.sym ? cx + mm(0.15) : cx;
      const dy = lg === '_' ? -mm(0.5) : lg === '`' || lg === '^' || lg === "'" || lg === '*' ? mm(0.45) : mm(0.05);
      g.fillText(lg, x, cy + dy);
      if (k.sym) {
        g.fillStyle = '#1f6fc4';
        g.font = `700 ${mm(1.75)}px ${FONT_UI}`;
        g.textAlign = 'left';
        const sdy = k.sym === '~' || k.sym === '"' ? mm(0.35) : k.sym === ',' ? -mm(0.35) : 0;
        g.fillText(k.sym, cx + mm(0.45), cy - mm(0.25) + sdy);
      }
    } else if (lg.tag) {
      const tw = mm(5.6);
      const th = mm(2.5);
      g.fillStyle = lg.bg;
      g.beginPath();
      g.roundRect(cx - tw / 2, cy - th / 2, tw, th, mm(0.35));
      g.fill();
      g.fillStyle = lg.fg;
      g.font = `700 ${mm(1.85)}px ${FONT_UI}`;
      g.textAlign = 'center';
      g.fillText(lg.text, cx, cy + mm(0.02));
    } else {
      drawIcon(g, lg.icon, cx, cy, mm);
    }
  }
  return c;
}

function drawIcon(g, icon, cx, cy, mm) {
  g.save();
  g.translate(cx, cy);
  const tri = (rot) => {
    g.rotate(rot);
    g.fillStyle = '#141414';
    g.beginPath();
    g.moveTo(0, -mm(0.85));
    g.lineTo(mm(0.95), mm(0.75));
    g.lineTo(-mm(0.95), mm(0.75));
    g.closePath();
    g.fill();
  };
  if (icon === 'up') tri(0);
  else if (icon === 'right') tri(Math.PI / 2);
  else if (icon === 'down') tri(Math.PI);
  else if (icon === 'left') tri(-Math.PI / 2);
  else if (icon === 'space') {
    g.strokeStyle = '#141414';
    g.lineWidth = mm(0.42);
    g.lineJoin = 'miter';
    g.beginPath();
    g.moveTo(-mm(1.6), -mm(0.25));
    g.lineTo(-mm(1.6), mm(0.6));
    g.lineTo(mm(1.6), mm(0.6));
    g.lineTo(mm(1.6), -mm(0.25));
    g.stroke();
  } else {
    // backspace and enter: white glyph on a black tag
    const tw = mm(4.6);
    const th = mm(2.6);
    g.fillStyle = '#0c0c0c';
    g.beginPath();
    g.roundRect(-tw / 2, -th / 2, tw, th, mm(0.3));
    g.fill();
    g.strokeStyle = '#ffffff';
    g.fillStyle = '#ffffff';
    g.lineWidth = mm(0.5);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    if (icon === 'backspace') {
      g.beginPath();
      g.moveTo(-mm(1.3), 0);
      g.lineTo(-mm(0.3), -mm(0.85));
      g.lineTo(-mm(0.3), -mm(0.35));
      g.lineTo(mm(1.3), -mm(0.35));
      g.lineTo(mm(1.3), mm(0.35));
      g.lineTo(-mm(0.3), mm(0.35));
      g.lineTo(-mm(0.3), mm(0.85));
      g.closePath();
      g.fill();
    } else {
      g.font = `700 ${mm(0.95)}px ${FONT_UI}`;
      g.textAlign = 'left';
      g.fillText('ok', -mm(2.0), -mm(0.65));
      g.beginPath();
      g.moveTo(mm(1.35), -mm(0.8));
      g.lineTo(mm(1.35), mm(0.3));
      g.lineTo(-mm(0.6), mm(0.3));
      g.stroke();
      g.beginPath();
      g.moveTo(-mm(1.3), mm(0.3));
      g.lineTo(-mm(0.35), -mm(0.4));
      g.lineTo(-mm(0.35), mm(1.0));
      g.closePath();
      g.fill();
    }
  }
  g.restore();
}

// The printing on the Tab5's left edge, above its connectors.
function portLabelCanvas(pxPerMm, items, lengthMm, heightMm) {
  const c = canvas(Math.round(lengthMm * pxPerMm), Math.round(heightMm * pxPerMm));
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#2a2a2c';
  for (const it of items) {
    g.font = `700 ${it.size * pxPerMm}px ${FONT_UI}`;
    g.fillText(it.text, it.at * pxPerMm, c.height / 2);
  }
  return c;
}

export function buildDevice() {
  const root = new THREE.Group();
  root.name = 'tab5-with-keyboard';

  const grain = tex(grainTexture(256, 7, 0.55, 0.6), { srgb: false, repeat: 1 / 6 });
  const fineGrain = tex(grainTexture(256, 11, 0.8, 0.35), { srgb: false, repeat: 1 / 2.2 });

  const mat = {
    shell: new THREE.MeshPhysicalMaterial({
      color: 0xeeeeeb, roughness: 0.5, metalness: 0, bumpMap: grain, bumpScale: 0.35,
      clearcoat: 0.08, clearcoatRoughness: 0.5,
    }),
    kb: new THREE.MeshPhysicalMaterial({
      color: 0xc6c7c9, roughness: 0.6, metalness: 0, bumpMap: grain, bumpScale: 0.45,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x040405, roughness: 0.055, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03,
      ior: 1.52, reflectivity: 0.5,
    }),
    key: new THREE.MeshPhysicalMaterial({
      color: 0x2b2c2d, roughness: 0.66, metalness: 0, bumpMap: fineGrain, bumpScale: 0.1,
    }),
    well: new THREE.MeshStandardMaterial({ color: 0x232325, roughness: 0.9 }),
    black: new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.95 }),
    steel: new THREE.MeshStandardMaterial({ color: 0xc9cbd0, roughness: 0.28, metalness: 1 }),
    red: new THREE.MeshStandardMaterial({ color: 0xc8261f, roughness: 0.5 }),
    usbBlue: new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.5 }),
    lensRing: new THREE.MeshStandardMaterial({ color: 0x0e0e10, roughness: 0.5, metalness: 0.2 }),
    lens: new THREE.MeshPhysicalMaterial({
      color: 0x05060a, roughness: 0.02, metalness: 0, clearcoat: 1, clearcoatRoughness: 0, sheen: 0,
      iridescence: 0.6, iridescenceIOR: 1.6,
    }),
  };
  for (const m of Object.values(mat)) m.envMapIntensity = 1;

  const add = (geometry, material, x, y, z, parent = root, shadows = true) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = shadows;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  // ------------------------------------------------------------ Tab5 ----
  const tab = new THREE.Group();
  tab.name = 'tab5';
  root.add(tab);
  // The white shell, with the glass set into its face.
  add(slab(rr(TAB_W, TAB_D - 0.25, TAB_R), TAB_H - 0.35, 0.7), mat.shell, 0, 0, -TAB_D / 2 - 0.125, tab);
  add(slab(rr(TAB_W - 1.7, TAB_D - 1.95, 3.3), 0.9, 0.3), mat.glass, 0, TAB_H - 0.9, -TAB_D / 2 - 0.125, tab);

  // The panel: its picture is the emissive map; the glass in front keeps reflecting.
  const screenCanvas = canvas(PANEL_W, PANEL_H);
  const screenTexture = new THREE.CanvasTexture(screenCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  screenTexture.anisotropy = 16;
  screenTexture.generateMipmaps = true;
  screenTexture.minFilter = THREE.LinearMipmapLinearFilter;
  screenTexture.magFilter = THREE.LinearFilter;
  const screenMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x020203, roughness: 0.055, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03,
    ior: 1.52, reflectivity: 0.5,
    emissive: 0xffffff, emissiveMap: screenTexture, emissiveIntensity: 1,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const screen = add(flat(DISPLAY.w, DISPLAY.d), screenMaterial, DISPLAY.cx, TAB_H + 0.004, DISPLAY.cz, tab, false);
  screen.name = 'display';

  // Camera in the right bezel, the two microphone ports in the top bezel.
  const lensY = TAB_H + 0.006;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.15, 2.1, 48), mat.lensRing);
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(64 - 4.6, lensY, -40);
  tab.add(ring);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(1.15, 48), mat.lens);
  lens.rotation.x = -Math.PI / 2;
  lens.position.set(64 - 4.6, lensY, -40);
  tab.add(lens);
  for (const mx of [-64 + 23.3, -64 + 57.2]) {
    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), mat.dark);
    hole.rotation.x = -Math.PI / 2;
    hole.position.set(mx, lensY, -80 + 3.5);
    tab.add(hole);
  }

  // Left edge, from the far corner toward the keyboard: power button,
  // USB-A, USB-C, headphone jack, the red PORT.A socket.
  const edgeX = -TAB_W / 2;
  const side = (geometry, material, proud, y, z) => add(geometry, material, edgeX - proud, y, z, tab, false);
  side(new THREE.BoxGeometry(0.5, 5.6, 5.6), mat.shell, 0.18, 5.6, -70);
  side(new THREE.BoxGeometry(0.2, 6.3, 6.3), mat.dark, -0.06, 5.6, -70);
  side(new THREE.BoxGeometry(0.5, 6.0, 13.4), mat.steel, 0.02, 5.4, -55.1);
  side(new THREE.BoxGeometry(0.5, 4.7, 12.0), mat.dark, 0.06, 5.4, -55.1);
  side(new THREE.BoxGeometry(0.5, 1.7, 10.6), mat.usbBlue, 0.07, 4.4, -55.1);
  const slot = new THREE.Mesh(slab(rr(8.9, 3.1, 1.5), 0.5, 0), mat.steel);
  slot.rotation.set(0, 0, Math.PI / 2);
  slot.position.set(edgeX + 0.2, 5.4, -39.6);
  tab.add(slot);
  const slotIn = new THREE.Mesh(slab(rr(7.9, 2.1, 1.0), 0.5, 0), mat.dark);
  slotIn.rotation.set(0, 0, Math.PI / 2);
  slotIn.position.set(edgeX + 0.16, 5.4, -39.6);
  tab.add(slotIn);
  const jack = new THREE.Mesh(new THREE.CylinderGeometry(2.9, 2.9, 0.5, 40), mat.black);
  jack.rotation.z = Math.PI / 2;
  jack.position.set(edgeX - 0.02, 5.2, -28.5);
  tab.add(jack);
  const jackHole = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.75, 0.5, 32), mat.dark);
  jackHole.rotation.z = Math.PI / 2;
  jackHole.position.set(edgeX - 0.06, 5.2, -28.5);
  tab.add(jackHole);
  side(new THREE.BoxGeometry(0.6, 5.2, 8.2), mat.red, 0.1, 4.6, -14.7);
  side(new THREE.BoxGeometry(0.6, 3.0, 6.6), mat.dark, 0.14, 4.3, -14.7);

  const labelPx = 30;
  const labels = portLabelCanvas(labelPx, [
    { text: 'USB-A', at: 24.9, size: 1.5 },
    { text: 'USB-C', at: 40.4, size: 1.5 },
    { text: 'HEADSET', at: 51.5, size: 1.05 },
    { text: 'PORT.A', at: 65.3, size: 1.05 },
  ], 80, 2.2);
  const labelTex = tex(labels);
  const labelMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 2.2),
    new THREE.MeshStandardMaterial({ map: labelTex, transparent: true, roughness: 0.6, depthWrite: false }),
  );
  labelMesh.rotation.y = -Math.PI / 2;
  labelMesh.position.set(edgeX - 0.02, 9.6, -40);
  tab.add(labelMesh);

  // Right edge: the slanted vent slots.
  for (let i = 0; i < 6; i++) {
    const v = new THREE.Mesh(slab(rr(7.2, 1.5, 0.75), 0.4, 0), mat.dark);
    v.rotation.set(0.62, 0, -Math.PI / 2);
    v.position.set(TAB_W / 2 - 0.18, 5.6, -66 + i * 8.2);
    tab.add(v);
  }

  // -------------------------------------------------------- keyboard ----
  const kb = new THREE.Group();
  kb.name = 'tab5-keyboard';
  root.add(kb);
  const kx = (x) => x - KB_W / 2; // keyboard drawing x -> world x
  // The Tab5 sits in the keyboard's upper edge: the edge follows the Tab5's
  // lower edge at `gap`, and at each end an ear rises into the space the
  // Tab5's rounded corner leaves, so that the two sides run on in one line.
  const gap = 0.15;
  const tabEdge = -0.25; // the Tab5 shell's lower edge (z)
  const top = tabEdge + gap; // the keyboard's upper edge (z)
  add(
    slab(rr(KB_W, KB_D - top, { tl: 0.6, tr: 0.6, bl: 4.2, br: 4.2 }), KB_H, 0.75),
    mat.kb, 0, 0, top + (KB_D - top) / 2, kb,
  );
  {
    const R = TAB_R + gap; // the ear's hollow, around the centre of the Tab5's corner
    const cx = KB_W / 2 - TAB_R;
    const cz = tabEdge - TAB_R;
    const a1 = Math.acos((TAB_R - 0.7) / R); // the ear ends where it is 0.7 wide
    const ear = new THREE.Shape(); // in (x, -z), for the right-hand end
    ear.moveTo(cx - 0.6, -(top + 0.8));
    ear.lineTo(KB_W / 2, -(top + 0.8));
    ear.lineTo(KB_W / 2, -(cz + R * Math.sin(a1)));
    ear.lineTo(cx + R * Math.cos(a1), -(cz + R * Math.sin(a1)));
    ear.absarc(cx, -cz, R, -a1, -Math.PI / 2, true);
    ear.lineTo(cx - 0.6, -top);
    for (const sx of [-1, 1]) {
      const g = slab(ear, KB_H, 0.3, 24);
      if (sx < 0) {
        g.scale(-1, 1, 1);
        flipWinding(g);
      }
      add(g, mat.kb, 0, 0, 0, kb);
    }
  }
  // Three slots in the front face.
  for (const [sxm, len] of [[-38, 13], [0, 8], [38, 13]]) {
    add(new THREE.BoxGeometry(len, 0.9, 0.3), mat.dark, sxm, 6.2, KB_D - 0.1, kb, false);
  }

  // Legend strips.
  const stripPx = 36;
  for (let r = 0; r < 5; r++) {
    const t = tex(stripCanvas(r, stripPx));
    const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.58, metalness: 0 });
    const s = add(flat(STRIP_X1 - STRIP_X0, STRIP_H), m, kx((STRIP_X0 + STRIP_X1) / 2), KB_H + 0.02, STRIP_Z[r], kb, false);
    s.material.polygonOffset = true;
    s.material.polygonOffsetFactor = -2;
    s.material.polygonOffsetUnits = -2;
  }

  // Keys: each cap sits in a shallow dark well and travels 0.7 mm.
  const capGeo = slab(rr(KEY_W, KEY_D, 1.55), KEY_RISE + 1.4, 0.5, 10);
  const wellGeo = flat(KEY_W + 0.55, KEY_D + 0.55);
  const keys = new Map();
  for (const [id, k] of KEYS) {
    const well = add(wellGeo, mat.well, kx(k.x), KB_H + 0.012, k.z, kb, false);
    well.material.polygonOffset = true;
    well.material.polygonOffsetFactor = -1;
    well.material.polygonOffsetUnits = -1;
    const cap = add(capGeo, mat.key, kx(k.x), KB_H - 1.4, k.z, kb);
    cap.userData.restY = KB_H - 1.4;
    keys.set(id, cap);
  }

  // The two RGB LEDs behind smoked windows.
  const leds = LEDS.map((p) => {
    const m = new THREE.MeshStandardMaterial({
      color: 0x38393c, roughness: 0.35, emissive: 0x000000, emissiveIntensity: 1,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    add(flat(3.3, 1.55), m, kx(p.x), KB_H + 0.02, p.z, kb, false);
    return m;
  });

  return { root, tab, kb, keys, leds, screen, screenCanvas, screenTexture, screenMaterial, materials: mat };
}

// Panel pixel (x, y) -> world position on the glass.
export function panelToWorld(px, py, out = new THREE.Vector3()) {
  return out.set(
    DISPLAY.cx - DISPLAY.w / 2 + (px / PANEL_W) * DISPLAY.w,
    TAB_H + 0.02,
    DISPLAY.cz - DISPLAY.d / 2 + (py / PANEL_H) * DISPLAY.d,
  );
}
