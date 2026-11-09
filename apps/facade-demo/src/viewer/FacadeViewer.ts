// three.js viewer: day/night cycle (Preetham sky with the photo's clouds, sun + moon, interior lights at night),
// HDR for reflections (rotated to the sun), ambient occlusion (GTAO), level street-level camera with a shift lens.
import * as THREE from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Catalog, Glass, Inputs } from "../core/types";
import type { Layout } from "../core/layout";
import type { Result } from "../core/rules";
import { buildBuilding, type Mats } from "./building";
import { sectionGeometry } from "./sections";
import { SkyDome } from "./sky";
import { daylight, type Daylight } from "./daylight";

const SKY = "hdri/kloofendal_48d_partly_cloudy_puresky";
const HDRI_URL = SKY + "_2k.hdr";     // lighting + reflections
const CLOUDS_URL = SKY + "_bg.jpg";   // the photo's clouds, laid over the procedural sky (8192 x 4096)
const HORIZON_GAP = THREE.MathUtils.degToRad(1.5);  // bottom edge of the frame stays this far above the horizon
const MAX_TOP = THREE.MathUtils.degToRad(38);       // highest the frame may reach (limits shift-lens stretching)
const MAX_VFOV = 28, MAX_HFOV = 50;   // a longer lens: little wide-angle stretching at the frame edges
const SKY_EXPOSURE = 0.55;            // Preetham output -> our exposure
const azimuth = (v: { x: number; z: number }) => Math.atan2(v.x, v.z);

