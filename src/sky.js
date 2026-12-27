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

/** 可无缝平铺的值噪声 fbm 贴图（RGBA 四通道各一组不同基频/种子的 fbm，值域归一到 0..1）。
 *  ★ 云必须在片元里采样贴图，不能现算 hash21：手机 fragment 若跑在 mediump，`p*127.1` 会把小数位全抹掉，
 *    噪声格退化成一块块方形色斑（v2.4.1 修）。贴图采样精度稳定，还省 ALU（每像素 ~12 次采样 vs 约 60 次 hash）。 */
function cloudNoiseTex(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const chans = [
    // R：云的大形（v2.7.0：基频 4 → 2，权重更集中在最低频 → 天上是「一大片一大片」的云团/云席，而不是一堆小碎云）
    { seed: 11, oct: [[2, 0.56], [4, 0.26], [8, 0.12], [16, 0.06]] },
    { seed: 23, oct: [[8, 0.50], [16, 0.28], [32, 0.15], [64, 0.07]] },   // G：边缘细节（云席边缘的鼓包/毛边）
    { seed: 37, oct: [[6, 0.45], [12, 0.28], [24, 0.17], [48, 0.10]] }    // B：卷云细丝
  ];   // 只用 RGB 三通道（A 空着，少算 1/4 的烘焙时间）
  const px = new Float32Array(size * size);
  for (let ch = 0; ch < 3; ch++) {
    const { seed, oct } = chans[ch];
    px.fill(0);
    oct.forEach(([P, w], oi) => {
      const r = mulberry(seed * 131 + oi * 977 + P * 7);
      const tab = new Float32Array(P * P);
      for (let i = 0; i < P * P; i++) tab[i] = r();
      const f = P / size;
      for (let y = 0; y < size; y++) {
        const fy = y * f, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
        const y0 = (iy % P) * P, y1 = ((iy + 1) % P) * P;
        for (let x = 0; x < size; x++) {
          const fx = x * f, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
          const x0 = ix % P, x1 = (ix + 1) % P;
          const a = tab[y0 + x0], b = tab[y0 + x1], c2 = tab[y1 + x0], d2 = tab[y1 + x1];
          const ab = a + (b - a) * sx, cd = c2 + (d2 - c2) * sx;
          px[y * size + x] += w * (ab + (cd - ab) * sy);
        }
      }
    });
    let mn = 1e9, mx = -1e9;
    for (let i = 0; i < px.length; i++) { const v = px[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const inv = 1 / Math.max(1e-6, mx - mn);
    for (let i = 0; i < px.length; i++) data[i * 4 + ch] = Math.round(Math.min(1, Math.max(0, (px[i] - mn) * inv)) * 255);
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

    /* —— 穹顶（云：三层球壳 + fbm 贴图采样，见 cloudNoiseTex 注释） —— */
    this.domeMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, fog: false, side: THREE.BackSide,
      uniforms: {
        uTop: { value: rawRGB(now.top) }, uMid: { value: rawRGB(now.mid) }, uHor: { value: rawRGB(now.hor) },
        uSunDir: { value: new THREE.Vector3(0, 0.2, 1) }, uSunCol: { value: new THREE.Vector3(1, 0.7, 0.4) },
        uGlow: { value: 0.4 }, uBand: { value: 0.3 }, uFog: { value: new THREE.Vector3(0.8, 0.78, 0.7) },
        uTime: { value: 0 }, uCloudCover: { value: 0.20 }, uCloudAlpha: { value: 0.82 },
        uCloudLit: { value: new THREE.Vector3(0.95, 0.93, 0.9) }, uCloudDark: { value: new THREE.Vector3(0.45, 0.5, 0.62) },
        tNoise: { value: cloudNoiseTex(256) }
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
        uniform float uGlow, uBand, uTime, uCloudCover, uCloudAlpha;
        uniform sampler2D tNoise;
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
        float cloudDens(vec2 uv){
          // 大形（R，基频 2，一大片一大片）为主 + 细节（G）只在边缘啃出鼓包与毛边。
          // 细节层多一个反向慢漂：云席一边平移一边缓慢变形（不是一张贴图硬平移）。
          // ★ v2.7.0：R 权重 0.70→0.78、细节采样 2.6→2.2 倍频，减少「碎棉絮」感 → 大块云席 + 清晰边界
          return texture2D(tNoise, uv).r * 0.78
               + texture2D(tNoise, uv * 2.2 + vec2(0.31, 0.17) + vec2(uTime * 0.0035, -uTime * 0.0022)).g * 0.22;
        }
        /* 一层云壳：自遮挡 = 朝太阳方向偏移采样（朝光侧亮、背光侧沉）；返回 rgb + 覆盖率 */
        vec4 cloudShell(vec3 d, float k, float c, float drift, float cover, float rimK, float sl, vec2 sunXZ){
          // 云随风飘：整层按 drift 系数平移（低层快、高层慢 → 两层之间还有相对视差）
          vec2 uv = d.xz * shellT(d.y, k, c) + vec2(uTime * 0.022, uTime * 0.008) * drift;
          float n = cloudDens(uv);
          float nS = cloudDens(uv + sunXZ * sl);
          /* 覆盖率阈值：th = 0.80 - 1.02*cover（沿用 v2.5.6 标定；v2.7.0 换了大形噪声后分布中位 ~0.52、q90 ~0.71）：
             cover=0.05 时约 5%（几片孤云）、0.12 约 12%、0.20 约 28%、0.26 约 42%（大片云席之间露出大片蓝天）。
             边缘过渡从 0.15 收到 0.11：大块云席的边界干脆清楚、不像雾一样散开。 */
          float th = 0.80 - 1.02 * cover;
          float cov = smoothstep(th, th + 0.11, n);
          float lit = clamp(0.46 + (n - nS) * 3.8 + (1.0 - n) * 0.34, 0.0, 1.0);
          vec3 c3 = mix(uCloudDark, uCloudLit, smoothstep(0.05, 0.95, lit));
          c3 += uSunCol * rimK * (1.0 - cov * 0.30);
          return vec4(c3, cov);
        }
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

          /* 云：三张球壳叠出前后层次 —— 卷云细丝（最高最薄）→ 高层薄云（软、受光）→ 低层浓积云（厚、背光底沉）。
             两层主云壳用不同曲率/格距/漂移速度与光照强度，扭头时层间有视差，不再是一张平幕。 */
          if (h > 0.004 && uCloudAlpha > 0.002) {
            vec2 sunXZ = uSunDir.xz / max(length(uSunDir.xz), 0.001);
            float fadeH = smoothstep(0.008, 0.12, h);
            // 1) 卷云细丝（横向拉伸的丝缕）：随云量缩放——晴朗时只剩一丝极淡的丝缕，多云时才成片
            {
              float cw = clamp(uCloudCover / 0.20, 0.0, 1.0);
              vec2 uv = d.xz * shellT(h, 1.957, 0.40);
              vec2 uvc = vec2(uv.x * 0.32 + uTime * 0.032, uv.y * 0.90 + uTime * 0.010);
              float cz = texture2D(tNoise, uvc).b * 0.62 + texture2D(tNoise, uvc * 2.4 + vec2(0.23, 0.71)).g * 0.38;
              float cir = smoothstep(0.54, 0.90, cz);
              col = mix(col, mix(uCloudLit, uHor, 0.32), cir * 0.26 * (0.18 + 0.82 * cw) * fadeH * uCloudAlpha);
            }
            // 2) 高层薄云：R=9000 / h=2900 / cell=3000 → k=3.00, c=0.322
            vec4 hi = cloudShell(d, 3.00, 0.322, 0.55, uCloudCover * 0.84, 0.52, 0.20, sunXZ);
            col = mix(col, hi.rgb, hi.a * fadeH * uCloudAlpha * 0.78);
            // 3) 低层浓积云：R=9000 / h=1450 / cell=1900 → k=4.737, c=0.161
            vec4 lo = cloudShell(d, 4.737, 0.161, 1.00, uCloudCover, 0.32, 0.22, sunXZ);
            col = mix(col, lo.rgb, lo.a * fadeH * uCloudAlpha * 0.96);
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

    /* —— 星星（半径大于远山，自然被山脊遮挡） —— */
    {
      const N = 520, r = mulberry(99);
      const pos = new Float32Array(N * 3), ph = new Float32Array(N), sz = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const az = r() * TAU, y = 0.03 + Math.pow(r(), 0.8) * 0.95, c = Math.sqrt(1 - y * y), R = 4300;
        pos[i * 3] = Math.sin(az) * c * R; pos[i * 3 + 1] = y * R; pos[i * 3 + 2] = Math.cos(az) * c * R;
        ph[i] = r() * 6; sz[i] = 1.2 + r() * 2.6;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
      geo.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
      this.starMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uNight: { value: 0 }, uPixelRatio: { value: 1 } },
        vertexShader: `
          attribute float aPhase; attribute float aSize;
          uniform float uTime, uNight, uPixelRatio; varying float vA;
          void main(){
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            vA = (0.35 + 0.65 * abs(sin(uTime * 1.4 + aPhase))) * uNight;
            gl_PointSize = aSize * uPixelRatio;
          }`,
        fragmentShader: `
          varying float vA;
          void main(){
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.08, d) * vA;
            gl_FragColor = vec4(pow(vec3(1.0, 0.97, 0.88), vec3(2.2)), a);
          }`
      });
      this.stars = new THREE.Points(geo, this.starMat);
      this.stars.frustumCulled = false; this.stars.renderOrder = -900;
      scene.add(this.stars);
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
    const cover = 0.045 + 0.225 * Math.pow(wRaw, 1.5);   // v2.7.0：晴朗也留几片孤云，多云峰值 ~0.25（大片云席）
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
    // 云影：白天有云时地面/树冠上有缓慢漂移的柔和暗斑，入夜归零
    ATM.uCloudT.value = ctime;
    ATM.uCloudSh.value = clamp((e - 0.02) * 3.0, 0, 1) * 0.34 * (0.12 + 1.9 * cover);   // 云影随云量：晴天几乎没有云影
    this.dome.position.copy(camPos);

    /* 星星 / 月亮 */
    this.stars.position.copy(camPos);
    this.starMat.uniforms.uTime.value = time;
    this.starMat.uniforms.uNight.value = clamp((sky.night - 0.15) / 0.6, 0, 1);
    this.starMat.uniforms.uPixelRatio.value = this.q.dpr;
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
