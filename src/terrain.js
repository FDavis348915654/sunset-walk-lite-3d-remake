/* ============================================================================
 * terrain.js — 沿路走廊地形 / 土路 / 溪流 / 河流（Three.js 网格）
 * 地形按「路中心横向偏移列」生成条带：路肩、溪谷、河岸这些折线处都有精确列，
 * 和原版 groundH 的折点对齐，不会出现 2D 版里粗网格压不平的锯齿。
 * ========================================================================== */
import * as THREE from "three";
import {
  HALF, CREEK_HALF, WATER_EDGE, TAU, clamp, lerp, mix, mulberry,
  pathX, creekX, creekSurf, riverX, riverHalf, riverSurf, groundH, zoneAt2, flowerFieldAt2, shade, fogCol
} from "./world.js";

const SEC = 240;          // 纵向分区长度
const DZ = 8;             // 纵向行距
const ROWS = SEC / DZ;    // 30 段 → 31 行

const LEFT = [-1500, -1270, -1090, -950, -840, -750, -680, -620, -566, -520, -490, -468];
const CREEK = [-86, -56, -38, -24, -17, -14.8, -7, 0, 7, 14.8, 17, 24, 38, 56, 86];
const MID = [-58, -30, 0, 30, 56, 58, 72, 96, 118, 124, 128, 142, 168, 198, 228];
const RIGHT = [960, 1040, 1150, 1300, 1480, 1700];
const NCOL = LEFT.length + CREEK.length + MID.length + 13 + RIGHT.length;

/** 某一行 z 上的全部列（相对路中心 pathX(z) 的横向偏移），严格升序 */
function columnsAt(z, out) {
  const cc = creekX(z) - pathX(z);
  const rc = riverX(z) - pathX(z);
  const rw = riverHalf(z);
  let n = 0;
  for (let i = 0; i < LEFT.length; i++) out[n++] = LEFT[i];
  for (let i = 0; i < CREEK.length; i++) out[n++] = cc + CREEK[i];
  for (let i = 0; i < MID.length; i++) out[n++] = MID[i];
  out[n++] = rc - rw - 92; out[n++] = rc - rw - 46; out[n++] = rc - rw - 14; out[n++] = rc - rw;
  out[n++] = rc - rw * 0.55; out[n++] = rc - rw * 0.15; out[n++] = rc; out[n++] = rc + rw * 0.15;
  out[n++] = rc + rw * 0.55; out[n++] = rc + rw; out[n++] = rc + rw + 14; out[n++] = rc + rw + 46; out[n++] = rc + rw + 92;
  for (let i = 0; i < RIGHT.length; i++) out[n++] = RIGHT[i];
  // 极端情况下的兜底：保证升序（比如溪中心/河宽取极值时相邻列不交叉）
  for (let i = 1; i < n; i++) if (out[i] < out[i - 1] + 0.5) out[i] = out[i - 1] + 0.5;
  return n;
}

/* —— 与地形网格完全一致的表面高度（给植被/道具落地用） ——
   地形是按列（columnsAt）× 纵向 8 单位一行 的三角网格；远离路/溪/河的列间距很大（最宽 ~150）。
   在起伏或坡坎处，解析 groundH 与网格直线插值能差几到十几单位，直接拿 groundH 当 y 会让
   植被悬空或陷地。这里复用同一 columnsAt 与同一三角剖分（对角线 A_{i+1}→B_i）做重心插值。 */
const _surfA = new Float32Array(80), _surfB = new Float32Array(80);
export function terrainSurfH(x, z) {
  const z0 = Math.floor(z / SEC) * SEC;
  let r = Math.floor((z - z0) / DZ);
  if (r < 0) r = 0; else if (r > ROWS - 1) r = ROWS - 1;
  const rowA = z0 + r * DZ, rowB = rowA + DZ;
  const t = clamp((z - rowA) / DZ, 0, 1);
  const pxA = pathX(rowA), pxB = pathX(rowB);
  const n = columnsAt(rowA, _surfA);
  columnsAt(rowB, _surfB);
  // 沿 t 的列边（三角网格的实际边）：edge_i = lerp(xA_i, xB_i, t)
  let i = 0;
  while (i < n - 2 && lerp(pxA + _surfA[i + 1], pxB + _surfB[i + 1], t) < x) i++;
  const xA0 = pxA + _surfA[i], xA1 = pxA + _surfA[i + 1];
  const xB0 = pxB + _surfB[i], xB1 = pxB + _surfB[i + 1];
  const hA0 = groundH(xA0, rowA), hA1 = groundH(xA1, rowA);
  const hB0 = groundH(xB0, rowB), hB1 = groundH(xB1, rowB);
  const xd = lerp(xA1, xB0, t);            // 对角线 A_{i+1} → B_i 在当前 z 的 x
  if (x <= xd) {
    // 左三角 A_i / A_{i+1} / B_i
    const d = xA0 - xA1;
    const alpha = d === 0 ? 0 : clamp((x - ((1 - t) * xA1 + t * xB0)) / d, 0, 1 - t);
    const beta = 1 - t - alpha;
    return alpha * hA0 + beta * hA1 + t * hB0;
  }
  // 右三角 A_{i+1} / B_i / B_{i+1}
  const den = xB1 - xB0;
  const delta = den === 0 ? 0 : clamp((x - ((1 - t) * xA1 + t * xB0)) / den, 0, t);
  const gamma = t - delta;
  return (1 - t) * hA1 + gamma * hB0 + delta * hB1;
}

