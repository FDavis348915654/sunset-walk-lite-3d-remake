/* ============================================================================
 * wonders.js — 彩蛋景点：飞瀑（水帘 + 水潭 + 水雾 + 彩虹）与 回声洞（苔石巨洞 + 晶簇 + 天光）
 *   两个固定在世界里的隐藏景点，不依赖植被区块的流式加载（始终在场景里，雾里自然淡出）。
 *   · 地形侧的整平/下挖/清场/碰撞在 world.js（groundH / surfaceH / marvelClear / marvelClamp）；
 *   · 本模块只负责几何、材质、粒子与每帧动画；坐标以各自景点的局部坐标系构建：
 *       - 飞瀑：原点 = 水潭水面中心（+x 朝崖壁、-x 朝公路），y=0 即水面；
 *       - 回声洞：原点 = 洞厅地面中心（洞口朝本地 +z，随后整体转到朝公路方向）。
 * ========================================================================== */
import * as THREE from "three";
import {
  WATERFALLS, CAVES, TAU, clamp, lerp, smooth, mix, mulberry, shade, fogCol, groundH, pathX
} from "./world.js";

/* ------------------------------ 小工具 ------------------------------ */
const lin1 = (v) => Math.pow(clamp(v, 0, 255) / 255, 2.2);
const linc = (c, k = 1) => [lin1(c[0] * k), lin1(c[1] * k), lin1(c[2] * k)];
const mixL = (a, b, t) => { t = clamp(t, 0, 1); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
const hash3 = (x, y, z, s = 0) => { const n = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + s * 3.137) * 43758.5453; return n - Math.floor(n); };
const rawLin = (c, k = 1) => [lin1(clamp(c[0] * k, 0, 255)), lin1(clamp(c[1] * k, 0, 255)), lin1(clamp(c[2] * k, 0, 255))];

class Buf {
  constructor() { this.p = []; this.c = []; }
  /** 合入几何（可带 4×4 变换）；colorFn(x, y, z) 返回「线性」颜色三元组（局部坐标：变换前） */
  geo(g, m, colorFn) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position.array;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.length; i += 3) {
      let x = p[i], y = p[i + 1], z = p[i + 2];
      const col = colorFn(x, y, z);
      if (m) { v.set(x, y, z).applyMatrix4(m); x = v.x; y = v.y; z = v.z; }
      this.p.push(x, y, z); this.c.push(col[0], col[1], col[2]);
    }
    g.dispose(); if (ng !== g) ng.dispose();
    return this;
  }
  mesh(mat, cast = true, recv = true, flat = false) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    if (!flat) geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast; m.receiveShadow = recv;
    return m;
  }
}

/** 不规则岩块：二十面体细分 + 共享顶点确定性扰动（不裂面）+ 压扁底面 + 逐面法线决定苔/受光 */
function addRock(buf, cx, cy, cz, rx, ry, rz, seed, colorFn, opt = {}) {
  const g = new THREE.IcosahedronGeometry(1, opt.detail == null ? 2 : opt.detail);
  const p = g.attributes.position;
  const lump = opt.lump == null ? 0.13 : opt.lump;
  const flat = opt.flat == null ? 0.70 : opt.flat;
  const yaw = opt.yaw == null ? 0 : opt.yaw;   // ★ 不随机偏航：宽扁岩体一旦偏航，宽边会转进 z/x 方向，侵入洞厅/水潭（踩过坑）
  const cw = Math.cos(yaw), sw = Math.sin(yaw);
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
    const h1 = hash3(vx * 3.1, vy * 2.7, vz * 3.3, seed);
    const h2 = hash3(vx * 7.3 + 4.1, vy * 6.7, vz * 5.9 + 1.3, seed + 7);
    const k = 1 + (h1 - 0.5) * 2 * lump + 0.06 * Math.sin(vy * 4.2 + seed * 1.7);
    let lx = vx * rx * k, ly = vy * ry * k, lz = vz * rz * (1 + (h2 - 0.5) * lump);
    if (ly < -ry * flat) ly = -ry * flat + (ly + ry * flat) * 0.18;
    p.setXYZ(i, cx + lx * cw + lz * sw, cy + ly, cz - lx * sw + lz * cw);
  }
  g.computeVertexNormals();
  const arr = p.array, na = g.attributes.normal.array;
  for (let i = 0; i < arr.length; i += 9) {
    for (let q = 0; q < 3; q++) {
      const o = i + q * 3, X = arr[o], Y = arr[o + 1], Z = arr[o + 2], ny = na[o + 1];
      const h = hash3((X - cx) / rx * 2.3 + seed, (Y - cy) / ry * 2.1, (Z - cz) / rz * 2.3, seed * 0.7);
      const c = colorFn(X, Y, Z, ny, h, X - cx, Y - cy, Z - cz);
      buf.p.push(X, Y, Z); buf.c.push(c[0], c[1], c[2]);
    }
  }
  g.dispose();
}

/** 共享的径向软光斑贴图（水雾 / 辉光 / 彩虹） */
function radialTex(size, stops) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d"), r = size / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [p, col] of stops) gr.addColorStop(p, col);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function rainbowTex() {
  const S = 128, c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d");
  const cols = ["#ff6b6b", "#ffa94d", "#ffe066", "#8ce99a", "#66d9e8", "#748ffc", "#c084fc"];
  g.lineCap = "round";
  cols.forEach((col, i) => {
    g.strokeStyle = col; g.globalAlpha = 0.42; g.lineWidth = 3.6;
    g.beginPath(); g.arc(64, 112, 74 - i * 3.2, Math.PI * 1.10, Math.PI * 1.90); g.stroke();
  });
  // 柔边遮罩：圆周方向 / 径向两端都渐隐，避免像贴纸一样硬的半圆
  g.globalAlpha = 1;
  g.globalCompositeOperation = "destination-in";
  let gr = g.createLinearGradient(10, 0, 118, 0);
  gr.addColorStop(0, "rgba(0,0,0,0)"); gr.addColorStop(0.22, "rgba(0,0,0,0.9)"); gr.addColorStop(0.78, "rgba(0,0,0,0.9)"); gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  gr = g.createLinearGradient(0, 0, 0, S);
  gr.addColorStop(0, "rgba(0,0,0,0)"); gr.addColorStop(0.25, "rgba(0,0,0,0.8)"); gr.addColorStop(1, "rgba(0,0,0,1)");
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = "source-over";
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function beamTex() {
  const W = 32, H = 128, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  const gr = g.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0.0, "rgba(255,255,255,0.85)");
  gr.addColorStop(0.25, "rgba(255,244,214,0.52)");
  gr.addColorStop(0.72, "rgba(255,236,196,0.22)");
  gr.addColorStop(1.0, "rgba(255,236,196,0.0)");
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  // 两侧羽化
  const gh = g.createLinearGradient(0, 0, W, 0);
  gh.addColorStop(0, "rgba(0,0,0,1)"); gh.addColorStop(0.35, "rgba(0,0,0,0)"); gh.addColorStop(0.65, "rgba(0,0,0,0)"); gh.addColorStop(1, "rgba(0,0,0,1)");
  g.globalCompositeOperation = "destination-out"; g.fillStyle = gh; g.fillRect(0, 0, W, H);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/* ============================================================================
 * 飞瀑 材质：水潭 / 水帘 / 水雾 / 彩虹
 * ========================================================================== */
