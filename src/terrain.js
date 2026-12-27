/* ============================================================================
 * terrain.js — 沿路走廊地形 / 土路 / 溪流 / 河流（Three.js 网格）
 * 地形按「路中心横向偏移列」生成条带：路肩、溪谷、河岸这些折线处都有精确列，
 * 和原版 groundH 的折点对齐，不会出现 2D 版里粗网格压不平的锯齿。
 * ========================================================================== */
import * as THREE from "three";
import {
  HALF, CREEK_HALF, WATER_EDGE, TAU, clamp, lerp, mix, mulberry,
  pathX, creekX, creekSurf, riverX, riverHalf, riverSurf, groundH, zoneAt2, flowerFieldAt2, shade, fogCol,
  ATM, GLSL_CLOUD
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

/** 批量地形表面采样器（v2.6.1）：给密草这类「每区块上万次落点」用。
 *  按 8 单位一行预存该行各列的绝对 x 与 groundH 高度（与 terrainSurfH 同一套 columnsAt / 三角剖分），
 *  之后每次查询只做插值 + 线性扫描，免去 columnsAt 与 4 次 groundH 调用（实测 2.38µs → ~0.2µs/次）。
 *  用法：const surf = makeSurfSampler(z0, z1); surf(x, z); z1 - z0 不要超过几十个区块，用完即弃。 */
export function makeSurfSampler(z0, z1) {
  const r0 = Math.floor(z0 / DZ) - 1, r1 = Math.floor(z1 / DZ) + 2;
  const R = r1 - r0 + 1, N = NCOL;
  const xs = new Float32Array(R * N), hs = new Float32Array(R * N);
  const tmp = new Float32Array(N + 2);
  for (let r = 0; r < R; r++) {
    const zr = (r0 + r) * DZ, n = columnsAt(zr, tmp), px = pathX(zr);
    for (let i = 0; i < n; i++) {
      const x = px + tmp[i];
      xs[r * N + i] = x; hs[r * N + i] = groundH(x, zr);
    }
  }
  return function surf(x, z) {
    let r = Math.floor(z / DZ) - r0;
    if (r < 0) r = 0; else if (r > R - 2) r = R - 2;
    const t = clamp((z - r * DZ - r0 * DZ) / DZ, 0, 1);
    const oA = r * N, oB = oA + N;
    let i = 0;
    while (i < N - 2 && xs[oA + i + 1] + (xs[oB + i + 1] - xs[oA + i + 1]) * t < x) i++;
    const xA0 = xs[oA + i], xA1 = xs[oA + i + 1], xB0 = xs[oB + i], xB1 = xs[oB + i + 1];
    const hA0 = hs[oA + i], hA1 = hs[oA + i + 1], hB0 = hs[oB + i], hB1 = hs[oB + i + 1];
    const xcut = xA1 + (xB0 - xA1) * t;               // 对角线 A_{i+1} → B_i 在当前 z 的 x
    if (x <= xcut) {
      const d = xA0 - xA1;
      const alpha = d === 0 ? 0 : clamp((x - xcut) / d, 0, 1 - t);
      return alpha * hA0 + (1 - t - alpha) * hA1 + t * hB0;
    }
    const den = xB1 - xB0;
    const delta = den === 0 ? 0 : clamp((x - xcut) / den, 0, t);
    return (1 - t) * hA1 + (t - delta) * hB0 + delta * hB1;
  };
}

const _c = new THREE.Color();
const ss = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/* 地表配色（v2.5.0 重写）：不再是一整片“傻绿”，按多尺度地貌噪声 + 林下/向阳 + 坡度 + 花海 + 岸边分区块上色：
   - 大区域冷暖：冷深绿 ↔ 鲜草绿；向阳开阔地更黄绿、瘦地/坡顶有干草斑（暖黄褐）
   - 密林下（zoneAt2 高）：更深更冷的林下绿 + 零星枯叶褐
   - 陡坡：草少露干土/岩色（坡越陡越偏土褐）——由 _buildSection 传入坡度 slope
   - 花海区：浅暖黄绿；路肩：土色过渡；溪/河岸：泥沙 + 靠水的湿绿
   颜色整体比旧版降一点荧光感（旧基色 124,168,98 偏高饱和）。 */
function terrainColor(x, z, h, px, slope, out) {
  const zd = zoneAt2(x, z), ff = flowerFieldAt2(x, z);
  const n1 = Math.sin(x * 0.0071 + z * 0.0083 + 0.6) * 0.5 + Math.sin(z * 0.0052 - x * 0.0039 + 2.1) * 0.5;   // 大块（~400-600u）
  const n2 = Math.sin(x * 0.021 - z * 0.017 + 1.3 + Math.sin(z * 0.009) * 1.2) * 0.5 + 0.5;                     // 中块（~120-200u）
  const n3 = Math.sin(x * 0.071 + z * 0.053) * 0.5 + 0.5;                                                         // 细块（~40-60u）
  const n4 = Math.sin(x * 0.21 + Math.sin(z * 0.17) * 1.4) * Math.sin(z * 0.19 - x * 0.11) * 0.5 + 0.5;          // 细纹（~12-20u）
  // 基础草色：背阴处深冷绿 → 向阳处鲜草绿
  let c = mix([76, 118, 84], [102, 146, 90], clamp(0.5 + n1 * 0.55, 0, 1));
  // 中块：开阔地向阳更黄绿；瘦地偏干草黄褐
  c = mix(c, [138, 164, 96], clamp(n2 * 0.95 + (1 - zd) * 0.32 - 0.30, 0, 1) * 0.72);
  c = mix(c, [178, 164, 106], clamp(-n1 * 0.7 + n2 * 0.45 - 0.05, 0, 1) * 0.74);
  // 零星裸土斑（草皮稀疏处露土：n3 亮块 ∩ n2 适中）
  c = mix(c, [158, 138, 100], clamp((n3 - 0.58) * 3.0, 0, 1) * clamp(n2 * 1.1 - 0.22, 0, 1) * 0.52);
  // 密林下：深冷绿 + 零星枯叶褐（林下光照少、落叶多）
  const forest = clamp((zd - 0.42) / 0.50, 0, 1);
  c = mix(c, [58, 98, 76], forest * 0.58);
  c = mix(c, [116, 102, 74], forest * clamp(n2 * 0.9 - 0.05, 0, 1) * 0.34);
  // 花海区：浅暖黄绿（成片小野花远看泛黄）
  c = mix(c, [156, 176, 104], ff * 0.36);
  // 陡坡：草皮挂不住，露干土 / 岩色
  const sl = clamp((slope - 0.32) / 0.85, 0, 1);
  c = mix(c, [148, 130, 96], sl * 0.58);
  c = mix(c, [120, 110, 84], clamp((slope - 1.05) / 1.1, 0, 1) * 0.45);
  // 细纹明暗：打散大列距上的平涂感
  c = mix(c, [122, 158, 100], (n3 - 0.5) * 0.26 + (n4 - 0.5) * 0.16);
  // 路肩：由土色过渡到草色
  const off = Math.abs(x - px);
  if (off < HALF + 18) c = mix([172, 152, 112], c, clamp((off - HALF + 2) / 18, 0.16, 1));
  // 溪岸 / 河岸 / 水下（v2.5.1 重写）：从草 → 湿绿岸带 → 砂石滩 → 湿沙（水线附近压暗）→ 水下河床（暗淤泥）逐级过渡
  {
    const dc = Math.abs(x - creekX(z));
    if (dc < CREEK_HALF + 44) {
      const surf = creekSurf(z), above = h - surf;
      c = mix(c, [146, 136, 108], ss(CREEK_HALF + 32, CREEK_HALF + 2, dc) * 0.58);          // 砂石滩
      c = mix(c, [90, 128, 90], clamp(1 - Math.abs(dc - CREEK_HALF - 24) / 14, 0, 1) * 0.22); // 滩外湿绿岸带
      const wet = 1 - ss(0.8, 7.5, above);                                                  // 水线上 7.5 单位内是湿沙
      c = mix(c, [88, 80, 64], wet * 0.68);
      { const dk = 1 - 0.18 * wet; c = [c[0] * dk, c[1] * dk, c[2] * dk]; }   // ★ c 是 [r,g,b] 数组，不能 c *= 数（会变 NaN）
      const sub = 1 - ss(-3.5, 0.0, above);                                                 // 水下：暗淤泥 + 浅色砂石（透过浅水可见）
      c = mix(c, mix([70, 76, 60], [120, 108, 82], clamp(n3 * 0.6 + n4 * 0.5, 0, 1)), sub * 0.80);
    }
    const dr = Math.abs(x - riverX(z)), rw = riverHalf(z);
    if (dr < rw + 42) {
      const surf = riverSurf(z), above = h - surf;
      c = mix(c, [150, 142, 120], clamp((rw + 30 - dr) / 36, 0, 1) * 0.52);                 // 湖/河滩砂石
      c = mix(c, [92, 128, 98], clamp(1 - Math.abs(dr - rw - 26) / 14, 0, 1) * 0.18);
      const wet = 1 - ss(0.8, 7.5, above);
      c = mix(c, [90, 84, 68], wet * 0.66);
      { const dk = 1 - 0.17 * wet; c = [c[0] * dk, c[1] * dk, c[2] * dk]; }
      const sub = 1 - ss(-3.5, 0.0, above);
      c = mix(c, mix([68, 78, 66], [114, 108, 86], clamp(n3 * 0.6 + n4 * 0.5, 0, 1)), sub * 0.78);
    }
  }
  const v = 0.95 + (n3 - 0.5) * 0.09 + (n4 - 0.5) * 0.05;
  out[0] = clamp(c[0] * v, 0, 255); out[1] = clamp(c[1] * v, 0, 255); out[2] = clamp(c[2] * v, 0, 255);
}

/* ------------------------------ 土路贴图（程序化，无缝纵向平铺） ------------------------------ */
function roadTexture() {
  const W = 640, H = 1280;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(194,174,138)"; g.fillRect(0, 0, W, H);
  const r = mulberry(4242);
  const wrapY = (y, fn) => { fn(y); fn(y - H); fn(y + H); };
  // 中间被踩亮、两侧更暗的横向明暗
  let gr = g.createLinearGradient(0, 0, W, 0);
  gr.addColorStop(0, "rgba(120,96,64,.48)"); gr.addColorStop(0.15, "rgba(158,136,102,0)");
  gr.addColorStop(0.5, "rgba(236,218,184,.20)"); gr.addColorStop(0.85, "rgba(158,136,102,0)");
  gr.addColorStop(1, "rgba(120,96,64,.48)");
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  // 边缘青苔/草屑：让硬边融进两侧草地（更宽更碎）
  for (const side of [0, 1]) {
    for (let i = 0; i < 150; i++) {
      const x = side ? W - r() * 26 : r() * 26;
      const y = r() * H, rx = 3 + r() * 10, ry = 5 + r() * 15;
      const green = r() < 0.58;
      g.fillStyle = green ? `rgba(110,134,80,${0.16 + r() * 0.26})` : `rgba(138,114,80,${0.16 + r() * 0.22})`;
      wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, 0, 0, TAU); g.fill(); });
    }
  }
  // 大块暖/冷色土斑（无缝）
  for (let i = 0; i < 80; i++) {
    const x = r() * W, y = r() * H, rx = 26 + r() * 76, ry = 36 + r() * 100;
    const dark = r() < 0.5;
    g.fillStyle = dark ? `rgba(146,122,88,${0.05 + r() * 0.06})` : `rgba(238,222,192,${0.05 + r() * 0.065})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, 0, 0, TAU); g.fill(); });
  }
  // 雨后未干的深色湿斑（贴边 & 车辙里，低透明）
  for (let i = 0; i < 16; i++) {
    const x = r() < 0.5 ? r() * W * 0.5 : W - r() * W * 0.5;
    const y = r() * H, rx = 14 + r() * 40, ry = 24 + r() * 70;
    g.fillStyle = `rgba(104,86,62,${0.05 + r() * 0.06})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, 0, 0, TAU); g.fill(); });
  }
  // 两道浅浅的磨痕（行走的流动感）
  for (const cx of [W * 0.30, W * 0.70]) {
    gr = g.createLinearGradient(cx - 40, 0, cx + 40, 0);
    gr.addColorStop(0, "rgba(238,224,192,0)"); gr.addColorStop(0.5, "rgba(238,224,192,.17)"); gr.addColorStop(1, "rgba(238,224,192,0)");
    g.fillStyle = gr; g.fillRect(cx - 40, 0, 80, H);
    g.fillStyle = "rgba(148,124,90,.10)"; g.fillRect(cx - 16, 0, 32, H);
    g.fillStyle = "rgba(252,242,216,.11)"; g.fillRect(cx - 1.5, 0, 3, H);
  }
  // 细砂砾（数量加大、略小，近景更细密）
  for (let i = 0; i < 1700; i++) {
    const x = r() * W, y = r() * H, s = 0.6 + r() * 2.0, dark = r() < 0.62;
    g.fillStyle = dark ? `rgba(124,102,74,${0.08 + r() * 0.16})` : `rgba(250,240,216,${0.12 + r() * 0.20})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, s * 1.45, s, 0, 0, TAU); g.fill(); });
  }
  // 稍大的卵石（暗边阴影 + 受光顶面 + 少量带青苔）
  for (let i = 0; i < 120; i++) {
    const x = 16 + r() * (W - 32), y = r() * H, s = 1.8 + r() * 3.6;
    const mossy = r() < 0.16;
    g.fillStyle = `rgba(96,84,66,${0.11 + r() * 0.13})`;
    wrapY(y + s * 0.55, (yy) => { g.beginPath(); g.ellipse(x, yy, s * 1.28, s * 0.88, 0, 0, TAU); g.fill(); });
    g.fillStyle = mossy ? `rgba(120,128,96,${0.42 + r() * 0.2})` : `rgba(206,194,170,${0.42 + r() * 0.24})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, s * 1.08, s * 0.70, 0, 0, TAU); g.fill(); });
    g.fillStyle = `rgba(252,244,224,${0.26 + r() * 0.25})`;
    wrapY(y - s * 0.22, (yy) => { g.beginPath(); g.ellipse(x - s * 0.18, yy, s * 0.52, s * 0.32, 0, 0, TAU); g.fill(); });
  }
  // 细裂纹
  g.lineWidth = 1.3; g.strokeStyle = "rgba(112,92,68,.14)";
  for (let i = 0; i < 12; i++) {
    let x = 34 + r() * (W - 68), y = r() * H;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 34; y += 10 + r() * 18; g.lineTo(x, y); }
    g.stroke();
  }
  // 零散落叶 / 枯枝 / 小花瓣
  const leafCols = ["244,217,138", "232,168,124", "214,140,110", "236,196,150", "210,160,84"];
  for (let i = 0; i < 64; i++) {
    const x = 14 + r() * (W - 28), y = r() * H, rx = 2.2 + r() * 3.1, ry = rx * 0.48, a = r() * TAU;
    g.fillStyle = `rgba(${leafCols[Math.floor(r() * leafCols.length)]},${0.28 + r() * 0.26})`;
    wrapY(y, (yy) => { g.beginPath(); g.ellipse(x, yy, rx, ry, a, 0, TAU); g.fill(); });
  }
  g.strokeStyle = "rgba(128,104,74,.36)"; g.lineWidth = 1.6;
  for (let i = 0; i < 9; i++) {
    const x = 18 + r() * (W - 36), y = r() * H, len = 14 + r() * 22, a = r() * TAU;
    wrapY(y, (yy) => { g.beginPath(); g.moveTo(x, yy); g.lineTo(x + Math.cos(a) * len, yy + Math.sin(a) * len); g.stroke(); });
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/* 给 Lambert 材质注入：世界坐标多频颗粒 + 冷暖大斑（打散顶点色在大列距上的色带）+ 云影 */
function grainMat(mat, amp, key) {
  const pk = Math.min(1, amp / 0.07);   // 色斑强度：地形 1.0、土路 0.64（土路别被染成绿/太黄）
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uCloudT = ATM.uCloudT; sh.uniforms.uCloudSh = ATM.uCloudSh;
    sh.vertexShader = "varying vec3 vShW;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n vShW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = "varying vec3 vShW;\n uniform float uCloudT, uCloudSh;\n" + sh.fragmentShader.replace("#include <color_fragment>",
      "#include <color_fragment>\n" +
      " float _m1 = sin(vShW.x * 0.19 + sin(vShW.z * 0.13) * 1.7) * sin(vShW.z * 0.17 - vShW.x * 0.07);\n" +
      " float _m2 = sin(vShW.x * 0.57 + vShW.z * 0.43) * sin(vShW.z * 0.51 - vShW.x * 0.37);\n" +
      " float _m3 = sin(vShW.x * 0.041 + vShW.z * 0.033) * sin(vShW.z * 0.047 + 1.3);\n" +
      " float _m4 = sin(vShW.x * 1.13 + sin(vShW.z * 0.87) * 1.9) * sin(vShW.z * 1.07 - vShW.x * 0.77);\n" +
      " float _m5 = sin(vShW.x * 0.013 + vShW.z * 0.017 + 1.7) * sin(vShW.z * 0.011 - vShW.x * 0.009 + 0.4);\n" +
      " float _m6 = sin(vShW.x * 0.093 + sin(vShW.z * 0.061) * 1.6) * sin(vShW.z * 0.087 - vShW.x * 0.071 + 1.1);\n" +
      " // 中尺度（~20-80 单位）斑驳：近景地面也能看到干草黄 / 深绿 / 嫩绿的成片变化，而不是一整片平绿\n" +
      " float _m7 = sin(vShW.x * 0.31 + sin(vShW.z * 0.27) * 1.8) * sin(vShW.z * 0.29 - vShW.x * 0.21 + 1.1);\n" +
      " float _m8 = sin(vShW.x * 0.083 + vShW.z * 0.067 + 1.9) * sin(vShW.z * 0.071 - vShW.x * 0.059 + 0.3);\n" +
      " diffuseColor.rgb *= 1.0 + (_m1 * 0.55 + _m2 * 0.25 + _m3 * 0.60 + _m4 * 0.16 + _m6 * 0.10 + (_m7 * 0.075 + _m8 * 0.06) * " + pk.toFixed(3) + ") * " + amp.toFixed(3) + ";\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.10, 0.86), smoothstep(0.15, 0.85, _m8) * " + (0.26 * pk).toFixed(3) + ");\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.86, 0.98, 0.92), smoothstep(0.15, 0.85, -_m8) * " + (0.24 * pk).toFixed(3) + ");\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.22, 1.14, 0.82), smoothstep(0.25, 0.9, _m7) * " + (0.24 * pk).toFixed(3) + ");\n" +
      " // 大块暖草 / 冷湿绿的着色斑（世界尺度，和顶点色互补）\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.10, 1.05, 0.86), smoothstep(0.15, 0.8, _m3) * 0.42);\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.88, 0.99, 0.92), smoothstep(0.15, 0.8, -_m3) * 0.40);\n" +
      " // 更大尺度的干草黄斑 / 苔绿湿斑（打破“傻绿”，远看地面有黄绿斑块）\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.30, 1.17, 0.72), smoothstep(0.05, 0.78, _m5) * " + (0.52 * pk).toFixed(3) + ");\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.78, 1.02, 0.88), smoothstep(0.05, 0.78, -_m5) * " + (0.40 * pk).toFixed(3) + ");\n" +
      GLSL_CLOUD);
  };
  mat.customProgramCacheKey = () => "grain-" + key;
}

