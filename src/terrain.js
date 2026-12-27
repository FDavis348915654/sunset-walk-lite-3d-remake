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

const _c = new THREE.Color();
function terrainColor(x, z, h, px, out) {
  const zd = zoneAt2(x, z), ff = flowerFieldAt2(x, z);
  const n = Math.sin(x * 0.071 + z * 0.053) * 0.5 + 0.5;
  const n2 = Math.sin(x * 0.013 + z * 0.017 + 1.3) * 0.5 + 0.5;
  // 大块暖干草 / 冷深绿斑块：打破整片均匀绿，和远山、树冠的冷暖层次呼应
  const patchW = Math.sin(x * 0.029 + z * 0.021 + 1.7) * 0.5 + 0.5;
  const patchC = Math.sin(x * 0.012 - z * 0.025 + 0.4) * 0.5 + 0.5;
  const fine = Math.sin(x * 0.21 + Math.sin(z * 0.17) * 1.4) * Math.sin(z * 0.19 - x * 0.11) * 0.5 + 0.5;
  let c = mix([124, 168, 98], [86, 136, 84], clamp(zd * 0.62 + n2 * 0.22 - 0.08, 0, 1));
  c = mix(c, [150, 182, 100], ff * 0.34);
  c = mix(c, [158, 172, 108], patchW * 0.15);
  c = mix(c, [82, 128, 88], patchC * 0.12);
  c = mix(c, [138, 176, 102], (fine - 0.5) * 0.16);
  // 路肩：由土色过渡到草色
  const off = Math.abs(x - px);
  if (off < HALF + 18) c = mix([170, 152, 112], c, clamp((off - HALF + 2) / 18, 0.18, 1));
  // 溪岸 / 河岸 / 水下：泥沙色 + 靠水边的湿地暗绿
  {
    const dc = Math.abs(x - creekX(z));
    if (dc < CREEK_HALF + 34) {
      const k = clamp((creekSurf(z) + 9 - h) / 14, 0, 1);
      c = mix(c, [140, 132, 104], clamp((CREEK_HALF + 14 - dc) / 24, 0, 1) * 0.5 + k * 0.32);
      c = mix(c, [96, 132, 92], clamp(1 - Math.abs(dc - CREEK_HALF - 20) / 14, 0, 1) * 0.22);
    }
    const dr = Math.abs(x - riverX(z)), rw = riverHalf(z);
    if (dr < rw + 30) {
      const k = clamp((riverSurf(z) + 8 - h) / 14, 0, 1);
      c = mix(c, [134, 132, 112], clamp((rw + 8 - dr) / 22, 0, 1) * 0.42 + k * 0.32);
      c = mix(c, [92, 126, 96], clamp(1 - Math.abs(dr - rw - 22) / 14, 0, 1) * 0.20);
    }
  }
  const v = 0.94 + n * 0.11;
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
      " diffuseColor.rgb *= 1.0 + (_m1 * 0.55 + _m2 * 0.25 + _m3 * 0.60 + _m4 * 0.16) * " + amp.toFixed(3) + ";\n" +
      " // 大块暖草 / 冷湿绿的着色斑（世界尺度，和顶点色互补）\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.10, 1.05, 0.86), smoothstep(0.15, 0.8, _m3) * 0.42);\n" +
      " diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.88, 0.99, 0.92), smoothstep(0.15, 0.8, -_m3) * 0.40);\n" +
      GLSL_CLOUD);
  };
  mat.customProgramCacheKey = () => "grain-" + key;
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
  uniform vec3 uCol, uLight, uSkyTop, uSkyHor, uFogColor, uSunDir, uSunCol, uCamPos;
  uniform float uTime, uFogNear, uFogFar, uFlow, uOpacity, uSunStr, uWave;
  varying vec3 vWorld; varying float vFogDepth; varying vec2 vUv;
  void main(){
    vec3 V = normalize(uCamPos - vWorld);
    float t = uTime, px = vWorld.x, pz = vWorld.z, ws = uWave;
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
    vec2 slope =
      vec2( 0.86, 0.51) * (a1 * 0.040) +
      vec2(-0.42, 0.91) * (a2 * 0.044) +
      vec2( 0.70,-0.71) * (a3 * 0.034) +
      vec2( 0.31, 0.95) * (a4 * 0.026) +
      vec2( 0.97,-0.24) * (a5 * 0.019) +
      vec2(-0.64,-0.77) * (a6 * 0.012);
    /* 水面“风斑”：成片的地方起皱、成片的地方平静如镜；远处细碎波纹逐渐被平均掉 → 更像镜面 */
    float gust = 0.42 + 0.58 * (0.5 + 0.5 * sin(px * 0.016 * ws + pz * 0.012 * ws + 1.1 + 1.4 * sin(pz * 0.0065 * ws - px * 0.008 * ws + 2.7)));
    slope *= gust * mix(0.38, 1.0, smoothstep(900.0, 120.0, vFogDepth));
    vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
    /* 天空反射：用反射方向近似天色（顶端天色 → 地平线色），再叠太阳方向的暖光 */
    vec3 R = reflect(-V, n);
    vec3 refl = mix(uSkyHor, uSkyTop, smoothstep(0.0, 0.55, clamp(R.y, 0.0, 1.0)));
    float sunRef = max(dot(R, uSunDir), 0.0);
    refl += uSunCol * (pow(sunRef, 6.0) * 0.24 + pow(sunRef, 42.0) * 0.85) * uSunStr;
    /* 菲涅耳：掠射看反射为主、俯视看水体色 */
    float fres = clamp(0.03 + 0.97 * pow(1.0 - max(dot(n, V), 0.0), 4.0), 0.0, 1.0);
    /* 近岸浅水偏亮、中央水深偏沉 */
    float edge = min(vUv.x, 1.0 - vUv.x);
    float shallow = 1.0 - smoothstep(0.0, 0.24, edge);
    vec3 body = mix(uCol, uLight, shallow * 0.32);
    // 俯视也能看到水下的柔和明暗斑纹（交叉波乘积 → 斑块状），不至于是一整块平色
    body += uLight * (0.5 + 0.5 * (a3 * a4 + a2 * a5)) * 0.055;
    body += uLight * (0.5 + 0.5 * (a1 * a5 + a2 * a4)) * 0.030;
    /* 太阳波光 + 顺流柔光 */
    float glint = pow(max(dot(R, uSunDir), 0.0), 90.0) * 1.6 + pow(sunRef, 20.0) * 0.16;
    float ripple = 0.55 + 0.45 * (a3 * a5 + a4 * a6);
    vec3 col = mix(body, refl, fres * 0.72);
    col += uSunCol * glint * ripple * uSunStr;
    /* 岸线细浪：很淡的一线亮边，随水流缓慢呼吸 */
    float foamWave = 0.5 + 0.5 * sin(pz * 0.09 - t * uFlow * 1.6 + sin(px * 0.08) * 2.0);
    float foam = (1.0 - smoothstep(0.0, 0.085, edge)) * (0.45 + 0.55 * foamWave);
    col = mix(col, mix(uLight, uSunCol, 0.25), foam * 0.30);
    float f = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, f);
    // 输出线性光，交给 post 统一 tone map + sRGB
    gl_FragColor = vec4(pow(max(col, 0.0), vec3(2.2)), uOpacity);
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

    const mkWater = () => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      uniforms: {
        uCol: { value: new THREE.Vector3(0.4, 0.6, 0.75) }, uLight: { value: new THREE.Vector3(0.9, 0.96, 1) },
        uSkyTop: { value: new THREE.Vector3(0.4, 0.55, 0.85) }, uSkyHor: { value: new THREE.Vector3(0.95, 0.85, 0.8) },
        uSunDir: { value: new THREE.Vector3(0, 0.3, 1) }, uSunCol: { value: new THREE.Vector3(1, 0.85, 0.65) },
        uCamPos: { value: new THREE.Vector3(0, 0, 0) }, uSunStr: { value: 1 },
        uFogColor: { value: new THREE.Vector3(1, 1, 1) }, uTime: { value: 0 },
        uFogNear: { value: 130 }, uFogFar: { value: 1180 }, uFlow: { value: 34 }, uOpacity: { value: 0.9 }, uWave: { value: 1 }
      },
      vertexShader: waterVert, fragmentShader: waterFrag
    });
    // uFlow 调小到原来的 ~1/15：溪水约 0.85 m/s、河水约 0.6 m/s，画面是缓缓流动而不是急流
    // uWave：溪流窄而浅 → 波纹更细更密（1.2）；湖/河开阔 → 大而缓的水面起伏（0.72）
    this.creekMat = mkWater(); this.creekMat.uniforms.uFlow.value = 2.6; this.creekMat.uniforms.uOpacity.value = 0.88; this.creekMat.uniforms.uWave.value = 1.2;
    this.riverMat = mkWater(); this.riverMat.uniforms.uFlow.value = 1.8; this.riverMat.uniforms.uOpacity.value = 0.93; this.riverMat.uniforms.uWave.value = 0.72;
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
    };
    set(this.creekMat, [94, 146, 168], [205, 232, 238], 0.22);
    set(this.riverMat, [52, 104, 148], [190, 222, 236], 0.14);
  }

  /** 供俯视点地图用的可拾取网格 */
  raycast(raycaster) {
    const list = [];
    for (const s of this.sections.values()) list.push(s.meshes[0], s.meshes[1]);
    const hits = raycaster.intersectObjects(list, false);
    return hits.length ? hits[0] : null;
  }
}
