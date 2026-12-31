// The floor map in 3D, loaded only when someone asks for it: walls, estantes with a photo per product, and walking.
// It draws what the map and the sorting say; sizes are estimates. Photos come packed in public/mapa-3d (scripts/fotos3d.py).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { LayoutItem } from '../../../supabase/functions/_shared/layout';
import { contentOf, type Contents } from './contents';
import { nameOf } from './draw';
import { rowOf } from './edit';
import { facesOf, facing, frontOf, heightOf, wallParts, type Face } from './front';

export type View = 'all' | 'top' | 'walk';
export interface Scene {
  /** id: the place. product: 'level title|product id'. fly: move the camera to it (never while walking). */
  select(id: string | null, product: string | null, fly: boolean): void;
  view(v: View): void;
  dispose(): void;
}
interface Options {
  items: readonly LayoutItem[];
  all: Contents;
  onPick(id: string, product: string | null): void;
  onWalk(walking: boolean): void;
  onError(message: string): void;
}
type Photo = [sheet: number, x: number, y: number, w: number, h: number, color: string];
interface Photos { size: number; sheets: number; photos: Record<string, Photo> }

interface Place { i: LayoutItem; up: boolean; L: number; D: number; count: number; gap: number; nx: number; nz: number; cx: number; cz: number; free: number; top: number }
interface Box { place: Place; key: string; face: Face; level: number; color: string; sku: string | null }

const DIR = `${import.meta.env.BASE_URL}mapa-3d/`;
const BASE = 10; // cm from the floor to the first level
const EYES = 1.6;
const BODY = 0.17;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const coarse = () => matchMedia('(pointer:coarse)').matches;

let photos: Promise<Photos> | null = null;
const loadPhotos = () => (photos ??= fetch(`${DIR}fotos.json`).then((r) => {
  if (!r.ok) throw new Error(`fotos.json: ${r.status}`);
  return r.json() as Promise<Photos>;
}).catch((e) => { photos = null; throw e; }));

