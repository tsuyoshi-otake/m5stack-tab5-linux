// studio.js -- the set the device is filmed on and the renderer that films it.
//
// One video frame is the average of `spp` renders of the scene.  Every one of
// them moves three things by a little: the pixel grid (anti-aliasing), the
// point on the lens the picture is taken through (depth of field), and the
// point on the key light the shadows are cast from (soft shadows); the camera
// itself moves along its path during the exposure (motion blur).  The average
// is kept in linear light, gets a bloom for the glow of the panel, and is then
// tone mapped, so highlights roll off as they do in a photograph.
//
// Scene units are millimetres.
import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

function halton(i, b) {
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}

// Unit square -> unit disc, keeping the stratification (Shirley's mapping).
function toDisc(u, v) {
  const a = 2 * u - 1;
  const b = 2 * v - 1;
  if (a === 0 && b === 0) return [0, 0];
  let r;
  let phi;
  if (Math.abs(a) > Math.abs(b)) {
    r = a;
    phi = (Math.PI / 4) * (b / a);
  } else {
    r = b;
    phi = Math.PI / 2 - (Math.PI / 4) * (a / b);
  }
  return [r * Math.cos(phi), r * Math.sin(phi)];
}

function noiseCanvas(size, seed, contrast, blur) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  let s = seed >>> 0;
  for (let i = 0; i < size * size; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const v = 128 + (s / 4294967296 - 0.5) * 255 * contrast;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  if (!blur) return c;
  const c2 = document.createElement('canvas');
  c2.width = size;
  c2.height = size;
  const x2 = c2.getContext('2d');
  x2.filter = `blur(${blur}px)`;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) x2.drawImage(c, dx * size, dy * size);
  return c2;
}

// The light the device is seen in: softboxes in a dark room, as an
// environment map.  Positions in metres around the device at the origin.
function buildEnvironment(renderer) {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x010102);
  const box = (w, h, rgb, power, pos, gradient = null) => {
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false });
    mat.color.setRGB(rgb[0] * power, rgb[1] * power, rgb[2] * power);
    if (gradient) {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const g = c.getContext('2d');
      // 'radial': bright centre; 'up': bright at the lower edge, fading upward
      const gr = gradient === 'radial'
        ? g.createRadialGradient(32, 32, 2, 32, 32, 32)
        : g.createLinearGradient(0, 64, 0, 0);
      gr.addColorStop(0, '#ffffff');
      gr.addColorStop(1, gradient === 'radial' ? '#000000' : '#2a2a2a');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
      mat.map = new THREE.CanvasTexture(c);
    }
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  const warm = [1.0, 0.96, 0.9];
  const cool = [0.86, 0.93, 1.0];
  box(3.4, 3.0, warm, 7.5, [-3.6, 3.4, 2.4]); // key, upper left front
  box(2.6, 3.2, cool, 1.5, [4.0, 1.9, 1.2]); // fill, right
  box(7.5, 1.3, [1, 1, 1], 2.6, [0.3, 2.85, -4.8], 'up'); // strip behind, crisp lower edge: the sweep in the glass
  box(1.6, 1.6, cool, 2.0, [3.2, 3.6, -2.6]); // kicker, upper right back
  box(9.0, 9.0, [1, 1, 1], 0.12, [0, 5.5, 0], 'radial'); // the ceiling, barely lit
  box(8.0, 2.4, warm, 0.18, [0, 0.9, 5.5]); // the room behind the camera
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.012, 0.1, 100);
  pmrem.dispose();
  return rt.texture;
}