/* ------------------------------ 流水贴图（v2.8.0） ------------------------------
   参考 Vlachos 2010《Water Flow in Portal 2》/ Max & Becker 1995「移动纹理平流」：
   不做流体模拟，而是把一张高频涟漪/泡沫贴图沿流向逐像素平流 + 双相位 + 相位抖动（见 waterFrag）。
   这里烘一张 256² 可无缝平铺的「数据贴图」（NoColorSpace / DataTexture）：
     R,G = 顺流拉长 3~4 倍的涟漪高度场梯度（横向 / 纵向斜率；溪水里的细长水纹）
     B   = 顺流拉长的泡沫丝（阈值化各向异性 fbm → 一缕缕白沫）
     A   = 各向同性细碎微纹（波光闪点 / 细泡沫）
   V 轴 = 顺流方向（条纹沿 V 拉长）。所有噪声都是矩形周期的值噪声（Px×Py 周期表）→ 四边无缝。 */
function flowTexture() {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  const mkN = (Px, Py, seed) => { const r = mulberry(seed), t = new Float32Array(Px * Py); for (let i = 0; i < Px * Py; i++) t[i] = r(); return { Px, Py, t }; };
  const samp = (n, u, v) => {
    const x = u * n.Px, y = v * n.Py, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const Px = n.Px, Py = n.Py, t = n.t;
    const x0 = ((ix % Px) + Px) % Px, x1 = (x0 + 1) % Px, y0 = ((iy % Py) + Py) % Py, y1 = (y0 + 1) % Py;
    const a = t[y0 * Px + x0], b = t[y0 * Px + x1], c = t[y1 * Px + x0], d = t[y1 * Px + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  const mkFbm = (octs, seed) => {
    const ns = octs.map(([Px, Py, w], i) => ({ ...mkN(Px, Py, seed + i * 131), w }));
    return (u, v) => { let a = 0, w = 0; for (const o of ns) { a += o.w * samp(o, u, v); w += o.w; } return a / w; };
  };
  // 域扭曲（低频）→ 条纹不是笔直平行线，而是带缓慢弯折
  const wA = mkFbm([[2, 2, 1], [4, 4, 0.5]], 307), wB = mkFbm([[2, 2, 1], [4, 4, 0.5]], 719);
  const hF = mkFbm([[5, 2, 0.60], [11, 3, 0.26], [21, 6, 0.14]], 17);      // 涟漪高度场（横向 5 格、纵向 2 格 → 顺流拉长）
  const fF = mkFbm([[6, 2, 0.54], [12, 3, 0.30], [25, 7, 0.16]], 523);     // 泡沫丝
  const mF = mkFbm([[9, 9, 0.5], [19, 19, 0.3], [37, 37, 0.2]], 811);      // 微纹（各向同性）
  const H = new Float32Array(S * S);
  const F = new Float32Array(S * S), M = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S, i = y * S + x;
      const du = (wA(u, v) - 0.5) * 0.15, dv = (wB(u, v) - 0.5) * 0.10;
      H[i] = hF(u + du, v + dv);
      F[i] = fF(u + du * 1.3, v + dv * 0.8);
      M[i] = mF(u, v);
    }
  }
  /* ★ v2.8.1：原来斜率按 *0.5 缩放，实测梯度只有 ±0.04~0.17 → 存进 8bit 后集中在 0.42~0.58，
     片元 `rg*2-1` 出来只剩 ±0.15 的抖动，完全盖不过旧正弦波 → 水流「看不出在流」。
     现在按实测分位（gu q02/q98 ≈ ±0.16、gv ≈ ±0.043）分别放大，让 rg 铺满 0~1；
     泡沫丝阈值同步下调（分位中位 0.345、q80 0.54 → smoothstep(0.30,0.55) 约三成面积成缕）。 */
  let fmn = 1e9, fmx = -1e9;
  for (let i = 0; i < F.length; i++) { if (F[i] < fmn) fmn = F[i]; if (F[i] > fmx) fmx = F[i]; }
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const GU = 2.8, GV = 10.5;    // 横向 / 顺流方向的梯度放大（把 2%~98% 分位铺到 0.05~0.95）
  for (let y = 0; y < S; y++) {
    const ym = ((y - 1 + S) % S) * S, yp = ((y + 1) % S) * S, y0 = y * S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1 + S) % S, xp = (x + 1) % S;
      const gu = (H[y0 + xp] - H[y0 + xm]) * GU;
      const gv = (H[yp + x] - H[ym + x]) * GV;
      const fn = (F[y0 + x] - fmn) / Math.max(1e-6, fmx - fmn);
      let foam = ss(0.30, 0.56, fn) * (0.55 + 0.45 * M[y0 + x]);
      const o = (y0 + x) * 4;
      data[o] = Math.round(clamp(0.5 + gu, 0, 1) * 255);
      data[o + 1] = Math.round(clamp(0.5 + gv, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(foam, 0, 1) * 255);
      data[o + 3] = Math.round(clamp(M[y0 + x], 0, 1) * 255);
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;   // 线性数据（不设 SRGB）
  return t;
}

/* ------------------------------ 水面 shader ------------------------------ */
const waterVert = `
  attribute float aDepth;   // 水深（水面高度 − 水下地形高度），由地形网格顶点带下来
  attribute vec2 aFlow;     // 顺流平流基坐标：世界 (x,z) mod 384 / 64（贴图平铺坐标；顶点里先取模，片元里数值小、mediump 安全）
  attribute vec2 aTan;      // 河道切向（下游 +z 为正向，xz 单位向量）
  varying vec3 vWorld; varying float vFogDepth; varying vec2 vUv; varying float vDepth; varying vec2 vFlow; varying vec2 vTan;
  void main(){
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz; vUv = uv; vDepth = aDepth; vFlow = aFlow; vTan = aTan;
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const waterFrag = `
  uniform vec3 uCol, uLight, uSkyTop, uSkyHor, uFogColor, uSunDir, uSunCol, uCamPos, uVegA, uVegB;
  uniform float uTime, uFogNear, uFogFar, uFlow, uOpacity, uSunStr, uWave, uEnvOn;
  uniform float uStream, uFlowSpeed;      // v2.8.0：顺流强度（溪 1 / 河 0.35）与河心流速（单位/秒）
  uniform samplerCube tEnv, tEnvPrev;
  uniform sampler2D tFlow;                // 顺流涟漪 / 泡沫丝贴图（见 flowTexture）
  uniform float uEnvBlend;
  varying vec3 vWorld; varying float vFogDepth; varying vec2 vUv; varying float vDepth; varying vec2 vFlow; varying vec2 vTan;
  void main(){
    vec3 V = normalize(uCamPos - vWorld);
    float t = uTime, px = vWorld.x, pz = vWorld.z, ws = uWave;
    float dep = max(vDepth, 0.0);            // 0 岸边 → ~6 中心（世界单位）
    float deepK = smoothstep(0.35, 4.2, dep); // 0 浅水 → 1 深水
    /* 舒缓的水波法线：6 组传播方向/波长各不相同的正弦小波，坡度按各自波矢方向矢量叠加
       （不是几个共用相位的标量波——那种写法会把水面变成一条条平行条纹）。
       两组低频弯折 w1/w2 让波峰线自然弯曲；uFlow 很慢：溪水约 0.85 m/s、河水约 0.6 m/s。 */
    float w1 = sin(px * 0.017 * ws + pz * 0.012 * ws + 0.8 + 1.8 * sin(pz * 0.007 * ws - t * uFlow * 0.22));
    float w2 = sin(pz * 0.014 * ws - px * 0.010 * ws + 2.3 + 1.6 * sin(px * 0.006 * ws + t * 0.07));
    float a1 = cos((px * 0.86 + pz * 0.51) * 0.055 * ws + w1 * 1.5 - t * uFlow);
    float a2 = cos((px * -0.42 + pz * 0.91) * 0.100 * ws + w2 * 1.5 - t * uFlow * 0.7 + 1.4);
    float a3 = cos((px * 0.70 - pz * 0.71) * 0.175 * ws + w1 * 2.0 + t * 0.52 + 0.8);
    float a4 = cos((px * 0.31 + pz * 0.95) * 0.285 * ws - w2 * 2.0 + t * 0.85 + 2.1);
    float a5 = cos((px * 0.97 - pz * 0.24) * 0.395 * ws + w1 * 2.4 - t * 0.6 + 2.9);
    float a6 = cos((px * -0.64 - pz * 0.77) * 0.520 * ws + t * 1.1 + 1.1 + w2);
    vec2 lslope =
      vec2( 0.86, 0.51) * (a1 * 0.040) +
      vec2(-0.42, 0.91) * (a2 * 0.044) +
      vec2( 0.70,-0.71) * (a3 * 0.034) +
      vec2( 0.31, 0.95) * (a4 * 0.026) +
      vec2( 0.97,-0.24) * (a5 * 0.019) +
      vec2(-0.64,-0.77) * (a6 * 0.012);
    /* 水面“风斑”：成片的地方起皱、成片的地方平静如镜；远处细碎波纹逐渐被平均掉 → 更像镜面 */
    float gust = 0.42 + 0.58 * (0.5 + 0.5 * sin(px * 0.016 * ws + pz * 0.012 * ws + 1.1 + 1.4 * sin(pz * 0.0065 * ws - px * 0.008 * ws + 2.7)));
    lslope *= gust * mix(0.38, 1.0, smoothstep(900.0, 120.0, vFogDepth));
    // 浅水区波纹小（贴岸几乎被岸线抹平）、越往深处波纹越足
    lslope *= mix(0.28, 1.0, smoothstep(0.25, 3.2, dep));

    /* —— 顺流平流（v2.8.0）：业界做法（Vlachos 2010 双相位 flow-map 平流 / Max & Becker 1995 移动纹理）——
       旧版只有 6 组各向同性正弦波，相位速度方向杂乱且慢，水面像静止的闪烁镜面、看不出水在流。
       现在把「顺流拉长的涟漪斜率 + 泡沫丝」贴图沿真实河道切线逐像素平流：
         · 流向 = 顶点带下来的河道切向 aTan（下游 +z），不顺着弯道就会被岸边挡住穿帮；
         · 流速剖面 = 河心快、贴岸慢（spd ∝ 0.28→1.0 随水深）→ 河心条纹被拉长、岸边水纹迟缓；
         · 双相位：两个相差半周期的相位各采一次、三角波权重混合（任一层复位瞬间权重为 0，不跳变）；
         · 相位抖动：低频谱相位偏移让不同位置错开复位时刻，整条溪不会一起「呼吸」；
         · 第二相位再错开 (0.37, 0.21) 个贴图，打散两层重合时的节拍感。
       一个周期 CYCLE 秒内贴图最多漂 ~2 张贴图（TILE=64 单位），拉伸在可读范围内。 */
    const float FCYC = 2.1, FTILE = 64.0;
    vec2 fdir = normalize(vTan + vec2(1e-4, 0.0));
    float fspd = uFlowSpeed * mix(0.28, 1.0, smoothstep(0.04, 1.25, dep));
    float jit = 0.5 + 0.5 * sin(vFlow.y * 1.9 + vFlow.x * 3.1 + 1.3) * sin(vFlow.y * 4.3 - vFlow.x * 2.3 + 0.4);
    float fph = t / FCYC + 0.55 * jit;
    float fp0 = fract(fph), fp1 = fract(fph + 0.5);
    float fw0 = 1.0 - abs(2.0 * fp0 - 1.0);
    float fadv = fspd * FCYC / FTILE;
    vec4 fA = texture2D(tFlow, vFlow - fdir * fadv * (fp0 - 0.5));
    vec4 fB = texture2D(tFlow, vFlow - fdir * fadv * (fp1 - 0.5) + vec2(0.37, 0.21));
    vec2 rsl = mix(fA.rg, fB.rg, fw0) * 2.0 - 1.0;       // (横向, 顺流) 涟漪斜率
    float ffoam = mix(fA.b, fB.b, fw0);                  // 顺流泡沫丝
    float fmicro = mix(fA.a, fB.a, fw0);                 // 细碎微纹
    float fStr = uStream * mix(0.55, 1.0, smoothstep(0.08, 1.0, dep)) * mix(0.30, 1.0, smoothstep(900.0, 120.0, vFogDepth));
    vec2 fside = vec2(-fdir.y, fdir.x);
    // v2.8.1：顺流涟漪斜率放大到 0.42（旧 0.105 且贴图 rg 幅度只有 ±0.15，等于没有）；溪水里旧正弦波退到 0.42 权重让位给顺流纹理
    vec2 slope = lslope * mix(1.0, 0.42, clamp(uStream, 0.0, 1.0))
               + (fdir * rsl.y + fside * rsl.x) * (0.42 * fStr);
    // 顺流的「波峰/波谷」亮度场：波峰（朝向下游一侧）亮、波谷暗 —— 同时调制水体与倒影，任何角度看都有一条条亮暗带往下游走
    float fCrest = clamp(0.5 + rsl.y * 0.62 + rsl.x * 0.26 + (fmicro - 0.5) * 0.55, 0.0, 1.0);
    vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
    vec3 R = reflect(-V, n);
    /* 倒影（v2.5.2）：环境立方体贴图 = 水面附近实拍的一圈场景（天空穹顶 / 云 / 晚霞 / 远山 / 岸边树线 / 路灯…），
       R 被波法线扰动 → 倒影随波晃动；颜色与天空实时一致（同一帧渲染结果，走同一套后期）。
       uEnvOn=0 时用解析近似（第一轮立方体面拍完前 / 设备不支持半浮点渲染目标）。 */
    vec3 reflLin;
    if (uEnvOn > 0.5) {
      vec3 Rd = normalize(vec3(R.x, max(R.y, 0.035), R.z));
      // 三个方向轻度柔化（立方体分辨率低，正好接近波面打散的倒影）：新、旧倒影共用同一组方向与权重
      vec3 Rd2 = normalize(Rd + vec3(slope.x, 0.0, slope.y) * 0.16);
      vec3 Rd3 = normalize(Rd + vec3(0.035, 0.0, -0.022));
      reflLin = textureCube(tEnv, Rd).rgb * 0.54 + textureCube(tEnv, Rd2).rgb * 0.30 + textureCube(tEnv, Rd3).rgb * 0.16;
      reflLin *= mix(1.0, 0.62 + 0.78 * fCrest, uStream);   // 倒影叠顺流明暗带（溪水从远处看也能看出水在往下游淌）
      /* 新旧倒影交叉淡入（uEnvBlend 0→1）。
         ★ 旧倒影必须用「完全相同的 3 次采样与权重」：之前旧图只采 1 次 Rd，交换瞬间滤波方式一变，
           即使 blend=0 画面也会突然变一下 —— 那就是「隔一会儿跳一次」的根因。
         ★ smoothstep 缓动：起止速度为 0，淡入开始/结束都没有突兀的速度拐点。 */
      if (uEnvBlend < 0.999) {
        vec3 oldR = textureCube(tEnvPrev, Rd).rgb * 0.54 + textureCube(tEnvPrev, Rd2).rgb * 0.30 + textureCube(tEnvPrev, Rd3).rgb * 0.16;
        float w = uEnvBlend * uEnvBlend * (3.0 - 2.0 * uEnvBlend);
        reflLin = mix(oldR, reflLin, w);
      }
    } else {
      vec3 skyRef = mix(uSkyHor, uSkyTop, smoothstep(0.04, 0.62, clamp(R.y, 0.0, 1.0)));
      float az = atan(R.z, R.x);
      float tl = sin(az * 3.0 + 0.7 + vWorld.z * 0.0007) * 0.5 + sin(az * 7.0 - 1.3 + vWorld.z * 0.004) * 0.3 + sin(az * 13.0 + 2.1) * 0.2;
      vec3 treeRef = mix(uVegA, uVegB, clamp(tl * 0.5 + 0.5, 0.0, 1.0));
      treeRef *= 0.84 + 0.16 * sin(tl * 9.0 + 1.7);
      float treeBand = 1.0 - smoothstep(0.07, 0.36, R.y);
      float gaps = 0.5 + 0.5 * (sin(az * 5.0 + vWorld.x * 0.002) * 0.6 + sin(az * 11.0 + 1.3) * 0.4);
      vec3 refl = mix(skyRef, treeRef, clamp(treeBand * (0.38 + 0.48 * gaps), 0.0, 0.86));
      float bankK = 1.0 - smoothstep(0.4, 3.2, dep);
      refl = mix(refl, refl * vec3(0.60, 0.76, 0.62), bankK * 0.55);
      reflLin = pow(max(refl, 0.0), vec3(2.2));
    }
    /* 菲涅耳：掠射角趋近全反、俯视主要看水体与浅水底；浅水区整体反光弱（看得到水底）。
       v2.5.3：指数 5→4、底色 0.02→0.035 —— 纯物理 F0=0.02 在中角（30~55°）只有 3~5%，
       窄河从岸上看多半是这个角度，倒影几乎看不出来；略提一点让倒影在中角也能读出来（仍远弱于掠射全反）。 */
    float cosV = max(dot(n, V), 0.0);
    float fres = clamp(0.11 + 0.89 * pow(1.0 - cosV, 3.2), 0.0, 1.0) * mix(0.35, 1.0, deepK);
    /* 水体本色随深度过渡：贴岸浅水偏亮偏暖（沙绿、半透出河床），中央深水偏沉偏暗 */
    float edge = min(vUv.x, 1.0 - vUv.x);
    float shallow = 1.0 - smoothstep(0.0, 0.24, edge);
    // v2.5.3：浅水不再大量混入浅色 uLight（以前 (1-deepK)*0.58 让窄河大部分水面变成奶白蓝灰），
    // 浅水改为「更透 + 只带一点水色」（主要靠 alpha 看到河床底）
    vec3 body = mix(uCol, uLight, clamp((1.0 - deepK) * 0.20 + shallow * 0.08, 0.0, 0.9));
    // 俯视也能看到水下的柔和明暗斑纹（交叉波乘积 → 斑块状），不至于是一整块平色
    body += uLight * (0.5 + 0.5 * (a3 * a4 + a2 * a5)) * 0.055;
    body += uLight * (0.5 + 0.5 * (a1 * a5 + a2 * a4)) * 0.030;
    // 顺流带来的明暗带（与反射/高光一起往下游走）与细碎波光
    body *= 1.0 + (fCrest - 0.5) * 0.85 * clamp(uStream, 0.0, 1.0);
    body += uLight * ((fmicro - 0.5) * 0.10 + (fCrest - 0.5) * 0.10) * fStr;
    vec3 colL = mix(pow(max(body, 0.0), vec3(2.2)), reflLin, fres);
    /* 太阳波光：锐利的小亮斑叠在倒影上（波峰闪动），比立方体分辨率能给出的亮斑高光更“闪” */
    float sunRef = max(dot(R, uSunDir), 0.0);
    float glint = pow(sunRef, 200.0) * 1.7 + pow(sunRef, 40.0) * 0.055;
    float ripple = 0.62 + 0.38 * (a3 * a5 + a4 * a6);
    colL += pow(max(uSunCol, 0.0), vec3(2.2)) * glint * ripple * uSunStr * 1.5;
    /* 白沫（v2.8.0 全部改成顺流平流，泡沫跟着水一起走）：
       · 岸边：贴岸浅水带被平流泡沫丝「啃」出断续白边（不再是一圈均匀光环）；
       · 溪心：浅滩/急流处被拉长的白沫缕，沿流向漂（只在小溪等 uStream 高的水面出现）。 */
    float bank = smoothstep(0.95, 0.10, dep);
    float shoreFoam = bank * (0.30 + 0.70 * smoothstep(0.20, 0.62, ffoam));
    // 溪心白沫缕（浅滩急流）：覆盖更宽、更白，随低频谱斑块断续出现
    float rift = smoothstep(0.48, 0.84, ffoam) * smoothstep(0.10, 0.55, dep) * clamp(uStream, 0.0, 1.0)
               * (0.50 + 0.50 * smoothstep(-0.30, 0.45, sin(vFlow.y * 1.3 + vFlow.x * 2.6 + 0.7)));
    float foam = clamp(shoreFoam * 0.44 + rift * (0.58 + 0.30 * fmicro), 0.0, 0.66);   // 乘微纹把大块白沫打碎成泡沫质感
    vec3 foamS = mix(uLight, uSunCol, 0.22) * 1.18;
    foamS = max(foamS, vec3(0.16, 0.19, 0.22));          // 夜里也保留一点可读的月光白
    colL = mix(colL, pow(max(foamS, 0.0), vec3(2.2)), foam);
    /* 雾：远处水面融进雾色（线性空间） */
    float f = smoothstep(uFogNear, uFogFar, vFogDepth);
    colL = mix(colL, pow(max(uFogColor, 0.0), vec3(2.2)), f);
    /* 水岸过渡：贴岸水深→0 处逐渐透明（透出水下湿沙 / 河床的暗色），水与岸不再是一条生硬的分界线；
       浅水整片也偏透（能看清河床的沙石/淤泥），只有深水才接近不透明 */
    float aEdge = smoothstep(0.0, 1.05, dep + 0.12 * sin(px * 0.23 + pz * 0.19 - t * 1.0));
    float aShallow = mix(0.30, 1.0, smoothstep(0.15, 3.4, dep));
    gl_FragColor = vec4(colL, uOpacity * aEdge * aShallow);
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
    grainMat(this.terrainMat, 0.070, "terrain");
    this.roadMat = new THREE.MeshLambertMaterial({ map: roadTexture(), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    grainMat(this.roadMat, 0.045, "road");
    this.flowTex = flowTexture();   // 顺流涟漪 / 泡沫数据贴图（溪、河共用）

    const mkWater = () => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      uniforms: {
        uCol: { value: new THREE.Vector3(0.4, 0.6, 0.75) }, uLight: { value: new THREE.Vector3(0.9, 0.96, 1) },
        uSkyTop: { value: new THREE.Vector3(0.4, 0.55, 0.85) }, uSkyHor: { value: new THREE.Vector3(0.95, 0.85, 0.8) },
        uSunDir: { value: new THREE.Vector3(0, 0.3, 1) }, uSunCol: { value: new THREE.Vector3(1, 0.85, 0.65) },
        uCamPos: { value: new THREE.Vector3(0, 0, 0) }, uSunStr: { value: 1 },
        uFogColor: { value: new THREE.Vector3(1, 1, 1) }, uTime: { value: 0 },
        uFogNear: { value: 130 }, uFogFar: { value: 1180 }, uFlow: { value: 34 }, uOpacity: { value: 0.9 }, uWave: { value: 1 },
        uVegA: { value: new THREE.Vector3(0.05, 0.11, 0.05) }, uVegB: { value: new THREE.Vector3(0.18, 0.19, 0.08) },
        uEnvOn: { value: 0 }, tEnv: { value: null }, tEnvPrev: { value: null }, uEnvBlend: { value: 1 },  // 环境立方体贴图倒影（见 reflect.js）
        tFlow: { value: this.flowTex }, uStream: { value: 0 }, uFlowSpeed: { value: 30 }   // 顺流平流（v2.8.0）
      },
      vertexShader: waterVert, fragmentShader: waterFrag
    });
    // uFlow 调小到原来的 ~1/15：溪水约 0.85 m/s、河水约 0.6 m/s，画面是缓缓流动而不是急流
    // uWave：溪流窄而浅 → 波纹更细更密（1.2）；湖/河开阔 → 大而缓的水面起伏（0.72）
    // v2.8.0：溪流顺流平流全开（uStream=1，河心 ~0.9m/s）；河/湖是开阔缓流只带一点（0.35，~0.24m/s）
    this.creekMat = mkWater(); this.creekMat.uniforms.uFlow.value = 2.6; this.creekMat.uniforms.uOpacity.value = 0.88; this.creekMat.uniforms.uWave.value = 1.2;
    this.creekMat.uniforms.uStream.value = 1.0; this.creekMat.uniforms.uFlowSpeed.value = 92;
    this.riverMat = mkWater(); this.riverMat.uniforms.uFlow.value = 1.8; this.riverMat.uniforms.uOpacity.value = 0.93; this.riverMat.uniforms.uWave.value = 0.72;
    this.riverMat.uniforms.uStream.value = 0.35; this.riverMat.uniforms.uFlowSpeed.value = 24;
  }

  _buildSection(k) {
    const z0 = k * SEC;
    const grp = new THREE.Group();
    const cols = this.colBuf, rgb = this._rgb;

    /* —— 地形 —— */
    const rows = ROWS + 1;
    const vCount = rows * NCOL;
    const pos = new Float32Array(vCount * 3), col = new Float32Array(vCount * 3);
    const hs = this._hs || (this._hs = new Float32Array(vCount)), xs = this._xs || (this._xs = new Float32Array(vCount));
    for (let r = 0; r < rows; r++) {
      const z = z0 + r * DZ, px = pathX(z);
      const n = columnsAt(z, cols);
      for (let cIdx = 0; cIdx < NCOL; cIdx++) {
        const off = cols[Math.min(cIdx, n - 1)];
        const x = px + off, h = groundH(x, z);
        const vi = r * NCOL + cIdx, o = vi * 3;
        pos[o] = x; pos[o + 1] = h; pos[o + 2] = z;
        hs[vi] = h; xs[vi] = x;
      }
    }
    // 第二遍：由高度网格算坡度（中心差分）→ 上色（陡坡露土、林下/向阳草色不同、干草斑……）
    for (let r = 0; r < rows; r++) {
      const z = z0 + r * DZ, px = pathX(z);
      for (let cIdx = 0; cIdx < NCOL; cIdx++) {
        const vi = r * NCOL + cIdx, o = vi * 3;
        const cl = cIdx > 0 ? cIdx - 1 : cIdx, cr = cIdx < NCOL - 1 ? cIdx + 1 : cIdx;
        const ru = r > 0 ? r - 1 : r, rd = r < rows - 1 ? r + 1 : r;
        const gx = (hs[r * NCOL + cr] - hs[r * NCOL + cl]) / Math.max(1, xs[r * NCOL + cr] - xs[r * NCOL + cl]);
        const gz = (hs[rd * NCOL + cIdx] - hs[ru * NCOL + cIdx]) / Math.max(1, (rd - ru) * DZ);
        terrainColor(xs[vi], z, hs[vi], px, Math.sqrt(gx * gx + gz * gz), rgb);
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
      const p = new Float32Array(rows * UC.length * 3), uv = new Float32Array(rows * UC.length * 2), dep = new Float32Array(rows * UC.length), id = [];
      const flw = new Float32Array(rows * UC.length * 2), tanA = new Float32Array(rows * UC.length * 2);
      const wrap384 = (v) => ((v % 384) + 384) % 384 / 64;
      for (let r = 0; r < rows; r++) {
        const z = z0 + r * DZ, cx = creekX(z), y = creekSurf(z);
        // 河道切向（下游 +z）：中心线差分 dx/dz → 归一化 (tx, tz)
        const dxt = creekX(z + 6) - creekX(z - 6), tl = Math.hypot(dxt, 12) || 1, tx = dxt / tl, tz = 12 / tl;
        for (let i = 0; i < UC.length; i++) {
          const x = cx + UC[i] * W, o = (r * UC.length + i) * 3, k2 = (r * UC.length + i) * 2;
          p[o] = x; p[o + 1] = y; p[o + 2] = z;
          dep[r * UC.length + i] = Math.max(0, y - groundH(x, z));      // 水深：水面 − 水下地形
          uv[k2] = (UC[i] + 1) * 0.5; uv[k2 + 1] = z / 60;
          flw[k2] = wrap384(x); flw[k2 + 1] = wrap384(z);
          tanA[k2] = tx; tanA[k2 + 1] = tz;
          if (r < ROWS && i < UC.length - 1) {
            const a = r * UC.length + i, b = a + 1, c2 = a + UC.length, d = c2 + 1;
            id.push(a, c2, b, b, c2, d);
          }
        }
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.BufferAttribute(p, 3));
      cg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      cg.setAttribute("aDepth", new THREE.BufferAttribute(dep, 1));
      cg.setAttribute("aFlow", new THREE.BufferAttribute(flw, 2));
      cg.setAttribute("aTan", new THREE.BufferAttribute(tanA, 2));
      cg.setIndex(id); cg.computeBoundingSphere();
      const creek = new THREE.Mesh(cg, this.creekMat);
      creek.renderOrder = 2; creek.matrixAutoUpdate = false;
      creek.layers.set(2);   // 只给主相机看（主相机启用 layer 2）；倒影相机只看 layer 0 → 倒影里不出现水面
      grp.add(creek);
    }

    /* —— 河流 / 湖泊水面 —— */
    {
      const RSTEP = 3, rrows = ROWS / RSTEP + 1, UC = [-1, -0.7, -0.35, 0, 0.35, 0.7, 1];
      const p = new Float32Array(rrows * UC.length * 3), uv = new Float32Array(rrows * UC.length * 2), dep = new Float32Array(rrows * UC.length), id = [];
      const flw = new Float32Array(rrows * UC.length * 2), tanA = new Float32Array(rrows * UC.length * 2);
      const wrap384 = (v) => ((v % 384) + 384) % 384 / 64;
      for (let r = 0; r < rrows; r++) {
        const z = z0 + r * RSTEP * DZ, rx = riverX(z), rw = riverHalf(z) * WATER_EDGE, y = riverSurf(z);
        const dxt = riverX(z + 12) - riverX(z - 12), tl = Math.hypot(dxt, 24) || 1, tx = dxt / tl, tz = 24 / tl;
        for (let i = 0; i < UC.length; i++) {
          const x = rx + UC[i] * rw, o = (r * UC.length + i) * 3, k2 = (r * UC.length + i) * 2;
          p[o] = x; p[o + 1] = y; p[o + 2] = z;
          dep[r * UC.length + i] = Math.max(0, y - groundH(x, z));
          uv[k2] = (UC[i] + 1) * 0.5; uv[k2 + 1] = z / 120;
          flw[k2] = wrap384(x); flw[k2 + 1] = wrap384(z);
          tanA[k2] = tx; tanA[k2 + 1] = tz;
          if (r < rrows - 1 && i < UC.length - 1) {
            const a = r * UC.length + i, b = a + 1, c2 = a + UC.length, d = c2 + 1;
            id.push(a, c2, b, b, c2, d);
          }
        }
      }
      const rg = new THREE.BufferGeometry();
      rg.setAttribute("position", new THREE.BufferAttribute(p, 3));
      rg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      rg.setAttribute("aDepth", new THREE.BufferAttribute(dep, 1));
      rg.setAttribute("aFlow", new THREE.BufferAttribute(flw, 2));
      rg.setAttribute("aTan", new THREE.BufferAttribute(tanA, 2));
      rg.setIndex(id); rg.computeBoundingSphere();
      const river = new THREE.Mesh(rg, this.riverMat);
      river.renderOrder = 2; river.matrixAutoUpdate = false;
      river.layers.set(2);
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

  /** 按相机 z 维护走廊：前方远、后方近。aheadSec：前方保留的分段数（默认 8；流式视野扩大后由 main 按雾距传入） */
  update(camZ, aheadSec = 8) {
    const kc = Math.floor(camZ / SEC);
    const lo = kc - 3, hi = kc + aheadSec;
    for (let k = lo; k <= hi; k++) if (!this.sections.has(k)) this._buildSection(k);
    for (const k of this.sections.keys()) if (k < lo - 2 || k > hi + 2) this._removeSection(k);
  }

  /** 绑定/启用环境立方体贴图倒影：tex 为 CubeTexture，on=false 时走解析近似 */
  setEnv(tex, on) {
    for (const m of [this.creekMat, this.riverMat]) {
      m.uniforms.tEnv.value = tex;
      m.uniforms.uEnvOn.value = on ? 1 : 0;
    }
  }

  /** 新旧倒影交叉淡入：prevTex 为上一张（可为 null），blend 0→1 */
  setEnvBlend(prevTex, blend) {
    for (const m of [this.creekMat, this.riverMat]) {
      const u = m.uniforms;
      u.tEnvPrev.value = prevTex || u.tEnv.value;
      u.uEnvBlend.value = prevTex ? blend : 1;
    }
  }

  /** 水面/雾/天空反射与太阳波光随时间更新 */
  updateLook(sky, time, fogNear, fogFar, camPos, skyInfo) {
    const fg = fogCol(sky);
    const set = (mat, deepArr, lightArr, flowTint) => {
      const u = mat.uniforms;
      const c = mix(shade(deepArr, sky.amb), sky.hor, 0.08 * sky.amb);
      u.uCol.value.copy(raw(c));
      u.uLight.value.copy(raw(mix(shade(lightArr, sky.amb), sky.hor, flowTint)));
      u.uSkyTop.value.copy(raw(sky.top));
      u.uSkyHor.value.copy(raw(mix(sky.hor, [255, 255, 255], 0.10)));
      u.uFogColor.value.copy(raw(fg));
      if (skyInfo) {
        u.uSunDir.value.copy(skyInfo.sunDir).normalize();
        u.uSunCol.value.copy(raw(skyInfo.sunCol));
        u.uSunStr.value = clamp((skyInfo.e + 0.10) * 2.4, 0, 1);
      }
      if (camPos) u.uCamPos.value.copy(camPos);
      u.uTime.value = time; u.uFogNear.value = fogNear; u.uFogFar.value = fogFar;
      // 反射里的“岸边树线”两色：常绿（深冷绿）↔ 暖秋（橄榄/金绿），随天色明暗
      u.uVegA.value.copy(raw(mix(shade([50, 88, 58], sky.amb), sky.hor, 0.10)));
      u.uVegB.value.copy(raw(mix(shade([112, 120, 64], sky.amb), sky.hor, 0.16)));
    };
    // 水体本色（v2.5.3 再压暗、去蓝）：水色主要靠环境倒影与透出的河床来呈现，本体只是深青绿/深青灰
    set(this.creekMat, [58, 96, 94], [160, 178, 160], 0.18);
    set(this.riverMat, [40, 68, 70], [146, 164, 154], 0.12);
  }

  /** 供俯视点地图用的可拾取网格 */
  raycast(raycaster) {
    const list = [];
    for (const s of this.sections.values()) list.push(s.meshes[0], s.meshes[1]);
    const hits = raycaster.intersectObjects(list, false);
    return hits.length ? hits[0] : null;
  }
}