export async function createScene(stage: HTMLElement, o: Options): Promise<Scene> {
  THREE.ColorManagement.legacyMode = false;
  const [pics] = await Promise.all([
    loadPhotos().catch((e: Error): Photos => { console.error(e); o.onError('No se pudieron cargar las fotos.'); return { size: 1, sheets: 0, photos: {} }; }),
    document.fonts.load('800 64px "Plus Jakarta Sans"').catch(() => []),
  ]);
  const off = new AbortController();
  const listen = { signal: off.signal };
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(css('--c-surface'));
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Mapa en 3D. Arrastra para girarlo; con la rueda o dos dedos se acerca.');
  stage.prepend(canvas);
  scene.add(new THREE.HemisphereLight('#ffffff', '#b9c4c2', 0.85));
  const sun = new THREE.DirectionalLight('#ffffff', 0.45);
  sun.position.set(-8, 20, 14);
  scene.add(sun);

  const textures: THREE.Texture[] = [];
  let gone = false;
  let queued = false;
  const draw = () => {
    if (queued || gone) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (!gone && !stage.isConnected) dispose(); // the page changed
      if (!gone) renderer.render(scene, camera);
    });
  };

  // ───────────── building ─────────────
  const items = o.items;
  const paintOf = (color: string) => new THREE.MeshLambertMaterial({ color });
  const wall = paintOf('#c3cecc');
  const walls: { mesh: THREE.Mesh; h: number }[] = [];
  /** What stops someone walking, in meters: [x, z, X, Z]. */
  const solids: [number, number, number, number][] = [];
  const block = (x: number, z: number, w: number, d: number) => void solids.push([x / 100, z / 100, (x + w) / 100, (z + d) / 100]);
  const box = (x: number, z: number, w: number, d: number, y: number, h: number, m: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w / 100, h / 100, d / 100), m);
    mesh.position.set((x + w / 2) / 100, (y + h / 2) / 100, (z + d / 2) / 100);
    scene.add(mesh);
    return mesh;
  };
  const label = (text: string, size: number, color: string, x: number, y: number, z: number, bg?: string) => {
    const c = document.createElement('canvas');
    const g = c.getContext('2d')!;
    const font = '800 64px "Plus Jakarta Sans",system-ui,sans-serif';
    g.font = font;
    c.width = g.measureText(text).width + 44;
    c.height = 88;
    g.font = font;
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, 88); }
    g.fillStyle = color;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, c.width / 2, 47);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
    s.scale.set((size * c.width) / 88, size, 1);
    s.position.set(x / 100, y / 100, z / 100);
    scene.add(s);
  };
  const [ink, muted] = [css('--c-ink'), css('--c-muted')];
  const [floor, grey, steel, wood] = [paintOf('#ffffff'), paintOf('#dfe6e5'), paintOf('#aeb9b7'), paintOf('#d8d2c3')];
  const doors = items.filter((i) => i.k === 'door');
  let lift = 0;
  for (const r of items.filter((i) => i.k === 'room')) {
    lift += 0.02;
    box(r.x, r.y, r.w, r.h, lift - 2, 2, r.s === 'grey' ? grey : floor);
    if (/escalera/i.test(r.l ?? '')) {
      for (let k = 0; k < 6; k++) box(r.x + (k * r.w) / 6, r.y + 4, r.w / 6, r.h - 8, 0, 18 * (k + 1), steel);
      block(r.x, r.y, r.w, r.h);
      continue;
    }
    const H = r.s === 'thick' ? 130 : 110;
    for (const [horizontal, at] of [[true, r.y], [true, r.y + r.h], [false, r.x], [false, r.x + r.w]] as const) {
      for (const [p, q] of horizontal ? wallParts(true, at, r.x, r.x + r.w, doors) : wallParts(false, at, r.y, r.y + r.h, doors)) {
        const [x, z, w, d] = horizontal ? [p, at - 3, q - p, 6] : [at - 3, p, 6, q - p];
        walls.push({ mesh: box(x, z, w, d, 0, H, wall), h: H / 100 });
        block(x, z, w, d);
      }
    }
    if (r.l) label(r.l, 0.42, muted, r.x + r.w / 2, 150, r.y + r.h / 2);
  }
  for (const i of items.filter((x) => x.k === 'x')) {
    const l = i.l ?? '';
    const shelf = /rack|estante|rejas/i.test(l);
    box(i.x + 1, i.y + 1, i.w - 2, i.h - 2, 0, /tarima/i.test(l) ? 14 : shelf ? 180 : /cajas/i.test(l) ? 120 : 75, shelf ? steel : wood);
    block(i.x, i.y, i.w, i.h);
  }

  // ───────────── estantes, freezers and products ─────────────
  const places: Place[] = [];
  const boxes: Box[] = [];
  for (const i of items) {
    if (i.k !== 'rack' && i.k !== 'freezer') continue;
    const up = i.h >= i.w;
    const f = facing(i, items);
    const c = i.k === 'rack' ? contentOf(i, o.all) : null;
    const rows = c ? frontOf(c, false).filter((r) => r.level !== null && r.level <= 15) : [];
    const count = Math.max(4, ...rows.map((r) => r.level!));
    const gap = Math.max(26, Math.min(48, 215 / count));
    const p: Place = { i, up, L: up ? i.h : i.w, D: up ? i.w : i.h, count, gap, nx: up ? f.side : 0, nz: up ? 0 : f.side, cx: i.x + i.w / 2, cz: i.y + i.h / 2, free: f.free, top: i.k === 'freezer' ? 95 : BASE + gap * (count - 1) + 31 };
    places.push(p);
    block(i.x, i.y, i.w, i.h);
    for (const r of rows) {
      const w = (p.L - 4) / r.products.length;
      r.products.forEach((x, k) => {
        const pic = x.sku === null ? undefined : pics.photos[x.sku];
        for (const face of facesOf(2 + k * w, w, Math.min(gap - 4, heightOf(x.name)), pic ? pic[3] / pic[4] : 0.6)) {
          boxes.push({ place: p, key: `${r.title}|${x.id}`, face, level: r.level!, color: pic ? `#${pic[5]}` : '#cfd8d6', sku: x.sku });
        }
      });
    }
  }
  const byId = new Map(places.map((p) => [p.i.id, p]));
  const frames = places.filter((p) => p.i.k === 'rack');
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const m4 = new THREE.Matrix4();
  const still = new THREE.Quaternion();
  const put = (mesh: THREE.InstancedMesh, k: number, x: number, y: number, z: number, w: number, h: number, d: number) =>
    mesh.setMatrixAt(k, m4.compose(new THREE.Vector3(x / 100, y / 100, z / 100), still, new THREE.Vector3(w / 100, h / 100, d / 100)));
  const posts = new THREE.InstancedMesh(unit, paintOf('#c9bfa5'), frames.length * 4);
  const shelves = new THREE.InstancedMesh(unit, paintOf('#d9d0b8'), frames.reduce((n, p) => n + p.count, 0));
  const shelfOf: Place[] = [];
  const pickable = new Map<THREE.Object3D, (k: number) => [Place, string | null]>();
  frames.forEach((p, n) => {
    const H = p.top - 15;
    [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(([u, v], k) => put(posts, n * 4 + k, p.i.x + 2 + u! * (p.i.w - 4), H / 2, p.i.y + 2 + v! * (p.i.h - 4), 4, H, 4));
    for (let k = 0; k < p.count; k++) {
      put(shelves, shelfOf.length, p.cx, BASE + p.gap * k - 1.5, p.cz, p.i.w - 1, 3, p.i.h - 1);
      shelfOf.push(p);
    }
    label(nameOf(p.i), 0.17, ink, p.cx + (p.nx * p.D) / 2, p.top + 5, p.cz + (p.nz * p.D) / 2, 'rgba(255,255,255,.85)');
  });
  scene.add(posts, shelves);
  pickable.set(shelves, (k) => [shelfOf[k]!, null]);
  const [lid, body] = [paintOf('#ffffff'), paintOf('#e6ecee')];
  for (const p of places.filter((x) => x.i.k === 'freezer')) {
    const { x, y, w, h } = p.i;
    const mesh = box(x + 1, y + 1, w - 2, h - 2, 0, 82, body);
    box(x, y, w, h, 82, 6, lid);
    pickable.set(mesh, () => [p, null]);
    label(nameOf(p.i), 0.24, ink, p.cx, 115, p.cz);
  }
  // Each aisle's letter, over its top end
  const ends = new Map<string, Place>();
  for (const p of frames) {
    const row = rowOf(p.i);
    if (row === null) continue;
    const key = `${row}|${p.i.t ?? ''}`;
    if (!ends.has(key) || p.i.y < ends.get(key)!.i.y) ends.set(key, p);
  }
  for (const [key, p] of ends) label(key.split('|')[0]!, 0.6, ink, p.cx, 300, p.i.y - 10, '#ffffff');

  const turn = (p: Place, q = new THREE.Quaternion()) => q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(p.nx, p.nz));
  const at = (p: Place, level: number, x: number, h: number) => {
    const m = x - p.L / 2;
    return new THREE.Vector3((p.cx + p.nz * m) / 100, (BASE + p.gap * (level - 1) + h / 2) / 100, (p.cz - p.nx * m) / 100);
  };
  // One mesh per sheet of photos; the last one is for products without a photo
  for (let k = 0; k <= pics.sheets; k++) {
    const list = boxes.filter((b) => (b.sku === null ? undefined : pics.photos[b.sku])?.[0] === (k === pics.sheets ? undefined : k));
    if (list.length === 0) continue;
    const g = unit.clone();
    const uv = new Float32Array(list.length * 4);
    const uniforms = { sheet: { value: null as THREE.Texture | null }, ready: { value: 0 } };
    const mat = new THREE.MeshLambertMaterial();
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = `attribute vec4 pic;varying vec2 vPic;varying float vFace;\n${s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvFace=step(.5,abs(normal.z));vPic=pic.xy+uv*pic.zw;')}`;
      s.fragmentShader = `uniform sampler2D sheet;uniform float ready;varying vec2 vPic;varying float vFace;\n${s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\nif(ready>.5&&vFace>.5)diffuseColor.rgb=texture2D(sheet,vPic).rgb*1.12;')}`;
    };
    const mesh = new THREE.InstancedMesh(g, mat, list.length);
    const color = new THREE.Color();
    list.forEach((b, n) => {
      const pic = b.sku === null ? undefined : pics.photos[b.sku];
      if (pic) uv.set([(pic[1] + 0.5) / pics.size, 1 - (pic[2] + pic[4] - 0.5) / pics.size, (pic[3] - 1) / pics.size, (pic[4] - 1) / pics.size], n * 4);
      mesh.setMatrixAt(n, m4.compose(at(b.place, b.level, b.face.x, b.face.h), turn(b.place), new THREE.Vector3((b.face.w * 0.96) / 100, b.face.h / 100, (b.place.D * 0.82) / 100)));
      mesh.setColorAt(n, color.set(b.color));
    });
    g.setAttribute('pic', new THREE.InstancedBufferAttribute(uv, 4));
    mesh.frustumCulled = false;
    scene.add(mesh);
    pickable.set(mesh, (n) => [list[n]!.place, list[n]!.key]);
    if (k < pics.sheets) {
      const im = new Image();
      im.onload = () => {
        if (gone) return;
        // Phones get half the detail, to save memory
        const max = Math.min(renderer.capabilities.maxTextureSize, coarse() ? 2048 : 4096);
        let src: HTMLImageElement | HTMLCanvasElement = im;
        if (max < im.width) {
          src = document.createElement('canvas');
          src.width = src.height = max;
          src.getContext('2d')!.drawImage(im, 0, 0, max, max);
        }
        const t = new THREE.Texture(src);
        t.encoding = THREE.sRGBEncoding;
        t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
        t.needsUpdate = true;
        textures.push(t);
        uniforms.sheet.value = t;
        uniforms.ready.value = 1;
        draw();
      };
      im.onerror = () => { if (!gone) o.onError('No se pudieron cargar todas las fotos.'); };
      im.src = `${DIR}fotos-${k + 1}.webp`;
    }
  }

  // ───────────── selection ─────────────
  const ring = new THREE.LineSegments(new THREE.EdgesGeometry(unit), new THREE.LineBasicMaterial({ color: css('--c-teal-dark') }));
  const mark = new THREE.Mesh(unit, new THREE.MeshBasicMaterial({ color: css('--c-teal'), side: THREE.BackSide }));
  ring.visible = mark.visible = false;
  scene.add(ring, mark);
  let current: Place | null = null;
  function select(id: string | null, product: string | null, fly: boolean): void {
    const p = (id && byId.get(id)) || null;
    current = p;
    ring.visible = p !== null;
    if (p) {
      ring.position.set(p.cx / 100, p.top / 200, p.cz / 100);
      ring.scale.set(p.i.w / 100 + 0.04, p.top / 100, p.i.h / 100 + 0.04);
    }
    const mine = p && product ? boxes.filter((b) => b.place === p && b.key === product) : [];
    mark.visible = mine.length > 0;
    if (p && mine[0]) {
      const a = Math.min(...mine.map((b) => b.face.x - b.face.w / 2));
      const b = Math.max(...mine.map((x) => x.face.x + x.face.w / 2));
      const h = mine[0].face.h;
      mark.position.copy(at(p, mine[0].level, (a + b) / 2, h));
      turn(p, mark.quaternion);
      mark.scale.set((b - a + 2.4) / 100, (h + 2.4) / 100, (p.D * 0.82 + 1) / 100);
    }
    if (p && fly && !walking) front(p);
    draw();
  }

  // ───────────── camera ─────────────
  const controls = new OrbitControls(camera, canvas);
  controls.maxPolarAngle = 1.54;
  controls.minDistance = 0.6;
  controls.maxDistance = 45;
  controls.addEventListener('change', draw);
  let clip = 0.05;
  let flight = 0;
  const near = (v: number) => { camera.near = v; camera.updateProjectionMatrix(); };
  function to(pos: THREE.Vector3, target: THREE.Vector3, cut = 0.05, now = false): void {
    stop();
    clip = cut;
    const [p0, t0, start, id] = [camera.position.clone(), controls.target.clone(), performance.now(), ++flight];
    const ms = now || matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 700;
    near(0.05);
    const step = (t: number) => {
      if (id !== flight || gone) return;
      const k = ms ? Math.max(0, Math.min(1, (t - start) / ms)) : 1;
      const e = k * k * (3 - 2 * k);
      camera.position.lerpVectors(p0, pos, e);
      controls.target.lerpVectors(t0, target, e);
      if (k === 1) near(cut);
      controls.update();
      draw();
      if (k < 1) requestAnimationFrame(step);
    };
    step(start);
  }
  const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  function front(p: Place): void {
    const [x, z] = [p.cx / 100, p.cz / 100];
    if (p.i.k === 'freezer') return to(v3(x + p.nx * 2.2, 2.6, z + p.nz * 2.2), v3(x, 0.5, z));
    // Aisles are narrow: it stands farther back and cuts away what is in between
    const d = Math.max(2.9, (2.4 * p.L) / 100 / Math.min(1, camera.aspect));
    const see = p.D / 200 + Math.max(0.3, p.free / 100 - 0.06);
    to(v3(x + p.nx * d, 1.15, z + p.nz * d), v3(x, 1.15, z), Math.max(0.05, d - see));
  }
  const area = new THREE.Box2();
  for (const i of items) area.expandByPoint(new THREE.Vector2(i.x / 100, i.y / 100)).expandByPoint(new THREE.Vector2((i.x + i.w) / 100, (i.y + i.h) / 100));
  const mid = area.getCenter(new THREE.Vector2());
  const size = area.getSize(new THREE.Vector2());
  function view(v: View, now = false): void {
    if (v === 'walk') return walk();
    const far = Math.max(size.x / Math.max(0.2, camera.aspect), size.y);
    if (v === 'top') return to(v3(mid.x, far * 1.28, mid.y + 0.01), v3(mid.x, 0, mid.y), 0.05, now);
    to(v3(mid.x - far * 0.3, far * 0.78, mid.y + far * 0.72), v3(mid.x, 0, mid.y + size.y * 0.04), 0.05, now);
  }

  // ───────────── walking: eyes at 1.6 m, stopped by estantes, walls and freezers ─────────────
  let walking = false;
  let going = false;
  let last = 0;
  const me = { x: 0, z: 0, yaw: 0, pitch: 0 };
  const keys = new Set<string>();
  const stick = { x: 0, y: 0 };
  const blocked = (x: number, z: number) => x < area.min.x || z < area.min.y || x > area.max.x || z > area.max.y
    || solids.some(([a, b, c, d]) => x > a - BODY && x < c + BODY && z > b - BODY && z < d + BODY);
  const look = () => {
    camera.position.set(me.x, EYES, me.z);
    camera.lookAt(me.x + Math.sin(me.yaw) * Math.cos(me.pitch), EYES + Math.sin(me.pitch), me.z - Math.cos(me.yaw) * Math.cos(me.pitch));
    draw();
  };
  function walk(): void {
    const p = current ?? frames.find((x) => rowOf(x.i) !== null && x.free > 60) ?? places[0];
    if (!p) return;
    const out = p.D / 200 + Math.min(0.9, p.free / 200);
    let x = p.cx / 100 + p.nx * out - (p.up ? 0 : 1.5);
    let z = p.cz / 100 + p.nz * out + (p.up ? 1.5 : 0);
    if (blocked(x, z)) {
      const spot = nearest(p.cx / 100 + p.nx * out, p.cz / 100 + p.nz * out);
      if (!spot) return;
      [x, z] = spot;
    }
    flight++;
    walking = true;
    clip = 0.05;
    controls.enabled = false;
    Object.assign(me, { x, z, yaw: p.up ? -0.45 * p.nx : Math.PI / 2 - 0.45 * p.nz, pitch: -0.08 });
    camera.fov = 62;
    near(0.05);
    for (const w of walls) { w.mesh.scale.y = 2.6 / w.h; w.mesh.position.y = 1.3; }
    o.onWalk(true);
    canvas.focus({ preventScroll: true });
    look();
  }
  function nearest(x: number, z: number): [number, number] | null {
    for (let d = 0; d < 5; d += 0.1) for (let a = 0; a < 6.28; a += 0.4) {
      const [u, v] = [x + d * Math.cos(a), z + d * Math.sin(a)];
      if (!blocked(u, v)) return [u, v];
    }
    return null;
  }
  function stop(): void {
    if (!walking) return;
    walking = false;
    keys.clear();
    stick.x = stick.y = 0;
    controls.enabled = true;
    controls.target.set(me.x + Math.sin(me.yaw), 1.5, me.z - Math.cos(me.yaw));
    camera.fov = 45;
    camera.updateProjectionMatrix();
    for (const w of walls) { w.mesh.scale.y = 1; w.mesh.position.y = w.h / 2; }
    o.onWalk(false);
  }
  const go = () => {
    if (going || !walking) return;
    going = true;
    last = performance.now();
    requestAnimationFrame(tick);
  };
  function tick(t: number): void {
    const dt = Math.min(0.05, Math.max(0, (t - last) / 1000));
    last = t;
    const k = (c: string) => (keys.has(c) ? 1 : 0);
    const ahead = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown') - stick.y;
    const aside = k('KeyD') - k('KeyA') + stick.x;
    const spin = k('ArrowRight') - k('ArrowLeft');
    if (!walking || gone || (!ahead && !aside && !spin)) return void (going = false);
    const v = ((k('ShiftLeft') || k('ShiftRight') ? 3.6 : 1.7) * dt) / Math.max(1, Math.hypot(ahead, aside));
    me.yaw += spin * 1.9 * dt;
    const dx = (Math.sin(me.yaw) * ahead + Math.cos(me.yaw) * aside) * v;
    const dz = (-Math.cos(me.yaw) * ahead + Math.sin(me.yaw) * aside) * v;
    if (!blocked(me.x + dx, me.z)) me.x += dx;
    if (!blocked(me.x, me.z + dz)) me.z += dz;
    look();
    requestAnimationFrame(tick);
  }
  const KEYS = /^(Key[WASD]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/;
  window.addEventListener('keydown', (e) => {
    const t = e.target as Element | null;
    if (!walking || t?.closest?.('input,select,textarea,dialog') || e.metaKey || e.ctrlKey || e.altKey || !KEYS.test(e.code)) return;
    e.preventDefault();
    keys.add(e.code);
    go();
  }, listen);
  window.addEventListener('keyup', (e) => keys.delete(e.code), listen);
  window.addEventListener('blur', () => keys.clear(), listen);

  const ray = new THREE.Raycaster();
  let down: [number, number] | null = null;
  let drag: [number, number, number] | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = [e.clientX, e.clientY];
    if (!walking) return;
    drag = [e.pointerId, e.clientX, e.clientY];
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!walking || !drag || drag[0] !== e.pointerId) return;
    me.yaw -= (e.clientX - drag[1]) * 0.0045;
    me.pitch = Math.max(-1.2, Math.min(1.1, me.pitch + (e.clientY - drag[2]) * 0.0045));
    drag = [e.pointerId, e.clientX, e.clientY];
    look();
  });
  canvas.addEventListener('pointercancel', () => { down = drag = null; });
  canvas.addEventListener('pointerup', (e) => {
    drag = null;
    const from = down;
    down = null;
    if (!from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 6) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: 1 - ((e.clientY - r.top) / r.height) * 2 }, camera);
    ray.near = clip;
    const hit = ray.intersectObjects([...pickable.keys()], false)[0];
    if (!hit) return;
    const [p, key] = pickable.get(hit.object)!(hit.instanceId ?? 0);
    const move = current !== p;
    select(p.i.id, key, move);
    o.onPick(p.i.id, key);
  });

  const pad = stage.querySelector<HTMLElement>('[data-pad]');
  if (pad) {
    const knob = pad.firstElementChild as HTMLElement;
    let held = false;
    const move = (e: PointerEvent) => {
      const b = pad.getBoundingClientRect();
      const [x, y] = [(e.clientX - b.left - b.width / 2) / 42, (e.clientY - b.top - b.height / 2) / 42];
      const l = Math.max(1, Math.hypot(x, y));
      stick.x = Math.abs(x) < 0.12 ? 0 : x / l;
      stick.y = Math.abs(y) < 0.12 ? 0 : y / l;
      knob.style.transform = `translate(${(x / l) * 34}px,${(y / l) * 34}px)`;
      go();
    };
    const drop = () => { held = false; stick.x = stick.y = 0; knob.style.transform = ''; };
    pad.addEventListener('pointerdown', (e) => { held = true; pad.setPointerCapture(e.pointerId); move(e); }, listen);
    pad.addEventListener('pointermove', (e) => { if (held) move(e); }, listen);
    pad.addEventListener('pointerup', drop, listen);
    pad.addEventListener('pointercancel', drop, listen);
  }

  let placed = false;
  const fit = new ResizeObserver(() => {
    if (!stage.isConnected) return dispose();
    const [w, h] = [stage.clientWidth, stage.clientHeight];
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!placed) { placed = true; if (flight === 0) view('all', true); }
    draw();
  });

  function dispose(): void {
    if (gone) return;
    gone = true;
    off.abort();
    fit.disconnect();
    controls.dispose();
    scene.traverse((x) => {
      const m = x as THREE.Mesh;
      m.geometry?.dispose();
      for (const mat of m.material ? [m.material].flat() : []) {
        (mat as THREE.SpriteMaterial).map?.dispose();
        mat.dispose();
      }
      if (x instanceof THREE.InstancedMesh) x.dispose();
    });
    for (const t of textures) t.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
  fit.observe(stage);
  return { select, view, dispose };
}