const _c = new THREE.Color();
function terrainColor(x, z, h, px, out) {
  const zd = zoneAt2(x, z), ff = flowerFieldAt2(x, z);
  const n = Math.sin(x * 0.071 + z * 0.053) * 0.5 + 0.5;
  const n2 = Math.sin(x * 0.013 + z * 0.017 + 1.3) * 0.5 + 0.5;
  let c = mix([134, 178, 102], [92, 140, 82], clamp(zd * 0.62 + n2 * 0.22 - 0.08, 0, 1));
  c = mix(c, [150, 182, 98], ff * 0.34);
  // 路肩：由土色过渡到草色
  const off = Math.abs(x - px);
  if (off < HALF + 18) c = mix([170, 152, 112], c, clamp((off - HALF + 2) / 18, 0.18, 1));
  // 溪岸 / 河岸 / 水下：泥沙色
  {
    const dc = Math.abs(x - creekX(z));
    if (dc < CREEK_HALF + 30) {
      const k = clamp((creekSurf(z) + 9 - h) / 14, 0, 1);
      c = mix(c, [140, 132, 104], clamp((CREEK_HALF + 14 - dc) / 24, 0, 1) * 0.5 + k * 0.32);
    }
    const dr = Math.abs(x - riverX(z)), rw = riverHalf(z);
    if (dr < rw + 26) {
      const k = clamp((riverSurf(z) + 8 - h) / 14, 0, 1);
      c = mix(c, [134, 132, 112], clamp((rw + 8 - dr) / 22, 0, 1) * 0.42 + k * 0.32);
    }
  }
  const v = 0.93 + n * 0.12;
  out[0] = clamp(c[0] * v, 0, 255); out[1] = clamp(c[1] * v, 0, 255); out[2] = clamp(c[2] * v, 0, 255);
}

