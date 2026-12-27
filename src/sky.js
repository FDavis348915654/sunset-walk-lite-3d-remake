/* ============================================================================
 * sky.js — 天空穹顶 / 太阳 / 月亮 / 星星 / 云 / 远山 / 飞鸟 / 全局光照
 * 配色完全沿用原版 SKY_K 关键帧与 drawSun 的 e 公式（太阳改成东升西落、方位角 sunAz），只是从 2D 画布换成 3D 天体。
 * ========================================================================== */
import * as THREE from "three";
import {
  TAU, clamp, lerp, mix, shade, sunElev, sunAz, MOON_AZ,
  skyAt, fogCol, lampLevel, mulberry, ATM
} from "./world.js";

/** 把 sRGB 0..255 数组直接写进一个 THREE.Color（自动转线性工作空间） */
export function setCol(target, arr, k = 1) {
  return target.setRGB(clamp(arr[0] * k, 0, 255) / 255, clamp(arr[1] * k, 0, 255) / 255, clamp(arr[2] * k, 0, 255) / 255, THREE.SRGBColorSpace);
}
/** sRGB 0..255 → 0..1 vec3（给自定义 shader 直接输出 sRGB 时用） */
function rawRGB(arr, k = 1) { return new THREE.Vector3(clamp(arr[0] * k, 0, 255) / 255, clamp(arr[1] * k, 0, 255) / 255, clamp(arr[2] * k, 0, 255) / 255); }