function contactShadowTexture() {
  // The darkening right under and around the device that an environment map
  // cannot give.  512 px for a 256 x 276 mm patch.
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 552;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const mm = 2;
  const draw = (blur, alpha, grow) => {
    g.filter = `blur(${blur}px)`;
    g.fillStyle = `rgba(0,0,0,${alpha})`;
    g.beginPath();
    g.roundRect((128 - 64 - grow) * mm, (138 - 69 - grow) * mm, (128 + 2 * grow) * mm, (138 + 2 * grow) * mm, (5 + grow) * mm);
    g.fill();
  };
  draw(26, 0.42, 2);
  draw(7, 0.5, -0.5);
  draw(2.5, 0.45, -1.2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    exposure: { value: 1 },
    vignette: { value: 0.35 },
    grain: { value: 0.012 },
    seed: { value: 0 },
    fade: { value: 1 },
    aspect: { value: 16 / 9 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float exposure, vignette, grain, seed, fade, aspect;
    varying vec2 vUv;

    // Khronos PBR Neutral: keeps the hue and saturation of colours below the
    // shoulder, so the amber of the console stays the amber of the panel.
    vec3 neutral(vec3 color) {
      const float startCompression = 0.8 - 0.04;
      const float desaturation = 0.15;
      float x = min(color.r, min(color.g, color.b));
      float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= offset;
      float peak = max(color.r, max(color.g, color.b));
      if (peak < startCompression) return color;
      float d = 1.0 - startCompression;
      float newPeak = 1.0 - d * d / (peak + d - startCompression);
      color *= newPeak / peak;
      float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
      return mix(color, vec3(newPeak), g);
    }
    vec3 oetf(vec3 c) {
      return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    }
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb * exposure;
      vec2 q = (vUv - 0.5) * vec2(aspect, 1.0);
      float v = smoothstep(0.35, 1.15, length(q));
      c *= 1.0 - vignette * v;
      c = neutral(c);
      // a slight S-curve, the contrast a camera profile adds
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
      c = oetf(clamp(c, 0.0, 1.0));
      float n = hash(gl_FragCoord.xy + seed * 61.7) + hash(gl_FragCoord.yx + seed * 17.3) - 1.0;
      c += n * grain * (1.0 - 0.6 * dot(c, vec3(0.299, 0.587, 0.114)));
      gl_FragColor = vec4(c * fade, 1.0);
    }
  `,
};

export class Studio {
  constructor(canvas, { width = 1920, height = 1080, spp = 16 } = {}) {
    this.width = width;
    this.height = height;
    this.spp = spp;
    const renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the final pass encodes
    renderer.setClearColor(0x000000, 1);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x030304);
    scene.environment = buildEnvironment(renderer);
    scene.environmentIntensity = 0.62;
    this.scene = scene;

    this.camera = new THREE.PerspectiveCamera(26, width / height, 10, 6000);

    // The desk: a dark matte mat with a fine grain, lit as a pool of light.
    const grain = new THREE.CanvasTexture(noiseCanvas(512, 3, 0.9, 0.7));
    grain.wrapS = THREE.RepeatWrapping;
    grain.wrapT = THREE.RepeatWrapping;
    grain.repeat.set(60, 60);
    grain.anisotropy = 8;
    const desk = new THREE.Mesh(
      new THREE.PlaneGeometry(4000, 4000),
      new THREE.MeshStandardMaterial({
        color: 0x4b4c51, roughness: 0.93, metalness: 0, bumpMap: grain, bumpScale: 0.5,
        envMapIntensity: 0.3,
      }),
    );
    desk.rotation.x = -Math.PI / 2;
    desk.receiveShadow = true;
    scene.add(desk);
    this.desk = desk;

    const contact = new THREE.Mesh(
      new THREE.PlaneGeometry(256, 276),
      new THREE.MeshBasicMaterial({
        map: contactShadowTexture(), transparent: true, depthWrite: false, toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      }),
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(0, 0.02, -11.025);
    contact.renderOrder = 1;
    scene.add(contact);

    // Key light: a softbox upper left in front, the one that casts shadows.
    const key = new THREE.SpotLight(0xfff4e6, 3.1, 0, 0.36, 0.85, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 300;
    key.shadow.camera.far = 1400;
    key.shadow.bias = -0.00035;
    key.shadow.normalBias = 0.12;
    key.shadow.radius = 2.2;
    key.target.position.set(0, 0, -8);
    scene.add(key, key.target);
    this.key = key;
    this.keyHome = new THREE.Vector3(-330, 640, 330);
    this.keySize = 190; // radius of the softbox the shadows come from

    // Rim light from behind on the right: edges of the keys and of the shell.
    const rim = new THREE.DirectionalLight(0xdfe9ff, 0.5);
    rim.position.set(380, 300, -520);
    rim.target.position.set(0, 0, 0);
    scene.add(rim, rim.target);
    this.rim = rim;

    // Render targets: one sample, and the running sum of the samples.
    const rtOpts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace };
    this.sampleRT = new THREE.WebGLRenderTarget(width, height, { ...rtOpts, depthBuffer: true, samples: 0 });
    this.accumRT = new THREE.WebGLRenderTarget(width, height, { ...rtOpts, type: THREE.FloatType, depthBuffer: false });
    this.addQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, weight: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D tDiffuse; uniform float weight; varying vec2 vUv;' +
        ' void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb * weight, 1.0); }',
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      depthTest: false, depthWrite: false,
    }));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.2, 0.55, 0.92);
    this.finalQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(FinalShader.uniforms),
      vertexShader: FinalShader.vertexShader,
      fragmentShader: FinalShader.fragmentShader,
      depthTest: false, depthWrite: false,
    }));
    this.finalQuad.material.uniforms.aspect.value = width / height;

    // Per-sample offsets: the same set for every frame, so a still scene is
    // the same picture in every frame and nothing shimmers.
    this.setSamples(spp);
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._v = new THREE.Vector3();
  }

  setSamples(spp) {
    this.offsets = [];
    for (let k = 0; k < spp; k++) {
      const i = k + 1;
      this.offsets.push({
        px: halton(i, 2) - 0.5,
        py: halton(i, 3) - 0.5,
        lens: toDisc(halton(i, 5), halton(i, 7)),
        light: toDisc((k + 0.5) / spp, halton(i, 11)),
        time: (k + 0.5) / spp - 0.5,
      });
    }
  }

  // Places the camera for pose `p`:
  //   target [x,y,z], dist, az (deg, 0 = in front, + = to the right), el (deg
  //   above the desk), fov, shift [x,y] (fraction of the frame the picture is
  //   moved right/down), focus [x,y,z], aperture (lens radius, mm)
  placeCamera(p, o) {
    const cam = this.camera;
    const az = THREE.MathUtils.degToRad(p.az);
    const el = THREE.MathUtils.degToRad(p.el);
    const tx = p.target[0];
    const ty = p.target[1];
    const tz = p.target[2];
    cam.position.set(
      tx + p.dist * Math.sin(az) * Math.cos(el),
      ty + p.dist * Math.sin(el),
      tz + p.dist * Math.cos(az) * Math.cos(el),
    );
    cam.up.set(0, 1, 0);
    cam.lookAt(tx, ty, tz);
    if (p.roll) cam.rotateZ(THREE.MathUtils.degToRad(p.roll));
    cam.fov = p.fov;
    cam.updateMatrixWorld(true);
    const e = cam.matrixWorld.elements;
    this._right.set(e[0], e[1], e[2]);
    this._up.set(e[4], e[5], e[6]);
    this._fwd.set(-e[8], -e[9], -e[10]);
    const focus = p.focus ?? p.target;
    const focusDist = Math.max(
      20,
      this._v.set(focus[0], focus[1], focus[2]).sub(cam.position).dot(this._fwd),
    );
    const fpx = this.height / 2 / Math.tan(THREE.MathUtils.degToRad(p.fov) / 2);
    const lx = o.lens[0] * (p.aperture ?? 0);
    const ly = o.lens[1] * (p.aperture ?? 0);
    cam.position.addScaledVector(this._right, lx).addScaledVector(this._up, ly);
    // Shift the picture so the plane of focus stays where it was: a thin lens.
    const sx = -(p.shift?.[0] ?? 0) * this.width + o.px - (lx * fpx) / focusDist;
    const sy = -(p.shift?.[1] ?? 0) * this.height + o.py + (ly * fpx) / focusDist;
    cam.setViewOffset(this.width, this.height, sx, sy, this.width, this.height);
    cam.updateMatrixWorld(true);
  }

  // frame: { poseAt(dtFrames) -> pose, look: {exposure, fade, bloom}, seed }
  render(frame) {
    const r = this.renderer;
    if (frame.spp && frame.spp !== this.offsets.length) this.setSamples(frame.spp);
    const n = this.offsets.length;
    r.setRenderTarget(this.accumRT);
    r.setClearColor(0x000000, 1);
    r.clear();
    const basis = this._basis ?? (this._basis = this.lightBasis());
    for (let k = 0; k < n; k++) {
      const o = this.offsets[k];
      this.placeCamera(frame.poseAt(o.time * (frame.shutter ?? 0.5)), o);
      this.key.position.copy(this.keyHome)
        .addScaledVector(basis.u, o.light[0] * this.keySize)
        .addScaledVector(basis.v, o.light[1] * this.keySize);
      r.setRenderTarget(this.sampleRT);
      r.clear();
      r.render(this.scene, this.camera);
      this.addQuad.material.uniforms.tDiffuse.value = this.sampleRT.texture;
      this.addQuad.material.uniforms.weight.value = 1 / n;
      r.setRenderTarget(this.accumRT);
      const auto = r.autoClear;
      r.autoClear = false;
      this.addQuad.render(r);
      r.autoClear = auto;
    }
    const look = frame.look ?? {};
    if ((look.bloom ?? 0.2) > 0) {
      this.bloom.strength = look.bloom ?? 0.2;
      this.bloom.render(r, null, this.accumRT, 0, false);
    }
    const u = this.finalQuad.material.uniforms;
    u.tDiffuse.value = this.accumRT.texture;
    u.exposure.value = look.exposure ?? 1;
    u.fade.value = look.fade ?? 1;
    u.seed.value = frame.seed ?? 0;
    r.setRenderTarget(null);
    r.setClearColor(0x000000, 1);
    r.clear();
    this.finalQuad.render(r);
  }

  lightBasis() {
    const dir = this.keyHome.clone().sub(this.key.target.position).normalize();
    const u = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const v = dir.clone().cross(u).normalize();
    return { u, v };
  }
}
