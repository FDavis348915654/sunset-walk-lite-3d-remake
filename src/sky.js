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

/* ------------------------------ 天空系统 ------------------------------ */
export class SkySystem {
  constructor(scene, camera, quality) {
    this.scene = scene;
    this.camera = camera;
    this.q = quality;
    const now = skyAt(0.4);

    /* —— 穹顶 —— */
    this.domeMat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, fog: false, side: THREE.BackSide,
      uniforms: {
        uTop: { value: rawRGB(now.top) }, uMid: { value: rawRGB(now.mid) }, uHor: { value: rawRGB(now.hor) },
        uSunDir: { value: new THREE.Vector3(0, 0.2, 1) }, uSunCol: { value: new THREE.Vector3(1, 0.7, 0.4) },
        uGlow: { value: 0.4 }, uBand: { value: 0.3 }, uFog: { value: new THREE.Vector3(0.8, 0.78, 0.7) },
        uTime: { value: 0 }, uCloudCover: { value: 0.42 }, uCloudAlpha: { value: 0.82 },
        uCloudLit: { value: new THREE.Vector3(0.95, 0.93, 0.9) }, uCloudDark: { value: new THREE.Vector3(0.45, 0.5, 0.62) }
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
        varying vec3 vDir;
        float hash21(vec2 p){ p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.56); return fract(p.x * p.y); }
        float vnoise(vec2 p){
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float fbm3(vec2 p){
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = p * 2.07 + vec2(13.7, 7.1); a *= 0.5; }
          return v / 0.875;
        }
        float fbm2(vec2 p){ return 0.667 * vnoise(p) + 0.333 * vnoise(p * 2.11 + vec2(5.2, 1.7)); }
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

          /* —— 程序化云层：球面投影 + 朝太阳自遮挡，受光边暖亮、背光底沉 —— */
          if (h > 0.012 && uCloudAlpha > 0.002) {
            float y = max(h, 0.015);
            vec2 p = d.xz / (y + 0.14) * 2.4;
            vec2 wind = vec2(uTime * 0.006, uTime * 0.002);
            float big = fbm3(p * 0.62 + wind * 0.55);
            float det = fbm2(p * 2.1 - wind * 0.4 + 9.1);
            float dens = big * 0.70 + det * 0.30;
            float th = 0.52 - uCloudCover * 0.24;
            float cov = smoothstep(th, th + 0.16, dens);
            vec2 sunOff = uSunDir.xz / max(length(uSunDir.xz), 0.001) * (0.38 + 0.34 * pow(sd, 4.0));
            float densSun = fbm3((p + sunOff) * 0.62 + wind * 0.55) * 0.70 + det * 0.30;
            float lit = clamp(0.52 + (dens - densSun) * 3.2 + (1.0 - dens) * 0.28, 0.0, 1.0);
            float rim = pow(sd, 5.0);
            vec3 c = mix(uCloudDark, uCloudLit, smoothstep(0.08, 0.92, lit));
            c += uSunCol * rim * (1.0 - cov * 0.35) * 0.46;
            float fadeH = smoothstep(0.015, 0.13, h);
            float a = cov * fadeH * uCloudAlpha;
            // 薄纱卷云（横向拉伸的细丝）
            float cir = smoothstep(0.54, 0.88, fbm2(vec2(p.x * 0.22 + wind.x * 0.6, p.y * 1.15 - wind.y * 0.4) + 17.0));
            col = mix(col, mix(uCloudLit, uHor, 0.30), cir * 0.20 * fadeH * uCloudAlpha);
            col = mix(col, c, a);
          }
          // 地平线以下平滑过渡到雾色：地形走廊尽头与天空之间不会出现色差缝
          col = mix(col, uFog, smoothstep(0.05, -0.04, h));
          // 轻微抖动抑制渐变色带
          col += (hash21(gl_FragCoord.xy) - 0.5) * 0.012;
          // 输出线性光（v2.3.0 起场景渲染到线性 HDR 缓冲，由 post 统一 tone map + sRGB）
          gl_FragColor = vec4(pow(max(col, 0.0), vec3(2.2)), 1.0);
        }`
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(5200, 32, 16), this.domeMat);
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
    // 程序化云：云量与云色跟随时段/太阳色/夜色
    u.uTime.value = time;
    u.uCloudCover.value = 0.42 + 0.075 * Math.sin(clock * TAU + 0.5);
    const cloudLit = mix(mix(sky.mid, [255, 250, 242], 0.66), sunCol, 0.16 + 0.34 * warm);
    const cloudDark = mix(mix(sky.top, sky.mid, 0.40), sunCol, 0.22 * warm);
    const cl = mix(cloudLit, cloudDark, sky.night * 0.78);
    const cd = mix(cloudDark, sky.top, sky.night * 0.45);
    u.uCloudLit.value.copy(rawRGB(cl));
    u.uCloudDark.value.copy(rawRGB(cd));
    u.uCloudAlpha.value = (0.86 - sky.night * 0.45) * (0.88 + 0.12 * clamp(e * 1.3, 0, 1));
    // 云影：白天有云时地面/树冠上有缓慢漂移的柔和暗斑，入夜归零
    ATM.uCloudT.value = time;
    ATM.uCloudSh.value = clamp((e - 0.02) * 3.0, 0, 1) * 0.34 * (0.62 + 0.5 * u.uCloudCover.value);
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
      fog.near = 420;
      fog.far = 1900;
    }
    return { e, vis, warm, level, sunDir: sdir, sunCol };
  }
}