/** subtle large-scale colour / roughness variation, so flat painted surfaces don't read as CG */
function noiseTexture(seed: number, lo: number, hi: number): THREE.CanvasTexture {
  const N = 256, c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d")!, img = g.createImageData(N, N);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  // a few octaves of value noise
  const oct = [4, 16, 64].map(k => Array.from({ length: k * k }, rnd));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0, w = 0;
    [4, 16, 64].forEach((k, o) => {
      const fx = (x / N) * k, fy = (y / N) * k, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const at = (i: number, j: number) => oct[o][((j + k) % k) * k + ((i + k) % k)];
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx, b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
      const amp = 1 / (o + 1); v += (a + (b - a) * ty) * amp; w += amp;
    });
    const q = Math.round((lo + (hi - lo) * (v / w)) * 255), i = (y * N + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = q; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function perforatedTexture(): THREE.CanvasTexture {
  // perforated metal fascia: round holes on a staggered 12 mm grid (texture tiles every 0.25 m)
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, 128, 128);
  g.fillStyle = "#000";
  for (let y = 0; y < 128; y += 8) for (let x = (y / 8) % 2 ? 4 : 0; x < 132; x += 8) { g.beginPath(); g.arc(x, y, 2.3, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 4);
  t.anisotropy = 8;
  return t;
}

/** direction of the brightest texel of an equirectangular HDR (the sun), in three.js's mapping */
function findSun(tex: THREE.DataTexture): THREE.Vector3 {
  const { width: w, height: h, data } = tex.image as { width: number; height: number; data: ArrayLike<number> };
  const half = tex.type === THREE.HalfFloatType;
  const val = (i: number) => (half ? THREE.DataUtils.fromHalfFloat(data[i]) : data[i]);
  const ch = data.length / (w * h);
  let best = -1, bi = 0;
  for (let y = 0; y < h / 2; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * ch, l = val(i) + val(i + 1) + val(i + 2);
    if (l > best) { best = l; bi = y * w + x; }
  }
  const u = (bi % w + 0.5) / w, v = 1 - (Math.floor(bi / w) + 0.5) / h; // texture v runs bottom-up
  const phi = (u - 0.5) * 2 * Math.PI, lat = (v - 0.5) * Math.PI;
  // three.js equirect lookup: u = atan(dir.z, dir.x) / 2π + 0.5, v = asin(dir.y) / π + 0.5
  return new THREE.Vector3(Math.cos(lat) * Math.cos(phi), Math.sin(lat), Math.cos(lat) * Math.sin(phi)).normalize();
}

export class FacadeViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(MAX_VFOV, 1, 0.5, 4000);
  private composer: EffectComposer;
  private gtao: GTAOPass;
  /** street camera: eye at 1.6 m, orbiting the arc centre, always level (verticals stay vertical).
   *  `lift` = elevation of the frame's bottom edge: looking up/down shifts the lens instead of tilting. */
  private cam = { yaw: 0, lift: HORIZON_GAP, dist: 40, head: 0 };
  private goal = { yaw: 0, lift: HORIZON_GAP, dist: 40 };
  private lim = { yaw: [0, 0], dist: [0, 0] };
  private sky = new SkyDome();
  private moon = new THREE.DirectionalLight(0x9db4ff, 0);
  private hdrSun = new THREE.Vector3(0, 1, 0);
  private day: Daylight = daylight(14, 0);
  private glassData: Glass | null = null;
  private pivot = new THREE.Vector3();
  private off: () => void = () => {};
  private building: THREE.Group | null = null;
  private geoms = new Map<string, Record<string, THREE.BufferGeometry>>();
  private mats: Mats;
  private sun = new THREE.DirectionalLight(0xfff3e0, 2.2);
  private ro: ResizeObserver;
  private frameKey = "";
  private raf = 0;
  private sunDir = new THREE.Vector3(0.45, 0.65, 0.6).normalize();
  private lastLayout: Layout | null = null;

  constructor(private host: HTMLElement) {
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(r.domElement);

    this.off = this.bindInput(r.domElement);

    const fascia = perforatedTexture();
    const slabNoise = noiseTexture(7, 0.9, 1.0), slabRough = noiseTexture(11, 0.7, 0.95);
    slabNoise.colorSpace = THREE.SRGBColorSpace;
    for (const t of [slabNoise, slabRough]) t.repeat.set(0.08, 0.08);   // slab UVs are in metres
    const coat = new THREE.MeshStandardMaterial({ color: 0x2f3236, metalness: 0.55, roughness: 0.42, name: "coating" });
    this.mats = {
      profile: {
        aluminium: coat,
        polyamide: new THREE.MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.7, name: "polyamide" }),
        insulation: new THREE.MeshStandardMaterial({ color: 0xd8c48a, roughness: 0.95, name: "insulation" }),
      },
      // physical glass: transmission shows the interior, Fresnel + the coating's light reflection mirror the sky
      glass: new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0, transmission: 1, thickness: 0, ior: 1.52, specularIntensity: 1, name: "glass" }),
      slab: new THREE.MeshStandardMaterial({ color: 0xebe8e2, roughness: 1, map: slabNoise, roughnessMap: slabRough, name: "slab" }),
      // interior: image-based light has no occlusion, so indoor surfaces get a fraction of the sky light
      // (a real interior is several times darker than the sky; that contrast is what makes glass reflections read)
      blind: new THREE.MeshStandardMaterial({ color: 0x8e8981, roughness: 1, envMapIntensity: 0.25, name: "roller-blind" }),
      ceiling: new THREE.MeshStandardMaterial({ color: 0xd6d4cf, roughness: 1, envMapIntensity: 0.12, side: THREE.DoubleSide, name: "ceiling" }),
      fascia: new THREE.MeshStandardMaterial({ color: 0xeeeeea, metalness: 0.35, roughness: 0.45, alphaMap: fascia, alphaTest: 0.5, side: THREE.DoubleSide, name: "fascia" }),
      balustrade: new THREE.MeshPhysicalMaterial({ color: 0xe4f0ee, roughness: 0, transmission: 1, thickness: 0, ior: 1.52, side: THREE.DoubleSide, name: "balustrade" }),
      light: new THREE.MeshBasicMaterial({ color: 0xfff1d6, name: "ceiling-light" }),
      core: new THREE.MeshStandardMaterial({ color: 0x5a524a, roughness: 0.9, envMapIntensity: 0.15, name: "interior" }),
      cap: coat,
      joint: new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.6, name: "silicone" }),
    };

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);
    this.moon.position.set(-0.4, 0.8, 0.45).multiplyScalar(100);
    this.scene.add(this.moon, this.sky.mesh);

    // HDR: reflections + ambient light; rotated so its sun sits where the time of day puts the sun
    new HDRLoader().load(HDRI_URL, tex => {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      this.scene.environment = tex;
      this.hdrSun.copy(findSun(tex));
      this.applyDaylight();
    });
    // real clouds for the procedural sky
    if (r.capabilities.maxTextureSize >= 8192) new THREE.TextureLoader().load(CLOUDS_URL, t => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = r.capabilities.getMaxAnisotropy();
      this.sky.setClouds(t);
    });

    // post: render (MSAA, half float) -> ambient occlusion -> tone mapping + sRGB
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 1, 1);
    this.gtao.updateGtaoMaterial({ radius: 0.9, distanceExponent: 1.5, thickness: 1.5, scale: 1.2, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    this.gtao.blendIntensity = 0.9;
    this.composer.addPass(this.gtao);
    this.composer.addPass(new OutputPass());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.applyDaylight();
    const loop = () => { this.raf = requestAnimationFrame(loop); this.step(); this.composer.render(); };
    loop();
  }

  setCatalog(cat: Catalog) {
    for (const [key, p] of Object.entries(cat.profiles)) {
      const parts: Record<string, THREE.BufferGeometry> = {};
      for (const [mat, rings] of Object.entries(p.section)) if (rings.length) parts[mat] = sectionGeometry(rings);
      this.geoms.set(key, parts);
    }
  }

  update(cat: Catalog, inp: Inputs, lay: Layout, res: Result) {
    (this.mats.profile.aluminium as THREE.MeshStandardMaterial).color.set(inp.coating);
    this.applyGlass(res.glass);
    if (this.building) {
      this.scene.remove(this.building);
      this.building.traverse(o => { if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh && this.isShared(o.geometry))) o.geometry.dispose(); });
    }
    this.building = buildBuilding(cat, inp, lay, res, this.geoms, this.mats);
    this.scene.add(this.building);
    this.frame(lay);
  }

  private isShared(g: THREE.BufferGeometry) {
    for (const parts of this.geoms.values()) if (Object.values(parts).includes(g)) return true;
    return false;
  }

  private applyGlass(g: Glass | null = this.glassData) {
    if (!g) return;
    this.glassData = g;
    const m = this.mats.glass as THREE.MeshPhysicalMaterial;
    const rgb = (c: number[] | null | undefined, d: number[]) => {
      const v = (c ?? d).map(x => x / 255), k = Math.max(...v, 1e-3);
      return new THREE.Color().setRGB(v[0] / k, v[1] / k, v[2] / k, THREE.SRGBColorSpace);
    };
    // transmitted light: the glass's transmission colour x its light transmission x the indoor/outdoor ratio
    // (by day a lit interior is several times darker than the sky; at night it is the brightest thing around)
    m.color.copy(rgb(g.transmission_rgb, [200, 210, 210])).multiplyScalar((g.light_transmission_pct / 100) * this.day.interior);
    // reflectance at normal incidence = the coating's outside light reflection (F0 = 0.04 x specularColor)
    m.specularColor.copy(rgb(g.reflection_rgb, [90, 100, 100])).multiplyScalar(Math.max(g.light_reflection_out_pct, 4) / 100 / 0.04);
  }

  /** time of day (0..24 h) and site orientation (degrees); see daylight.ts */
  setDaylight(hour: number, north: number) {
    this.day = daylight(hour, north);
    this.applyDaylight();
  }

  private applyDaylight() {
    const d = this.day;
    this.sunDir.set(...d.sun).normalize();
    // sun
    this.sun.color.setRGB(...d.sunColor);
    this.sun.intensity = d.sunIntensity;
    this.sun.castShadow = d.sunIntensity > 0.01;
    this.moon.intensity = d.moon;
    // reflections: rotate the HDR about +y so its own sun lines up with the sun's azimuth
    const theta = azimuth(this.sunDir) - azimuth(this.hdrSun);
    this.scene.environmentRotation.set(0, theta, 0);
    this.scene.environmentIntensity = d.env;
    // sky: Preetham follows the sun; clouds are looked up with the same rotation as the HDR
    const u = this.sky.uniforms;
    (u.sunPosition.value as THREE.Vector3).copy(this.sunDir);
    u.turbidity.value = 2.5 + 5 * d.golden;
    u.rayleigh.value = 1 + 1.5 * d.golden;
    u.skyExposure.value = SKY_EXPOSURE;
    u.night.value = d.night;
    (u.cloudLight.value as THREE.Vector3).set(...d.cloud);
    (u.cloudRot.value as THREE.Matrix3).setFromMatrix4(new THREE.Matrix4().makeRotationY(-theta));
    this.renderer.toneMappingExposure = d.exposure;
    // interior lights come on towards the evening
    const warm = new THREE.Color(1, 0.82, 0.6);
    (this.mats.ceiling as THREE.MeshStandardMaterial).emissive.copy(warm).multiplyScalar(0.3 * d.glow);
    (this.mats.blind as THREE.MeshStandardMaterial).emissive.copy(warm).multiplyScalar(0.12 * d.glow);
    (this.mats.core as THREE.MeshStandardMaterial).emissive.copy(warm).multiplyScalar(0.04 * d.glow);
    (this.mats.light as THREE.MeshBasicMaterial).color.setRGB(1, 0.94, 0.84).multiplyScalar(1 + 3 * d.glow);
    this.applyGlass();
    if (this.lastLayout) this.placeSun(this.lastLayout);
  }

  /** directional light along the sun, shadow frustum sized to the building */
  private placeSun(lay: Layout) {
    const { ls, r } = lay.plan, H = lay.height;
    const span = Math.max(ls + 2 * r, H) * 0.9;
    const c = new THREE.Vector3(ls * 0.5 + r * 0.5, H * 0.4, 0);
    this.sun.position.copy(c).addScaledVector(this.sunDir, span * 2);
    this.sun.target.position.copy(c);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -span; sc.right = sc.top = span; sc.near = 1; sc.far = span * 4;
    sc.updateProjectionMatrix();
  }

  /** Camera at street level near the arc end, building on the left and sky on the right (like the reference).
   *  Yaw / lift / distance are limited around that view; the frame never dips below the horizon. */
  private frame(lay: Layout, force = false) {
    this.lastLayout = lay;
    const { ls, r } = lay.plan, H = lay.height;
    const key = `${ls.toFixed(1)}|${r.toFixed(1)}|${H.toFixed(1)}`;
    this.placeSun(lay);
    if (key === this.frameKey && !force) return;
    this.frameKey = key;
    const d = Math.max(H * 2.1, 48);                       // far enough for the longer lens
    this.pivot.set(ls, 0, 0);
    const px = r * 0.55, pz = r + d;                       // camera relative to the arc centre
    const yaw0 = Math.atan2(px, pz), dist = Math.hypot(px, pz);
    const yaw = yaw0 + 0.55;                               // swing round towards the arc end
    const look = Math.atan2(r * 0.45 - d * 0.06, 2 - d);   // heading towards the arc corner
    this.cam = { yaw, lift: HORIZON_GAP, dist, head: look - (yaw0 + Math.PI) };
    this.goal = { yaw, lift: HORIZON_GAP, dist };
    this.lim = { yaw: [yaw0 - 0.4, yaw0 + 0.8], dist: [dist * 0.6, dist * 1.5] };
  }

  /** highest allowed lift for the current lens: the frame top stays below MAX_TOP (shift-lens stretching)
   *  and no higher than a little above the roof */
  private maxLift() {
    const span = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const lay = this.lastLayout;
    const roof = lay ? Math.atan((lay.height + 3 - 1.6) / Math.max(this.cam.dist - lay.plan.r, 5)) : MAX_TOP;
    return Math.max(HORIZON_GAP, Math.atan(Math.tan(Math.min(MAX_TOP, roof)) - span));
  }

  /** Shift lens on a level camera: the frame spans elevations [lift, atan(tan(lift) + 2 tan(fov/2))].
   *  The camera never tilts, so vertical lines stay vertical and the ground never appears. */
  private shiftLens(lift: number) {
    const cam = this.camera, v = THREE.MathUtils.degToRad(cam.fov / 2);
    const tb = Math.tan(lift), tt = tb + 2 * Math.tan(v);
    const n = cam.near, hw = n * Math.tan(v) * cam.aspect;
    cam.projectionMatrix.makePerspective(-hw, hw, n * tt, n * tb, n, cam.far);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  }

  private step() {
    const k = 0.12, c = this.cam, g = this.goal;
    g.lift = THREE.MathUtils.clamp(g.lift, HORIZON_GAP, this.maxLift());
    c.yaw += (g.yaw - c.yaw) * k; c.lift += (g.lift - c.lift) * k; c.dist += (g.dist - c.dist) * k;
    const pos = new THREE.Vector3(Math.sin(c.yaw), 0, Math.cos(c.yaw)).multiplyScalar(c.dist).add(this.pivot).setY(1.6);
    const h = c.yaw + Math.PI + c.head;
    this.camera.position.copy(pos);
    this.camera.lookAt(pos.clone().add(new THREE.Vector3(Math.sin(h), 0, Math.cos(h))));
    this.shiftLens(c.lift);
    this.sky.mesh.position.copy(pos);   // sky centred on the eye: no parallax on the clouds
  }

  private bindInput(el: HTMLElement) {
    el.style.touchAction = "none";
    const clamp = () => {
      const g = this.goal, l = this.lim;
      g.yaw = THREE.MathUtils.clamp(g.yaw, l.yaw[0], l.yaw[1]);
            g.dist = THREE.MathUtils.clamp(g.dist, l.dist[0], l.dist[1]);
    };
    let drag: { x: number; y: number; id: number } | null = null;
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; el.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      this.goal.yaw -= (e.clientX - drag.x) * 0.004;
      this.goal.lift += (e.clientY - drag.y) * 0.002;      // drag down = look further up the building (lens shift)
      drag.x = e.clientX; drag.y = e.clientY;
      clamp();
    };
    const up = () => { drag = null; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); this.goal.dist *= 1 + Math.sign(e.deltaY) * 0.08; clamp(); };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); el.removeEventListener("wheel", wheel);
    };
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // cap the horizontal field of view too, so wide windows don't turn into a wide-angle lens
    const hcap = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(MAX_HFOV / 2)) / this.camera.aspect));
    this.camera.fov = Math.min(MAX_VFOV, hcap);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.off();
    this.gtao.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