const POOL_VERT = `
  varying vec2 vUv; varying vec2 vP; varying vec3 vW; varying float vFogDepth;
  void main() {
    vUv = uv; vP = position.xz;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const POOL_FRAG = `
  uniform float uTime, uFogNear, uFogFar, uOpacity, uR;
  uniform vec3 uCol, uColSh, uSkyTop, uSkyHor, uFogColor, uSunCol, uSunDir, uLight;
  uniform vec2 uPlunge;
  varying vec2 vUv; varying vec2 vP; varying vec3 vW; varying float vFogDepth;
  float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
  float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vn(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; } return s; }
  void main() {
    vec2 q = vP;
    float r = length(q) / uR;
    if (r > 1.0) discard;
    float t = uTime;
    vec2 d = q - uPlunge; float rd = length(d); vec2 dr = d / max(rd, 1.0);
    // 落水点向外的同心涟漪（随距离衰减）+ 两层慢噪声
    float rip = sin(rd * 0.36 - t * 4.4) * exp(-rd * 0.014) + 0.55 * sin(rd * 0.71 - t * 6.8 + 1.3) * exp(-rd * 0.02);
    float n = fbm(q * 0.040 + vec2(t * 0.09, -t * 0.06)) - 0.5;
    float n2 = fbm(q * 0.105 + vec2(-t * 0.14, t * 0.11) + 4.7) - 0.5;
    vec2 sl = dr * rip * 0.10 + vec2(n, n2) * 0.24;
    vec3 N = normalize(vec3(-sl.x, 1.0, -sl.y));
    vec3 V = normalize(cameraPosition - vW);
    float cosV = max(dot(N, V), 0.0);
    float fres = clamp(0.035 + 0.95 * pow(1.0 - cosV, 4.2), 0.0, 1.0);
    vec3 R = reflect(-V, N);
    vec3 sky = mix(uSkyHor, uSkyTop, smoothstep(0.0, 0.65, R.y));
    sky = mix(sky, uLight, 0.26);
    // 水体：深青绿 → 潭心更沉、贴岸略浅，带水下斑纹
    float deep = smoothstep(0.15, 0.95, r);
    vec3 body = mix(uColSh, uCol, deep);
    body += uLight * (0.05 + 0.16 * n + 0.07 * rip);
    body *= 1.0 + 0.16 * (n2 - 0.15);
    vec3 col = mix(body, sky, fres * 0.56);
    // 白沫：落水点主泡 + 环形扩散 + 噪声碎沫 + 岸线极窄的一圈
    float foamC = exp(-rd * rd / (2.0 * 22.0 * 22.0));
    float ring = smoothstep(0.62, 0.95, 0.5 + 0.5 * sin(rd * 0.30 - t * 4.6 + n * 6.0)) * exp(-rd * 0.026);
    float fn = fbm(q * 0.13 + vec2(0.0, t * 0.30) + vec2(2.1, -1.3));
    float foam = clamp(foamC * (0.55 + 0.45 * fn) + ring * smoothstep(0.42, 0.76, fn) * 0.36, 0.0, 1.0);
    float shore = smoothstep(0.90, 0.985, r + 0.035 * sin(atan(q.y, q.x) * 14.0 + n * 5.0));
    foam = clamp(foam + shore * (0.35 + 0.35 * fn), 0.0, 1.0) * smoothstep(1.0, 0.966, r);
    vec3 foamCol = mix(uLight, vec3(0.93, 0.97, 1.0), 0.55) * (0.86 + 0.14 * sin(t * 5.2 + rd * 0.9 + n * 4.0));
    col = mix(col, foamCol, foam * 0.82);
    // 太阳波光
    float glint = pow(max(dot(R, uSunDir), 0.0), 110.0) * 1.4 + pow(max(dot(R, uSunDir), 0.0), 18.0) * 0.06;
    col += uSunCol * glint * (0.55 + 0.45 * sin(t * 2.7 + q.x * 0.11 + q.y * 0.13));
    float f = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, f);
    float a = smoothstep(0.0, 0.055, 1.0 - r) * (0.90 + 0.10 * foam);
    gl_FragColor = vec4(col, a * uOpacity * (1.0 - 0.4 * f));
  }`;

const FALL_VERT = `
  varying vec2 vUv; varying vec3 vW; varying float vFogDepth;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const FALL_FRAG = `
  uniform float uTime, uSpeed, uSeed, uOpacity, uFogNear, uFogFar, uStretch;
  uniform vec3 uWater, uDeep, uFoam, uFogColor;
  varying vec2 vUv; varying vec3 vW; varying float vFogDepth;
  float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main() {
    float x = vUv.x, y = vUv.y;          // y: 0 顶（出水口）→ 1 底（落水点）
    float t = uTime;
    // 不规则的左右水边：中间厚、两边薄，边缘被撕成一缕一缕
    float wob = (vn(vec2(y * 4.2 + uSeed, uSeed * 3.1 + t * 0.35)) - 0.5) * 0.09 + (vn(vec2(y * 11.0, uSeed + t * 0.6)) - 0.5) * 0.04;
    float edge = smoothstep(0.03, 0.24 + wob, x) * smoothstep(0.97, 0.76 + wob, x);
    float core = smoothstep(0.52, 0.10, abs(x - 0.5 + wob * 0.5));
    // 纵向拉长的流线：列噪声决定每缕水的粗细与速度差
    float colN = vn(vec2(x * 9.0 + uSeed * 2.3, y * 1.1 + t * uSpeed * 0.10));
    float colB = vn(vec2(x * 21.0 + colN * 2.2 + uSeed, y * 1.7 - t * uSpeed * 0.08));
    float flow = y * uStretch - t * uSpeed + colN * 2.4 + colB * 0.85;
    float band = 0.5 + 0.5 * sin(flow * 6.2831853 + uSeed * 1.7);
    float streak = smoothstep(0.30, 0.82, band) * (0.55 + 0.45 * colB);
    float fine = vn(vec2(x * 46.0 + uSeed * 1.7, y * 7.0 + t * uSpeed * 1.2));
    float lace = smoothstep(0.42, 0.86, band * 0.55 + colB * 0.55) * edge;
    float a = edge * (0.40 + 0.42 * streak + 0.15 * fine) * (0.62 + 0.38 * core) + lace * 0.14;
    // 顶部与底部收边（顶被岩石压住、底化入水雾）
    a *= smoothstep(0.0, 0.045, y) * smoothstep(1.0, 0.90, y);
    // 落点白沫（底部 15% 的翻涌）
    float bub = smoothstep(0.78, 0.99, y) * smoothstep(0.30, 0.78, vn(vec2(x * 15.0 + uSeed, y * 8.5 - t * 2.1)));
    vec3 col = mix(uDeep, uWater, clamp(0.34 + 0.58 * streak * (0.55 + 0.45 * core) + 0.16 * fine + 0.10 * core, 0.0, 1.0));
    col = mix(col, uFoam, clamp(core * (0.30 + 0.38 * streak) + 0.20 * fine * band + bub * 0.85, 0.0, 1.0));
    float f = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, f);
    a = clamp(a + bub * 0.55, 0.0, 1.0) * (1.0 - 0.85 * f);
    gl_FragColor = vec4(col, a * uOpacity);
  }`;