/* ------------------------------ 土路贴图（程序化，无缝纵向平铺） ------------------------------ */
function roadTexture() {
  const W = 256, H = 512;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(204,188,152)"; g.fillRect(0, 0, W, H);
  // 两侧压暗的土边
  let gr = g.createLinearGradient(0, 0, 30, 0);
  gr.addColorStop(0, "rgba(150,128,92,.34)"); gr.addColorStop(1, "rgba(150,128,92,0)");
  g.fillStyle = gr; g.fillRect(0, 0, 30, H);
  gr = g.createLinearGradient(W - 30, 0, W, 0);
  gr.addColorStop(0, "rgba(150,128,92,0)"); gr.addColorStop(1, "rgba(150,128,92,.34)");
  g.fillStyle = gr; g.fillRect(W - 30, 0, 30, H);
  const r = mulberry(4242);
  const wrapY = (y, fn) => { fn(y); fn(y - H); fn(y + H); };
  // 土斑 / 色块
  for (let i = 0; i < 30; i++) {
    const x = r() * W, y = r() * H, rx = 14 + r() * 42, ry = 22 + r() * 60;
    const dark = r() < 0.5;
    g.fillStyle = dark ? `rgba(168,146,108,${0.05 + r() * 0.06})` : `rgba(232,216,182,${0.05 + r() * 0.07})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, 0, 0, TAU); g.fill(); });
  }
  // 两道浅浅的磨痕（行走的流动感）
  for (const cx of [W * 0.29, W * 0.72]) {
    gr = g.createLinearGradient(cx - 22, 0, cx + 22, 0);
    gr.addColorStop(0, "rgba(236,222,190,0)"); gr.addColorStop(0.5, "rgba(236,222,190,.20)"); gr.addColorStop(1, "rgba(236,222,190,0)");
    g.fillStyle = gr; g.fillRect(cx - 22, 0, 44, H);
    g.fillStyle = "rgba(160,138,104,.07)"; g.fillRect(cx - 2, 0, 2.4, H);
  }
  // 细砂砾（低对比）
  for (let i = 0; i < 300; i++) {
    const x = r() * W, y = r() * H, s = 0.6 + r() * 1.7, dark = r() < 0.62;
    g.fillStyle = dark ? `rgba(144,122,92,${0.10 + r() * 0.14})` : `rgba(242,230,204,${0.14 + r() * 0.18})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, s * 1.5, s, 0, 0, TAU); g.fill(); });
  }
  // 细裂纹
  g.lineWidth = 1; g.strokeStyle = "rgba(128,106,78,.10)";
  for (let i = 0; i < 7; i++) {
    let x = 30 + r() * (W - 60), y = r() * H;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 4; k++) { x += (r() - 0.5) * 26; y += 8 + r() * 14; g.lineTo(x, y); }
    g.stroke();
  }
  // 零星落叶 / 枯枝
  const leafCols = ["244,217,138", "232,168,124", "214,140,110"];
  for (let i = 0; i < 12; i++) {
    const x = r() * W, y = r() * H, rx = 2 + r() * 2.4, ry = rx * 0.5, a = r() * TAU;
    g.fillStyle = `rgba(${leafCols[Math.floor(r() * 3)]},${0.26 + r() * 0.2})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, a, 0, TAU); g.fill(); });
  }
  g.strokeStyle = "rgba(150,124,90,.28)"; g.lineWidth = 1.4;
  for (let i = 0; i < 3; i++) {
    const x = r() * W, y = r() * H, len = 10 + r() * 14, a = r() * TAU;
    wrapY(y, (yy) => { g.beginPath(); g.moveTo(x, yy); g.lineTo(x + Math.cos(a) * len, yy + Math.sin(a) * len); g.stroke(); });
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/* ------------------------------ 水面 shader ------------------------------ */
const waterVert = `
  varying vec3 vWorld; varying float vFogDepth; varying vec2 vUv;
  void main(){
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz; vUv = uv;
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const waterFrag = `
  uniform vec3 uCol, uLight, uFogColor;
  uniform float uTime, uFogNear, uFogFar, uFlow, uOpacity;
  varying vec3 vWorld; varying float vFogDepth; varying vec2 vUv;
  void main(){
    vec3 col = uCol;
    float z = vWorld.z, x = vWorld.x;
    // 舒缓的水纹：只留顺流慢慢漂移的几道柔光（uFlow 是相位速度，约 0.8 m/s 的漫步节奏）
    float ph = z * 0.062 - uTime * uFlow + sin(x * 0.045 + z * 0.012) * 1.6;
    float s = sin(ph);
    float glint = smoothstep(0.955, 1.0, s) * (0.55 + 0.45 * sin(x * 0.019 + uTime * 0.10));
    float s2 = sin(z * 0.026 - uTime * uFlow * 0.32 + sin(x * 0.07) * 1.8 + 1.3);
    glint += 0.38 * smoothstep(0.972, 1.0, s2);
    // 靠岸的浅色水线（uv.x 靠近 0/1），缓慢呼吸
    float e = 1.0 - smoothstep(0.0, 0.09, min(vUv.x, 1.0 - vUv.x));
    glint += e * 0.14 * (0.5 + 0.5 * sin(z * 0.05 + uTime * 0.28));
    col = mix(col, uLight, clamp(glint, 0.0, 1.0) * 0.38);
    float f = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, f);
    gl_FragColor = vec4(col, uOpacity);
  }`;

function raw(arr, k = 1) { return new THREE.Vector3(clamp(arr[0] * k, 0, 255) / 255, clamp(arr[1] * k, 0, 255) / 255, clamp(arr[2] * k, 0, 255) / 255); }

/* ------------------------------ 地形系统 ------------------------------ */
export class TerrainSystem {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group(); this.group.name = "terrain";
    scene.add(this.group);
    this.sections = new Map();
    this.colBuf = new Float32Array(80);
    this._rgb = [0, 0, 0];

    this.terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.roadMat = new THREE.MeshLambertMaterial({ map: roadTexture(), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });

    const mkWater = () => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      uniforms: {
        uCol: { value: new THREE.Vector3(0.4, 0.6, 0.75) }, uLight: { value: new THREE.Vector3(0.9, 0.96, 1) },
        uFogColor: { value: new THREE.Vector3(1, 1, 1) }, uTime: { value: 0 },
        uFogNear: { value: 130 }, uFogFar: { value: 1180 }, uFlow: { value: 34 }, uOpacity: { value: 0.9 }
      },
      vertexShader: waterVert, fragmentShader: waterFrag
    });
    // uFlow 调小到原来的 ~1/15：溪水约 0.85 m/s、河水约 0.6 m/s，画面是缓缓流动而不是急流
    this.creekMat = mkWater(); this.creekMat.uniforms.uFlow.value = 2.6; this.creekMat.uniforms.uOpacity.value = 0.88;
    this.riverMat = mkWater(); this.riverMat.uniforms.uFlow.value = 1.8; this.riverMat.uniforms.uOpacity.value = 0.93;
  }

  _buildSection(k) {
    const z0 = k * SEC;
    const grp = new THREE.Group();
    const cols = this.colBuf, rgb = this._rgb;

    /* —— 地形 —— */
    const rows = ROWS + 1;
    const vCount = rows * NCOL;
    const pos = new Float32Array(vCount * 3), col = new Float32Array(vCount * 3);
    for (let r = 0; r < rows; r++) {
      const z = z0 + r * DZ, px = pathX(z);
      const n = columnsAt(z, cols);
      for (let cIdx = 0; cIdx < NCOL; cIdx++) {
        const off = cols[Math.min(cIdx, n - 1)];
        const x = px + off, h = groundH(x, z);
        terrainColor(x, z, h, px, rgb);
        const o = (r * NCOL + cIdx) * 3;
        pos[o] = x; pos[o + 1] = h; pos[o + 2] = z;
        _c.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
        col[o] = _c.r; col[o + 1] = _c.g; col[o + 2] = _c.b;
      }
    }
    const idx = new Uint32Array(ROWS * (NCOL - 1) * 6);
    let q = 0;
    for (let r = 0; r < ROWS; r++) for (let ci = 0; ci < NCOL - 1; ci++) {
      const a = r * NCOL + ci, b = a + 1, c2 = a + NCOL, d = c2 + 1;
      idx[q++] = a; idx[q++] = c2; idx[q++] = b;
      idx[q++] = b; idx[q++] = c2; idx[q++] = d;
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    tg.setAttribute("color", new THREE.BufferAttribute(col, 3));
    tg.setIndex(new THREE.BufferAttribute(idx, 1));
    tg.computeVertexNormals();
    tg.computeBoundingSphere();
    const terrain = new THREE.Mesh(tg, this.terrainMat);
    terrain.receiveShadow = true; terrain.matrixAutoUpdate = false;
    grp.add(terrain);

    /* —— 土路（略高于地形，带纹理的窄带） —— */
    {
      const UC = [-1, -0.66, -0.33, 0, 0.33, 0.66, 1];
      const p = new Float32Array(rows * UC.length * 3), uv = new Float32Array(rows * UC.length * 2), id = [];
      for (let r = 0; r < rows; r++) {
        const z = z0 + r * DZ, px = pathX(z);
        for (let i = 0; i < UC.length; i++) {
          const x = px + UC[i] * HALF, y = groundH(x, z) + 0.32;
          const o = (r * UC.length + i) * 3;
          p[o] = x; p[o + 1] = y; p[o + 2] = z;
          uv[(r * UC.length + i) * 2] = (UC[i] + 1) * 0.5; uv[(r * UC.length + i) * 2 + 1] = z / 300;
          if (r < ROWS && i < UC.length - 1) {
            const a = r * UC.length + i, b = a + 1, c2 = a + UC.length, d = c2 + 1;
            id.push(a, c2, b, b, c2, d);
          }
        }
      }
      const rg = new THREE.BufferGeometry();
      rg.setAttribute("position", new THREE.BufferAttribute(p, 3));
      rg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      rg.setIndex(id); rg.computeVertexNormals(); rg.computeBoundingSphere();
      const road = new THREE.Mesh(rg, this.roadMat);
      road.receiveShadow = true; road.matrixAutoUpdate = false;
      grp.add(road);
    }

    /* —— 小溪水面 —— */
    {
      const W = CREEK_HALF * WATER_EDGE, UC = [-1, -0.5, 0, 0.5, 1];
      const p = new Float32Array(rows * UC.length * 3), uv = new Float32Array(rows * UC.length * 2), id = [];
      for (let r = 0; r < rows; r++) {
        const z = z0 + r * DZ, cx = creekX(z), y = creekSurf(z);
        for (let i = 0; i < UC.length; i++) {
          const o = (r * UC.length + i) * 3;
          p[o] = cx + UC[i] * W; p[o + 1] = y; p[o + 2] = z;
          uv[(r * UC.length + i) * 2] = (UC[i] + 1) * 0.5; uv[(r * UC.length + i) * 2 + 1] = z / 60;
          if (r < ROWS && i < UC.length - 1) {
            const a = r * UC.length + i, b = a + 1, c2 = a + UC.length, d = c2 + 1;
            id.push(a, c2, b, b, c2, d);
          }
        }
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.BufferAttribute(p, 3));
      cg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      cg.setIndex(id); cg.computeBoundingSphere();
      const creek = new THREE.Mesh(cg, this.creekMat);
      creek.renderOrder = 2; creek.matrixAutoUpdate = false;
      grp.add(creek);
    }

    /* —— 河流 / 湖泊水面 —— */
    {
      const RSTEP = 3, rrows = ROWS / RSTEP + 1, UC = [-1, -0.7, -0.35, 0, 0.35, 0.7, 1];
      const p = new Float32Array(rrows * UC.length * 3), uv = new Float32Array(rrows * UC.length * 2), id = [];
      for (let r = 0; r < rrows; r++) {
        const z = z0 + r * RSTEP * DZ, rx = riverX(z), rw = riverHalf(z) * WATER_EDGE, y = riverSurf(z);
        for (let i = 0; i < UC.length; i++) {
          const o = (r * UC.length + i) * 3;
          p[o] = rx + UC[i] * rw; p[o + 1] = y; p[o + 2] = z;
          uv[(r * UC.length + i) * 2] = (UC[i] + 1) * 0.5; uv[(r * UC.length + i) * 2 + 1] = z / 120;
          if (r < rrows - 1 && i < UC.length - 1) {
            const a = r * UC.length + i, b = a + 1, c2 = a + UC.length, d = c2 + 1;
            id.push(a, c2, b, b, c2, d);
          }
        }
      }
      const rg = new THREE.BufferGeometry();
      rg.setAttribute("position", new THREE.BufferAttribute(p, 3));
      rg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      rg.setIndex(id); rg.computeBoundingSphere();
      const river = new THREE.Mesh(rg, this.riverMat);
      river.renderOrder = 2; river.matrixAutoUpdate = false;
      grp.add(river);
    }

    grp.matrixAutoUpdate = false;
    this.group.add(grp);
    this.sections.set(k, { group: grp, meshes: grp.children.slice() });
    return grp;
  }

  _removeSection(k) {
    const s = this.sections.get(k); if (!s) return;
    for (const m of s.meshes) m.geometry.dispose();
    this.group.remove(s.group);
    this.sections.delete(k);
  }

  /** 按相机 z 维护走廊：前方远、后方近 */
  update(camZ) {
    const kc = Math.floor(camZ / SEC);
    const lo = kc - 3, hi = kc + 8;
    for (let k = lo; k <= hi; k++) if (!this.sections.has(k)) this._buildSection(k);
    for (const k of this.sections.keys()) if (k < lo - 2 || k > hi + 2) this._removeSection(k);
  }

  /** 水面/雾颜色随时间更新 */
  updateLook(sky, time, fogNear, fogFar) {
    const fg = fogCol(sky);
    const set = (mat, base, flowTint) => {
      const u = mat.uniforms;
      const sh = shade(base, sky.amb);
      const c = mix(sh, sky.hor, 0.09 * sky.amb);
      u.uCol.value.copy(raw(c));
      u.uLight.value.copy(raw(mix(mix([228, 246, 252], sky.hor, 0.25), sky.hor, flowTint)));
      u.uFogColor.value.copy(raw(fg));
      u.uTime.value = time; u.uFogNear.value = fogNear; u.uFogFar.value = fogFar;
    };
    set(this.creekMat, [110, 172, 202], 0.2);
    set(this.riverMat, [80, 146, 190], 0.12);
  }

  /** 供俯视点地图用的可拾取网格 */
  raycast(raycaster) {
    const list = [];
    for (const s of this.sections.values()) list.push(s.meshes[0], s.meshes[1]);
    const hits = raycaster.intersectObjects(list, false);
    return hits.length ? hits[0] : null;
  }
}