/* ------------------------------ 程序化贴图 ------------------------------ */
function radialTex(size, stops) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d");
  const r = size / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [p, col] of stops) gr.addColorStop(p, col);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function sunDiscTex() {
  return radialTex(128, [[0, "rgba(255,255,255,1)"], [0.72, "rgba(255,255,255,1)"], [0.86, "rgba(255,255,255,.55)"], [1, "rgba(255,255,255,0)"]]);
}
function glowTex() {
  return radialTex(128, [[0, "rgba(255,255,255,.95)"], [0.22, "rgba(255,255,255,.55)"], [0.5, "rgba(255,255,255,.16)"], [1, "rgba(255,255,255,0)"]]);
}
function moonTex() {
  const s = 128, c = document.createElement("canvas"); c.width = c.height = s;
  const g = c.getContext("2d");
  g.fillStyle = "#f6f1df"; g.beginPath(); g.arc(s / 2, s / 2, s * 0.34, 0, TAU); g.fill();
  g.globalCompositeOperation = "destination-out";
  g.beginPath(); g.arc(s / 2 + s * 0.15, s / 2 - s * 0.08, s * 0.31, 0, TAU); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function birdsTex() {
  const c = document.createElement("canvas"); c.width = 256; c.height = 96;
  const g = c.getContext("2d");
  g.strokeStyle = "rgba(50,58,66,1)"; g.lineCap = "round"; g.lineJoin = "round";
  function one(x, y, s) {
    g.lineWidth = 3.4 * s;
    g.beginPath();
    g.moveTo(x - 15 * s, y + 3 * s); g.quadraticCurveTo(x - 6 * s, y - 7 * s, x, y);
    g.quadraticCurveTo(x + 6 * s, y - 7 * s, x + 15 * s, y + 3 * s);
    g.stroke();
  }
  one(60, 40, 1.1); one(120, 30, 0.9); one(180, 44, 1.0); one(145, 58, 0.75);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** 太阳光芒：自中心向外的放射细束（低太阳时叠在光晕上） */
function raysTex() {
  const s = 256, c = document.createElement("canvas"); c.width = c.height = s;
  const g = c.getContext("2d"), cx = s / 2, cy = s / 2, r = mulberry(913);
  g.globalCompositeOperation = "lighter";
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * TAU + (r() - 0.5) * 0.12;
    const len = s * (0.30 + r() * 0.20), w = 0.018 + r() * 0.030, al = 0.30 + r() * 0.55;
    const grd = g.createLinearGradient(cx, cy, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
    grd.addColorStop(0, `rgba(255,255,255,${al})`);
    grd.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(cx + Math.cos(a - w) * len, cy + Math.sin(a - w) * len);
    g.lineTo(cx, cy);
    g.lineTo(cx + Math.cos(a + w) * len, cy + Math.sin(a + w) * len);
    g.closePath(); g.fill();
  }
  const rg = g.createRadialGradient(cx, cy, 0, cx, cy, s * 0.2);
  rg.addColorStop(0, "rgba(255,255,255,.65)"); rg.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = rg; g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
/** 横向长条辉光（日落/日出时贴在太阳高度的镜头 flare 条） */
function streakTex() {
  const w = 512, h = 64, c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d");
  const gx = g.createLinearGradient(0, 0, w, 0);
  gx.addColorStop(0, "rgba(255,255,255,0)"); gx.addColorStop(0.34, "rgba(255,255,255,.34)");
  gx.addColorStop(0.5, "rgba(255,255,255,.95)"); gx.addColorStop(0.66, "rgba(255,255,255,.34)"); gx.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gx; g.fillRect(0, 0, w, h);
  const gy = g.createLinearGradient(0, 0, 0, h);
  gy.addColorStop(0, "rgba(0,0,0,0)"); gy.addColorStop(0.5, "rgba(0,0,0,1)"); gy.addColorStop(1, "rgba(0,0,0,0)");
  g.globalCompositeOperation = "destination-in"; g.fillStyle = gy; g.fillRect(0, 0, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/* ------------------------------ 远山脊线 ------------------------------ */
const FOCAL_REF = 560;
function buildRidge(radius, baseAngle, ampAngle, cycles, seed, segments) {
  const pos = new Float32Array((segments + 1) * 2 * 3);
  const col = new Float32Array((segments + 1) * 2 * 3);
  const idx = [];
  for (let i = 0; i <= segments; i++) {
    const az = (i / segments) * TAU, a = az / TAU;
    // ★ 所有谐波必须是整圈（a=0 与 a=1）的整数倍周期，否则方位角 0 处首尾接不上，
    //   正前方（+z 道路尽头）会出现一道垂直断崖——之前“远处像一堵堵方块墙”就是它。
    const p = 0.62 * Math.sin(TAU * cycles * a + seed)
            + 0.30 * Math.sin(TAU * cycles * 2 * a + seed * 1.7)
            + 0.14 * Math.sin(TAU * cycles * 3 * a + seed * 2.9)
            + 0.55 * Math.sin(TAU * 3 * a + seed * 0.7)
            + 0.28 * Math.sin(TAU * 5 * a + seed * 1.3)
            // 山脊上的两段高频细齿（仍是整圈整数周期）：远看像覆在林线/树梢上的起伏，不再是一条光滑的沙丘线
            + 0.13 * Math.sin(TAU * (cycles * 4 + 5) * a + seed * 4.1)
            + 0.08 * Math.sin(TAU * (cycles * 9 + 1) * a + seed * 5.3);
    const ang = baseAngle + ampAngle * (p / 2.1);
    const top = radius * Math.tan(ang);
    const x = Math.sin(az) * radius, z = Math.cos(az) * radius;
    const o = i * 6;
    pos[o] = x; pos[o + 1] = top; pos[o + 2] = z;
    pos[o + 3] = x; pos[o + 4] = -radius * 0.22; pos[o + 5] = z;
    // 空气透视：山脊顶部略暗偏冷像剪影，越往山脚越亮偏暖、融进地平线的雾光里
    col[o] = 0.86; col[o + 1] = 0.89; col[o + 2] = 0.95;
    col[o + 3] = 1.16; col[o + 4] = 1.09; col[o + 5] = 0.98;
    if (i < segments) {
      const a = i * 2, b = a + 1, c2 = a + 2, d = a + 3;
      idx.push(a, b, c2, b, d, c2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  return geo;
}

/** 云烘焙小工具（v2.8.0）：矩形周期值噪声（Px×Py 周期表 → 四边无缝）、fbm、Worley(反相 F1 细胞噪声) */
function cloudTools() {
  const mkN = (Px, Py, seed) => { const r = mulberry(seed), t = new Float32Array(Px * Py); for (let i = 0; i < Px * Py; i++) t[i] = r(); return { Px, Py, t }; };
  const samp = (n, u, v) => {
    const x = u * n.Px, y = v * n.Py, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const Px = n.Px, Py = n.Py, t = n.t;
    const x0 = ((ix % Px) + Px) % Px, x1 = (x0 + 1) % Px, y0 = ((iy % Py) + Py) % Py, y1 = (y0 + 1) % Py;
    const a = t[y0 * Px + x0], b = t[y0 * Px + x1], c = t[y1 * Px + x0], d = t[y1 * Px + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  const fbm = (octs, seed) => {
    const ns = octs.map(([Px, Py, w], i) => ({ ...mkN(Px, Py, seed + i * 131), w }));
    return (u, v) => { let a = 0, w = 0; for (const o of ns) { a += o.w * samp(o, u, v); w += o.w; } return a / w; };
  };
  /** 反相 Worley（F1 距离取反：胞元中心最亮 → 一团团「鼓包」）；P = 每张贴图的细胞数 */
  const worley = (P, seed) => {
    const r = mulberry(seed), pts = new Float32Array(P * P * 2);
    for (let i = 0; i < P * P; i++) { pts[i * 2] = r(); pts[i * 2 + 1] = r(); }
    return (u, v) => {
      const x = u * P, y = v * P, ix = Math.floor(x), iy = Math.floor(y);
      let best = 9;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx, cy = iy + dy, wx = ((cx % P) + P) % P, wy = ((cy % P) + P) % P;
        const px = cx + pts[(wy * P + wx) * 2], py = cy + pts[(wy * P + wx) * 2 + 1];
        const ddx = px - x, ddy = py - y, d = ddx * ddx + ddy * ddy;
        if (d < best) best = d;
      }
      return 1 - Math.min(1, Math.sqrt(best) * 1.28);
    };
  };
  return { mkN, samp, fbm, worley };
}

/* ------------------------------ 云贴图（v2.8.0 重做：天气图 + Perlin-Worley 细节图） ------------------------------
   参考业界做法（Schneider & Vos, SIGGRAPH 2015《The Real-Time Volumetric Cloudscapes of Horizon: Zero Dawn》/
   GPU Pro 7；Bauer et al. SIGGRAPH 2019 RDR2；Hillaire Frostbite 2016；iq《2D dynamic clouds》《domain warping》）：
   把「云长在哪里」和「云长什么样」分开，彻底去掉「一张噪声反复平铺、一眼看出规律」的观感：
   · cloudWeatherTex（256²）：天气图。云的大系统分布由图决定——整片可见天穹只铺一张（1 张 = 6 个壳坐标单位），
     天空范围内不重复采样 → 云系布局是独一无二的；R = 低层积云覆盖场，G = 高层云席覆盖场，B = 云型（侵蚀强弱），
     A = 域扭曲场。全部是「域扭曲 + 周期值噪声 fbm」烘焙（周期表保证绕 360° 无缝；不做直方图均衡，保留团块结构）。
   · cloudDetailTex（256²）：细节图，四通道打包省纹理单元：
     R = Perlin 型平滑 fbm（大形），G = Worley billow fbm（反相 F1 细胞 → 蓬松花椰菜团），
     B = 高频 Worley（只啃边缘），A = 横向拉长的卷云丝。
   片元里按 Nubis 套路组合：Perlin-Worley 形状 → 覆盖率阈值「平移」（remap，不是相乘）→ 细 Worley 侵蚀边缘
   → 朝太阳方向偏移采样做 Beer-Powder 自遮挡 + 方向导数浮雕明暗 → 高层薄云 / 低层积云两层壳各自平流。 */
function cloudWeatherTex(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const { fbm } = cloudTools();
  // 低频域扭曲场（两个不同 seed → 二维扭曲向量）
  const w1 = fbm([[2, 2, 0.6], [4, 4, 0.4]], 101), w2 = fbm([[2, 2, 0.6], [4, 4, 0.4]], 211);
  const w3 = fbm([[2, 2, 0.6], [5, 5, 0.4]], 307), w4 = fbm([[2, 2, 0.6], [5, 5, 0.4]], 401);
  const covLoRaw = fbm([[2, 2, 0.52], [4, 4, 0.27], [8, 8, 0.14], [16, 16, 0.07]], 11);   // 低层积云：大块云席
  const covHiRaw = fbm([[3, 3, 0.50], [6, 6, 0.30], [12, 12, 0.20]], 23);                  // 高层云席：更宽更连贯
  const typRaw = fbm([[2, 2, 0.55], [5, 5, 0.45]], 37);                                   // 云型
  const warpRaw = fbm([[3, 3, 0.6], [7, 7, 0.4]], 53);                                    // 供片元扭曲细节坐标
  const ch = [new Float32Array(size * size), new Float32Array(size * size), new Float32Array(size * size), new Float32Array(size * size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, i = y * size + x;
    const u1 = u + (w1(u, v) - 0.5) * 0.26, v1 = v + (w2(u, v) - 0.5) * 0.26;
    const u2 = u + (w3(u, v) - 0.5) * 0.30, v2 = v + (w4(u, v) - 0.5) * 0.30;
    ch[0][i] = covLoRaw(u1, v1);
    ch[1][i] = covHiRaw(u2, v2);
    ch[2][i] = typRaw(u1 * 0.8 + 0.1, v1 * 0.8 + 0.1);
    ch[3][i] = warpRaw(u + (w2(u, v) - 0.5) * 0.20, v + (w1(u, v) - 0.5) * 0.20);
  }
  for (let c = 0; c < 4; c++) {
    let mn = 1e9, mx = -1e9; const a = ch[c];
    for (let i = 0; i < a.length; i++) { if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i]; }
    const inv = 1 / Math.max(1e-6, mx - mn);
    for (let i = 0; i < a.length; i++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, (a[i] - mn) * inv)) * 255);
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}
function cloudDetailTex(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const { fbm, worley } = cloudTools();
  const perlin = fbm([[4, 4, 0.50], [8, 8, 0.27], [16, 16, 0.15], [30, 30, 0.08]], 301);
  const wA = worley(4, 411), wB = worley(9, 433), wC = worley(16, 457), wD = worley(34, 479);
  const wisp = fbm([[3, 10, 0.55], [6, 20, 0.30], [12, 40, 0.15]], 521);   // 横向拉长的卷云丝（v 方向密）
  const ch = [new Float32Array(size * size), new Float32Array(size * size), new Float32Array(size * size), new Float32Array(size * size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, i = y * size + x;
    ch[0][i] = perlin(u, v);
    ch[1][i] = wA(u, v) * 0.60 + wB(u, v) * 0.40;     // billow：4 格大团 + 9 格中团
    ch[2][i] = wC(u, v) * 0.58 + wD(u, v) * 42 / 100; // 细侵蚀：16 + 34 格
    ch[3][i] = wisp(u, v);
  }
  for (let c = 0; c < 4; c++) {
    let mn = 1e9, mx = -1e9; const a = ch[c];
    for (let i = 0; i < a.length; i++) { if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i]; }
    const inv = 1 / Math.max(1e-6, mx - mn);
    for (let i = 0; i < a.length; i++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, (a[i] - mn) * inv)) * 255);
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

/* ------------------------------ 天空系统 ------------------------------ */
export class SkySystem {
  constructor(scene, camera, quality) {
    this.scene = scene;
    this.camera = camera;
    this.q = quality;
    // 雾距（v2.6.4 流式视野扩大）：桌面看得到更远的湖/山（fogFar 2900 ≈ 80m）；触屏保守一些
    this.fogNear = quality.fogNear || 420;
    this.fogFar = quality.fogFar || 1900;
    const now = skyAt(0.4);

    /* —— 穹顶（云：天气图 cloudWeatherTex + Perlin-Worley 细节图 cloudDetailTex，见上方注释） —— */
    this.domeMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, fog: false, side: THREE.BackSide,
      uniforms: {
        uTop: { value: rawRGB(now.top) }, uMid: { value: rawRGB(now.mid) }, uHor: { value: rawRGB(now.hor) },
        uSunDir: { value: new THREE.Vector3(0, 0.2, 1) }, uSunCol: { value: new THREE.Vector3(1, 0.7, 0.4) },
        uGlow: { value: 0.4 }, uBand: { value: 0.3 }, uFog: { value: new THREE.Vector3(0.8, 0.78, 0.7) },
        uTime: { value: 0 }, uCloudCover: { value: 0.20 }, uCloudAlpha: { value: 0.82 }, uMilky: { value: 0 },
        uCloudLit: { value: new THREE.Vector3(0.95, 0.93, 0.9) }, uCloudDark: { value: new THREE.Vector3(0.45, 0.5, 0.62) },
        tWeather: { value: cloudWeatherTex(256) }, tDetail: { value: cloudDetailTex(256) }
      },
      vertexShader: `
        varying vec3 vDir;
        void main(){
          vDir = position;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_Position.z = gl_Position.w; // 永远贴在最远处
        }`,
      fragmentShader: `
        uniform vec3 uTop, uMid, uHor, uSunDir, uSunCol, uFog, uCloudLit, uCloudDark;
        uniform float uGlow, uBand, uTime, uCloudCover, uCloudAlpha, uMilky;
        uniform sampler2D tWeather, tDetail;
        varying vec3 vDir;
        /* mediump 安全的哈希（小系数 + mod，不依赖大数 fract 精度） */
        float hsh(vec2 p){
          vec3 p3 = fract(vec3(mod(p, 256.0).xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        /* 球壳映射：视线 d.y 与「相机下方 R 处为球心、离地 h」的球壳求交，再除以云格尺寸。
           化简为无量纲 k=R/cell、c=h/R：t = k*(sqrt(y²+2c+c²) - y)，数值全程 <10（mediump 安全，R² 不溢出）。
           贴地平线时交点自然收拢 → 云有天空穹面的透视弧度，而不是糊在一块平板上。 */
        float shellT(float y, float k, float c){ return k * (sqrt(y * y + 2.0 * c + c * c) - y); }
        /* 覆盖率阈值「平移」重映射（Nubis）：v 低于 lo 为 0，到 hi 为 1；不是把噪声直接相乘（那会把团块压成均匀棉絮） */
        float rmp(float v, float lo, float hi){ return clamp((v - lo) / max(hi - lo, 1e-4), 0.0, 1.0); }
        float rmp3(float v, float lo, float hi, float nlo, float nhi){ return mix(nlo, nhi, rmp(v, lo, hi)); }
        void main(){
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = mix(uHor, uMid, smoothstep(-0.02, 0.26, h));
          col = mix(col, uTop, smoothstep(0.16, 0.74, h));
          float sd = max(dot(d, uSunDir), 0.0);
          // 贴地平线的暖色霞光带
          float band = pow(sd, 2.4) * (1.0 - smoothstep(0.0, 0.30, abs(h - 0.025))) * uBand;
          col += uSunCol * band * 0.52;
          // 太阳周围的柔和散射
          col += uSunCol * (pow(sd, 10.0) * 0.11 + pow(sd, 80.0) * 0.32) * uGlow;
          // 低太阳时太阳一侧的横向晚霞
          col += uSunCol * uBand * pow(sd, 1.5) * smoothstep(-0.02, 0.10, h) * (1.0 - smoothstep(0.10, 0.42, h)) * 0.15;

          /* 银河（v2.8.2）：深夜才出现的极淡乳白光带，沿固定大圆（法线 0.42,0.58,-0.70）斜跨天穹；
             用细节图噪声切出明暗云絮与中间一条暗尘带，强度刻意压得很低（不让它抢走天空的夜色）。 */
          if (uMilky > 0.01 && h > 0.01) {
            float bd = dot(d, vec3(0.42, 0.58, -0.70));
            float bm = exp(-bd * bd / 0.028);                       // 带宽 σ≈0.167 rad
            vec2 mcp = d.xz / (0.5 + 0.8 * h);
            float n1 = texture2D(tDetail, mcp * 0.95 + vec2(0.13, 0.57)).r;
            float n2 = texture2D(tDetail, mcp * 2.7 + vec2(0.71, 0.23)).g;
            float lane = 1.0 - smoothstep(0.28, 0.72, n2) * 0.55;   // 暗尘带
            float mw = bm * (0.45 + 0.55 * n1) * lane * smoothstep(0.0, 0.22, h) * uMilky;
            col += vec3(0.52, 0.60, 0.82) * mw * 0.090;
          }

          /* 云（v2.8.0 重做）：天气图决定「哪里有云」（整片天穹只铺一张、不重复）、Perlin-Worley 细节决定「云长什么样」，
             两层壳（高层薄云 → 低层积云）各自平流、各自速度，互不成复制关系；扭曲场打散噪声的网格感。 */
          if (h > 0.004 && uCloudAlpha > 0.002) {
            vec2 sunXZ = uSunDir.xz / max(length(uSunDir.xz), 0.001);
            float fadeH = smoothstep(0.008, 0.12, h);
            // 云细节与天气图共用的平面坐标：球极投影 cup = d.xz/(0.45+0.75h)（保角 → 云团不变形；地平线附近强烈透视压缩）。
            // ★ 早先用球壳映射 d.xz*shellT：天顶附近 uv→0 时噪声被径向放大成「绕天顶的漩涡弧线」；
            //   改全景（方位角×仰角）采样天气图又在天顶产生一圈圈同心条带（等仰角线绕成环）。
            //   球极投影把天顶映到中心一点、整个可见天穹映成半径 ~2.2 的圆盘 → 仰视时云也是圆润的一朵朵。
            vec2 cup = d.xz / (0.45 + 0.75 * h);
            // —— 天气图：整张铺满半径 ~2.2 的圆盘（uv 0.22/cup 单位，约占贴图 1 个周期），随高空气流平移（Repeat 无缝）——
            vec2 wuv = 0.5 + cup * 0.22 + vec2(uTime * 0.0042, uTime * 0.0016);
            vec4 wth = texture2D(tWeather, wuv);
            vec2 wWarp = wth.ab - 0.5;      // 域扭曲向量（iq domain warping / RDR2 displacement）：打散细节噪声的规则倾斜

            // 1) 卷云细丝（最高最薄；A 通道横向拉长的丝缕；只在高层天气场有云的地方出现，强度克制）
            {
              float cw = clamp(uCloudCover / 0.20, 0.0, 1.0);
              vec2 uvc = vec2(cup.x * 0.34 + uTime * 0.026, cup.y * 0.92 + uTime * 0.008) * 0.95 + wWarp * 0.55;
              float cz = texture2D(tDetail, uvc).a * 0.72 + texture2D(tDetail, uvc * 2.3 + vec2(0.23, 0.71)).g * 0.28;
              float cir = smoothstep(0.58, 0.92, cz) * (0.25 + 0.75 * smoothstep(0.35, 0.75, wth.g));
              col = mix(col, mix(uCloudLit, uHor, 0.32), cir * 0.15 * (0.14 + 0.86 * cw) * fadeH * uCloudAlpha);
            }
            // 2) 高层云席（薄、软、连贯）：覆盖场 = 天气图 G；细节尺度更大、漂移更慢
            {
              float baseH = rmp(wth.g, 1.04 - uCloudCover * 2.80, 1.0);
              if (baseH > 0.004) {
                vec2 duvH = cup * 0.66 + vec2(uTime * 0.0086, uTime * 0.0031) + wWarp * 1.15;
                float pf = texture2D(tDetail, duvH).r;
                float wl = texture2D(tDetail, duvH * 0.85 + vec2(0.37, 0.11)).g;
                float ero = texture2D(tDetail, duvH * 2.2 + vec2(0.71, 0.43)).b;
                float pw = rmp(pf, wl * 0.32, 1.0);              // Perlin 被 Worley 膨胀（形状场）
                float b = rmp(pw, 1.0 - baseH, 1.0);              // 覆盖率阈值平移
                float dH = rmp3(b, ero * 0.26, 1.0, 0.0, 1.0);
                float aH = smoothstep(0.02, 0.58, dH) * fadeH * uCloudAlpha * 0.66;
                float litH = clamp(0.32 + 0.34 * pw + 0.26 * wl + 0.26 * sd * sd, 0.0, 1.0);
                vec3 cH = mix(uCloudDark, uCloudLit, smoothstep(0.10, 0.92, litH));
                cH += uSunCol * (0.22 * pow(sd, 3.0) * (1.0 - dH * 0.55));
                col = mix(col, cH, aH);
              }
            }
            // 3) 低层积云（厚、团块、朝光有浮雕感）：覆盖场 = 天气图 R；Perlin-Worley 形状 + Worley 侵蚀 + Beer-Powder 光照
            {
              float base = rmp(wth.r, 1.02 - uCloudCover * 3.80, 1.0);
              if (base > 0.004) {
                vec2 duv = cup * 0.80 + vec2(uTime * 0.0132, uTime * 0.0049) + wWarp * 1.35;
                float eroK = 0.11 + 0.11 * wth.b;                 // 云型：厚云/湿云边缘侵蚀更强 → 花椰菜碎边
                vec2 sOff = sunXZ * 0.115;                        // 朝太阳方向偏移（自遮挡 + 浮雕）
                float pf  = texture2D(tDetail, duv).r;
                float wl  = texture2D(tDetail, duv * 0.92 + vec2(0.17, 0.41)).g;
                float ero = texture2D(tDetail, duv * 2.35 + vec2(0.53, 0.29)).b;
                float pfS = texture2D(tDetail, duv + sOff).r;
                float wlS = texture2D(tDetail, (duv + sOff) * 0.92 + vec2(0.17, 0.41)).g;
                float pw  = rmp(pf, wl * 0.32, 1.0);              // Perlin-Worley：Worley 把 Perlin 大形「膨胀」成团块
                float pwS = rmp(pfS, wlS * 0.32, 1.0);
                float b   = rmp(pw, 1.0 - base, 1.0);             // 覆盖率阈值平移（Nubis：不是相乘）
                float bS  = rmp(pwS, 1.0 - base, 1.0);
                float dC  = rmp3(b, ero * eroK, 1.0, 0.0, 1.0);    // 细 Worley 只咬边缘
                float dS  = rmp3(bS, ero * eroK, 1.0, 0.0, 1.0);
                // Beer-Powder（Nubis 光照三件套之二：Beer 自遮挡 + Powder 暗边）+ 方向导数浮雕（朝光面亮、背光面沉）
                float beer = exp(-dS * 2.9);
                float powder = 1.0 - exp(-dC * 2.6);
                float relief = clamp(0.5 + (wl - wlS) * 2.2 + (pf - pfS) * 1.1, 0.0, 1.0);
                float lit = clamp(beer * (0.30 + 0.70 * relief) * (0.50 + 0.50 * powder) * 1.55, 0.0, 1.25);
                lit += pow(sd, 5.0) * (1.0 - dC) * 0.55;           // 朝日薄边银边（silver lining）
                vec3 cL = mix(uCloudDark, uCloudLit, smoothstep(0.06, 0.94, lit));
                cL += uSunCol * (0.26 * pow(sd, 4.0) * (1.0 - dC * 0.5));
                float aL = smoothstep(0.02, 0.52, dC) * fadeH * uCloudAlpha * 0.96;
                col = mix(col, cL, aL);
              }
            }
          }
          // 地平线以下平滑过渡到雾色：地形走廊尽头与天空之间不会出现色差缝
          col = mix(col, uFog, smoothstep(0.05, -0.04, h));
          // 轻微抖动抑制渐变色带（mediump 安全的 hsh）
          col += (hsh(gl_FragCoord.xy) - 0.5) * 0.014;
          // 输出线性光（场景渲染到线性 HDR 缓冲，由 post 统一 tone map + sRGB）
          gl_FragColor = vec4(pow(max(col, 0.0), vec3(2.2)), 1.0);
        }`
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(5200, 48, 24), this.domeMat);
    this.dome.renderOrder = -1000; this.dome.frustumCulled = false;
    scene.add(this.dome);

    /* —— 星星（v2.8.2 重做：参考真实夜空/原版，分级亮度 + 色温 + 低空消光 + 银河带分布） ——
       原版（sunset-walk-lite）是 150 颗均匀小点：`rgba(255,248,225)`、`s=0.6..2.0`、`a=(.35+.65|sin(1.4t+p)|)·night`。
       这里保留「暖白闪烁点」的观感，但按真实星空规律分布：
         · 亮度按视星等幂律：绝大多数是很暗的小星点，只有极少数（~2%）是明显的大亮星（不再是 520 颗一样大的白点）；
         · 色温：蓝白 / 白 / 暖黄 / 橙红 四种恒星色（蓝白与白为主，暖色少）；
         · 低空大气消光：地平线附近逐渐暗下去并更小（含更多大气抖动 → 闪烁幅度随高度变强）；
         · 40% 的星落在斜跨天穹的「银河带」里（沿大圆呈高斯散布），其余均匀铺满；配合穹顶里淡淡的银河辉光；
         · 闪烁用两个不同频率正弦相乘（不再用 |sin| 的机械脉冲），每颗星有自己的闪烁频率与相位；
         · 云多时整体变暗（uCloudDim）→ 不会在大片云席上「星点穿透」那么假。 */
    this.milkyN = new THREE.Vector3(0.42, 0.58, -0.70).normalize();
    {
      const N = this.q.touch ? 520 : 860, r = mulberry(991);
      const gn = this.milkyN;
      const e1 = new THREE.Vector3().crossVectors(gn, new THREE.Vector3(0, 1, 0)).normalize();
      const e2 = new THREE.Vector3().crossVectors(gn, e1).normalize();
      const pos = new Float32Array(N * 3), ph = new Float32Array(N), sz = new Float32Array(N);
      const al = new Float32Array(N), tw = new Float32Array(N), col = new Float32Array(N * 3);
      const warp = (lo, hi) => lo + r() * (hi - lo);
      for (let i = 0; i < N; i++) {
        let dx, dy, dz;
        if (r() < 0.40) {
          // 银河带：绕大圆随机角度，沿法线方向高斯散布（σ≈0.10 rad ≈ 5.7°）
          const th = r() * TAU, g = Math.sqrt(-2 * Math.log(Math.max(1e-6, r()))) * Math.cos(TAU * r()) * 0.10;
          const c = Math.cos(g), s = Math.sin(g), ct = Math.cos(th), st = Math.sin(th);
          dx = (e1.x * ct + e2.x * st) * c + gn.x * s;
          dy = (e1.y * ct + e2.y * st) * c + gn.y * s;
          dz = (e1.z * ct + e2.z * st) * c + gn.z * s;
          const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
          if (dy < 0.02) { dy = 0.02 + r() * 0.6; const cc = Math.sqrt(Math.max(0, 1 - dy * dy)), aa = r() * TAU; dx = Math.sin(aa) * cc; dz = Math.cos(aa) * cc; }
        } else {
          const az = r() * TAU, y = 0.015 + r() * 0.985, cc = Math.sqrt(Math.max(0, 1 - y * y));
          dx = Math.sin(az) * cc; dy = y; dz = Math.cos(az) * cc;
        }
        const R = 4300;
        pos[i * 3] = dx * R; pos[i * 3 + 1] = dy * R; pos[i * 3 + 2] = dz * R;
        // 视星等：b 偏向暗端（幂律），极少数特亮大星
        const b = Math.pow(r(), 2.6), big = Math.pow(r(), 7.0);
        sz[i] = 1.05 + b * 1.75 + big * 2.7;
        al[i] = Math.min(1.15, 0.22 + b * 0.55 + big * 0.55);
        ph[i] = r() * 6.283; tw[i] = 0.75 + r() * 2.3;
        const ct = r();
        let cr, cg, cb;
        if (ct < 0.08) { cr = 1.0; cg = 0.80; cb = 0.58; }          // 橙红（K/M 型）
        else if (ct < 0.26) { cr = 1.0; cg = 0.93; cb = 0.80; }     // 暖黄（G 型）
        else if (ct < 0.72) { cr = 0.96; cg = 0.97; cb = 1.0; }     // 白
        else { cr = 0.76; cg = 0.85; cb = 1.0; }                    // 蓝白（B/A 型）
        col[i * 3] = cr; col[i * 3 + 1] = cg; col[i * 3 + 2] = cb;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
      geo.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
      geo.setAttribute("aAlpha", new THREE.BufferAttribute(al, 1));
      geo.setAttribute("aTw", new THREE.BufferAttribute(tw, 1));
      geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
      this.starMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uNight: { value: 0 }, uPixelRatio: { value: 1 }, uCloudDim: { value: 1 } },
        vertexShader: `
          attribute float aPhase; attribute float aSize; attribute float aAlpha; attribute float aTw; attribute vec3 aColor;
          uniform float uTime, uNight, uPixelRatio, uCloudDim; varying float vA; varying vec3 vCol;
          void main(){
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            vec3 nd = normalize(position);
            float ext = smoothstep(0.015, 0.26, nd.y);                  // 低空大气消光：越靠地平线越暗越小
            float twk = sin(uTime * aTw + aPhase) * sin(uTime * aTw * 0.43 + aPhase * 1.7);
            float amp = 0.16 + 0.40 * (1.0 - ext);                      // 低空星闪烁更明显（真实观感）
            vA = aAlpha * ext * (1.0 - amp * twk) * uNight * uCloudDim;
            vCol = aColor;
            gl_PointSize = max(1.0, aSize * uPixelRatio * (0.70 + 0.30 * ext));
          }`,
        fragmentShader: `
          varying float vA; varying vec3 vCol;
          void main(){
            float d = length(gl_PointCoord - 0.5) * 2.0;
            if (d > 1.0) discard;
            float core = smoothstep(1.0, 0.0, d); core *= core;        // 亮核
            float glow = exp(-d * d * 4.5) * 0.42;                      // 柔和光晕
            float a = (core + glow) * vA;
            if (a < 0.002) discard;
            gl_FragColor = vec4(pow(max(vCol, 0.0), vec3(2.2)), a);
          }`
      });
      this.stars = new THREE.Points(geo, this.starMat);
      this.stars.frustumCulled = false; this.stars.renderOrder = -900;
      scene.add(this.stars);
    }

    /* —— 流星（v2.8.2）：低概率偶发流星；更少见的一场「流星雨」（同一辐射点 5~10 颗）。
       用 3 个可复用的面片槽（PlaneGeometry 1×1，uv.x 0 尾 → 1 头），片元画「亮头 + 渐隐长尾」，
       加法混合；每帧让流星头沿大圆切向飞、尾巴跟在后面逐渐拉长。只在足够黑的夜空出现（night>~0.45），白天/暮色不出。 */
    {
      this.meteorGeo = new THREE.PlaneGeometry(1, 1);
      this.meteors = [];
      for (let i = 0; i < 3; i++) {
        const mat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
          uniforms: { uAlpha: { value: 0 }, uColor: { value: new THREE.Vector3(0.85, 0.92, 1.0) } },
          vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: `
            uniform float uAlpha; uniform vec3 uColor; varying vec2 vUv;
            void main(){
              float x = vUv.x;                             // 0 尾 → 1 头
              float tail = pow(clamp(x, 0.0, 1.0), 2.6);
              float head = smoothstep(0.90, 1.0, x);
              float thin = 1.0 - smoothstep(0.0, 1.0, abs(vUv.y - 0.5) * 2.0);
              float core = thin * thin;
              float a = (tail * (0.28 + 0.72 * core) + head * 0.9 * core) * uAlpha;
              if (a < 0.004) discard;
              gl_FragColor = vec4(pow(uColor, vec3(2.2)) * (1.0 + head * 1.3), a);
            }`
        });
        const m = new THREE.Mesh(this.meteorGeo, mat);
        m.visible = false; m.frustumCulled = false; m.renderOrder = -880;
        scene.add(m);
        this.meteors.push({ mesh: m, live: false, p: 0, dur: 0.5, len: 800, width: 15, R: 4050, alpha: 1,
          dir: new THREE.Vector3(), tangent: new THREE.Vector3(), col: new THREE.Vector3(0.9, 0.94, 1.0) });
      }
      this._meteorNext = 11 + Math.random() * 18;          // 下一颗偶发流星（秒）
      this._meteorShowerNext = 75 + Math.random() * 110;   // 下一场流星雨（秒）
      this._showerLeft = 0; this._showerT = 0;
      this._showerAz = 0; this._showerEl = 0.5; this._showerDir = new THREE.Vector3();
      this._mv = new THREE.Vector3(); this._mh = new THREE.Vector3(); this._mt = new THREE.Vector3(); this._mMid = new THREE.Vector3();
      this._mX = new THREE.Vector3(); this._mY = new THREE.Vector3(); this._mZ = new THREE.Vector3(); this._mM = new THREE.Matrix4();
    }

    /* —— 太阳（放在远山之外：自然被山脊遮住） —— */
    const R_SUN = 3600;
    this.sunGroup = new THREE.Group();
    const discMat = new THREE.SpriteMaterial({ map: sunDiscTex(), transparent: true, depthWrite: false, fog: false, blending: THREE.NormalBlending });
    this.sunDisc = new THREE.Sprite(discMat);
    const glowMat = new THREE.SpriteMaterial({ map: glowTex(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    this.sunGlow = new THREE.Sprite(glowMat);
    this.sunDist = R_SUN;
    this.sunDiscSize = 2 * R_SUN * Math.tan(0.046);
    this.sunDisc.scale.setScalar(this.sunDiscSize);
    this.sunGlow.scale.setScalar(this.sunDiscSize * 2.9);
    this.sunGlow.renderOrder = 2;
    const raysMat = new THREE.SpriteMaterial({ map: raysTex(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, opacity: 0 });
    this.sunRays = new THREE.Sprite(raysMat);
    this.sunRays.scale.setScalar(this.sunDiscSize * 8.5);
    this.sunRays.renderOrder = 1;
    const streakMat = new THREE.SpriteMaterial({ map: streakTex(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, opacity: 0 });
    this.sunStreak = new THREE.Sprite(streakMat);
    this.sunStreak.scale.set(this.sunDiscSize * 26, this.sunDiscSize * 2.8, 1);
    this.sunStreak.renderOrder = 1;
    this.sunGroup.add(this.sunRays, this.sunStreak, this.sunGlow, this.sunDisc);
    scene.add(this.sunGroup);

    /* —— 月亮 —— */
    this.moonMat = new THREE.SpriteMaterial({ map: moonTex(), transparent: true, depthWrite: false, fog: false });
    this.moon = new THREE.Sprite(this.moonMat);
    this.moon.scale.setScalar(2 * 3900 * Math.tan(0.045));
    scene.add(this.moon);

    /* —— 远山两层 —— */
    this.farRidgeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: false, side: THREE.DoubleSide });
    this.nearRidgeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, fog: false, side: THREE.DoubleSide });
    this.farRidge = new THREE.Mesh(buildRidge(3200, 0.104, 0.050, 14, 1.2, 760), this.farRidgeMat);
    this.nearRidge = new THREE.Mesh(buildRidge(2700, 0.060, 0.044, 10, 4.4, 760), this.nearRidgeMat);
    this.farRidge.renderOrder = -50; this.nearRidge.renderOrder = -40;
    scene.add(this.farRidge, this.nearRidge);

    /* —— 云：全部在穹顶片元着色器里程序化生成（不再用球团网格） —— */
    this.clouds = [];

    /* —— 飞鸟 —— */
    this.birdTex = birdsTex();
    this.birds = [];
    {
      const r = mulberry(2024);
      for (let i = 0; i < 5; i++) {
        const mat = new THREE.SpriteMaterial({ map: this.birdTex, transparent: true, depthWrite: false, fog: false });
        const sp = new THREE.Sprite(mat);
        const sz = 190 + r() * 120;
        sp.scale.set(sz, sz * 0.375, 1);
        sp.userData = { az: r() * TAU, el: 0.15 + r() * 0.12, sp: 0.008 + r() * 0.014, R: 2760, ph: r() * 6 };
        sp.renderOrder = -55;
        scene.add(sp); this.birds.push(sp);
      }
    }

    /* —— 全局光照 —— */
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x557755, 0.6);
    scene.add(this.hemi);
    this.sunLight = new THREE.DirectionalLight(0xfff2dd, 1.2);
    this.sunLight.castShadow = true;
    const sh = this.sunLight.shadow;
    sh.mapSize.set(quality.shadowSize, quality.shadowSize);
    // 阴影范围收紧到 ±360（=103 px/单位 → 2048 贴图下近处树影更清晰；更远的区块已有雾、且不进入阴影相机）
    sh.camera.left = -360; sh.camera.right = 360; sh.camera.top = 360; sh.camera.bottom = -360;
    sh.camera.near = 20; sh.camera.far = 1500;
    sh.bias = -0.0006; sh.normalBias = 1.6; sh.intensity = 0.58;
    scene.add(this.sunLight); scene.add(this.sunLight.target);
    this.moonLight = new THREE.DirectionalLight(0x93a8e8, 0);
    scene.add(this.moonLight);
    this.ambient = new THREE.AmbientLight(0xbfc8ee, 0.03);
    scene.add(this.ambient);
    this.fillLight = new THREE.DirectionalLight(0xcfe0ff, 0);
    scene.add(this.fillLight); scene.add(this.fillLight.target);

    this._v = new THREE.Vector3();
    this._c = new THREE.Color();
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.shadowOn = true;
  }

  setShadow(on) {
    if (this.shadowOn === on) return;
    this.shadowOn = on; this.sunLight.castShadow = on;
  }

  /* ------------------------------ 流星（v2.8.2） ------------------------------ */
  /** 发射一颗流星（测试/内部用）。opt: { az, el, dir:{x,y,z}, jitter } */
  _spawnMeteor(camPos, opt) {
    const s = this.meteors.find((m) => !m.live);
    if (!s) return false;
    let az, el;
    if (opt && opt.az !== undefined) { az = opt.az; el = opt.el; }
    else {
      // 优先落在镜头朝向附近（抬头看天时容易看到）
      this.camera.getWorldDirection(this._mv);
      const lookDown = this._mv.y < -0.45;
      const camYaw = Math.atan2(this._mv.x, this._mv.z);
      az = lookDown ? Math.random() * TAU : camYaw + (Math.random() * 2 - 1) * 1.15;
      el = 0.24 + Math.random() * 0.80;
    }
    if (opt && opt.jitter) { az += (Math.random() * 2 - 1) * opt.jitter; el += (Math.random() * 2 - 1) * opt.jitter * 0.6; }
    el = clamp(el, 0.12, 1.35);
    const ce = Math.cos(el);
    const d0 = s.dir.set(Math.sin(az) * ce, Math.sin(el), Math.cos(az) * ce);
    // 运动切向：随机切向且略向斜下方；流星雨传同一 dir（各颗近平行）
    let tx, ty, tz;
    if (opt && opt.dir) {
      const j = (Math.random() * 2 - 1) * 0.06 * (opt.jitter ? 1 : 0);
      tx = opt.dir.x + j; ty = opt.dir.y + j * 0.4; tz = opt.dir.z - j * 0.6;
      const dot = tx * d0.x + ty * d0.y + tz * d0.z;
      tx -= d0.x * dot; ty -= d0.y * dot; tz -= d0.z * dot;
    } else {
      for (let k = 0; k < 10; k++) {
        const vx = Math.random() * 2 - 1, vy = Math.random() * 2 - 1, vz = Math.random() * 2 - 1;
        const dot = vx * d0.x + vy * d0.y + vz * d0.z;
        tx = vx - d0.x * dot; ty = vy - d0.y * dot; tz = vz - d0.z * dot;
        const l = Math.hypot(tx, ty, tz);
        if (l > 0.25 && ty / l < -0.25) break;
        if (k === 9) { tx = -d0.z; ty = -0.35; tz = d0.x; }
      }
    }
    const tl = Math.hypot(tx, ty, tz) || 1;
    s.tangent.set(tx / tl, ty / tl, tz / tl);
    s.live = true; s.p = 0;
    s.dur = 0.40 + Math.random() * 0.34;
    s.len = 640 + Math.random() * 860;
    s.width = 16 + Math.random() * 14;
    s.alpha = 0.55 + Math.random() * 0.45;
    const warm = Math.random();
    s.col.set(0.80 + 0.20 * warm, 0.88 - 0.06 * warm, 1.0 - 0.28 * warm);   // 多数冷白偏蓝，少数暖白
    s.mesh.material.uniforms.uColor.value.copy(s.col);
    return true;
  }
  /** 供测试/脚本触发：立刻来一颗偶发流星（shower=false）或一场流星雨（shower=true，5 颗同辐射点） */
  spawnMeteor(shower, n) {
    if (!shower) return this._spawnMeteor(this.camera.position);
    this.camera.getWorldDirection(this._mv);
    const az = Math.atan2(this._mv.x, this._mv.z) + (Math.random() * 2 - 1) * 0.9;
    const el = 0.35 + Math.random() * 0.45;
    this._showerAz = az; this._showerEl = el;
    // 流星雨运动方向：取辐射点处的固定切向（斜向下）
    const ce = Math.cos(el);
    const dx = Math.sin(az) * ce, dy = Math.sin(el), dz = Math.cos(az) * ce;
    const tx = -dz, ty = -0.45, tz = dx, l = Math.hypot(tx, ty, tz);
    this._showerDir.set(tx / l, ty / l, tz / l);
    this._showerLeft = n || 5; this._showerT = 0.05;
    return true;
  }
  _updateMeteors(camPos, time, sky, dt) {
    const nightK = clamp((sky.night - 0.42) / 0.40, 0, 1);
    if (dt > 0 && nightK > 0.05) {
      // 偶发流星：平均约 20 秒一颗（低概率）
      this._meteorNext -= dt;
      if (this._meteorNext <= 0) { this._meteorNext = 13 + Math.random() * 24; this._spawnMeteor(camPos); }
      // 流星雨：平均 2 分钟左右一场
      this._meteorShowerNext -= dt;
      if (this._meteorShowerNext <= 0) {
        this._meteorShowerNext = 85 + Math.random() * 120;
        // 辐射点落在镜头朝向附近（不然流星雨常发生在背后、玩家看不见）
        this.camera.getWorldDirection(this._mv);
        const lookDown = this._mv.y < -0.45;
        const az = lookDown ? Math.random() * TAU : Math.atan2(this._mv.x, this._mv.z) + (Math.random() * 2 - 1) * 1.0;
        const el = 0.35 + Math.random() * 0.45, ce = Math.cos(el);
        this._showerAz = az; this._showerEl = el;
        const dx = Math.sin(az) * ce, dy = Math.sin(el), dz = Math.cos(az) * ce;
        const tx = -dz, ty = -0.45, tz = dx, l = Math.hypot(tx, ty, tz);
        this._showerDir.set(tx / l, ty / l, tz / l);
        this._showerLeft = 5 + Math.floor(Math.random() * 6);
        this._showerT = 0.12;
      }
      if (this._showerLeft > 0) {
        this._showerT -= dt;
        if (this._showerT <= 0) {
          this._showerT = 0.10 + Math.random() * 0.32;
          this._showerLeft--;
          this._spawnMeteor(camPos, { az: this._showerAz, el: this._showerEl, dir: this._showerDir, jitter: 0.14 });
        }
      }
    }
    for (const s of this.meteors) {
      if (!s.live) { s.mesh.visible = false; continue; }
      s.p += dt / s.dur;
      if (s.p >= 1 || nightK <= 0.02) { s.live = false; s.mesh.visible = false; continue; }
      // 头部沿大圆前进：dir 与 tangent 线性叠加后归一 × R
      const arcMax = s.len / s.R, arc = s.p * arcMax * 1.35;
      const trail = Math.min(arc, arcMax);                      // 尾巴越来越长，到 arcMax 后定长跟着走
      const hx = s.dir.x + s.tangent.x * arc, hy = s.dir.y + s.tangent.y * arc, hz = s.dir.z + s.tangent.z * arc;
      const hl = Math.hypot(hx, hy, hz) || 1, hr = s.R / hl;
      const tx2 = s.dir.x + s.tangent.x * (arc - trail), ty2 = s.dir.y + s.tangent.y * (arc - trail), tz2 = s.dir.z + s.tangent.z * (arc - trail);
      const tl = Math.hypot(tx2, ty2, tz2) || 1, tr2 = s.R / tl;
      const head = this._mh.set(camPos.x + hx * hr, camPos.y + hy * hr, camPos.z + hz * hr);
      const tail = this._mt.set(camPos.x + tx2 * tr2, camPos.y + ty2 * tr2, camPos.z + tz2 * tr2);
      const mid = this._mMid.addVectors(head, tail).multiplyScalar(0.5);   // ★ 独立向量（_mX 下面要拿来当方向轴，不能复用）
      const lenW = head.distanceTo(tail);
      if (lenW < 1) { continue; }
      this._mX.copy(head).sub(tail).normalize();                // 局部 +X：尾 → 头
      this._mZ.copy(camPos).sub(mid).normalize();               // 局部 +Z：朝向相机（面片正对镜头）
      this._mY.crossVectors(this._mZ, this._mX).normalize();
      this._mZ.crossVectors(this._mX, this._mY).normalize();
      this._mM.makeBasis(this._mX, this._mY, this._mZ);
      s.mesh.quaternion.setFromRotationMatrix(this._mM);
      s.mesh.position.copy(mid);
      s.mesh.scale.set(lenW, s.width, 1);
      s.mesh.visible = true;
      const env = Math.min(1, s.p / 0.10) * (1 - Math.max(0, (s.p - 0.45) / 0.55) ** 2);
      s.mesh.material.uniforms.uAlpha.value = s.alpha * env * nightK;
    }
  }

  /**
   * @param {THREE.Vector3} camPos 相机位置
   * @param {{fog:THREE.Fog}} env 场景 fog
   * @param {number} time 累计动画秒
   */
  update(camPos, focus, clock, time, sky, fog, dt) {
    const e = sunElev(clock);
    const el = e * 0.42;
    const cel = Math.cos(el), sel = Math.sin(el);
    // 东升西落：方位角随时刻从东（后方）经南侧转到西（前方 SUN_AZ），不再是固定方位升降
    const az = sunAz(clock);
    const sdir = this.sunDir.set(Math.sin(az) * cel, sel, Math.cos(az) * cel);
    const vis = e > 0 ? 1 : clamp((e + 0.5) / 0.5, 0, 1);
    const warm = clamp((1 - e) * 0.8, 0, 1);
    const sunCol = mix([255, 246, 206], [255, 104, 52], warm);
    const discCol = mix(sunCol, [255, 255, 240], 0.3);
    const fogC = fogCol(sky);

    /* 穹顶 */
    const u = this.domeMat.uniforms;
    u.uTop.value.copy(rawRGB(sky.top)); u.uMid.value.copy(rawRGB(sky.mid)); u.uHor.value.copy(rawRGB(sky.hor));
    u.uSunDir.value.set(sdir.x, Math.max(sdir.y, -0.08), sdir.z).normalize();
    u.uSunCol.value.copy(rawRGB(sunCol));
    u.uGlow.value = vis * (0.28 + (1 - clamp(e, 0, 1)) * 0.95);
    u.uBand.value = clamp((0.55 - e) / 0.55, 0, 1) * vis;
    u.uFog.value.set(clamp(fogC[0], 0, 255) / 255, clamp(fogC[1], 0, 255) / 255, clamp(fogC[2], 0, 255) / 255);
    // 程序化云：云量与云色跟随时段/太阳色/夜色（_tOverride 仅给自动化截图固定「天气相位」用：不传则用 time）
    const ctime = this._tOverride === undefined ? time : this._tOverride;
    u.uTime.value = ctime;
    /* 云量（v2.5.6）：不再固定在 0.27 左右，而是像一个「天气」慢周期在摆动——
       晴朗（几乎无云，约 0.03，蓝天为主、只剩几缕极淡的丝）↔ 多云（成团散落的积云，最高约 0.26）。
       用不随昼夜回绕的 time（页面运行秒数）驱动：两个不同周期的正弦叠加（210s 主周期 + 88s 次周期），
       约 1 分钟从晴朗过渡到多云，再约 1 分多钟回落；开场时接近晴朗、随后逐渐起云。 */
    const wRaw = 0.5 + 0.5 * (0.68 * Math.sin(ctime * TAU / 210 - 0.95) + 0.32 * Math.sin(ctime * TAU / 88 - 0.5));
    const cover = 0.045 + 0.250 * Math.pow(wRaw, 1.5);   // v2.7.0：晴朗也留几片孤云，多云峰值 ~0.25（大片云席）
    this.cloudCover = cover;
    u.uCloudCover.value = cover;
    const cloudLit = mix(mix(sky.mid, [255, 250, 242], 0.66), sunCol, 0.16 + 0.34 * warm);
    const cloudDark = mix(mix(sky.top, sky.mid, 0.40), sunCol, 0.22 * warm);
    const cl = mix(cloudLit, cloudDark, sky.night * 0.78);
    const cd = mix(cloudDark, sky.top, sky.night * 0.45);
    u.uCloudLit.value.copy(rawRGB(cl));
    u.uCloudDark.value.copy(rawRGB(cd));
    // 云的通透度也随云量：晴朗时剩下的薄云更淡（免得太空也有存在感），多云时接近满不透明
    u.uCloudAlpha.value = (0.86 - sky.night * 0.45) * (0.88 + 0.12 * clamp(e * 1.3, 0, 1)) * (0.55 + 0.45 * clamp(cover / 0.16, 0, 1));
    // 银河辉光 / 星星云遮挡：入夜才渐显；云量越大星星越暗（云席后的星不应透出来）
    u.uMilky.value = clamp((sky.night - 0.30) / 0.55, 0, 1);
    const cloudDim = 1 - clamp((cover - 0.05) / 0.22, 0, 1) * 0.80;
    // 云影：白天有云时地面/树冠上有缓慢漂移的柔和暗斑，入夜归零
    ATM.uCloudT.value = ctime;
    ATM.uCloudSh.value = clamp((e - 0.02) * 3.0, 0, 1) * 0.34 * (0.12 + 1.9 * cover);   // 云影随云量：晴天几乎没有云影
    this.dome.position.copy(camPos);

    /* 星星 / 月亮 */
    this.stars.position.copy(camPos);
    this.starMat.uniforms.uTime.value = time;
    this.starMat.uniforms.uNight.value = clamp((sky.night - 0.15) / 0.6, 0, 1);
    this.starMat.uniforms.uPixelRatio.value = this.q.dpr;
    this.starMat.uniforms.uCloudDim.value = cloudDim;
    this._updateMeteors(camPos, time, sky, dt || 0);
    {
      const d = this._v.set(Math.sin(MOON_AZ) * Math.cos(0.42), Math.sin(0.42), Math.cos(MOON_AZ) * Math.cos(0.42));
      this.moon.position.copy(camPos).addScaledVector(d, 3900);
      this.moonMat.opacity = clamp((sky.night - 0.3) * 1.5, 0, 1);
      this.moon.visible = this.moonMat.opacity > 0.01;
    }

    /* 太阳 */
    this.sunGroup.position.copy(camPos).addScaledVector(sdir, this.sunDist);
    const discA = clamp((e + 0.035) / 0.05, 0, 1) * (e > -0.5 ? 1 : 0);
    this.sunDisc.material.color.copy(setCol(this._c, discCol));
    this.sunDisc.material.opacity = discA;
    this.sunDisc.visible = discA > 0.01;
    const ga = (e > -0.12 ? 0.40 * (1 - sky.amb * 0.42) * vis : 0) + (e < 0 ? 0.46 * vis : 0);
    this.sunGlow.material.color.copy(setCol(this._c, sunCol));
    this.sunGlow.material.opacity = clamp(ga, 0, 0.72) * clamp((e + 0.34) / 0.22, 0, 1);
    this.sunGlow.visible = this.sunGlow.material.opacity > 0.008;
    // 低太阳（日出/日落）时的光芒放射与横向辉光；太阳越高越收
    const lowSun = clamp(1 - e * 1.55, 0, 1) * clamp((e + 0.10) / 0.12, 0, 1) * vis;
    const flares = this.sunRays.material;
    flares.color.copy(setCol(this._c, mix(sunCol, [255, 206, 146], 0.35)));
    flares.opacity = clamp(0.40 * lowSun + 0.07 * vis * clamp(e * 1.2, 0, 1), 0, 0.55);
    flares.rotation = time * 0.020;
    this.sunRays.visible = flares.opacity > 0.01;
    const strk = this.sunStreak.material;
    strk.color.copy(setCol(this._c, mix(sunCol, [255, 190, 130], 0.25)));
    strk.opacity = clamp(0.52 * lowSun, 0, 0.62);
    this.sunStreak.visible = strk.opacity > 0.01;

    /* 远山 */
    this.farRidge.position.set(camPos.x, camPos.y - 62, camPos.z);
    this.nearRidge.position.set(camPos.x, camPos.y - 62, camPos.z);
    setCol(this.farRidgeMat.color, mix(sky.mid, sky.hor, 0.74), 0.99);
    setCol(this.nearRidgeMat.color, mix(shade([58, 74, 86], sky.amb), sky.hor, 0.68), 0.99);

    /* 飞鸟 */
    const birdOp = sky.night >= 0.72 ? 0 : 0.5 * (1 - sky.night * 0.5);
    for (const b of this.birds) {
      const ud = b.userData, az = ud.az + time * ud.sp;
      b.position.set(camPos.x + Math.sin(az) * ud.R, Math.tan(ud.el) * ud.R + Math.sin(time * 1.1 + ud.ph) * 14, camPos.z + Math.cos(az) * ud.R);
      b.material.opacity = birdOp;
      b.visible = birdOp > 0.02;
    }

    /* 光照 */
    const level = Math.pow(clamp(sky.amb, 0, 1), 2.2);
    // three r155+ 物理光照：Lambert 会除以 π，所以强度要乘回 π 才能达到设计的亮度
    const PI = Math.PI;
    this.hemi.intensity = (0.97 * level + 0.035) * PI;
    setCol(this.hemi.color, mix(sky.mid, [255, 255, 255], 0.28));
    setCol(this.hemi.groundColor, mix(shade([112, 146, 94], sky.amb), sky.hor, 0.18));
    this.ambient.intensity = (0.05 + 0.04 * level) * PI;
    // 光照焦点：第一人称/俯视都贴在玩家脚下
    const fgx = focus ? focus.x : camPos.x, fgy = focus ? focus.gy : camPos.y - 62, fgz = focus ? focus.z : camPos.z;
    // 逆光补光：从身后上方打来的弱天光，让树冠朝着镜头的一面有层次（不投影）
    this.fillLight.intensity = 0.38 * level * PI;
    setCol(this.fillLight.color, mix(sky.mid, [255, 255, 255], 0.3));
    this.fillLight.position.set(fgx - 0.35 * 500, fgy + 0.38 * 500, fgz - 1.0 * 500);
    this.fillLight.target.position.set(fgx, fgy, fgz);

    const sunI = 0.60 * clamp(e * 1.25, 0, 1) * PI;
    this.sunLight.intensity = sunI;
    setCol(this.sunLight.color, mix([255, 244, 224], [255, 138, 72], clamp(1 - e * 1.7, 0, 1)));
    const tgt = this.sunLight.target.position;
    tgt.set(fgx, fgy, fgz);
    this.sunLight.position.set(tgt.x + sdir.x * 700, tgt.y + Math.max(0.10, sdir.y) * 700, tgt.z + sdir.z * 700);
    this.sunLight.castShadow = this.shadowOn && e > 0.05;

    // 月光（入夜）
    this.moonLight.intensity = 0.13 * sky.night * sky.night * PI;
    this.moonLight.position.set(fgx + Math.sin(MOON_AZ) * 300, fgy + 380, fgz + Math.cos(MOON_AZ) * 300);
    this.moonLight.target.position.set(fgx, fgy, fgz);

    /* 雾 */
    if (fog) {
      setCol(fog.color, mix(fogC, sky.top, 0.06));
      fog.near = this.fogNear;
      fog.far = this.fogFar;
    }
    return { e, vis, warm, level, sunDir: sdir, sunCol };
  }
}