/** 水帘带：从出水口 (topX, topY, topZ) 沿抛物线外抛落到 (botX, 0.3, botZ)，宽 wTop→wBot、沿 z 展开 */
function makeRibbon(topX, topY, topZ, botX, botZ, wTop, wBot, seed, bulge = 1.0) {
  const N = 22, M = 6, pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const v = i / N;
    const x = topX - (topX - botX) * (1 - Math.pow(1 - v, 2.25));
    const y = topY * (1 - v) - 7.5 * v;   // 下端扎进水面以下 7.5，底边硬线被水潭/白沫盖住
    const sway = Math.sin(v * 8.5 + seed) * 2.2 * Math.sin(v * Math.PI);
    const zc = lerp(topZ, botZ, v) + sway;
    const w = lerp(wTop, wBot, v) * (1 + 0.16 * Math.sin(v * 10.5 + seed * 2.1)) * (1 + 0.55 * Math.pow(v, 6));
    for (let j = 0; j <= M; j++) {
      const a = (j / M) * 2 - 1;
      const bow = (1 - a * a) * 4.5 * bulge * Math.sin(v * Math.PI) - (1 - a * a) * a * 0;   // 中段略鼓
      const xx = x - bow - (a * a) * 2.0 * (1 - v) + Math.sin(v * 13 + a * 3.1 + seed) * 1.6;
      pos.push(xx, y, zc + a * w);
      uv.push((a + 1) * 0.5, v);
    }
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
    const a = i * (M + 1) + j, b = a + 1, c = a + (M + 1), d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}

/* ============================================================================
 * Wonders
 * ========================================================================== */
export class Wonders {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group(); this.group.name = "wonders";
    scene.add(this.group);
    this.time = 0;
    this.falls = [];
    this.caves = [];
    this.rainbowTex = rainbowTex();
    this.glowTex = radialTex(64, [[0, "rgba(255,255,255,1)"], [0.28, "rgba(255,255,255,0.65)"], [0.62, "rgba(255,255,255,0.16)"], [1, "rgba(255,255,255,0)"]]);
    this.softTex = radialTex(64, [[0, "rgba(255,255,255,0.95)"], [0.4, "rgba(255,255,255,0.42)"], [1, "rgba(255,255,255,0)"]]);
    this.beamTex = beamTex();
    for (let i = 0; i < WATERFALLS.length; i++) this._buildFall(WATERFALLS[i]);
    for (let i = 0; i < CAVES.length; i++) this._buildCave(CAVES[i]);
  }

  /* ------------------------------ 飞瀑 ------------------------------ */
  _buildFall(wf) {
    const grp = new THREE.Group();
    grp.position.set(wf.x, wf.ySurf, wf.z);
    this.group.add(grp);
    const R = wf.R;
    const matStone = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

    /* —— 岩壁 + 崖脚巨石（一个网格） —— */
    const cliffColor = (X, Y, Z, ny, h) => {
      const band = 0.5 + 0.5 * Math.sin(Y * 0.082 + Math.sin(X * 0.05 + Z * 0.04) * 1.5 + h * 2.2);
      let c = mixL([86, 78, 68], [158, 138, 110], clamp(band * 0.58 + h * 0.42, 0, 1));
      c = mixL(c, [62, 56, 50], clamp(0.36 - band, 0, 1) * 0.62);                      // 层间暗缝
      if (ny > 0.10) c = mixL(c, [82, 108, 60], clamp((ny - 0.10) * 1.5, 0, 1) * clamp(0.30 + 0.95 * h, 0, 1) * 0.72);  // 顶面苔藓
      else if (h > 0.66) c = mixL(c, [78, 102, 58], (h - 0.66) * 1.7 * clamp(0.25 + Y / 240, 0, 1) * 0.62);              // 立面苔斑 / 地衣
      const wet = clamp(1 - Math.abs(Z + 2) / 44, 0, 1) * clamp(1.15 - Y / 290, 0, 1);   // 水帘两侧的湿痕
      if (wet > 0.02) c = mixL(c, [54, 68, 72], wet * 0.66);
      if (Y < 62) c = mixL(c, [54, 68, 66], clamp((62 - Y) / 62, 0, 1) * 0.46 * (0.4 + 0.6 * h));  // 岩脚近水汽
      return linc(c);
    };
    const rb = new Buf();
    // 主崖壁（正后 / 左右壁 / 顶唇 / 崖脚 / 顶后）
    addRock(rb, 130, 150, 0, 44, 178, 66, 11, cliffColor, { lump: 0.10, flat: 0.9 });
    addRock(rb, 106, 78, -68, 48, 102, 56, 12, cliffColor);
    addRock(rb, 110, 190, -60, 46, 88, 52, 13, cliffColor);
    addRock(rb, 120, 270, -42, 48, 52, 50, 14, cliffColor);
    addRock(rb, 106, 82, 68, 48, 106, 56, 15, cliffColor);
    addRock(rb, 110, 194, 60, 46, 86, 52, 16, cliffColor);
    addRock(rb, 118, 268, 42, 48, 54, 50, 17, cliffColor);
    addRock(rb, 120, 293, -3, 41, 28, 62, 18, cliffColor, { lump: 0.11 });            // 顶唇：压住水帘出水口
    addRock(rb, 139, 310, -8, 52, 38, 68, 19, cliffColor);
    addRock(rb, 97, 24, -84, 36, 44, 38, 20, cliffColor);
    addRock(rb, 97, 24, 82, 38, 46, 40, 21, cliffColor);
    addRock(rb, 134, 76, -36, 38, 70, 44, 22, cliffColor);
    addRock(rb, 134, 80, 36, 38, 72, 46, 23, cliffColor);
    // 水潭边的卵石（前侧向公路留出缺口；都用真实的整平后地面高度定位）
    const rnd = mulberry((wf.seed * 131 + 7) >>> 0);
    const angs = [0.42, 0.78, 1.12, 1.46, 1.80, 2.14, 2.46, -0.42, -0.78, -1.12, -1.46, -1.80, -2.14, -2.46];
    for (let k = 0; k < angs.length; k++) {
      const a = angs[k] + (rnd() - 0.5) * 0.12;
      const rr = R + 3.5 + rnd() * 8;
      const lx = Math.cos(a) * rr, lz = Math.sin(a) * rr;
      const s = 13 + rnd() * 13;
      const gy = groundH(wf.x + lx, wf.z + lz) - wf.ySurf;
      addRock(rb, lx, gy + s * 0.36, lz, s * (1 + rnd() * 0.35), s * 0.86, s * (0.9 + rnd() * 0.25), 40 + k, cliffColor, { detail: 1, lump: 0.16, yaw: rnd() * TAU });
    }
    // 公路一侧水边小石（稀疏几颗，留出进入通道）
    for (const [lx, lz, s, sd] of [[-R - 16, 34, 11, 71], [-R - 12, -52, 13, 72], [-R - 24, 58, 9, 73], [-R - 20, -20, 7, 74], [-R - 31, -4, 6, 75]]) {
      const gy = groundH(wf.x + lx, wf.z + lz) - wf.ySurf;
      addRock(rb, lx, gy + s * 0.34, lz, s * 1.15, s * 0.82, s, sd, cliffColor, { detail: 1, lump: 0.16, yaw: sd * 1.3 });
    }
    const rockMesh = rb.mesh(matStone, true, true, true);
    grp.add(rockMesh);

    /* —— 潭边卵石滩（贴合整平后的地面，盖住水潭与地形的接缝） —— */
    {
      const SEG = 52, RINGS = [R - 4, R + 5, R + 15, R + 29, R + 44];
      const pos = [], col = [], idx = [];
      const pal = [[176, 168, 152], [154, 148, 136], [190, 178, 156], [132, 128, 116], [166, 152, 130]];
      for (let k = 0; k < RINGS.length; k++) {
        const rr = RINGS[k];
        for (let s = 0; s < SEG; s++) {
          const a = (s / SEG) * TAU, lx = Math.cos(a) * rr, lz = Math.sin(a) * rr;
          const gy = groundH(wf.x + lx, wf.z + lz) - wf.ySurf;
          pos.push(lx, gy + 0.42 + 0.15 * Math.sin(a * 9 + k), lz);
          const h1 = hash3(Math.cos(a) * 3.1 + k, k * 1.7, Math.sin(a) * 3.3, 17);
          let c = mixL(pal[Math.floor(h1 * pal.length) % pal.length], [116, 112, 100], 0.25 * hash3(a * 5, k, 2.2, 19));
          if (k === 0) c = mixL(c, [84, 92, 86], 0.55);              // 靠水一圈湿
          if (k === 3 || k === 4) c = mixL(c, [124, 134, 92], 0.32 * h1);  // 外圈混苔草色
          if (hash3(Math.cos(a) * 9 + k, Math.sin(a) * 9, 1.3, 23) < 0.22) c = mixL(c, [98, 114, 72], 0.45);
          const lc = linc(c);
          col.push(lc[0], lc[1], lc[2]);
        }
      }
      for (let k = 0; k < RINGS.length - 1; k++) for (let s = 0; s < SEG; s++) {
        const a = k * SEG + s, b = k * SEG + ((s + 1) % SEG), c = a + SEG, d = b + SEG;
        idx.push(a, c, b, b, c, d);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
      const shore = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
      shore.receiveShadow = true;
      grp.add(shore);
    }

    /* —— 水潭（程序化 shader：涟漪 + 白沫 + 天空菲涅耳） —— */
    const poolU = {
      uTime: { value: 0 }, uFogNear: { value: 520 }, uFogFar: { value: 2900 }, uOpacity: { value: 0.95 }, uR: { value: R },
      uCol: { value: new THREE.Vector3(0.03, 0.12, 0.13) }, uColSh: { value: new THREE.Vector3(0.12, 0.26, 0.24) },
      uSkyTop: { value: new THREE.Vector3(0.25, 0.4, 0.7) }, uSkyHor: { value: new THREE.Vector3(0.8, 0.7, 0.65) },
      uFogColor: { value: new THREE.Vector3(0.7, 0.8, 0.85) }, uSunCol: { value: new THREE.Vector3(1.0, 0.85, 0.65) },
      uSunDir: { value: new THREE.Vector3(0, 0.4, 1) }, uLight: { value: new THREE.Vector3(0.5, 0.68, 0.64) },
      uPlunge: { value: new THREE.Vector2(53, -3) }
    };
    const poolMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      uniforms: poolU, vertexShader: POOL_VERT, fragmentShader: POOL_FRAG
    });
    const poolGeo = new THREE.CircleGeometry(R * 0.996, 64); poolGeo.rotateX(-Math.PI / 2);
    const pool = new THREE.Mesh(poolGeo, poolMat); pool.position.y = 0.35; pool.renderOrder = 2;
    grp.add(pool);

    /* —— 水帘：主帘 + 左右两缕细流（三张带，共用 shader、不同 uniforms） —— */
    const mkFallMat = (seed, speed, stretch, opacity, topY, botX, botZ) => {
      const u = {
        uTime: { value: 0 }, uSpeed: { value: speed }, uSeed: { value: seed }, uOpacity: { value: opacity },
        uFogNear: { value: 520 }, uFogFar: { value: 2900 }, uStretch: { value: stretch },
        uWater: { value: new THREE.Vector3(0.5, 0.72, 0.78) }, uDeep: { value: new THREE.Vector3(0.10, 0.28, 0.34) },
        uFoam: { value: new THREE.Vector3(0.92, 0.96, 0.98) }, uFogColor: { value: new THREE.Vector3(0.7, 0.8, 0.85) }
      };
      const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, uniforms: u, vertexShader: FALL_VERT, fragmentShader: FALL_FRAG });
      return { m, u, base: opacity };
    };
    const main = mkFallMat(3.7, 0.82, 6.2, 0.97, 292, 53, -3);
    const left = mkFallMat(17.1, 0.93, 4.6, 0.80, 286, 49, -21);
    const right = mkFallMat(29.4, 0.88, 5.1, 0.72, 284, 50, 19);
    // 主帘：出水口 112, 292, -3 → 落水点 53, -3；宽 42→62
    const mainMesh = new THREE.Mesh(makeRibbon(112, 292, -3, 53, -3, 26, 33, 1.3, 1.0), main.m);
    const leftMesh = new THREE.Mesh(makeRibbon(108, 285, -18, 47, -23, 11, 15, 4.2, 0.7), left.m);
    const rightMesh = new THREE.Mesh(makeRibbon(109, 283, 16, 48, 18, 10, 14, 7.8, 0.7), right.m);
    for (const mm of [mainMesh, leftMesh, rightMesh]) { mm.renderOrder = 3; mm.frustumCulled = true; grp.add(mm); }

    /* —— 水雾（Points）+ 飞溅水珠（Points） —— */
    const NM = 42, ND = 46;
    const mistGeo = new THREE.BufferGeometry(), dropGeo = new THREE.BufferGeometry();
    const mPos = new Float32Array(NM * 3), dPos = new Float32Array(ND * 3);
    const mRnd = mulberry((wf.seed * 719 + 3) >>> 0), dRnd = mulberry((wf.seed * 197 + 11) >>> 0);
    const mBase = [], dBase = [];
    for (let i = 0; i < NM; i++) mBase.push({ a: mRnd() * TAU, r: 6 + mRnd() * 34, z: (mRnd() - 0.5) * 52, sp: 0.10 + mRnd() * 0.16, ph: mRnd(), rr: 8 + mRnd() * 16, amp: 10 + mRnd() * 22 });
    for (let i = 0; i < ND; i++) dBase.push({ vx: (dRnd() - 0.5) * 26, vy: 14 + dRnd() * 26, vz: (dRnd() - 0.5) * 34, x0: 50 + (dRnd() - 0.5) * 36, z0: -3 + (dRnd() - 0.5) * 46, ph: dRnd(), dur: 0.65 + dRnd() * 0.55 });
    mistGeo.setAttribute("position", new THREE.BufferAttribute(mPos, 3));
    dropGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
    const mistMat = new THREE.PointsMaterial({ map: this.softTex, size: 17, sizeAttenuation: true, transparent: true, opacity: 0.14, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xe6f2f4, fog: false });
    const dropMat = new THREE.PointsMaterial({ map: this.softTex, size: 5.5, sizeAttenuation: true, transparent: true, opacity: 0.62, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xf4fbff, fog: false });
    const mist = new THREE.Points(mistGeo, mistMat); mist.frustumCulled = false; mist.renderOrder = 4; grp.add(mist);
    const drops = new THREE.Points(dropGeo, dropMat); drops.frustumCulled = false; drops.renderOrder = 4; grp.add(drops);

    /* —— 彩虹（水雾边的一道淡彩；只在白天够亮时透出） —— */
    const rbMat = new THREE.SpriteMaterial({ map: this.rainbowTex, transparent: true, opacity: 0.28, depthWrite: false, fog: false });
    const rainbow = new THREE.Sprite(rbMat);
    rainbow.position.set(36, 58, -30); rainbow.scale.set(104, 104, 1); rbMat.rotation = -0.10; rainbow.renderOrder = 5;
    grp.add(rainbow);

    this.falls.push({
      wf, grp, poolU, poolMat, fallMats: [main, left, right], rockMesh, mistGeo, dropGeo, mPos, dPos, mBase, dBase, mistMat, dropMat, mist, drops, rainbow, rbMat,
      lod: 0, x: wf.x, y: wf.ySurf, z: wf.z
    });
  }

  /* ------------------------------ 回声洞 ------------------------------ */
  _buildCave(cv) {
    const grp = new THREE.Group();
    grp.position.set(cv.x, cv.floorY, cv.z);
    // 洞口朝本地 +z → 转到朝公路（路在站点 -x 侧）
    grp.rotation.y = cv.side >= 0 ? -Math.PI / 2 : Math.PI / 2;
    this.group.add(grp);

    const matOut = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const matIn = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    const matFloor = new THREE.MeshLambertMaterial({ vertexColors: true });
    const matCrystal = new THREE.MeshBasicMaterial({ vertexColors: true });

    /* —— 外壳：一圈相互咬合的大岩块（洞口留 ±52 的缝，顶上是横梁石） —— */
    const outerColor = (X, Y, Z, ny, h) => {
      const band = 0.5 + 0.5 * Math.sin(Y * 0.070 + Math.sin(X * 0.045 + Z * 0.05) * 1.45 + h * 2.4);
      let c = mixL([104, 98, 84], [164, 148, 122], clamp(band * 0.58 + h * 0.42, 0, 1));
      c = mixL(c, [74, 66, 56], clamp(0.36 - band, 0, 1) * 0.55);
      if (ny > 0.10) c = mixL(c, [86, 114, 62], clamp((ny - 0.10) * 1.6, 0, 1) * clamp(0.28 + 0.9 * h, 0, 1) * 0.74);
      if (Y < 42) c = mixL(c, [72, 80, 62], clamp((42 - Y) / 42, 0, 1) * 0.44 * (0.4 + 0.6 * h));
      // 洞顶垂下的湿暗苔痕（横梁石底面）
      if (ny < -0.30) c = mixL(c, [52, 62, 54], clamp((-ny - 0.30) * 1.8, 0, 1) * 0.52);
      return linc(c);
    };
    const ob = new Buf();
    const rocks = [
      // 左右门柱（内侧留出 ±52 的洞口）
      [-116, 52, 16, 55, 62, 50, 31], [-119, 108, 12, 54, 56, 52, 32], [-101, 152, 8, 46, 42, 46, 33],
      [116, 52, 16, 55, 64, 50, 34], [119, 108, 12, 54, 56, 52, 35], [101, 152, 8, 46, 42, 46, 36],
      // 门楣与两肩（底缘 ≥ 150，洞厅拱顶以下留空）
      [0, 204, 8, 92, 48, 56, 37], [-70, 194, 6, 52, 44, 50, 38], [70, 194, 6, 52, 44, 50, 39],
      [0, 164, -24, 64, 32, 35, 40],
      // 洞顶岩层（底缘都在 y≈146 以上，不探进洞厅；从外面看是厚厚的山包）
      [0, 234, -74, 142, 77, 96, 41], [-116, 231, -84, 86, 75, 92, 42], [116, 231, -88, 88, 74, 96, 43],
      [-98, 226, -168, 86, 72, 74, 44], [98, 224, -172, 88, 72, 76, 45], [0, 232, -172, 118, 75, 74, 46],
      // 两侧墙（内缘 |x|≈77 以外，包住洞厅两侧）
      [-145, 90, -42, 60, 86, 64, 47], [145, 88, -46, 60, 86, 66, 48],
      [-143, 86, -136, 62, 84, 66, 49], [143, 84, -140, 62, 84, 68, 50],
      // 后塞（正面 ≈ z -170，与洞厅后壁贴合）
      [0, 108, -238, 112, 114, 60, 51],
      // 洞口两侧的矮石
      [-138, 22, 46, 40, 36, 38, 52], [140, 22, 44, 42, 34, 38, 53]
    ];
    for (const r of rocks) addRock(ob, r[0], r[1], r[2], r[3], r[4], r[5], r[6], outerColor, { lump: 0.105, flat: 0.72 });
    const shell = ob.mesh(matOut, true, true, true);
    grp.add(shell);

    /* —— 洞厅内壁（拱形截面沿 z 放样，内侧面朝里；独立的暗色岩壁 + 石钟乳/石笋） —— */
    const wKeys = [[0, 50], [0.10, 62], [0.42, 66], [0.70, 62], [0.88, 50], [0.96, 34], [1, 16]];
    const cKeys = [[0, 120], [0.10, 136], [0.42, 144], [0.70, 138], [0.88, 114], [0.96, 88], [1, 60]];
    const keyAt = (keys, s) => {
      for (let i = 0; i < keys.length - 1; i++) if (s <= keys[i + 1][0]) {
        const t = (s - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
        return lerp(keys[i][1], keys[i + 1][1], smooth(clamp(t, 0, 1)));
      }
      return keys[keys.length - 1][1];
    };
    const ZM = 8, ZB = -170, RS = 22, PS = 16;
    const ipos = [], icol = [], iidx = [];
    const wallPoint = (s, u) => {
      const z = lerp(ZM, ZB, s);
      let w = keyAt(wKeys, s), c = keyAt(cKeys, s);
      let x, y;
      if (u < 0.25) { x = -w; y = (u / 0.25) * 0.56 * c; }
      else if (u > 0.75) { x = w; y = ((1 - u) / 0.25) * 0.56 * c; }
      else { const th = (1 - (u - 0.25) / 0.5) * Math.PI; x = w * Math.cos(th); y = 0.56 * c + 0.44 * c * Math.pow(Math.max(0, Math.sin(th)), 0.82); }
      const k = 1 + 0.045 * Math.sin(s * 29 + u * 9 + 1.2) + 0.03 * Math.sin(s * 15 - u * 14);
      x *= k; y = Math.max(0, y * k);
      // 靠地面的墙脚略向外鼓（洞厅更宽）
      if (y < 28) x += Math.sign(x) * (28 - y) * 0.10;
      const wz = z + 3.5 * Math.sin(u * 8 + s * 11) * Math.sin(Math.PI * Math.min(1, s * 2.2));
      return [x, y, wz];
    };
    const inColor = (x, y, z) => {
      const sB = clamp((ZM - z) / (ZM - ZB), 0, 1);
      const depthK = smooth(clamp((sB - 0.06) / 0.30, 0, 1));
      const h = hash3(x * 0.17, y * 0.15, z * 0.13, 5.3);
      let base = mixL([66, 60, 52], [40, 39, 40], depthK);
      base = mixL(base, [86, 78, 66], (h - 0.5) * 0.5 + 0.25);
      // 洞口一圈被天光照亮（暖褐色），往里迅速沉入冷暗
      if (sB < 0.16) base = mixL(base, [118, 102, 82], (1 - sB / 0.16) * 0.72);
      // 墙脚潮湿的苔绿 / 深青
      if (y < 30) base = mixL(base, [40, 56, 46], clamp((30 - y) / 30, 0, 1) * 0.45 * (0.4 + 0.6 * h));
      // 晶簇附近的冷青反光（后段左壁）
      const dg = Math.hypot(x + 44, (y - 28) * 0.8, z + 142);
      if (dg < 72) base = mixL(base, [42, 96, 100], clamp(1 - dg / 72, 0, 1) * 0.42);
      // 天光落点附近（后段中右）一圈淡淡暖光
      const dg2 = Math.hypot(x - 8, (y - 42) * 0.5, z + 70);
      if (dg2 < 66) base = mixL(base, [104, 92, 72], clamp(1 - dg2 / 66, 0, 1) * 0.24);
      return linc(base);
    };
    for (let i = 0; i <= RS; i++) {
      const s = i / RS;
      for (let j = 0; j <= PS; j++) {
        const p = wallPoint(s, j / PS);
        ipos.push(p[0], p[1], p[2]);
        const c = inColor(p[0], p[1], p[2]); icol.push(c[0], c[1], c[2]);
      }
    }
    for (let i = 0; i < RS; i++) for (let j = 0; j < PS; j++) {
      const a = i * (PS + 1) + j, b = a + 1, c = a + (PS + 1), d = c + 1;
      iidx.push(a, c, b, b, c, d);
    }
    // 后壁封口（把最后一圈收向中心）
    {
      const ci = ipos.length / 3;
      ipos.push(0, 52, ZB - 5);
      const cc = inColor(0, 52, ZB - 4); icol.push(cc[0], cc[1], cc[2]);
      const base = RS * (PS + 1);
      for (let j = 0; j < PS; j++) iidx.push(ci, base + j, base + j + 1);
    }
    const ig = new THREE.BufferGeometry();
    ig.setAttribute("position", new THREE.Float32BufferAttribute(ipos, 3));
    ig.setAttribute("color", new THREE.Float32BufferAttribute(icol, 3));
    ig.setIndex(iidx); ig.computeVertexNormals(); ig.computeBoundingSphere();
    const inner = new THREE.Mesh(ig, matIn); inner.receiveShadow = false; inner.castShadow = false;
    grp.add(inner);

    /* —— 洞厅内石钟乳 / 石笋 / 洞口地上的碎石（并入内壁材质网格） —— */
    {
      const db = new Buf();
      const dripCol = (x, y, z) => {
        const h = hash3(x * 0.21, y * 0.17, z * 0.19, 9.1);
        let c = mixL([44, 42, 40], [86, 76, 62], clamp(h * 0.75 + (y < 20 ? 0.15 : 0), 0, 1));
        if (h < 0.22) c = mixL(c, [46, 66, 58], 0.42);
        return linc(c);
      };
      // 石钟乳：从天花板垂下（位置贴着两侧与后段，不挡中间）
      const dR = mulberry(5517);
      for (const [hx, hz, len, rad] of [[-38, -22, 30, 7.5], [35, -30, 36, 8], [-29, -58, 26, 6.5], [40, -64, 30, 7], [-42, -96, 34, 8], [31, -104, 24, 6], [-36, -132, 28, 7], [27, -138, 32, 7.5], [-20, -156, 24, 6], [8, -158, 30, 7]]) {
        const s = (ZM - hz) / (ZM - ZB);
        const cw = keyAt(cKeys, clamp(s, 0, 1));
        const g = new THREE.ConeGeometry(rad, len, 6, 2); g.rotateX(Math.PI); g.translate(hx, cw - len * 0.46, hz);
        db.geo(g, null, dripCol);
      }
      // 石笋：贴墙脚
      for (const [sx, sz, hh, rad] of [[-46, -16, 24, 9], [47, -44, 30, 10], [-52, -74, 22, 8], [50, -88, 26, 9.5], [-48, -114, 32, 10], [46, -132, 22, 8.5], [-30, -154, 18, 7]]) {
        const g = new THREE.ConeGeometry(rad, hh, 7, 2); g.translate(sx, hh * 0.5 - 3, sz);
        db.geo(g, null, dripCol);
      }
      // 洞口两边的落石
      for (const [lx, lz, rr, sd] of [[-40, 50, 13, 81], [-28, 58, 8, 82], [43, 52, 12, 83], [58, 44, 9, 84], [-58, 36, 10, 85]]) {
        addRock(db, lx, rr * 0.32, lz, rr * 1.15, rr * 0.8, rr, sd, outerColor, { detail: 1, lump: 0.15 });
      }
      const dm = db.mesh(matIn, true, false, true);
      grp.add(dm);
    }

    /* —— 洞厅地面（含洞口外的一段石台引道；顶面 y=0 与 surfaceH 对齐） —— */
    {
      const fpos = [], fcol = [], fidx = [];
      const Z0 = 46, Z1 = ZB - 2, FR = 26, FC = 6;
      for (let i = 0; i <= FR; i++) {
        const s = i / FR, z = lerp(Z0, Z1, s);
        let w;
        if (z > ZM) w = 58 + (z - ZM) * 0.32; else w = keyAt(wKeys, clamp((ZM - z) / (ZM - ZB), 0, 1)) + 6;
        for (let j = 0; j <= FC; j++) {
          const u = j / FC * 2 - 1, x = u * w;
          const edge = Math.max(0, Math.abs(u) - 0.72) / 0.28;
          const y = -edge * edge * 5.0 + (z > ZM ? 0 : -Math.max(0, Math.abs(u) - 0.86) * 8.0);
          fpos.push(x, y + 0.25, z);
          const h = hash3(x * 0.13, 1.7, z * 0.11, 3.1);
          let c = mixL([58, 52, 44], [92, 80, 64], h * 0.7 + 0.2);
          if (z > ZM - 4) c = mixL(c, [112, 98, 78], clamp((z - ZM + 4) / 26, 0, 1) * 0.62);   // 洞口地台受光
          if (h < 0.20) c = mixL(c, [76, 78, 68], 0.42);       // 小砾石 / 潮斑
          // 天光落点：一块被照亮的地面
          const dl = Math.hypot(x - 8, (z + 70) * 1.15);
          if (dl < 34) c = mixL(c, [152, 132, 98], clamp(1 - dl / 34, 0, 1) * 0.52);
          const lc = linc(c); fcol.push(lc[0], lc[1], lc[2]);
        }
      }
      for (let i = 0; i < FR; i++) for (let j = 0; j < FC; j++) {
        const a = i * (FC + 1) + j, b = a + 1, c = a + (FC + 1), d = c + 1;
        fidx.push(a, c, b, b, c, d);
      }
      const fg = new THREE.BufferGeometry();
      fg.setAttribute("position", new THREE.Float32BufferAttribute(fpos, 3));
      fg.setAttribute("color", new THREE.Float32BufferAttribute(fcol, 3));
      fg.setIndex(fidx); fg.computeVertexNormals(); fg.computeBoundingSphere();
      const fm = new THREE.Mesh(fg, matFloor); fm.receiveShadow = true;
      grp.add(fm);
    }

    /* —— 荧光晶簇（HDR 顶点色 → 泛光；青绿主调 + 少量琥珀） —— */
    const crys = new Buf();
    const addCrystal = (bx, by, bz, tiltX, tiltZ, len, rad, seed, accent) => {
      const h = hash3(bx, by, bz, seed);
      const baseC = accent ? [0.24, 0.14, 0.03] : [0.015, 0.16, 0.17];
      const midC = accent ? [0.72, 0.42, 0.09] : [0.06, 0.56, 0.54];
      const tipC = accent ? [1.55, 1.0, 0.42] : [0.72, 1.62, 1.48];
      const colAt = (yy) => { const t = clamp(yy / len, 0, 1); return t < 0.62 ? mixL(baseC, midC, smooth(t / 0.62)) : mixL(midC, tipC, smooth((t - 0.62) / 0.38)); };
      const fnLocal = (x, y, z) => { const c = colAt(y); const f = 0.62 + 0.44 * (0.5 + 0.5 * Math.sin(Math.atan2(z, x) * 6 + seed * 4.3 + y * 0.05)); return [c[0] * f, c[1] * f, c[2] * f]; };
      const e = new THREE.Euler(tiltX, h * 2.0, tiltZ);
      const q = new THREE.Quaternion().setFromEuler(e); const p = new THREE.Vector3(bx, by, bz), sc = new THREE.Vector3(1, 1, 1);
      const m = new THREE.Matrix4().compose(p, q, sc);
      // 柱体 + 尖顶（六方晶）
      const body = new THREE.CylinderGeometry(rad * 0.74, rad, len * 0.76, 6, 1, false); body.translate(0, len * 0.76 * 0.5, 0);
      const tip = new THREE.ConeGeometry(rad * 0.74, len * 0.24, 6, 1, false); tip.translate(0, len * 0.76 + len * 0.12, 0);
      crys.geo(body, m, fnLocal); crys.geo(tip, m, fnLocal);
    };
    const cluster = (cx0, by0, cz0, n, scale, seed, dirX, dirZ, accentChance = 0) => {
      const r = mulberry((seed * 2654435761) >>> 0);
      for (let i = 0; i < n; i++) {
        const a = r() * TAU, off = Math.pow(r(), 0.7) * 14 * scale;
        const bx = cx0 + Math.cos(a) * off * 0.7, bz = cz0 + Math.sin(a) * off;
        const len = (22 + r() * 34) * scale * (i === 0 ? 1.45 : 1);
        const rad = (4.2 + r() * 3.8) * scale;
        const tiltZ = -dirX * (0.18 + r() * 0.55) + (r() - 0.5) * 0.3;
        const tiltX = dirZ * (0.10 + r() * 0.38) + (Math.sin(a) * 0.26);
        addCrystal(bx, by0, bz, tiltX, tiltZ, len, rad, seed + i * 0.37, r() < accentChance);
      }
    };
    cluster(-48, 1, -143, 10, 1.02, 3.1, -0.40, 0.0, 0.16);   // 后段左壁主晶簇（斜着向洞心探出）
    cluster(52, 38, -98, 7, 0.76, 7.7, 0.72, 0.0, 0.22);      // 右壁中部（长在岩壁上）
    cluster(-58, 16, -86, 5, 0.52, 11.3, -0.35, 0.0, 0.12);   // 左壁前段（小簇，不挡路）
    cluster(38, 1, -154, 4, 0.48, 15.9, 0.30, 0.0, 0.35);     // 后壁角落的小簇
    const crystalMesh = crys.mesh(matCrystal, false, false, false);
    grp.add(crystalMesh);

    /* —— 晶簇辉光（Sprite；壳外被巨石挡住） —— */
    const glows = [];
    const mkGlow = (x, y, z, sc, col, base) => {
      const m = new THREE.SpriteMaterial({ map: this.glowTex, color: col, transparent: true, opacity: base, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const s = new THREE.Sprite(m); s.position.set(x, y, z); s.scale.set(sc, sc, 1); s.renderOrder = 6;
      grp.add(s); glows.push({ spr: s, mat: m, base });
    };
    mkGlow(-40, 34, -140, 104, 0x66f2e4, 0.50);
    mkGlow(46, 54, -96, 68, 0x74f0df, 0.40);
    mkGlow(-52, 24, -84, 48, 0x86ead8, 0.32);
    mkGlow(36, 12, -152, 38, 0xffcf80, 0.3);

    /* —— 天光光柱（从洞顶裂隙斜落到地面；白天暖、夜里只留淡淡月蓝） —— */
    const beamTop = new THREE.Vector3(25, 146, -98), beamBot = new THREE.Vector3(8, 0.5, -70);
    const bdir = beamTop.clone().sub(beamBot), blen = bdir.length();
    const beamGeo = new THREE.CylinderGeometry(7.5, 30, blen, 14, 1, true);
    // 顶在 +y → 对齐到 bdir，柱底在 beamBot
    const bq = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), bdir.clone().normalize());
    beamGeo.applyQuaternion(bq);
    beamGeo.translate((beamTop.x + beamBot.x) / 2, (beamTop.y + beamBot.y) / 2, (beamTop.z + beamBot.z) / 2);
    // 让 uv.y 朝下渐隐：CylinderGeometry 的 v 从底 0 到顶 1，beamTex 顶部不透明 → 翻转 v 使光柱从顶向下渐隐
    { const ua = beamGeo.attributes.uv; for (let i = 0; i < ua.count; i++) ua.setY(i, 1 - ua.getY(i)); }
    const beamMat = new THREE.MeshBasicMaterial({ map: this.beamTex, transparent: true, opacity: 0.08, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide, color: 0xffe6b8, fog: false });   // FrontSide：从外面是一层光，走进光柱里自动隐去（不会糊屏）
    const beam = new THREE.Mesh(beamGeo, beamMat); beam.renderOrder = 5; grp.add(beam);
    // 地面光斑
    const poolLightMat = new THREE.MeshBasicMaterial({ map: this.glowTex, transparent: true, opacity: 0.30, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffdf9e, fog: false });
    const poolLight = new THREE.Mesh(new THREE.PlaneGeometry(78, 78), poolLightMat);
    poolLight.rotation.x = -Math.PI / 2; poolLight.position.set(8, 0.42, -70); poolLight.renderOrder = 4; grp.add(poolLight);
    // 光柱里的浮尘（Points，缓慢上浮）
    const NDUST = 18, dGeo = new THREE.BufferGeometry(), dPos = new Float32Array(NDUST * 3), dBase = [];
    const dr = mulberry(8801);
    for (let i = 0; i < NDUST; i++) dBase.push({ t: dr(), a: dr() * TAU, r: dr() * 0.95, sp: 0.02 + dr() * 0.04, ph: dr() * 6 });
    dGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
    const dustMat = new THREE.PointsMaterial({ map: this.softTex, size: 1.9, sizeAttenuation: true, transparent: true, opacity: 0.24, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffe9c0, fog: false });
    const dust = new THREE.Points(dGeo, dustMat); dust.frustumCulled = false; dust.renderOrder = 5; grp.add(dust);

    this.caves.push({
      cv, grp, matOut, matIn, matFloor, matCrystal, matBeam: beamMat, matPoolLight: poolLightMat, beam, poolLight, glows, dust, dustMat, dGeo, dPos, dBase, beamTop, beamBot, crystalMesh, shell, inner
    });
  }

  /* ------------------------------ 每帧动画 ------------------------------ */
  update(anim, dt, camera, curCam, sky, skyInfo, fog) {
    this.time = anim;
    const day = clamp((skyInfo.e + 0.07) / 0.36, 0, 1);
    const amb = sky.amb;
    const fg = linc(fogCol(sky));
    const fogNear = fog.near, fogFar = fog.far;
    for (let fi = 0; fi < this.falls.length; fi++) {
      const F = this.falls[fi];
      const camDx = camera.position.x - F.x, camDz = camera.position.z - F.z, camDy = camera.position.y - F.y;
      const dist = Math.sqrt(camDx * camDx + camDy * camDy + camDz * camDz);
      // 距离太远时整组休眠（在雾外，省掉粒子更新）；组内各 mesh 仍由视锥/雾处理
      const viz = dist < fogFar + 260;
      F.grp.visible = viz;
      if (!viz) continue;
      const fade = 1 - smooth(clamp((dist - fogFar * 0.62) / (fogFar * 0.36), 0, 1));

      // 水潭 uniforms
      const pu = F.poolU;
      pu.uTime.value = anim;
      pu.uFogNear.value = fogNear; pu.uFogFar.value = fogFar;
      pu.uCol.value.set(...rawLin(mix(shade([22, 74, 82], amb), sky.hor, 0.08)));
      pu.uColSh.value.set(...rawLin(mix(shade([74, 126, 118], amb), sky.hor, 0.14)));
      pu.uLight.value.set(...rawLin(mix(shade([182, 214, 204], amb), sky.hor, 0.20)));
      pu.uSkyTop.value.set(lin1(sky.top[0]), lin1(sky.top[1]), lin1(sky.top[2]));
      pu.uSkyHor.value.set(...linc(mix(sky.hor, [255, 255, 255], 0.10)));
      pu.uFogColor.value.set(fg[0], fg[1], fg[2]);
      pu.uSunDir.value.copy(skyInfo.sunDir).normalize();
      pu.uSunCol.value.set(lin1(skyInfo.sunCol[0]), lin1(skyInfo.sunCol[1]), lin1(skyInfo.sunCol[2]));
      pu.uOpacity.value = 0.95 * (0.35 + 0.65 * fade);

      // 水帘 uniforms
      for (const fm of F.fallMats) {
        const u = fm.u;
        u.uTime.value = anim; u.uFogNear.value = fogNear; u.uFogFar.value = fogFar;
        u.uWater.value.set(...rawLin(mix(shade([150, 194, 202], amb), sky.hor, 0.24)));
        u.uDeep.value.set(...rawLin(mix(shade([82, 132, 148], amb), sky.top, 0.14)));
        u.uFoam.value.set(...rawLin(mix(shade([242, 247, 248], 0.55 + 0.45 * amb), sky.hor, 0.08)));
        u.uFogColor.value.set(fg[0], fg[1], fg[2]);
        u.uOpacity.value = fm.base * (0.4 + 0.6 * fade);
      }

      // 水雾粒子
      const mp = F.mPos, dp = F.dPos;
      for (let i = 0; i < F.mBase.length; i++) {
        const b = F.mBase[i];
        const cyc = (anim * b.sp + b.ph) % 1;
        const rr = 4 + cyc * 26 + Math.sin(anim * 0.7 + i) * 3;
        mp[i * 3] = 49 + Math.cos(b.a) * rr * 0.75 - cyc * 8;
        mp[i * 3 + 1] = 2 + cyc * (26 + b.amp * 0.55);
        mp[i * 3 + 2] = -3 + Math.sin(b.a) * rr * 0.85 + Math.sin(anim * 0.6 + b.ph * 9) * 4;
      }
      F.mistGeo.attributes.position.needsUpdate = true;
      for (let i = 0; i < F.dBase.length; i++) {
        const b = F.dBase[i];
        const cyc = ((anim / b.dur + b.ph) % 1 + 1) % 1;
        const tt = cyc * b.dur;
        dp[i * 3] = b.x0 - 8 + b.vx * tt * 0.55;
        dp[i * 3 + 1] = 6 + b.vy * tt - 42 * tt * tt + 30 * cyc;
        dp[i * 3 + 2] = b.z0 + b.vz * tt * 0.7;
      }
      F.dropGeo.attributes.position.needsUpdate = true;
      F.mistMat.opacity = (0.12 + 0.05 * day) * fade;
      F.dropMat.opacity = 0.55 * fade;
      F.rbMat.opacity = 0.26 * clamp((skyInfo.e - 0.10) / 0.32, 0, 1) * fade;
      F.rainbow.visible = F.rbMat.opacity > 0.01;
    }

    for (let ci = 0; ci < this.caves.length; ci++) {
      const C = this.caves[ci];
      const dx = camera.position.x - C.cv.x, dz = camera.position.z - C.cv.z, dy = camera.position.y - C.cv.floorY;
      const dist = Math.sqrt(dx * dx + dz * dz + dy * dy * 0.4);
      const viz = dist < fogFar + 300;
      C.grp.visible = viz;
      if (!viz) continue;
      const fade = 1 - smooth(clamp((dist - fogFar * 0.62) / (fogFar * 0.36), 0, 1));
      const night = clamp(1 - day * 1.15, 0, 1);
      for (const g of C.glows) g.mat.opacity = g.base * (0.72 + 0.36 * night) * (0.25 + 0.75 * fade) * (0.9 + 0.1 * Math.sin(anim * 1.3 + g.spr.position.z));
      C.matBeam.opacity = (0.082 * day + 0.02) * fade;
      C.matBeam.color.set(0.95 + 0.05 * day, 0.82 + 0.15 * day, 0.68 + 0.3 * day);
      C.matPoolLight.opacity = (0.34 * day + 0.05) * fade;
      C.dustMat.opacity = 0.24 * day * fade + 0.04;
      // 光柱浮尘：沿光柱轴缓慢上浮 + 轻微绕轴漂移
      const ax = C.beamTop.x - C.beamBot.x, ay = C.beamTop.y - C.beamBot.y, az = C.beamTop.z - C.beamBot.z;
      for (let i = 0; i < C.dBase.length; i++) {
        const b = C.dBase[i], t = (b.t + anim * b.sp) % 1, r = b.r * (1 - t * 0.72);
        C.dPos[i * 3] = C.beamBot.x + ax * t + Math.cos(b.a + anim * 0.13) * r;
        C.dPos[i * 3 + 1] = C.beamBot.y + ay * t + 2 + Math.sin(anim * 0.4 + b.ph) * 3;
        C.dPos[i * 3 + 2] = C.beamBot.z + az * t + Math.sin(b.a + anim * 0.13) * r;
      }
      C.dGeo.attributes.position.needsUpdate = true;
    }
  }
}
