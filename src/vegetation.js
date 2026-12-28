/* ============================================================================
 * vegetation.js — 植被 / 石头 / 长椅 / 路灯 / 路牌 / 小发现（Three.js 实例化区块）
 * 生成分布完全沿用原版 getChunk2 / roadObjsFor 的确定性随机，
 * 每 480×480 一个区块：所有植被用 InstancedMesh 合批，长椅/路灯/路牌/小发现是独立小模型。
 * ========================================================================== */
import * as THREE from "three";
import {
  VEG, CG, CH, HALF, TAU, clamp, lerp, mix, groundH, pathX, getGenChunk, mulberry, PICKS, CREEK_HALF,
  ATM, GLSL_CLOUD, GLSL_SHADE_VERT, fenceModules, creekX, inWater, zoneAt2,
  creekNear, riverNear, riverX, riverHalf, biomeMeadow, biomeAutumn, biomeConifer,
  riverSurf, creekSurf, pastureSideAt, pastureGapAt, FINGER_NAMES, cabinTrailAt, cabinTrailDist, landAt, marvelClear
} from "./world.js";
import { terrainSurfH, makeSurfSampler } from "./terrain.js";

/* ------------------------------ 小工具 ------------------------------ */
const _tc = new THREE.Color();
function colLin(r, g, b) { _tc.setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, THREE.SRGBColorSpace); return [_tc.r, _tc.g, _tc.b]; }
function hexLin(hex) { _tc.set(hex); return [_tc.r, _tc.g, _tc.b]; }

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(0, 1, 0), _q1 = new THREE.Quaternion();
/** 空间哈希 0..1（v2.11.0：逐顶点着色/几何抖动用的确定性伪随机） */
const _h3 = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return s - Math.floor(s); };
const _c255 = (c, k, t) => mix(c, k, clamp(t, 0, 1));
const UVS = 1 / 46;   // 道具贴图（木纹 / 铸铁）世界尺度：46 单位 = 贴图 1 次重复
class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.c = []; this.u = []; }
  /** 长方体：w×h×d，中心 (x,y,z)。v2.7.0：按世界尺寸铺 UV，且木纹（贴图 V 向）沿盒体长轴走 */
  box(w, h, d, x, y, z, hex, rotZ = 0, rotY = 0, rotX = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    const pos = g.attributes.position, uv = g.attributes.uv;
    // BoxGeometry 24 顶点顺序：+x(0..3) -x(4..7) +y(8..11) -y(12..15) +z(16..19) -z(20..23)
    const ax = (w >= h && w >= d) ? 0 : (h >= d ? 1 : 2);   // 长轴：0=x 1=y 2=z
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      let u, v;
      if (i < 8) { if (ax === 0) { u = pz; v = py; } else if (ax === 1) { u = pz; v = py; } else { u = py; v = pz; } }
      else if (i < 16) { if (ax === 0) { u = pz; v = px; } else { u = px; v = pz; } }
      else { if (ax === 0) { u = py; v = px; } else if (ax === 1) { u = px; v = py; } else { u = px; v = py; } }
      uv.setXY(i, u * UVS, v * UVS);
    }
    if (rotX) g.rotateX(rotX);          // 先绕自身 X（护栏横木顺坡度倾斜）
    if (rotZ) g.rotateZ(rotZ);
    if (rotY) g.rotateY(rotY);          // 再绕 Y（护栏顺着路面走向）
    g.translate(x, y, z);
    // ★ BoxGeometry 是 24 顶点 + 36 索引：必须先展开成非索引三角形（36 个顶点）再逐个写入。
    //   之前直接遍历 attributes.position（只有 24 顶点、忽略 index），每个盒体被拼成 8 个跨面的垃圾三角形，
    //   长椅 / 路牌 / 路灯看起来像「碎片拼的、里面朝外」——不是背面剔除反了，而是拓扑错了。
    const ng = g.index ? g.toNonIndexed() : g;
    // hex 可以是 0xRRGGBB，也可以是 [r,g,b]（0..255）——护栏木色要在两种木色之间随模块混色
    const c = Array.isArray(hex) ? colLin(hex[0], hex[1], hex[2]) : hexLin(hex);
    const p = ng.attributes.position.array, n = ng.attributes.normal.array, ua = ng.attributes.uv.array;
    for (let i = 0, k = 0; i < p.length; i += 3, k += 2) {
      this.p.push(p[i], p[i + 1], p[i + 2]); this.n.push(n[i], n[i + 1], n[i + 2]); this.c.push(c[0], c[1], c[2]);
      this.u.push(ua[k], ua[k + 1]);
    }
    g.dispose(); if (ng !== g) ng.dispose(); return this;
  }
  /** 合入任意已有几何（先转非索引；flatShading 材质下面片由导数算平面法线 → 棱柱/球也保持低模刻面）。
   *  uvS：给 [su, sv] 时按世界尺寸缩放原 uv（贴图铺满）；不给且几何没有 uv 时补 0。 */
  addGeo(g, hex, uvS = null) {
    const ng = g.index ? g.toNonIndexed() : g;
    const c = Array.isArray(hex) ? colLin(hex[0], hex[1], hex[2]) : hexLin(hex);
    const p = ng.attributes.position.array, n = ng.attributes.normal.array;
    const ua = ng.attributes.uv ? ng.attributes.uv.array : null;
    for (let i = 0, k = 0; i < p.length; i += 3, k += 2) {
      this.p.push(p[i], p[i + 1], p[i + 2]); this.n.push(n[i], n[i + 1], n[i + 2]); this.c.push(c[0], c[1], c[2]);
      this.u.push(ua ? (uvS ? ua[k] * uvS[0] : ua[k]) : 0, ua ? (uvS ? ua[k + 1] * uvS[1] : ua[k + 1]) : 0);
    }
    g.dispose(); if (ng !== g) ng.dispose(); return this;
  }
  /** 合入几何 + 逐顶点着色：fn(x,y,z,nx,ny,nz) → [r,g,b]（0..255，按局部坐标）——v2.11.0 小物件精致化用（苔/湿痕/年轮/径向渐变） */
  addGeoFn(g, fn, uvS = null) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position.array, n = ng.attributes.normal.array;
    const ua = ng.attributes.uv ? ng.attributes.uv.array : null;
    for (let i = 0, k = 0; i < p.length; i += 3, k += 2) {
      const rgb = fn(p[i], p[i + 1], p[i + 2], n[i], n[i + 1], n[i + 2]);
      const c = colLin(rgb[0], rgb[1], rgb[2]);
      this.p.push(p[i], p[i + 1], p[i + 2]); this.n.push(n[i], n[i + 1], n[i + 2]); this.c.push(c[0], c[1], c[2]);
      this.u.push(ua ? (uvS ? ua[k] * uvS[0] : ua[k]) : 0, ua ? (uvS ? ua[k + 1] * uvS[1] : ua[k + 1]) : 0);
    }
    g.dispose(); if (ng !== g) ng.dispose(); return this;
  }
  /** 竖直圆柱 / 圆锥台：上半径 rt、下半径 rb、高 h，中心 (x,y,z) */
  cyl(rt, rb, h, x, y, z, hex, seg = 8) {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1, false);
    g.translate(x, y, z);
    return this.addGeo(g, hex, [(rt + rb) * Math.PI * UVS, h * UVS]);
  }
  /** 任意方向圆杆：两点之间，r0 起点半径 → r1 终点半径（路灯弯臂、椅腿斜撑用） */
  rod(x0, y0, z0, x1, y1, z1, r0, r1, hex, seg = 7) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, len = Math.hypot(dx, dy, dz) || 1;
    const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, false);
    _v1.set(dx / len, dy / len, dz / len);
    _q1.setFromUnitVectors(_v2, _v1);
    g.applyQuaternion(_q1);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.addGeo(g, hex, [(r0 + r1) * Math.PI * UVS, len * UVS]);
  }
  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(this.u, 2));
    geo.computeBoundingSphere();
    return geo;
  }
}

/* ------------------------------ LOD 平滑过渡：8×8 Bayer 抖动淡化（v2.6.2） ------------------------------
   低模 ↔ 高模切换、区块淡入/淡出不再瞬间「拍」地换掉：给正在过渡的每个网格临时换一份克隆材质，
   克隆材质里多了 uniform float uFade（0..1），片元按 8×8 Bayer 抖动阈值 discard ——
   低模按像素逐渐溶解、高模按像素逐渐显现（同一像素任一时刻只有一边保留 → 不漏不重、不会半透明叠亮）。
   · 克隆材质由 FX_BUILD 重新执行同一套装饰（云影 / 风摆 / 叶团噪声 / customProgramCacheKey），
     所以和共享材质共用同一个着色器程序（不触发重新编译）；
   · 没有装饰的普通材质（根部 AO 暗斑、灯芯等）退回按透明度缩放。 */
const FX_BUILD = new WeakMap();   // 共享材质 → 重新装饰一份克隆材质的函数
const FX_FADE = new WeakMap();    // 材质（含克隆）→ 它自己的 uFade uniform 对象 { value }
const GLSL_FADE = `uniform float uFade;
float _fb2(vec2 a){ a = floor(a); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
float _fb4(vec2 a){ return _fb2(a * 0.5) * 0.25 + _fb2(a); }
float _fb8(vec2 a){ return _fb4(a * 0.5) * 0.25 + _fb2(a); }
`;
const GLSL_FADE_CODE = "  if (uFade < 0.999) { if (_fb8(gl_FragCoord.xy) >= uFade) discard; }\n";
/** 把 uFade 语义注入片元着色器（装饰函数统一调用） */
function fadeDecor(mat, shader) {
  let u = FX_FADE.get(mat);
  if (!u) { u = { value: 1 }; FX_FADE.set(mat, u); }   // ★ 必须在克隆时就能拿到同一个对象：onBeforeCompile 是首帧渲染才异步执行的
  shader.uniforms.uFade = u;
  shader.fragmentShader = GLSL_FADE + shader.fragmentShader.replace(
    "#include <clipping_planes_fragment>",
    "#include <clipping_planes_fragment>\n" + GLSL_FADE_CODE
  );
}
function fadeClone(base, v) {
  const build = FX_BUILD.get(base);
  if (build) {
    const c = base.clone();
    build(c);                                   // 重新装饰（重建 onBeforeCompile + 新 uFade，此时已存在）
    const u = FX_FADE.get(c);
    u.value = v;
    // ★ 通过 FX_FADE 查（而不是捕获 build 里的引用）：即使 onBeforeCompile 稍后又执行，fadeDecor 会复用同一个 u
    return { mat: c, set: (val) => { const uu = FX_FADE.get(c); if (uu) uu.value = val; }, dispose: () => c.dispose() };
  }
  // 未装饰的材质（AO 暗斑 / 拾取光晕 / 灯光地面光斑…）：本来就是 transparent，按透明度缩放即可（程序不变）。
  // 不透明且没有 uFade 的材质（灯芯小球等零星小件）不做淡化直接跳过 —— 若强改 transparent 会变成另一套
  // 着色器程序（opaque 参数变化），第一次淡化时现场编译会卡 ~40ms（实测踩过）。
  if (!base.transparent) return null;
  const c = base.clone();
  const op = base.opacity === undefined ? 1 : base.opacity;
  c.opacity = op * v;
  return { mat: c, set: (val) => { c.opacity = op * val; }, dispose: () => c.dispose() };
}

/* ------------------------------ 风吹摆动注入 + 云影 ------------------------------ */
const WIND = { value: 0 };
function cloudUniforms(sh) { sh.uniforms.uCloudT = ATM.uCloudT; sh.uniforms.uCloudSh = ATM.uCloudSh; }
function windify(mat, amp, dist) {
  FX_FADE.set(mat, { value: 1 });   // ★ 先建 uFade 对象：克隆材质（fadeClone）在首次渲染(onBeforeCompile)之前就要能写它
  // ★ 摆幅 uWindAmp 走 uniform（不再拼进 shader 源码）：草/芦苇/蕨参数完全相同 → 共用 1 个着色器程序，
  //   少编译几个程序 = 启动首帧明显更快（v2.4.2 加载提速）
  // ★ v2.5.6 距离细化（参考草的 GPU 渲染方案：Jahrmann & Wimmer 2017 按距离剔除；Papavasiliou JCGT 2015
  //   超出可分辨距离就不逐株画；GPU 草管线的「distance thinning + width compensation」）：
  //   · 远距离按概率抽稀（每株一个稳定伪随机数 gH，山脊/近景不闪烁），留下的大草丛放大 1/√keep 补足覆盖度；
  //   · 超过 uGrassB 直接剔除（把顶点丢到裁剪空间外）——远处草在屏幕上只有 1~2 像素，画了只是 Quad Overdraw；
  //   · 近处不动（uGrassA 以内保持 100% 原样）。
  //   dist = { a: 开始抽稀距离, b: 完全剔除距离, k: 最远处保留比例 }；不给就不做（静态小物等）。
  const gd = dist || null;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindT = WIND; shader.uniforms.uWindAmp = { value: amp }; cloudUniforms(shader);
    if (gd) { shader.uniforms.uGrassA = { value: gd.a }; shader.uniforms.uGrassB = { value: gd.b }; shader.uniforms.uGrassK = { value: gd.k }; }
    shader.vertexShader = "uniform float uWindT, uWindAmp;" +
      (gd ? "\nuniform float uGrassA, uGrassB, uGrassK;" : "") + "\nvarying vec3 vShW;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float wph = instanceMatrix[3].x * 0.071 + instanceMatrix[3].z * 0.093;
        float wk = max(0.0, position.y);
        float wv = sin(uWindT * 1.35 + wph) + 0.45 * sin(uWindT * 2.2 + wph * 1.7);
        ${gd ? `
        vec3 gW = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float gD = distance(gW, cameraPosition);
        float gKeep = mix(1.0, uGrassK, smoothstep(uGrassA, uGrassB, gD));
        vec2 gq = mod(gW.xz, 41.0);
        float gH = fract(sin(dot(gq, vec2(0.733, 0.419))) * 137.0);
        float gSc = gH < gKeep ? inversesqrt(max(gKeep, 0.05)) : 0.0;
        ` : `
        float gSc = 1.0;
        `}
        transformed.x += wv * wk * wk * uWindAmp;
        transformed.z += wv * wk * 0.55 * uWindAmp;
        transformed *= gSc;
      #endif
      ${GLSL_SHADE_VERT}`
    );
    if (gd) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        #ifdef USE_INSTANCING
          if (gSc < 0.001) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // 抽稀掉/超距的草：直接丢出裁剪空间
        #endif`
      );
    }
    shader.fragmentShader = "uniform float uCloudT, uCloudSh;\nvarying vec3 vShW;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>",
      "#include <color_fragment>\n" + GLSL_CLOUD
    );
    fadeDecor(mat, shader);
  };
  mat.customProgramCacheKey = () => "wind2";
  FX_BUILD.set(mat, (m) => windify(m, amp, dist));
}
/** 不加风摆的静态 Lambert 材质（树皮 / 花冠 / 石 / 道具）只注入云影。
 *  ★ 程序 key 按「会影响 GLSL 的参数组合」归类（贴图/顶点色/平面着色/双面），不按用途命名：
 *    树皮与桦皮共用 1 个程序、茎与花心共用 1 个（原先 7 个变体 → 5 个，启动编译更快）。 */
function shadeFx(mat, key) {
  FX_FADE.set(mat, { value: 1 });   // ★ 同上：供克隆材质在编译前写入 uFade
  mat.onBeforeCompile = (shader) => {
    cloudUniforms(shader);
    shader.vertexShader = "varying vec3 vShW;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\n" + GLSL_SHADE_VERT);
    shader.fragmentShader = "uniform float uCloudT, uCloudSh;\nvarying vec3 vShW;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>", "#include <color_fragment>\n" + GLSL_CLOUD);
    fadeDecor(mat, shader);
  };
  mat.customProgramCacheKey = () => "shade2-" + (mat.map ? "m" : "") + (mat.vertexColors ? "v" : "") + (mat.flatShading ? "f" : "") + (mat.side === THREE.DoubleSide ? "d" : "");
  FX_BUILD.set(mat, (m) => shadeFx(m, key));
}

/* ------------------------------ 贴图 ------------------------------ */
function radialTex(size, stops) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d"), r = size / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [p, col] of stops) gr.addColorStop(p, col);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
/* ------------------------------ 小发现：8 种低模小物件 ------------------------------
   之前用「发光圆 + 表情字形贴图」的精灵，在 3D 里像漂浮的小方块生物。
   现在每个小发现都是真实的低模小物件（野花/蘑菇/松果/羽毛/四叶草/橡果/小石子/蒲公英）：
   落在地面上、带一点投影，只留一圈淡淡的暖色地面光晕提示可拾取。每种合并成一个顶点色网格（1 次 draw call）。 */
function pickParts(k) {
  // [基础几何, 颜色, x, y, z, sx, sy, sz, rx, ry, rz]
  const P = (key, hex, x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) => ({ key, hex, x, y, z, sx, sy, sz, rx, ry, rz });
  switch (k) {
    case 0: return [   // 野花：细茎 + 五瓣小黄花 + 两片叶
      P("cyl", 0x5c8f52, 0, 5, 0, 0.5, 10, 0.5),
      P("sph", 0xf6d76b, 0, 10.5, 0, 1.4, 1.0, 1.4),
      ...Array.from({ length: 5 }, (_, i) => { const a = i / 5 * TAU; return P("sph", i % 2 ? 0xf9e084 : 0xf6d76b, Math.cos(a) * 2.7, 10.2, Math.sin(a) * 2.7, 2.0, 0.65, 1.3, 0, -a, 0); }),
      P("sph", 0xd98a3a, 0, 10.7, 0, 0.95, 0.75, 0.95),
      P("sph", 0x69a15c, 2.4, 4.0, 0.6, 2.3, 0.4, 1.0, 0, 0.5, 0.45),
      P("sph", 0x69a15c, -2.2, 2.6, -0.4, 2.0, 0.4, 0.9, 0, -0.4, -0.4)
    ];
    case 1: return [   // 蘑菇：奶白柄 + 珊瑚红圆帽 + 白点
      P("cyl", 0xf0e6d4, 0, 3.4, 0, 1.9, 6.8, 1.9),
      P("dome", 0xe8cdb0, 0, 6.0, 0, 5.0, 0.9, 5.0),
      P("dome", 0xdc7a62, 0, 6.5, 0, 5.4, 4.5, 5.4),
      P("sph", 0xfbf3e6, 2.3, 8.5, 1.1, 0.85, 0.5, 0.85),
      P("sph", 0xfbf3e6, -2.0, 8.8, 0.9, 0.7, 0.45, 0.7),
      P("sph", 0xfbf3e6, 0.3, 9.7, -1.8, 0.9, 0.5, 0.9),
      P("sph", 0xfbf3e6, -1.5, 7.7, -2.5, 0.65, 0.45, 0.65),
      P("sph", 0xfbf3e6, 1.9, 7.6, -2.6, 0.6, 0.4, 0.6)
    ];
    case 2: return [   // 松果：层叠鳞片的棕色小塔
      P("sph", 0xa9784c, 0, 2.2, 0, 3.1, 2.4, 3.1),
      P("sph", 0xbb8a5a, 0, 4.4, 0, 2.8, 2.2, 2.8),
      P("sph", 0xa17246, 0, 6.3, 0, 2.3, 1.9, 2.3),
      P("sph", 0xbb8a5a, 0, 7.9, 0, 1.7, 1.5, 1.7),
      P("sph", 0x8d6239, 0, 9.1, 0, 1.0, 0.9, 1.0),
      P("cyl", 0x74502f, 0, 10.1, 0, 0.35, 1.2, 0.35)
    ];
    case 3: return [   // 羽毛：躺在地上的白羽，细轴 + 两片羽片
      P("cyl", 0xcfc4a8, 0.4, 1.0, 0, 0.3, 10.5, 0.3, 0, 0, Math.PI / 2 - 0.10),
      P("sph", 0xf4f2e6, 0.8, 1.7, 0, 5.2, 0.55, 2.1, 0, 0, -0.10),
      P("sph", 0xe6e2d0, -2.8, 1.0, 0, 2.4, 0.45, 1.3, 0, 0, -0.10),
      P("sph", 0xf4f2e6, 3.2, 2.35, 0, 2.0, 0.4, 1.2, 0, 0, 0.12)
    ];
    case 4: return [   // 四叶草：四片圆叶 + 细茎
      P("cyl", 0x5c9452, 0, 1.9, 0, 0.42, 3.8, 0.42),
      ...Array.from({ length: 4 }, (_, i) => { const a = i / 4 * TAU + Math.PI / 4; return P("sph", i % 2 ? 0x86cb74 : 0x7cc16c, Math.cos(a) * 2.5, 4.0, Math.sin(a) * 2.5, 2.6, 0.42, 2.6); }),
      P("sph", 0xa9df96, 0, 4.15, 0, 1.0, 0.4, 1.0)
    ];
    case 5: return [   // 橡果：椭圆坚果 + 深色壳斗 + 小梗
      P("sph", 0xc79a5c, 0, 3.9, 0, 3.0, 3.6, 3.0),
      P("dome", 0x8a5f36, 0, 6.2, 0, 3.55, 2.5, 3.55),
      P("cyl", 0x6f4b2a, 0, 8.7, 0, 0.42, 1.7, 0.42),
      P("sph", 0xd8b070, -0.9, 3.0, 2.4, 1.2, 1.0, 0.9)
    ];
    case 6: return [   // 小石子：三颗圆润的卵石
      P("sph", 0xb9b6a6, 0, 2.0, 0, 4.3, 2.4, 3.4, 0, 0.5, 0),
      P("sph", 0xa6a393, 3.6, 1.4, 1.2, 2.3, 1.4, 1.9, 0, 0.2, 0),
      P("sph", 0xcfccc0, -2.8, 1.1, 1.6, 1.8, 1.15, 1.5, 0, 0.9, 0)
    ];
    case 8: return [   // 贝壳（v2.10.0）：扇形壳 + 内壁珠光 + 一点粉/褐斑
      P("sph", 0xf0e2d0, 0, 2.0, 0, 5.4, 2.0, 4.4, 0, 0.4, 0),
      P("sph", 0xe2ccb2, 0, 2.8, -1.4, 3.8, 1.3, 2.4, 0, 0.4, 0),
      P("sph", 0xfbf3e6, 0, 3.3, 0.5, 3.0, 0.95, 2.2, 0, 0.4, 0),
      P("sph", 0xe9b9a8, -1.7, 2.7, 1.5, 1.0, 0.5, 1.2, 0, 0.2, 0),
      P("sph", 0xd8c2a8, 1.9, 2.5, -0.6, 1.0, 0.5, 1.3, 0, 0.8, 0)
    ];
    case 10: return [  // 萤石（v2.14.0 彩蛋）：一簇青绿六方晶柱 + 底座碎石
      P("cyl", 0x5c7068, 0, 1.2, 0, 3.4, 1.4, 3.0),
      P("cyl", 0x7af2e2, 0, 5.4, 0, 1.25, 8.4, 1.25, 0.16, 0.3, 0.22),
      P("cyl", 0x9ff7ea, 1.7, 3.9, 0.8, 0.9, 5.6, 0.9, -0.35, 0.2, -0.36),
      P("cyl", 0x5fe0d2, -1.7, 3.4, -0.5, 0.85, 4.8, 0.85, 0.30, 0.8, 0.34),
      P("cyl", 0xb8fff4, 0.4, 8.9, -0.2, 0.55, 1.8, 0.55, 0.16, 0.3, 0.22),
      P("sph", 0xd7fff8, -0.2, 10.1, -0.1, 0.72, 0.72, 0.72),
      P("sph", 0xbfb3a4, 2.6, 1.0, -1.4, 1.5, 1.1, 1.3)
    ];
    case 11: return [  // 虹彩石（v2.14.0 彩蛋）：被水雾磨圆的乳白石 + 环绕的七色光点
      P("sph", 0xe9e6dc, 0, 2.6, 0, 5.0, 3.3, 4.3, 0.1, 0.5, 0),
      P("sph", 0xf6efe0, -1.1, 3.8, 0.6, 3.0, 1.9, 2.6, 0.1, 0.5, 0),
      P("sph", 0xd8d4c8, 3.0, 1.5, 1.2, 2.4, 1.6, 2.0),
      P("sph", 0xff8a8a, -2.6, 4.6, 1.5, 0.8, 0.8, 0.8),
      P("sph", 0xffc47a, 0.4, 5.3, 2.2, 0.78, 0.78, 0.78),
      P("sph", 0xf8ec8a, 2.8, 4.5, 1.2, 0.8, 0.8, 0.8),
      P("sph", 0x9be89a, 1.5, 4.9, -2.0, 0.72, 0.72, 0.72),
      P("sph", 0x8fd3f4, -1.2, 4.8, -2.1, 0.75, 0.75, 0.75),
      P("sph", 0xbcaef2, -3.0, 3.6, -0.6, 0.7, 0.7, 0.7)
    ];
    case 9: return [   // 秋叶（v2.10.0）：平躺的金黄落叶 + 叶柄 + 叶脉
      P("sph", 0xdfa05a, 0, 1.6, 0, 5.8, 0.55, 3.5, 0, 0.35, 0.09),
      P("sph", 0xeec078, -1.4, 1.95, 0.2, 3.2, 0.5, 2.0, 0, 0.35, 0.09),
      P("cyl", 0x9c6c3e, 4.9, 1.5, -1.35, 0.42, 3.8, 0.42, 0, 0.35, Math.PI / 2 + 0.22),
      P("sph", 0xc98848, 0.4, 2.1, 0, 4.8, 0.28, 0.55, 0, 0.35, 0.09),
      P("sph", 0xc98848, -0.2, 2.05, 1.05, 3.3, 0.26, 0.45, 0, 1.05, 0.09),
      P("sph", 0xc98848, -0.2, 2.05, -1.05, 3.3, 0.26, 0.45, 0, -0.35, 0.09)
    ];
    default: {         // 蒲公英：细茎 + 两片基生叶 + 白色绒球
      const parts = [
        P("cyl", 0x6f9c5c, 0, 4.2, 0, 0.5, 8.4, 0.5),
        P("sph", 0x6a9a5a, 2.4, 0.6, 0.6, 3.2, 0.45, 1.3, 0, 0.5, 0.25),
        P("sph", 0x6a9a5a, -2.3, 0.6, -0.5, 3.0, 0.45, 1.2, 0, -0.5, -0.2),
        P("sph", 0xebe4cc, 0, 9.5, 0, 2.1, 2.0, 2.1)
      ];
      for (let i = 0; i < 9; i++) {
        const a = i / 9 * TAU, r = 3.0, yy = 9.4 + (i % 3 === 0 ? 1.6 : i % 3 === 1 ? 0.2 : -1.4) * 0.9;
        parts.push(P("sph", i % 2 ? 0xf6f0dc : 0xece5cf, Math.cos(a) * r * (i % 3 === 2 ? 0.8 : 1), yy, Math.sin(a) * r * (i % 3 === 2 ? 0.8 : 1), 1.25, 1.25, 1.25));
      }
      parts.push(P("sph", 0xfbf7ea, 0, 11.2, 0, 1.4, 1.4, 1.4));
      return parts;
    }
  }
}
const PICK_BASE = {
  sph: new THREE.SphereGeometry(1, 10, 7),
  dome: new THREE.SphereGeometry(1, 10, 5, 0, TAU, 0, Math.PI / 2),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 8)
};
function buildPickGeo(k) {
  const pos = [], nor = [], col = [];
  const q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  for (const pt of pickParts(k)) {
    const base = PICK_BASE[pt.key];
    e.set(pt.rx, pt.ry, pt.rz); q.setFromEuler(e);
    m.compose(v.set(pt.x, pt.y, pt.z), q, sc.set(pt.sx, pt.sy, pt.sz));
    const g2 = base.clone(); g2.applyMatrix4(m);
    const ng = g2.index ? g2.toNonIndexed() : g2;
    const pa = ng.attributes.position.array, na = ng.attributes.normal.array;
    const c = hexLin(pt.hex);
    for (let i = 0; i < pa.length; i += 3) { pos.push(pa[i], pa[i + 1], pa[i + 2]); nor.push(na[i], na[i + 1], na[i + 2]); col.push(c[0], c[1], c[2]); }
    g2.dispose(); if (ng !== g2) ng.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------ 植被几何体 ------------------------------ */
/** 非索引几何按顶点位置去重焊接成索引几何（同位置的重复顶点合并，便于得到平滑法线） */
function weldGeo(geo) {
  const pos = geo.attributes.position, map = new Map(), pts = [], idx = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = Math.round(x * 4000) + "," + Math.round(y * 4000) + "," + Math.round(z * 4000);
    let j = map.get(key);
    if (j === undefined) { j = pts.length / 3; map.set(key, j); pts.push(x, y, z); }
    idx.push(j);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  g.setIndex(idx);
  return g;
}

/** 树冠/灌木用的「叶团」几何：细分二十面体按方向做确定性噪声位移（圆而不规则），
    烘焙上亮下暗 + 顶部偏暖的顶点色（与实例色相乘），配合片元 dapple 噪声呈叶簇感。 */
function lumpyGeo(detail, amp, freq, seed) {
  const g = weldGeo(new THREE.IcosahedronGeometry(1, detail));
  const pos = g.attributes.position, n = pos.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
    const a = Math.sin(x * freq + seed) * Math.sin(y * freq * 1.13 + seed * 1.7) + Math.sin(z * freq * 0.87 + seed * 2.3) * 0.55;
    const b = Math.sin(x * freq * 2.3 + z * freq * 1.9 + seed * 3.1) * 0.35 + Math.sin(y * freq * 2.9 + x * freq * 1.3 + seed) * 0.25;
    const r = 1 + (a * 0.60 + b) * amp;
    pos.setXYZ(i, x * r, y * r, z * r);
    const up = clamp(y * 0.5 + 0.5, 0, 1);
    const lum = lerp(0.58, 1.02, up) * (1 + (a * 0.5 + b * 0.35) * 0.16);
    col[i * 3] = lum * (0.98 + up * 0.06);
    col[i * 3 + 1] = lum;
    col[i * 3 + 2] = lum * (1.04 - up * 0.08);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** 针叶树（冷杉/云杉）：弯垂伞裙叠塔（每层内环→外环下垂，枝缘长短相间），带底面（树下看也实心）
 *  默认 6 层 16 边（384 面，近处高细节）；远处 LOD 传 3 层 9 边（108 面）。 */
const CONIFER_TIERS = [
  [0.24, 1.00, 0.30], [0.36, 0.90, 0.28], [0.48, 0.77, 0.25],
  [0.59, 0.63, 0.22], [0.70, 0.47, 0.18], [0.80, 0.30, 0.14]
];
const CONIFER_TIERS_LO = [[0.24, 1.00, 0.34], [0.50, 0.72, 0.26], [0.76, 0.38, 0.17]];
function coniferGeo(SEG = 16, tiers = CONIFER_TIERS) {
  const p = [], c = [], idx = [];
  for (let t = 0; t < tiers.length; t++) {
    const [apexY, R, drop] = tiers[t];
    const rot = t * 0.55;
    const shade = 0.86 + t * 0.035;
    const apex = p.length / 3;
    p.push(0, apexY + (t === tiers.length - 1 ? 0.19 : 0.04), 0);
    c.push(0.90 * shade, 1.0 * shade, 0.92 * shade);
    const ring = (rrK, yyK, lightBase) => {
      const base = p.length / 3;
      for (let i = 0; i < SEG; i++) {
        const a = rot + (i / SEG) * TAU;
        const long = (i % 2) === 0;
        const jag = long ? (1.0 + 0.07 * Math.sin(i * 1.7 + t * 1.3)) : (0.80 + 0.06 * Math.sin(i * 2.3 + t));
        const rr = R * rrK * jag;
        const yy = apexY - drop * yyK * (long ? 1.0 : 0.78) * (0.94 + 0.08 * Math.sin(i * 1.9 + t * 2.1));
        p.push(Math.cos(a) * rr, yy, Math.sin(a) * rr);
        const lit = lightBase + (long ? 0.0 : 0.10) + 0.05 * Math.sin(i * 2.9 + t);
        c.push(lit * 0.80 * shade, lit * shade, lit * 0.90 * shade);
      }
      return base;
    };
    const r1 = ring(0.60, 0.52, 0.80);
    const r2 = ring(1.00, 1.00, 0.54);
    for (let i = 0; i < SEG; i++) {
      const i0 = i, i1 = (i + 1) % SEG;
      idx.push(apex, r1 + i1, r1 + i0);
      idx.push(r1 + i0, r1 + i1, r2 + i1);
      idx.push(r1 + i0, r2 + i1, r2 + i0);
    }
    const bot = p.length / 3;
    p.push(0, apexY - drop * 1.02, 0); c.push(0.40 * shade, 0.48 * shade, 0.44 * shade);
    for (let i = 0; i < SEG; i++) idx.push(bot, r2 + i, r2 + ((i + 1) % SEG));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** 树干：底部树根外扩 + 中段轻弯的锥形圆柱；远处 LOD 用 6 边 2 段 */
function trunkGeo(SEG = 9, HS = 5) {
  const g = new THREE.CylinderGeometry(0.56, 1, 1, SEG, HS);
  g.translate(0, 0.5, 0);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const flare = y < 0.16 ? 1 + (0.16 - y) / 0.16 * 0.62 : 1;
    x *= flare; z *= flare;
    x += Math.sin(y * Math.PI * 0.9) * 0.05;
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** 石头：焊接细分二十面体做噪声位移成不规则卵石（仍用 flatShading 出块面感） */
function rockGeo() {
  const g = weldGeo(new THREE.IcosahedronGeometry(1, 1));
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
    const n = Math.sin(x * 2.7 + 1.1) * Math.sin(y * 3.1 + 0.4) + Math.sin(z * 2.3 + y * 1.7 + 2.2) * 0.6 + Math.sin(x * 5.3 + z * 4.1) * 0.22;
    const r = 0.86 + n * 0.16;
    pos.setXYZ(i, x * r, y * r * 0.92, z * r);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** 花朵：5 片菱形花瓣围成的小花冠（顶点色白→暖灰，由实例色染成黄/粉/白） */
function petalGeo() {
  const p = [], c = [], idx = [];
  const N = 5;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * TAU, ca = Math.cos(a), sa = Math.sin(a), px = -sa, pz = ca;
    const o = p.length / 3;
    p.push(ca * 0.14, 0.06, sa * 0.14);
    p.push(ca * 0.56 - px * 0.44, 0.20, sa * 0.56 - pz * 0.44);
    p.push(ca * 1.02, 0.30, sa * 1.02);
    p.push(ca * 0.56 + px * 0.44, 0.20, sa * 0.56 + pz * 0.44);
    c.push(0.80, 0.74, 0.58, 0.94, 0.94, 0.92, 1, 1, 1, 0.94, 0.94, 0.92);
    idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function buildTuftGeo() {
  const p = [], c = [], idx = [];
  const cb = colLin(58, 104, 54), cm = colLin(90, 144, 80), ct = colLin(146, 190, 108);
  const N = 9;
  for (let i = 0; i < N; i++) {
    const a = (i * 0.618) * TAU + 0.45, ca = Math.cos(a), sa = Math.sin(a);
    const px = -sa, pz = ca;
    const h = 0.56 + 0.48 * (((i * 37) % 9) / 8);
    const lean = 0.18 + 0.40 * (((i * 13) % 7) / 6);
    const wr = 0.72 + 0.34 * (((i * 5) % 5) / 4);
    const bend = (t) => 0.08 + lean * Math.pow(t, 1.75);
    const o = p.length / 3;
    // v2.6.1：叶宽收窄近一半（0.085/0.074/0.042 → 0.042/0.034/0.020）——原来像一丛宽叶草/龙舌兰，
    // 在细叶小草毯上显得突兀；改成细长草叶后才和小草层是同一种草
    const rings = [[0, 0.042 * wr], [0.44, 0.034 * wr], [0.78, 0.020 * wr]];
    for (const [t, w] of rings) {
      const rr = bend(t), y = h * t * (1 - 0.06 * t);
      const cx = ca * rr, cz = sa * rr;
      p.push(cx - px * w, y, cz - pz * w, cx + px * w, y, cz + pz * w);
      const cc = t === 0 ? cb : t < 0.6 ? cm : ct;
      c.push(...cc, ...cc);
    }
    p.push(ca * bend(1), h * 0.94, sa * bend(1)); c.push(...ct);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4, o + 3, o + 5, o + 4, o + 4, o + 5, o + 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}

/** 茂密小草层的「细叶小草」几何（v2.6.1 重做）：每个实例 3 根细长叶片，每片 2 三角（4 顶点），共 6 三角。
 *  ★ v2.6.0 是 5 片宽叶聚成一团（叶宽 ~9~12cm、整团直径 ~40cm）→ 远看是一簇簇「草丛」，不是草；
 *    现在叶片宽高比只有原来的 ~1/6（基宽 0.021~0.025、尖 0.0055，乘实例高度 ≈ 1~2.5cm 宽的细叶），
 *    三根叶片高矮错落、各自略向外倾；实例统一缩放（sx=sz=sy）保证细长比例。顶点色 根深绿 → 尖亮黄绿。 */
function buildDenseGrassGeo() {
  const p = [], c = [], idx = [];
  const cb = colLin(38, 74, 40), ct = colLin(152, 200, 108);
  for (let i = 0; i < 3; i++) {
    const a = i * 2.0944 + 0.35;
    const ca = Math.cos(a), sa = Math.sin(a), px = -sa, pz = ca;
    const ox = ca * 0.085, oz = sa * 0.085;
    const w0 = 0.021 + 0.004 * i, w1 = 0.0055;
    const hh = 0.80 + 0.10 * i;
    const lean = 0.10 + 0.06 * ((i * 7) % 3);
    const bx = ox + ca * lean, bz = oz + sa * lean;
    const o = p.length / 3;
    p.push(ox - px * w0, 0, oz - pz * w0, ox + px * w0, 0, oz + pz * w0);
    p.push(bx - px * w1, hh, bz - pz * w1, bx + px * w1, hh, bz + pz * w1);
    c.push(...cb, ...cb, ...ct, ...ct);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}

function buildReedGeo() {
  const p = [], c = [], idx = [];
  const cb = colLin(90, 124, 72), ct = colLin(128, 160, 92);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.2, ca = Math.cos(a), sa = Math.sin(a);
    const px = -sa, pz = ca, w = 0.035;
    const h = 0.78 + 0.22 * ((i * 7) % 4) / 3, lean = 0.16 + 0.12 * ((i * 5) % 3) / 2;
    const base = [ca * 0.07, 0, sa * 0.07];
    const mid = [ca * (0.07 + lean * 0.55), h * 0.6, sa * (0.07 + lean * 0.55)];
    const tip = [ca * (0.07 + lean), h, sa * (0.07 + lean)];
    const o = p.length / 3;
    p.push(base[0] - px * w, 0, base[2] - pz * w, base[0] + px * w, 0, base[2] + pz * w);
    p.push(mid[0] - px * w * 0.7, mid[1], mid[2] - pz * w * 0.7, mid[0] + px * w * 0.7, mid[1], mid[2] + pz * w * 0.7);
    p.push(tip[0], tip[1], tip[2]);
    c.push(...cb, ...cb, ...ct, ...ct, ...ct);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
  }
  // 香蒲棒（两根小棕棒）
  const brown = colLin(180, 152, 98), brown2 = colLin(168, 138, 86);
  for (const [ox, oz, y0, y1, col] of [[0.16, 0.05, 0.72, 0.97, brown], [-0.12, 0.13, 0.64, 0.86, brown2]]) {
    const r = 0.045, o = p.length / 3;
    for (let k = 0; k < 4; k++) {
      const a0 = k / 4 * TAU, a1 = (k + 1) / 4 * TAU;
      const x0 = ox + Math.cos(a0) * r, z0 = oz + Math.sin(a0) * r, x1 = ox + Math.cos(a1) * r, z1 = oz + Math.sin(a1) * r;
      p.push(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0);
      c.push(...col, ...col, ...col, ...col);
      idx.push(o + k * 4, o + k * 4 + 1, o + k * 4 + 2, o + k * 4, o + k * 4 + 2, o + k * 4 + 3);
    }
    const t0 = p.length / 3;
    p.push(ox, y1 + 0.04, oz, ox + r, y1, oz, ox, y1, oz + r, ox - r, y1, oz, ox, y1, oz - r);
    c.push(...col, ...col, ...col, ...col, ...col);
    idx.push(t0, t0 + 1, t0 + 2, t0, t0 + 2, t0 + 3, t0, t0 + 3, t0 + 4, t0, t0 + 4, t0 + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}

function buildFernGeo() {
  const p = [], c = [], idx = [];
  const cd = colLin(62, 112, 68), cm = colLin(86, 140, 84), ct = colLin(124, 176, 108);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + 0.35, ca = Math.cos(a), sa = Math.sin(a);
    const px = -sa, pz = ca;
    const L = 0.78 + 0.24 * ((i * 5) % 7) / 6;
    const segs = 6, o = p.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const rad = 0.05 + t * L;
      const y = 0.08 + Math.sin(t * Math.PI * 0.92) * 0.46 - t * t * 0.22;
      const env = Math.sin(Math.min(1, t * 1.12 + 0.10) * Math.PI);
      // 羽状小叶：奇数节收窄、偶数节展开，剪影有锯齿感
      const w = (0.25 * env + 0.015) * (s % 2 ? 1.0 : 0.70);
      const cx = ca * rad, cz = sa * rad;
      p.push(cx - px * w, y, cz - pz * w, cx + px * w, y, cz + pz * w);
      const cc = t < 0.35 ? cd : t < 0.7 ? cm : ct;
      c.push(...cc, ...cc);
    }
    for (let s = 0; s < segs; s++) {
      const q = o + s * 2;
      idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}

/** 树皮贴图（灰白底 + 纵向纤维沟槽 + 柔和斑驳，可无缝平铺），乘以实例色 → 任意树皮色 */
function barkTexture(birch) {
  const W = 64, H = 256;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = birch ? "rgb(226, 222, 212)" : "rgb(206, 198, 184)"; g.fillRect(0, 0, W, H);
  const r = mulberry(birch ? 8081 : 5151);
  // 大块柔和明暗（纵向拉长，像树皮受光面）
  for (let i = 0; i < 18; i++) {
    const x = r() * W, y = r() * H, w = 5 + r() * 12, len = 50 + r() * 130;
    g.fillStyle = r() < 0.5 ? `rgba(120,112,100,${0.06 + r() * 0.07})` : `rgba(240,236,224,${0.06 + r() * 0.08})`;
    for (const dx of [0, -W]) { g.fillRect(x + dx, y, w, len); g.fillRect(x + dx, y - H, w, len); }
  }
  // 纵向细纤维（占主导，不要横纹，否则像“条纹袜”）
  for (let i = 0; i < 110; i++) {
    const x = r() * W, y = r() * H, len = 26 + r() * 96, w = 0.6 + r() * 1.4;
    g.fillStyle = r() < 0.6 ? `rgba(104,96,84,${0.08 + r() * 0.14})` : `rgba(240,234,220,${0.08 + r() * 0.14})`;
    for (const dx of [0, -W]) { g.fillRect(x + dx, y, w, len); g.fillRect(x + dx, y - H, w, len); }
  }
  if (birch) {
    // 桦树特有的深色横斑（略斜、宽窄不一）
    for (let i = 0; i < 26; i++) {
      const x = r() * W, y = r() * H, w = 4 + r() * 13, h = 1.4 + r() * 2.4;
      g.save(); g.translate(x, y); g.rotate((r() - 0.5) * 0.12);
      g.fillStyle = `rgba(64,58,52,${0.42 + r() * 0.34})`;
      g.fillRect(-w / 2, -h / 2, w, h);
      g.restore();
    }
  } else {
    // 偶尔的暗色凹痕（短而不规则，横向存在感很弱）
    for (let i = 0; i < 10; i++) {
      const x = r() * W, y = r() * H, w = 3 + r() * 6, h = 1 + r() * 1.2;
      g.fillStyle = `rgba(84,76,66,${0.14 + r() * 0.12})`;
      for (const dx of [0, -W]) g.fillRect(x + dx, y, w, h);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** 叶团材质：风摆（顶点）+ 世界尺度的斑驳叶簇噪声（片元）合在一次 onBeforeCompile 里 */
function canopyFx(mat, amp, dapAmp, key) {
  FX_FADE.set(mat, { value: 1 });   // ★ 同上：供克隆材质在编译前写入 uFade
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWindT = WIND; cloudUniforms(sh);
    sh.vertexShader = "uniform float uWindT;\nvarying vec3 vLeaf;\nvarying vec3 vShW;\n" + sh.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float wph = instanceMatrix[3].x * 0.071 + instanceMatrix[3].z * 0.093;
        float wk = max(0.0, position.y + 0.2);
        float wv = sin(uWindT * 1.35 + wph) + 0.45 * sin(uWindT * 2.2 + wph * 1.7);
        transformed.x += wv * wk * wk * ${amp.toFixed(3)};
        transformed.z += wv * wk * 0.55 * ${amp.toFixed(3)};
        vec3 _sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vLeaf = position * _sc + instanceMatrix[3].xyz * 0.31;
        vShW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      #else
        vLeaf = position;
        vShW = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #endif`
    );
    sh.fragmentShader = "varying vec3 vLeaf;\nvarying vec3 vShW;\nuniform float uCloudT, uCloudSh;\n" + sh.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      // 三向正弦相互调制的“叶团斑块”（乘积出圆点而不是条纹）+ 高频细碎叶光
      float _a = vLeaf.x * 1.31 + vLeaf.y * 0.87;
      float _b = vLeaf.y * 1.19 - vLeaf.z * 0.93;
      float _c = vLeaf.z * 1.09 + vLeaf.x * 0.71;
      float _w1 = sin(_a + sin(_b * 1.40) * 1.50);
      float _w2 = sin(_b + sin(_c * 1.40) * 1.50);
      float _w3 = sin(_c + sin(_a * 1.40) * 1.50);
      float _blob = _w1 * _w2 * 0.55 + _w2 * _w3 * 0.30 + _w3 * _w1 * 0.15;
      float _fine = sin(vLeaf.x * 4.7 + vLeaf.y * 2.3) * sin(vLeaf.z * 4.9 - vLeaf.y * 3.1) * sin((vLeaf.x - vLeaf.z) * 3.7);
      float _dap = _blob * 0.19 + _fine * 0.15;
      diffuseColor.rgb *= 1.0 + _dap * ${dapAmp.toFixed(3)};
      // 受光叶簇偏暖黄绿，阴影叶簇偏冷深绿
      diffuseColor.rgb += vec3(0.040, 0.050, 0.008) * smoothstep(0.10, 0.85, _blob * 0.5 + 0.5) * ${(dapAmp * 2.0).toFixed(3)};
      diffuseColor.rgb *= 1.0 - 0.10 * smoothstep(0.30, 0.95, -_blob) * ${(dapAmp * 2.0).toFixed(3)};
      ${GLSL_CLOUD}
      `
    );
    // 叶团法线扰动：用低频乘积噪声（斑块状、无条纹）给视空间法线加一点扰动，
    // 打散球面高光/明暗，让树冠看起来是一簇簇鼓起的小叶团而不是一颗光滑的气球
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <normal_fragment_begin>",
      `#include <normal_fragment_begin>
      vec3 _jn = vec3(
        sin(vLeaf.x * 2.3 + vLeaf.y * 1.9 + sin(vLeaf.z * 1.3) * 2.1) + 0.6 * sin(vLeaf.x * 4.7 - vLeaf.z * 3.1 + 1.3) + 0.4 * sin(vLeaf.y * 6.3 + 0.7),
        sin(vLeaf.y * 2.7 - vLeaf.z * 1.7 + sin(vLeaf.x * 1.1) * 2.3) + 0.6 * sin(vLeaf.y * 5.1 + vLeaf.x * 3.3 + 2.1) + 0.4 * sin(vLeaf.z * 6.9 + 1.9),
        sin(vLeaf.z * 2.1 + vLeaf.x * 2.5 + sin(vLeaf.y * 1.5) * 2.0) + 0.6 * sin(vLeaf.z * 4.9 - vLeaf.y * 3.7 + 0.4) + 0.4 * sin(vLeaf.x * 6.1 + 2.7));
      normal = normalize(normal + _jn * (0.16 + 0.14 * _blob));`
    );
    fadeDecor(mat, sh);
  };
  mat.customProgramCacheKey = () => "canopy-" + key;
  FX_BUILD.set(mat, (m) => canopyFx(m, amp, dapAmp, key));
}

/* ------------------------------ 道具贴图（v2.7.0：长椅/路灯/护栏 去塑料感） ------------------------------
   原来三样道具只有顶点色 + flatShading，像纯色塑料；现在给木头和铸铁各一张可平铺的程序贴图：
   · 木纹（V 向为纹路方向，GeoBuilder 已让 UV 的 V 沿部件长轴）：长纹丝 + 明暗条带 + 节疤 + 细裂；
   · 铸铁（乘顶点色）：细麻点 + 旧漆斑驳 + 少量锈晕 —— 金属材质换 Phong 低高光 + 平滑法线，
     灯杆/弯臂/椅架不再是一节节硬棱的「塑料积木」。 */
function woodTexture() {
  const W = 128, H = 512;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(228, 218, 204)"; g.fillRect(0, 0, W, H);
  const r = mulberry(9193);
  // 明暗条带（纵向；左右无缝）
  for (let i = 0; i < 26; i++) {
    const x = r() * W, w = 4 + r() * 16, dark = r() < 0.5;
    g.fillStyle = dark ? `rgba(150,124,96,${(0.05 + r() * 0.08).toFixed(3)})` : `rgba(248,240,226,${(0.05 + r() * 0.08).toFixed(3)})`;
    for (const dx of [0, -W, W]) g.fillRect(x + dx - w / 2, 0, w, H);
  }
  // 纵向木纹丝（略带波浪；按整周期画 → 上下无缝）
  for (let i = 0; i < 150; i++) {
    const x = r() * W, amp = 0.6 + r() * 2.2, ph = r() * TAU, fr = (1 + Math.floor(r() * 3)) * TAU / H;
    const lw = 0.5 + r() * 1.1, a = 0.05 + r() * 0.13, dark = r() < 0.65;
    g.strokeStyle = dark ? `rgba(118,92,64,${a.toFixed(3)})` : `rgba(250,242,228,${a.toFixed(3)})`;
    g.lineWidth = lw; g.beginPath();
    for (let y = 0; y <= H; y += 16) {
      const xx = x + Math.sin(y * fr + ph) * amp + Math.sin(y * fr * 2.7 + ph * 1.7) * amp * 0.35;
      if (y === 0) g.moveTo(xx, y); else g.lineTo(xx, y);
    }
    g.stroke();
  }
  // 节疤：竖长椭圆同心年轮
  for (let k = 0; k < 3; k++) {
    const x = 10 + r() * (W - 20), y = (r() < 0.5 ? 0.25 : 0.7) * H + (r() - 0.5) * 60;
    for (let ring = 5; ring >= 0; ring--) {
      const f = ring / 5;
      g.fillStyle = `rgba(${92 + f * 40 | 0},${68 + f * 34 | 0},${46 + f * 26 | 0},${(0.5 - f * 0.32).toFixed(3)})`;
      g.beginPath(); g.ellipse(x, y, 2 + f * 5, 4 + f * 17, 0, 0, TAU); g.fill();
    }
  }
  // 细裂纹（短、纵向、深色）
  for (let i = 0; i < 22; i++) {
    const x = r() * W, y = r() * H, len = 12 + r() * 46;
    g.strokeStyle = `rgba(84,62,42,${(0.18 + r() * 0.22).toFixed(3)})`; g.lineWidth = 0.6 + r() * 0.7;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + (r() - 0.5) * 4, y + len * 0.5, x + (r() - 0.5) * 3, y + len); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
function metalTexture() {
  const S = 128;
  const c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(216, 218, 214)"; g.fillRect(0, 0, S, S);
  const r = mulberry(4243);
  // 细麻点（铸造铁表面的颗粒）
  for (let i = 0; i < 420; i++) {
    const x = r() * S, y = r() * S, rr = 0.6 + r() * 2.4;
    g.fillStyle = r() < 0.62 ? `rgba(70,76,74,${(0.05 + r() * 0.11).toFixed(3)})` : `rgba(250,248,240,${(0.05 + r() * 0.09).toFixed(3)})`;
    for (const dx of [0, -S, S]) for (const dy of [0, -S, S]) { g.beginPath(); g.arc(x + dx, y + dy, rr, 0, TAU); g.fill(); }
  }
  // 锈晕（暖色径向斑）
  for (let i = 0; i < 14; i++) {
    const x = r() * S, y = r() * S, rr = 3 + r() * 8;
    const gr = g.createRadialGradient(x, y, 0, x, y, rr);
    gr.addColorStop(0, `rgba(150,104,72,${(0.08 + r() * 0.10).toFixed(3)})`); gr.addColorStop(1, "rgba(150,104,72,0)");
    g.fillStyle = gr;
    for (const dx of [0, -S, S]) for (const dy of [0, -S, S]) { g.beginPath(); g.arc(x + dx, y + dy, rr, 0, TAU); g.fill(); }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** 秸秆贴图（v2.11.0：干草卷 matHay 用）——浅米底 + 沿 U 向的短草秆笔触 + 暗缝 + 亮秆；无缝平铺 */
function strawTexture() {
  const S = 128;
  const c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(226, 210, 176)"; g.fillRect(0, 0, S, S);
  const r = mulberry(3371);
  // 底层暗缝（阴影）
  for (let i = 0; i < 26; i++) {
    const y = r() * S, h = 1 + r() * 3;
    g.fillStyle = `rgba(120, 92, 52, ${(0.06 + r() * 0.10).toFixed(3)})`;
    for (const dy of [0, -S, S]) g.fillRect(0, y + dy, S, h);
  }
  // 草秆：细长短横线（略斜、首尾错位），浅金/亮白/深褐三档
  for (let i = 0; i < 620; i++) {
    const x = r() * S, y = r() * S, len = 8 + r() * 26, lw = 0.7 + r() * 1.3, a = (r() - 0.5) * 0.16;
    const t = r();
    g.strokeStyle = t < 0.42 ? `rgba(168, 132, 76, ${(0.16 + r() * 0.20).toFixed(3)})` : t < 0.82 ? `rgba(255, 238, 190, ${(0.20 + r() * 0.26).toFixed(3)})` : `rgba(248, 222, 160, ${(0.28 + r() * 0.30).toFixed(3)})`;
    g.lineWidth = lw;
    for (const dx of [0, -S, S]) for (const dy of [0, -S, S]) {
      g.beginPath(); g.moveTo(x + dx, y + dy); g.lineTo(x + dx + Math.cos(a) * len, y + dy + Math.sin(a) * len); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
/** 石面贴图（v2.11.0：踏石/石堆/里程碑 matStone 用）——浅灰底 + 花岗岩颗粒 + 细裂纹 + 淡苔晕；无缝平铺 */
function stoneTexture() {
  const S = 128;
  const c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d");
  g.fillStyle = "rgb(208, 204, 194)"; g.fillRect(0, 0, S, S);
  const r = mulberry(5587);
  // 柔和斑块（受光面/矿物团）
  for (let i = 0; i < 14; i++) {
    const x = r() * S, y = r() * S, rr = 8 + r() * 22;
    const gr = g.createRadialGradient(x, y, 0, x, y, rr);
    const dark = r() < 0.5;
    gr.addColorStop(0, dark ? `rgba(120, 116, 106, ${(0.07 + r() * 0.07).toFixed(3)})` : `rgba(244, 240, 230, ${(0.08 + r() * 0.08).toFixed(3)})`);
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    for (const dx of [0, -S, S]) for (const dy of [0, -S, S]) { g.beginPath(); g.arc(x + dx, y + dy, rr, 0, TAU); g.fill(); }
  }
  // 花岗岩颗粒
  for (let i = 0; i < 900; i++) {
    const x = r() * S, y = r() * S, rr = 0.5 + r() * 1.6;
    g.fillStyle = r() < 0.6 ? `rgba(74, 70, 64, ${(0.10 + r() * 0.22).toFixed(3)})` : `rgba(250, 248, 240, ${(0.12 + r() * 0.22).toFixed(3)})`;
    g.beginPath(); g.arc(x, y, rr, 0, TAU); g.fill();
  }
  // 细裂纹
  for (let i = 0; i < 7; i++) {
    let x = r() * S, y = r() * S;
    g.strokeStyle = `rgba(66, 62, 56, ${(0.16 + r() * 0.16).toFixed(3)})`; g.lineWidth = 0.6 + r() * 0.5;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 16; y += (r() - 0.5) * 16; g.lineTo(x, y); }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/* ------------------------------ 共享材质 / 几何 ------------------------------ */
function createKit() {
  const kit = {};

  kit.matCanopy = new THREE.MeshLambertMaterial({ vertexColors: true }); canopyFx(kit.matCanopy, 0.055, 0.24, "tree");
  kit.matBark = new THREE.MeshLambertMaterial({ map: barkTexture(false) }); shadeFx(kit.matBark, "bark");
  kit.matBirch = new THREE.MeshLambertMaterial({ map: barkTexture(true) }); shadeFx(kit.matBirch, "birch");
  kit.matStem = new THREE.MeshLambertMaterial({ color: 0xffffff }); shadeFx(kit.matStem, "stem");
  kit.matGrass = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matGrass, 0.14, { a: 260, b: 900, k: 0.28 });
  kit.matReed = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matReed, 0.11, { a: 420, b: 1350, k: 0.40 });
  kit.matFern = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matFern, 0.07, { a: 280, b: 950, k: 0.34 });
  kit.matBloom = new THREE.MeshLambertMaterial({ flatShading: true }); windify(kit.matBloom, 0.085);
  kit.matPetal = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); shadeFx(kit.matPetal, "petal");
  kit.matCenter = new THREE.MeshLambertMaterial({ color: 0xffffff }); shadeFx(kit.matCenter, "center");
  kit.matRock = new THREE.MeshLambertMaterial({ flatShading: true }); shadeFx(kit.matRock, "rock");
  kit.matProp = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }); shadeFx(kit.matProp, "prop");
  // 道具材质（v2.7.0）：木料（木纹贴图，哑光）+ 铸铁/黄铜（铸铁贴图 + Phong 低高光，平滑法线 → 金属高光而非塑料纯色）
  kit.matWood = new THREE.MeshLambertMaterial({ map: woodTexture(), vertexColors: true }); shadeFx(kit.matWood, "wood");
  // v2.11.0：小物件精致化新增三种「贴图×顶点色」材质 —— 与 matWood 同程序（shade2-mv，无新增着色器）
  kit.matHay = new THREE.MeshLambertMaterial({ map: strawTexture(), vertexColors: true }); shadeFx(kit.matHay, "hay");
  kit.matStone = new THREE.MeshLambertMaterial({ map: stoneTexture(), vertexColors: true }); shadeFx(kit.matStone, "stone");
  kit.matBarkVC = new THREE.MeshLambertMaterial({ map: barkTexture(false), vertexColors: true }); shadeFx(kit.matBarkVC, "barkvc");
  kit.matMetal = new THREE.MeshPhongMaterial({ map: metalTexture(), vertexColors: true, shininess: 36, specular: 0x8a8a80 }); shadeFx(kit.matMetal, "metal");
  // 树/灌木/石脚下的柔和接触阴影（径向渐变暗斑，贴地；有真实阴影时加深根部、阴天/黄昏也不飘）
  kit.matAO = new THREE.MeshBasicMaterial({
    map: radialTex(96, [[0, "rgba(16,24,12,.66)"], [0.46, "rgba(16,24,12,.42)"], [0.82, "rgba(16,24,12,.10)"], [1, "rgba(16,24,12,0)"]]),
    transparent: true, opacity: 0.72, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });
  kit.geoAO = new THREE.PlaneGeometry(1, 1); kit.geoAO.rotateX(-Math.PI / 2);

  kit.geoCanopy = lumpyGeo(2, 0.19, 2.7, 1.3);
  kit.geoBush = lumpyGeo(2, 0.24, 3.7, 4.1);
  kit.geoConifer = coniferGeo();
  // 远处 LOD 低模（外圈区块用）：叶团 80 面、针叶 108 面、树干 36 面、石头 12 面
  kit.geoCanopyLow = lumpyGeo(1, 0.20, 2.6, 1.3);
  kit.geoBushLow = lumpyGeo(1, 0.26, 3.7, 4.1);
  kit.geoConiferLow = coniferGeo(9, CONIFER_TIERS_LO);
  kit.geoTrunkLow = trunkGeo(6, 2);
  kit.geoRockLow = new THREE.DodecahedronGeometry(1, 0);
  kit.geoBloom = new THREE.IcosahedronGeometry(1, 0);
  kit.geoCenter = new THREE.IcosahedronGeometry(1, 0);
  kit.geoPetal = petalGeo();
  kit.geoTrunk = trunkGeo();
  kit.geoStem = (() => { const g = new THREE.CylinderGeometry(0.5, 0.85, 1, 5, 1); g.translate(0, 0.5, 0); return g; })();
  kit.geoTuft = buildTuftGeo();
  kit.geoDenseGrass = buildDenseGrassGeo();
  kit.geoReed = buildReedGeo();
  kit.geoFern = buildFernGeo();
  kit.geoRock = rockGeo();

  /* —— 长椅（v2.7.0 重做：木纹木板 + 铸铁弯腿/卷草扶手；本地 +z = 椅子正面/朝向路面） ——
     坐板顶面仍为 y=14（与人物坐高一致），占地仍在 ±40×-15..12 内（选址平缓区不变）。
     木料走 matWood（木纹贴图 + 每条板材深浅错色/细微歪斜）、铁架走 matMetal（Phong 低高光 + 铸铁贴图），
     靠背后倾从 0.065 加到 0.16 rad 更自然；扶手前端做成向下卷草的铁艺收尾。 */
  {
    // 木色用 [r,g,b]（下面要和木纹明暗做 mix；hex 数值不能直接 mix）
    const WOOD = { hi: [207, 159, 108], mid: [186, 137, 90], lo: [166, 121, 77], dark: [143, 102, 65], arm: [182, 134, 90] };
    const IRON = 0x3f4a47, IRON_D = 0x323b38, IRON_L = 0x525f5a;
    const SX = 36.0, TILT = -0.16;             // 靠背后倾：z(y) = -9.9 - 0.16*(y - 13.5)
    const gb = new GeoBuilder(), mb = new GeoBuilder();
    const rj = mulberry(771);
    for (const sx of [-1, 1]) {
      const x = sx * SX;
      // 前腿（略前倾，10 边圆杆平滑）+ 脚垫
      mb.rod(x, 0, 6.2, x, 27.0, 5.0, 2.05, 1.55, IRON, 10);
      mb.cyl(2.6, 3.0, 1.5, x, 0.75, 6.2, IRON_D, 10);
      // 后腿（下段）+ 脚垫
      mb.rod(x, 0, -11.6, x, 14.6, -10.0, 2.05, 1.75, IRON, 10);
      mb.cyl(2.6, 3.0, 1.5, x, 0.75, -11.6, IRON_D, 10);
      // 靠背斜撑（承接靠背板）
      mb.rod(x, 13.4, -9.6, x, 37.8, -13.9, 1.65, 1.3, IRON, 10);
      // 座框侧梁（前腿→后腿）
      mb.rod(x, 11.2, 4.6, x, 12.3, -9.2, 1.5, 1.5, IRON, 8);
      // 扶手铁托：前腿顶 → 扶手前端 → 向下卷草收尾
      mb.rod(x, 26.8, 4.6, x, 27.5, 9.6, 1.45, 1.25, IRON, 8);
      mb.rod(x, 27.5, 9.6, x, 25.6, 12.1, 1.25, 0.95, IRON_L, 8);
      mb.rod(x, 25.6, 12.1, x, 22.4, 11.5, 0.95, 0.72, IRON_L, 7);
      // 扶手斜撑（侧梁 → 扶手底）
      mb.rod(x, 12.2, 1.8, x, 26.8, 2.6, 1.2, 1.05, IRON, 8);
      // 木扶手板 + 前端铁艺包头
      gb.box(3.4, 2.3, 24.4, x, 28.4, -1.5, WOOD.arm);
      mb.rod(x - 1.75, 28.4, 10.3, x + 1.75, 28.4, 10.3, 1.18, 1.18, IRON_L, 8);
    }
    // 坐板下横撑（前后两根深色木梁）
    gb.box(72, 2.0, 2.6, 0, 10.6, -5.2, WOOD.dark);
    gb.box(72, 2.0, 2.6, 0, 10.6, 4.4, WOOD.dark);
    // 坐板 5 条（顶面 y=14；每条深浅/歪斜略不同，像真实木板）
    const seatZ = [-8.1, -4.2, -0.3, 3.6, 7.5];
    for (let i = 0; i < 5; i++) {
      const j = rj();
      const c = mix(i % 2 ? WOOD.mid : WOOD.hi, j < 0.5 ? WOOD.lo : WOOD.hi, 0.22 + j * 0.25);
      gb.box(78.6, 1.9, 3.5, 0, 13.05, seatZ[i], c, 0, 0, (j - 0.5) * 0.022);
    }
    // 靠背 4 条板（沿斜撑后倾）
    for (let i = 0; i < 4; i++) {
      const yc = 19.0 + i * 5.0, j = rj();
      const zc = -9.9 - 0.16 * (yc - 13.5) + 1.9;
      const c = mix(i === 0 ? WOOD.lo : i === 3 ? WOOD.hi : WOOD.mid, WOOD.lo, j * 0.28);
      gb.box(76.5, 3.6, 1.9, 0, yc, zc, c, 0, 0, TILT);
    }
    kit.geoBench = gb.build();
    kit.geoBenchMetal = mb.build();
  }
  /* —— 路灯（v2.7.0 重做：铸铁园林六角灯笼式；灯臂仍朝本地 +x，灯心 x=26） ——
     八棱台基座 + 圆鼓收口 + 12 边渐细灯杆 + 三道铜箍 + 10 段天鹅颈弯臂 + 臂下 S 形卷草撑；
     灯头像真的公园 lantern：六角尖顶盖 + 顶钮 + 六角玻璃罩（matLampHead 自发光）+ 六根细立柱 + 倒锥底托。 */
  {
    const IRON = 0x3f4a47, IRON_D = 0x323b38, IRON_L = 0x525f5a, BRASS = 0x8a7748;
    const gb = new GeoBuilder();
    // 基座：八棱台 + 圆鼓 + 铜箍 + 收口
    gb.cyl(6.2, 8.4, 9.5, 0, 3.6, 0, IRON, 8);
    gb.cyl(5.0, 6.3, 4.2, 0, 10.2, 0, IRON_L, 12);
    gb.cyl(4.5, 4.7, 2.0, 0, 13.1, 0, BRASS, 12);
    gb.cyl(3.4, 4.3, 3.2, 0, 15.4, 0, IRON, 12);
    // 灯杆（12 边渐细）+ 铜箍
    gb.cyl(1.85, 3.0, 136, 0, 84.0, 0, IRON, 12);
    gb.cyl(3.35, 3.35, 2.6, 0, 17.6, 0, BRASS, 12);
    gb.cyl(2.72, 2.72, 2.0, 0, 72.0, 0, BRASS, 12);
    gb.cyl(2.36, 2.46, 2.0, 0, 122.0, 0, BRASS, 12);
    // 杆顶柱头（灯臂托座）
    gb.cyl(1.5, 2.3, 7.2, 0, 155.0, 0, IRON_L, 12);
    gb.cyl(2.45, 2.45, 1.8, 0, 151.4, 0, BRASS, 12);
    // 天鹅颈弯臂：(0,156) 拱到 (26,169.5)
    const PA = (t) => { const a = t * Math.PI * 0.5; return [26 * (1 - Math.cos(a)), 156 + 13.5 * Math.sin(a)]; };
    for (let i = 0; i < 10; i++) {
      const [x0, y0] = PA(i / 10), [x1, y1] = PA((i + 1) / 10);
      gb.rod(x0, y0, 0, x1, y1, 0, 1.75 - i * 0.045, 1.75 - (i + 1) * 0.045, IRON, 8);
    }
    // 臂下 S 形卷草撑
    gb.rod(0.2, 148.4, 0, 7.4, 158.2, 0, 1.1, 0.9, IRON_L, 7);
    gb.rod(7.4, 158.2, 0, 13.2, 154.2, 0, 0.9, 0.7, IRON_L, 7);
    // 吊杆 + 灯笼顶盖（六角尖顶）+ 顶钮
    gb.rod(26, 169.4, 0, 26, 164.2, 0, 1.15, 0.95, IRON_L, 7);
    gb.cyl(1.2, 8.3, 6.6, 26, 161.4, 0, IRON, 6);
    gb.cyl(1.3, 1.3, 2.2, 26, 165.0, 0, BRASS, 8);
    gb.cyl(5.9, 6.3, 1.7, 26, 158.2, 0, IRON_D, 6);
    // 玻璃罩六根细立柱（随灯罩收分）
    for (let k = 0; k < 6; k++) {
      const a = k / 6 * TAU + Math.PI / 6, ca = Math.cos(a), sa = Math.sin(a);
      gb.rod(26 + ca * 5.35, 158.4, sa * 5.35, 26 + ca * 4.2, 143.9, sa * 4.2, 0.44, 0.44, IRON_D, 5);
    }
    // 下沿六角框 + 倒锥底托 + 底钮
    gb.cyl(5.3, 5.6, 1.6, 26, 143.5, 0, IRON, 6);
    gb.cyl(3.9, 0.9, 3.2, 26, 141.1, 0, IRON_D, 6);
    gb.cyl(0.85, 1.05, 2.2, 26, 138.3, 0, BRASS, 8);
    kit.geoLamp = gb.build();
    // 发光灯罩：六角玻璃罩（上宽下窄，单独材质自发光；灯心在 y=151.2）
    const hg = new THREE.CylinderGeometry(5.15, 4.35, 14.4, 6, 1, false); hg.translate(26, 151.2, 0);
    kit.geoLampHead = hg;
    kit.matLampHead = new THREE.MeshPhongMaterial({ color: 0xf7ecd0, emissive: 0xffd98a, emissiveIntensity: 0, shininess: 70, specular: 0x8a8272 });
    kit.lampGlowTex = radialTex(128, [[0, "rgba(255,236,182,.95)"], [0.16, "rgba(255,220,150,.52)"], [0.36, "rgba(255,204,126,.20)"], [0.62, "rgba(255,192,116,.07)"], [1, "rgba(255,180,100,0)"]]);
    kit.matLampGlow = new THREE.SpriteMaterial({ map: kit.lampGlowTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    kit.matLampPool = new THREE.MeshBasicMaterial({ map: kit.lampGlowTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
  }
  /* —— 路牌（木牌 + 木桩，走 matWood 木纹） —— */
  {
    const gb = new GeoBuilder();
    gb.box(5, 62, 3, 0, 31, 0, 0x9c7650);
    gb.box(54, 20, 2.6, 0, 68, 1.4, 0xd2a470);
    gb.box(12, 12, 2.4, 33, 68, 1.4, 0xd2a470, Math.PI / 4);
    gb.box(32, 2.4, 1, -7, 73, 2.9, 0x86633f);
    gb.box(22, 2.4, 1, -12, 66, 2.9, 0x86633f);
    kit.geoSign = gb.build();
  }
  /* —— 场景布景小物件（v2.9.2 引入；v2.11.0 精致化重制）：倒木 / 树桩 / 玛尼堆 / 鸟屋桩 / 里程碑 ——
     倒木/树桩用 matBarkVC（树皮贴图×顶点色：苔斑、年轮、干裂），石堆/里程碑用 matStone（石面贴图×顶点色），
     鸟屋桩用 matWood（木纹）+ 三角山墙 / 出檐 / 洞沿 / 栖木；顶点色用 addGeoFn 逐顶点做苔、湿、受光渐变。 */
  {
    // 倒木：横卧断木（长 ~96、半径 8.4→7.0）+ 断枝残桩 + 两断口年轮面 + 朝上苔带 + 左端根张
    const gb = new GeoBuilder();
    const BARK = [126, 100, 72], BARK_D = [92, 72, 52], MOSS = [100, 130, 70];
    const CUT = [198, 166, 118], CUT_D = [154, 120, 80], CUT_H = [130, 94, 60];
    const truncY = (x) => 9.0 + Math.sin(x * 0.026 + 0.7) * 1.2 + x * 0.008;
    const barkCol = (x, y, z, ny) => {
      const ang = Math.atan2(z, y);
      const streak = 0.5 + 0.5 * Math.sin(ang * 11 + Math.sin(x * 0.11) * 1.8);
      let c = mix(BARK, BARK_D, clamp(0.62 - ny * 0.5, 0, 1) * 0.45 + streak * 0.3);
      const mw = clamp((_h3(Math.round(x * 0.07), 0, Math.round(ang * 2.2) + 5) - 0.36) * 2.6, 0, 1) * clamp((ny - 0.12) * 2.4, 0, 1);
      if (mw > 0.04) c = mix(c, MOSS, Math.min(0.72, mw));
      return c;
    };
    {
      const g = new THREE.CylinderGeometry(7.0, 8.4, 96, 12, 6, true);
      g.rotateZ(-Math.PI / 2);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), yy = pa.getY(i), z = pa.getZ(i), a = Math.atan2(z, yy);   // 旋转后截面中心已在 y=0（别再多减 9）
        const k = 1 + 0.055 * Math.sin(a * 3 + x * 0.09) + 0.03 * Math.sin(a * 5 - x * 0.16 + 1.2);
        pa.setXYZ(i, x, truncY(x) + yy * k, z * k);
      }
      g.computeVertexNormals();
      gb.addGeoFn(g, (x, y, z, nx, ny) => barkCol(x, y - truncY(x), z, ny), [3.0, 2.3]);
    }
    // 断口年轮面（+x 大端 / −x 小端）
    const cutFace = (x0, r, sign, seed) => {
      const g = new THREE.CircleGeometry(r, 20);
      g.rotateY(sign > 0 ? Math.PI / 2 : -Math.PI / 2);
      g.translate(x0, truncY(x0), 0);
      const yc = truncY(x0);
      gb.addGeoFn(g, (x, y, z) => {
        const dy = y - yc, rho = Math.hypot(dy, z), ang = Math.atan2(z, dy);
        const ring = 0.5 + 0.5 * Math.sin(rho * 1.75 + seed + 0.35 * Math.sin(ang * 2 + rho * 0.3));
        let c = mix(CUT_D, CUT, ring * 0.82 + 0.18 * _h3(x, y, z));
        if (rho < 2.3) c = mix(c, CUT_H, 0.55 - rho * 0.18);
        if (Math.abs(Math.sin(ang * 1.5 + seed * 2.1)) > 0.985) c = mix(c, [80, 58, 40], 0.55);
        if (rho > r - 1.0) c = mix(c, [108, 80, 56], 0.62);
        return c;
      }, [1.7, 1.7]);
    };
    cutFace(47.7, 6.9, 1, 0.8);
    cutFace(-47.7, 6.1, -1, 2.3);
    // 断枝残桩（新断面偏浅）
    const stub = (x, y, z, dx, dy, dz, len, r0, r1) => {
      const dir = new THREE.Vector3(dx, dy, dz).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const g = new THREE.CylinderGeometry(r1, r0, len, 7, 2, true); g.translate(0, len / 2, 0);
      g.applyQuaternion(q); g.translate(x, y, z);
      gb.addGeoFn(g, (px, py, pz, nx, ny) => mix(barkCol(px, py - truncY(px), pz, ny), [146, 112, 76], 0.22), [0.8, 0.7]);
      const tip = new THREE.CircleGeometry(r1, 7); tip.rotateX(-Math.PI / 2); tip.translate(0, len, 0);
      tip.applyQuaternion(q); tip.translate(x, y, z);
      gb.addGeoFn(tip, () => mix(CUT, [176, 142, 96], 0.4), [0.45, 0.45]);
    };
    stub(9, 15.4, 3.4, 0.42, 0.86, 0.28, 16, 3.3, 2.2);
    stub(-17, 14.6, -3.0, -0.5, 0.82, -0.28, 13, 2.9, 1.8);
    stub(25, 12.6, 3.6, 0.2, 0.55, 0.8, 5.5, 1.9, 1.2);
    // 根部根张（左端 3 条短根）
    for (const [ry, rz] of [[0.75, 0.3], [-0.5, 0.75], [0.1, -0.9]]) {
      const g = new THREE.CylinderGeometry(1.4, 3.4, 15, 6, 1, true); g.translate(0, 7.5, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-0.86, ry * 0.5, rz).normalize());
      g.applyQuaternion(q); g.translate(-42, 8.6, 0);
      gb.addGeoFn(g, (px, py, pz, nx, ny) => barkCol(px, py - truncY(px), pz, ny), [1.2, 0.8]);
    }
    kit.geoLog = gb.build();
  }
  {
    // 树桩（v2.11.0）：带根张的老树桩——树皮纵棱（matBarkVC）+ 顶部年轮切面（偏心髓心/干裂/边皮）+ 4 条板根 + 苔
    const gb = new GeoBuilder();
    const BARK = [120, 96, 68], BARK_D = [90, 70, 50], MOSS = [100, 128, 70];
    const CUT = [206, 174, 126], CUT_D = [160, 126, 84], HEART = [136, 98, 62];
    const TR = 9.3, TH = 13.6;
    {
      const g = new THREE.CylinderGeometry(9.0, 11.2, 13.6, 14, 3, true);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i), a = Math.atan2(z, x);
        const fl = 1 + 0.055 * Math.sin(a * 6 + 0.8) + 0.03 * Math.sin(a * 3 - y * 0.2 + 1.9);
        const flare = 1 + Math.max(0, 0.45 - (y + 6.8) / 13.6) * 0.20;
        pa.setXYZ(i, x * fl * flare, y + 7.0, z * fl * flare);
      }
      g.computeVertexNormals();
      gb.addGeoFn(g, (x, y, z, nx, ny) => {
        const ang = Math.atan2(z, x);
        const streak = 0.5 + 0.5 * Math.sin(ang * 9 + Math.sin(y * 0.45) * 1.3);
        let c = mix(BARK, BARK_D, clamp(0.6 - ny * 0.5, 0, 1) * 0.45 + streak * 0.3);
        const mw = clamp((_h3(Math.round(x * 0.1), 0, Math.round(z * 0.1) + 2) - 0.46) * 3.2, 0, 1) * clamp(1.3 - y / 9, 0, 1);
        if (mw > 0.04) c = mix(c, MOSS, Math.min(0.68, mw));
        return c;
      }, [2.6, 0.9]);
    }
    {
      const g = new THREE.CircleGeometry(TR, 22);
      g.rotateX(-Math.PI / 2); g.translate(0, TH, 0);
      gb.addGeoFn(g, (x, y, z) => {
        const rho = Math.hypot(x - 0.8, z + 0.5), rr = Math.hypot(x, z), ang = Math.atan2(z, x);
        const ring = 0.5 + 0.5 * Math.sin(rho * 2.5 + 0.55 * Math.sin(ang * 2));
        let c = mix(CUT_D, CUT, ring * 0.8 + 0.2 * _h3(x, 0, z));
        if (rho < 1.9) c = mix(c, HEART, 0.55);
        if (rr > TR - 1.2) c = mix(c, [104, 78, 54], 0.62);
        if (Math.abs(Math.sin(ang * 2.5 + 0.6)) > 0.986 && rr > 2.2 && rr < TR - 1.0) c = mix(c, [72, 52, 38], 0.7);
        return c;
      }, [1.6, 1.6]);
    }
    for (const [ax, az, len] of [[1, 0.2, 19], [-0.6, 1, 17], [-0.8, -0.7, 16], [0.3, -1, 15]]) {
      const g = new THREE.CylinderGeometry(1.3, 4.0, len, 6, 1, true); g.translate(0, len / 2, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(ax, -0.12, az).normalize());
      g.applyQuaternion(q); g.translate(ax * 7.2, 5.0, az * 7.2);
      gb.addGeoFn(g, (x, y, z, nx, ny) => mix(mix(BARK, BARK_D, 0.4), MOSS, clamp((_h3(x * 0.2, 0, z * 0.2) - 0.45) * 2.5, 0, 0.52)), [0.9, 0.6]);
    }
    kit.geoStump = gb.build();
  }
  {
    // 玛尼堆 / 石堆（v2.11.0）：6 块渐小的风化叠石（不规则压扁）+ 堆脚 2 颗小石；matStone 贴图 + 逐顶点苔/落灰/压暗
    const gb = new GeoBuilder();
    const base = [[11.2, 4.3, 9.8, 0, 3.6, 0, 0.3], [9.4, 4.0, 8.5, 1.3, 9.4, 0.7, 1.1], [7.6, 3.5, 6.9, -1.2, 14.4, -0.5, 2.0],
      [5.8, 2.9, 5.3, 0.7, 18.7, 0.6, 0.8], [3.8, 2.3, 3.5, -0.5, 22.2, -0.2, 1.5], [2.2, 1.7, 2.1, 0.4, 25.0, 0.3, 0.4]];
    base.forEach(([sx, sy, sz, x, y, z, ry], bi) => {
      const g = new THREE.IcosahedronGeometry(1, 1);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const vx = pa.getX(i), vy = pa.getY(i), vz = pa.getZ(i);
        const j = 0.86 + 0.28 * _h3(vx * 2.3 + bi, vy * 2.3, vz * 2.3);
        pa.setXYZ(i, vx * sx * j, vy * sy * (0.88 + 0.24 * _h3(vz * 2 + bi, vy, vx * 2)), vz * sz * j);
      }
      g.rotateY(ry); g.translate(x, y + 1.2, z);
      g.computeVertexNormals();
      const tint = 0.92 + 0.16 * _h3(bi * 1.7, 0.3, 0.1);
      gb.addGeoFn(g, (px, py, pz, nx, ny) => {
        let c = mix([168, 164, 154], [132, 128, 118], _h3(px * 1.3 + bi, py * 1.3, pz * 1.3));
        c = [c[0] * tint, c[1] * tint, c[2] * tint];
        c = mix(c, [226, 220, 208], Math.max(0, ny - 0.3) * 0.5 * (0.5 + 0.5 * _h3(px, 0, pz)));
        const moss = clamp((_h3(px * 0.9 + bi * 3, py * 0.4, pz * 0.9) - 0.42) * 2.2, 0, 1) * clamp((0.5 - ny) * 1.8, 0, 1) * clamp((y + sy - py) / sy * 1.3 + 0.15, 0, 1);
        if (moss > 0.04) c = mix(c, [104, 128, 74], Math.min(0.62, moss));
        if (ny < -0.3) c = mix(c, [52, 50, 46], 0.35);
        return c;
      }, [1.9, 1.9]);
    });
    for (const [x, z, r] of [[-9.6, 5.2, 2.6], [8.8, -5.6, 2.2]]) {
      const g = new THREE.IcosahedronGeometry(1, 1); g.scale(r * 1.2, r * 0.74, r); g.rotateY(x); g.translate(x, r * 0.5, z);
      gb.addGeoFn(g, (px, py, pz, nx, ny) => mix([152, 148, 138], [104, 128, 74], clamp((0.35 - ny) * _h3(px, py, pz) * 2.4, 0, 0.5)), [1.6, 1.6]);
    }
    kit.geoCairn = gb.build();
  }
  {
    // 鸟屋桩（v2.11.0）：matWood 木纹——车削立柱（柱脚箍/柱帽）+ 小屋（箱体 + 角柱 + 三角山墙 + 出檐双坡顶 + 封檐板 + 脊木 + 洞沿/黑洞 + 栖木）
    const gb = new GeoBuilder();
    const POLE = [142, 112, 82], BODY = [214, 182, 138], TRIM = [170, 134, 94], ROOF = [130, 96, 66], ROOF_D = [102, 74, 50], HOLE = [32, 24, 18], DARK = [86, 62, 42];
    gb.cyl(2.1, 2.9, 94, 0, 47, 0, POLE, 10);
    gb.cyl(3.6, 4.2, 3.2, 0, 2.0, 0, TRIM, 10);
    gb.cyl(3.4, 3.6, 2.2, 0, 87.0, 0, TRIM, 10);
    gb.box(29, 1.8, 22, 0, 90.0, 0, TRIM);
    for (const sx of [-1, 1]) gb.box(1.5, 7.6, 9.6, sx * 5.6, 86.6, 0, TRIM, 0, 0, sx * 0.38);   // 托架斜撑
    gb.box(25, 19.5, 18, 0, 101.0, 0, BODY);
    gb.box(26.6, 1.8, 19.6, 0, 91.7, 0, TRIM);
    gb.box(1.7, 19.5, 19.6, -12.5, 101.0, 0, TRIM); gb.box(1.7, 19.5, 19.6, 12.5, 101.0, 0, TRIM);
    gb.box(26.6, 1.5, 19.6, 0, 110.4, 0, TRIM);
    {
      const g = new THREE.CylinderGeometry(14.4, 14.4, 18.2, 3, 1, false, Math.PI, TAU);   // 三角山墙（压扁到屋面坡度）
      g.rotateX(Math.PI / 2); g.scale(1, 0.35, 1); g.translate(0, 113.4, 0);
      gb.addGeo(g, BODY, [0.5, 0.42]);
      const ang = Math.atan2(7.56, 12.45);
      for (const sx of [-1, 1]) {
        const r = new THREE.BoxGeometry(16.6, 1.8, 23.4);
        r.rotateZ(-sx * ang); r.translate(sx * 7.42, 114.86, 0);
        gb.addGeo(r, sx < 0 ? ROOF : ROOF_D, [0.42, 0.28]);
        const f = new THREE.BoxGeometry(16.8, 1.5, 1.5);       // 前后封檐板
        f.rotateZ(-sx * ang);
        f.translate(sx * 7.42, 114.5, 11.3); gb.addGeo(f, ROOF_D, [0.38, 0.09]);
        const f2 = new THREE.BoxGeometry(16.8, 1.5, 1.5);
        f2.rotateZ(-sx * ang); f2.translate(sx * 7.42, 114.5, -11.3); gb.addGeo(f2, ROOF_D, [0.38, 0.09]);
      }
      gb.box(2.8, 1.9, 23.8, 0, 119.0, 0, ROOF);              // 脊木
    }
    {
      const rim = new THREE.CylinderGeometry(4.8, 5.0, 1.4, 16); rim.rotateX(Math.PI / 2); rim.translate(0, 103.0, 9.2);
      gb.addGeo(rim, TRIM, [0.3, 0.1]);
      const hole = new THREE.CylinderGeometry(3.3, 3.3, 1.0, 16); hole.rotateX(Math.PI / 2); hole.translate(0, 103.0, 9.8);
      gb.addGeo(hole, HOLE, [0.16, 0.06]);
      const ring = new THREE.TorusGeometry(3.4, 0.45, 5, 16); ring.translate(0, 103.0, 9.6);
      gb.addGeo(ring, DARK, [0.3, 0.2]);
      const perch = new THREE.CylinderGeometry(0.72, 0.95, 6.4, 7); perch.rotateX(Math.PI / 2); perch.translate(0, 97.2, 12.9);
      gb.addGeo(perch, TRIM, [0.22, 0.14]);
      const brace = new THREE.CylinderGeometry(0.55, 0.55, 4.8, 6); brace.rotateX(Math.PI / 2 - 0.72); brace.translate(0, 94.8, 10.9);
      gb.addGeo(brace, TRIM, [0.22, 0.12]);
    }
    kit.geoBirdhouse = gb.build();
  }
  {
    // 里程碑（v2.11.0）：圆顶石碑（碑身 + 半圆碑首 + 倒角底座）+ 白漆带（带剥落）+ 刻痕数字；matStone 贴图
    const gb = new GeoBuilder();
    const STONE = [176, 172, 160], STONE_D = [140, 136, 124], PAINT = [234, 226, 206], INK = [72, 62, 52], MOSS = [104, 128, 74];
    const chip = (x, y, z) => _h3(x * 0.7, y * 0.7, z * 0.7);
    gb.box(19.6, 2.6, 8.8, 0, 1.3, 0, STONE_D);           // 底座
    gb.box(18.6, 1.2, 7.8, 0, 3.2, 0, STONE);
    gb.addGeoFn(new THREE.BoxGeometry(18, 19.5, 6.8).translate(0, 13.4, 0), (x, y, z, nx, ny) => {
      let c = mix(STONE, STONE_D, 0.25 + 0.5 * chip(x, y, z));
      if (ny > 0.5) c = mix(c, [206, 202, 192], 0.4);
      const mw = clamp((_h3(x * 0.4, 0, z * 0.4) - 0.45) * 2.4, 0, 1) * clamp((5.2 - y) / 3.2, 0, 1);
      return mw > 0.05 ? mix(c, MOSS, Math.min(0.5, mw)) : c;
    }, [1.4, 1.4]);
    {
      const top = new THREE.CylinderGeometry(8.95, 8.95, 6.8, 18, 1, false, 0, Math.PI);   // 半圆碑首（朝上）
      top.rotateX(Math.PI / 2); top.rotateZ(Math.PI / 2); top.translate(0, 23.1, 0);   // 轴→Z、半圆→上半（圆顶）
      gb.addGeoFn(top, (x, y, z, nx, ny) => {
        let c = mix(STONE, STONE_D, 0.2 + 0.45 * chip(x, y, z));
        if (ny > 0.35) c = mix(c, [208, 204, 194], 0.45);
        return c;
      }, [1.4, 1.4]);
    }
    {
      // 白漆带：前后面 + 两侧薄片（略凸出 0.25），斑驳剥落（沿边掉漆 + 小缺口）
      const band = (w, h, d, x, y, z) => gb.addGeoFn(new THREE.BoxGeometry(w, h, d).translate(x, y, z), (px, py, pz) => {
        const n = _h3(Math.round(px * 1.4), Math.round(py * 1.4), 7.3);
        return n < 0.13 ? mix(STONE, STONE_D, 0.6) : mix(PAINT, [214, 206, 186], n);
      }, [0.9, 0.9]);
      band(16.4, 5.6, 7.35, 0, 16.4, 0);
      // 刻痕：两条横线 + 一条竖线（抽象里程刻痕）
      gb.box(9.6, 1.5, 7.55, -1.6, 18.2, 0, INK);
      gb.box(6.4, 1.5, 7.55, -3.2, 15.4, 0, INK);
      gb.box(1.4, 4.2, 7.55, 4.6, 16.8, 0, INK);
    }
    kit.geoMile = gb.build();
  }
  /* ============================================================================
   * v2.10.0 沿途地标与小景：小木屋 / 湖岸栈桥+小船 / 野餐桌 / 干草卷 / 稻草人 / 跨溪踏石 / 指路牌
   * 全部顶点色几何（GeoBuilder）+ 现有材质（matWood 木纹 / matProp 纯顶点色），除指路牌文字图集外不新增贴图。
   * ========================================================================== */
  {
    // 小木屋（针叶林林间空地）：毛石基座 + 原木墙（前后 7 层 / 左右错半层）+ 山墙 + 双坡屋顶 + 石烟囱 + 木门 + 窗台花箱 + 柴堆/劈柴墩
    const gb = new GeoBuilder();
    const ST = [150, 146, 136], STD = [120, 116, 108], LA = [138, 106, 74], LB = [118, 88, 60];
    const RF = [94, 76, 62], RFD = [74, 60, 50], FR = [156, 120, 82], DR = [98, 70, 46];
    const GL = [58, 72, 84], GLL = [186, 186, 160], FL = [114, 130, 86], FLR = [214, 96, 86];
    gb.box(152, 22, 124, 0, -3, 0, ST);            // 毛石基座（下半沉进坡地，坡上也不悬空）
    gb.box(144, 6, 116, 0, 9.6, 0, STD);
    for (let k = 0; k < 7; k++) {                  // 原木墙
      const y = 17 + k * 9.6 + 4.4, c = k % 2 ? LA : LB;
      gb.rod(-66, y, 52, 66, y, 52, 5.6, 5.6, c, 8);
      gb.rod(-66, y, -52, 66, y, -52, 5.6, 5.6, c, 8);
      gb.rod(-66, y, -52, -66, y, 52, 5.8, 5.8, c, 8);
      gb.rod(66, y, -52, 66, y, 52, 5.8, 5.8, c, 8);
    }
    for (const sx of [-1, 1]) {                    // 山墙：逐层收窄的横木
      for (let k = 0; k < 5; k++) {
        const hw = 52 * (1 - (k + 0.4) / 5.4);
        gb.box(4.6, 9.4, hw * 2, sx * 66, 82 + k * 9.4, 0, k % 2 ? LA : LB);
      }
    }
    {                                              // 双坡屋顶（两片斜板 + 出檐）+ 脊木
      const th = Math.atan2(46, 62);
      for (const sz of [-1, 1]) {
        const g = new THREE.BoxGeometry(158, 7.2, 79);
        g.rotateX(sz * th); g.translate(0, 106, sz * 30);
        gb.addGeo(g, sz > 0 ? RF : RFD, [158 / 46, 44 / 46]);
      }
      gb.box(160, 6, 6, 0, 132, 0, RFD);
    }
    gb.box(25, 50, 3, -24, 41, 58.4, DR);          // 木门 + 门框 + 门把 + 门槛
    gb.box(30, 4.4, 5.6, -24, 68, 58.5, FR);
    gb.box(4, 52, 5.6, -38, 41, 58.5, FR); gb.box(4, 52, 5.6, -10, 41, 58.5, FR);
    gb.box(3, 3, 2.4, -16, 42, 60.4, [200, 172, 104]);
    gb.box(31, 8.4, 9, -24, 12.2, 58.6, STD);       // 门槛踏步：落到基座顶面（原来悬空 4.4）
    for (const wx of [14, 44]) {                   // 正面两扇窗 + 窗台花箱
      gb.box(25, 25, 3.2, wx, 49, 58.2, GL);
      gb.box(20.5, 20.5, 3.5, wx, 49, 58.5, GLL);
      gb.box(29, 3.2, 4.4, wx, 62.6, 58.6, FR); gb.box(29, 3.2, 4.4, wx, 35.4, 58.6, FR);
      gb.box(3.2, 30, 4.4, wx - 12.9, 49, 58.6, FR); gb.box(3.2, 30, 4.4, wx + 12.9, 49, 58.6, FR);
      gb.box(2.2, 22, 3.8, wx, 49, 58.9, FR); gb.box(22, 2.2, 3.8, wx, 49, 58.9, FR);
      gb.box(31, 3.2, 6, wx, 33.2, 59.8, FR);
      gb.box(26, 5.4, 5.4, wx, 35.0, 61.4, FL);
      gb.box(20, 2.6, 3.2, wx, 37.6, 61.6, FLR);
    }
    gb.box(3.2, 23, 23, -73.2, 49, 4, GLL);       // 左墙侧窗
    gb.box(4.4, 3.2, 27, -73.4, 61.6, 4, FR); gb.box(4.4, 3.2, 27, -73.4, 36.4, 4, FR);
    gb.box(4.4, 28, 3.2, -73.4, 49, -9.6, FR); gb.box(4.4, 28, 3.2, -73.4, 49, 17.6, FR);
    gb.box(24, 118, 24, 44, 60, -46, STD);        // 石烟囱（穿出屋顶）
    gb.box(28, 6, 28, 44, 121, -46, ST);
    gb.box(15, 5, 15, 44, 125, -46, [62, 58, 54]);
    for (let r = 0; r < 4; r++) for (let c2 = 0; c2 < 3; c2++) {   // 右墙外柴堆
      const yy = 9 + r * 5.4 + (r % 2) * 0.6, zz = -18 + c2 * 6.4 + (r % 2 ? 3.2 : 0);
      gb.rod(80 + (c2 % 2) * 1.2, yy, zz - 14, 80 + (c2 % 2) * 1.2, yy, zz + 14, 2.7, 2.6,
        mix([150, 112, 74], [120, 90, 60], ((r * 3 + c2) % 5) / 5), 7);
    }
    gb.cyl(11, 12.5, 13, 86, 6.5, 34, [116, 90, 62], 9);           // 劈柴墩 + 斧头
    gb.cyl(9.5, 9.5, 1.2, 86, 13.6, 34, [180, 150, 108], 9);
    gb.rod(86, 14.5, 34, 95, 24, 40, 1.1, 0.9, [150, 120, 84], 6);
    gb.box(8.5, 5.2, 1.4, 96.6, 25.6, 41.2, [132, 134, 138], 0.5, 0, 0.5);
    kit.geoCabin = gb.build();
    // v2.10.1：整屋放大 1.75×（原来的门只有 0.69×1.39m、屋身 4.2×3.4m，像小矮人的屋）；
    // 放大后屋身 ≈ 7.4×6.0m、脊高 ≈ 6.5m、门 1.2×2.4m，窗 1.2×1.2m —— 正常的林间木屋尺度。
    kit.geoCabin.scale(1.75, 1.75, 1.75);
    kit.geoCabin.computeBoundingSphere();
  }
  {
    // 野餐桌（v2.11.0 重制；matWood 木纹）：6 条桌板（长短/色差/微翘）+ 端部横撑与螺栓帽 + 双板长凳（带托） + A 字腿（脚垫/螺栓）+ 端横梁 + 中撑
    const gb = new GeoBuilder();
    const W = [204, 164, 116], WM = [188, 150, 104], WD = [162, 126, 88], WDD = [138, 106, 72], BOLT = [92, 96, 92];
    const rndP = mulberry(7717);
    for (let i = 0; i < 6; i++) {
      const z = (i - 2.5) * 4.9 + (rndP() - 0.5) * 0.3, len = 72 + (rndP() - 0.5) * 1.6;
      gb.box(len, 2.0, 4.4, (rndP() - 0.5) * 0.8, 26.2 + (rndP() - 0.5) * 0.2, z, mix(i % 2 ? W : WM, WD, rndP() * 0.35), 0, (rndP() - 0.5) * 0.012, 0);
    }
    for (const sx of [-1, 1]) {
      gb.box(3.8, 2.6, 29.5, sx * 29.5, 23.6, 0, WDD);
      for (const sz of [-1, 1]) gb.cyl(1.15, 1.15, 0.7, sx * 29.5, 27.55, sz * 10.5, BOLT, 8);
    }
    for (const sz of [-1, 1]) {
      for (const dz of [-2.15, 2.15]) gb.box(72, 1.9, 3.9, 0, 15.1, sz * 23.2 + dz, mix(W, WM, rndP() * 0.5));
      for (const sx of [-1, 1]) {
        gb.box(4.0, 2.2, 12.6, sx * 29.5, 13.0, sz * 23.2, WDD);
        gb.cyl(1.0, 1.0, 0.6, sx * 29.5, 16.15, sz * 25.3, BOLT, 8);
      }
    }
    for (const sx of [-29.5, 29.5]) {
      for (const sz of [-1, 1]) {
        gb.rod(sx, 0, sz * 28.5, sx, 25.2, sz * 9.2, 2.0, 1.55, WD, 7);
        gb.box(4.6, 2.4, 4.6, sx, 0.8, sz * 28.5, WDD);
        gb.cyl(1.3, 1.3, 5.4, sx + 2.3, 20.4, sz * 13.7, BOLT, 8);
      }
      gb.box(3.6, 2.8, 40.5, sx, 11.6, 0, WD);
    }
    gb.box(58, 2.2, 2.0, 0, 11.6, 0, WD);
    kit.geoPicnic = gb.build();
  }
  {
    // 湖岸木栈桥 + 泊在桥边的小木船（本地原点 = 桥面起点顶面中线；+x 朝湖心，桥面 x∈[-12,150]、z∈[-26,26]）
    const gb = new GeoBuilder();
    const P = [192, 158, 114], PD = [152, 122, 86], PL = [208, 174, 130], POST = [118, 94, 68], POSTD = [94, 74, 54], ROPE = [172, 154, 118];
    const X0 = -12, X1 = 150, HW = 26;
    for (const sz of [-1, 1]) gb.box(X1 - X0 - 4, 5.2, 5.6, (X0 + X1) / 2, -4.8, sz * 15, PD);   // 纵梁
    let k = 0;
    for (let x = X0 + 3.6; x < X1; x += 8.2, k++) {          // 桥面板
      const j = Math.abs((Math.sin(k * 12.9898) * 43758.5453) % 1);
      gb.box(7.4, 2.4, HW * 2 + (j > 0.5 ? 2 : -1.4), x, -1.2, 0, mix(j < 0.5 ? P : PL, PD, j * 0.4));
    }
    const PX = [-8, 38, 84, 130, 148];
    for (const px of PX) for (const sz of [-1, 1]) {         // 桥桩（入水 44）+ 桩帽
      gb.rod(px, -44, sz * 23, px, 10, sz * 23, 4.3, 3.6, sz > 0 ? POST : POSTD, 8);
      gb.cyl(4.5, 4.5, 1.8, px, 10.4, sz * 23, [134, 108, 78], 8);
    }
    for (const sz of [-1, 1]) for (let s = 0; s < 3; s++) {  // 桩顶缆绳（两段中间略垂）
      const xa = PX[s], xb = PX[s + 1], xm = (xa + xb) / 2;
      gb.rod(xa, 10.6, sz * 23, xm, 5.4, sz * 23, 0.75, 0.75, ROPE, 4);
      gb.rod(xm, 5.4, sz * 23, xb, 10.6, sz * 23, 0.75, 0.75, ROPE, 4);
    }
    {                                                        // 小木船（封闭旋转体剖面压扁：船壳 + 坐板 + 桨 + 系缆）
      const bp = [[0.05, 0], [0.6, 0.16], [0.9, 0.42], [1.0, 0.66], [0.94, 0.9], [0.72, 1.0], [0.05, 0.92]].map(([r, y]) => new THREE.Vector2(r, y));
      const bg = new THREE.LatheGeometry(bp, 12);
      bg.scale(44, 15, 14); bg.rotateY(0.10); bg.translate(130, -16.2, 47);
      gb.addGeo(bg, [138, 98, 66]);
      const rim = new THREE.CylinderGeometry(1.02, 0.8, 0.16, 12, 1, true);   // 船舷深色边（压扁环）
      rim.scale(44, 3.2, 14); rim.rotateY(0.10); rim.translate(130, -3.4, 47);
      gb.addGeo(rim, [104, 74, 50]);
      gb.box(8, 1.6, 19, 111, -3.6, 47, [178, 144, 102]);
      gb.box(8, 1.6, 19, 147, -3.6, 47, [178, 144, 102]);
      gb.rod(94, -2.6, 52.5, 160, -2.2, 51, 0.85, 0.7, [160, 128, 90], 5);
      gb.rod(96, -2.6, 42, 152, -2.2, 43, 0.85, 0.7, [160, 128, 90], 5);
      gb.rod(148, 7.5, 23, 166, -2.0, 41, 0.65, 0.65, ROPE, 4);
    }
    kit.geoPier = gb.build();
  }
  {
    // 木桥跨冲沟（v2.13.1）：原点 = (路中线, 桥位路面高, 桥位 z)，本地 x = 横向、z = 顺路方向、y = 上。
    // 构造：石砌桥台（座石 + 压顶 + 翼墙 + 翼石柱）×2 + 3 组木排架（桩腿/帽梁/双道横系/X 斜撑，下段苔染、埋入沟底）
    //   + 4 条纵梁（分段顺拱倾斜）+ 5 道横梁（端头垫木 + 螺栓帽）+ 16 排桥面板（每排 2 块错缝板、逐板色差、中段踩亮磨痕）
    //   + 两侧栏杆（端柱加粗带宝珠 + 中柱 + 四棱尖帽 + 扶手/腰栏/地栿随拱 + 柱间 X 菱格）+ 铁螺栓。
    const gb = new GeoBuilder(), gm = new GeoBuilder(), gs = new GeoBuilder();
    const P1 = [202, 174, 136], P2 = [184, 156, 120], PD = [162, 134, 100], PG = [156, 144, 122];   // 桥面板（新/中/旧/风化灰）
    const D1 = [132, 104, 74], D2 = [112, 88, 62], MOSS = [104, 106, 78], MOSS2 = [120, 114, 84];   // 梁 / 柱 / 苔染
    const R1 = [208, 180, 142], R2 = [188, 160, 124], R3 = [158, 130, 98];                          // 扶手 / 腰栏 / 地栿
    const ST1 = [176, 170, 158], ST2 = [152, 146, 134], ST3 = [136, 132, 122];                      // 桥台石
    const BLT = [116, 112, 104];
    const HALF = 62, CAM = 7;
    const cam = (zz) => { const t = Math.abs(zz) >= HALF ? 1 : zz / HALF; return CAM * (1 - t * t); };
    const dcam = (zz) => (Math.abs(zz) >= HALF ? 0 : -2 * CAM * zz / (HALF * HALF));
    const hsh = (k) => { const v = Math.sin(k * 12.9898 + 3.7) * 43758.5453; return v - Math.floor(v); };

    // ① 桥面板（横铺，沿 x 长 124；每排 2 块错缝板；逐板色差 + 中段踩亮磨痕）
    const PW = 7.4, GAP = 0.72, STEP = PW + GAP;
    for (let zz = -64, i = 0; zz <= 64; zz += STEP, i++) {
      const h1 = hsh(i * 3.1), h2 = hsh(i * 5.7 + 1), h3 = hsh(i * 7.3 + 2);
      const yT = cam(zz), sl = Math.atan(dcam(zz));
      const cut = -10 + (h1 - 0.5) * 36;                            // 拼缝位置逐排错开
      for (let s = 0; s < 2; s++) {
        const xa = s === 0 ? -62 : cut + 0.35, xb = s === 0 ? cut - 0.35 : 62;
        const cx = (xa + xb) / 2, w = xb - xa;
        const base = mix(mix(P1, P2, h2), PD, 0.16 + 0.42 * hsh(i * 11 + s * 3));
        const col = mix(base, PG, hsh(i * 13 + s * 7) * 0.30);
        gb.box(w, 2.6, PW, cx, yT - 1.3 + (h3 - 0.5) * 0.35, zz, col, 0, 0, sl);
      }
      if (i % 2 === 0) gb.box(56, 0.5, PW * 0.52, (h1 - 0.5) * 4, yT + 0.16, zz, mix(P1, [234, 216, 184], 0.5), 0, 0, sl);
    }
    // ② 纵梁（4 条：x=±53 宽 9 高 12、±20 宽 7 高 12；沿 z 分 8 段顺拱倾斜）
    for (const [sx, bw, col0] of [[-53, 9, D1], [53, 9, D1], [-20, 7, D2], [20, 7, D2]]) {
      for (let k = 0; k < 8; k++) {
        const z0 = -64 + k * 16, zc = z0 + 8;
        gb.box(bw, 12, 16.4, sx, cam(zc) - 2.6 - 6 + 0.4, zc, mix(col0, D2, hsh(k * 2.3 + sx * 0.7) * 0.5), 0, 0, Math.atan(dcam(zc)));
      }
    }
    // ③ 横梁（5 道：-64/-34/0/34/64；端头垫木 + 螺栓帽）
    for (const zz of [-64, -34, 0, 34, 64]) {
      const sl = Math.atan(dcam(zz));
      gb.box(140, 8.5, 9, 0, cam(zz) - 2.6 - 12 - 4.25 + 0.4, zz, mix(D1, D2, hsh(zz * 0.7) * 0.4), 0, 0, sl);
      for (const sx of [-1, 1]) {
        gb.box(6, 4.4, 9.4, sx * 71.5, cam(zz) - 2.6 - 12 - 2.2, zz, D2, 0, 0, sl);
        gm.rod(sx * 72.5, cam(zz) - 2.6 - 12 - 4.4, zz, sx * 75.6, cam(zz) - 2.6 - 12 - 4.4, zz, 1.8, 1.8, BLT, 6);
      }
    }
    // ④ 木排架（3 组：z = -34 / 0 / +34；帽梁顶托横梁底；桩腿外叉埋到 -218；双道横系 + 两跨 X 斜撑）
    for (const [zz, girtDrop] of [[-34, 44], [0, 66], [34, 44]]) {
      const beamBot = cam(zz) - 2.6 - 12 - 8.5 + 0.4;
      const capTop = beamBot + 0.5, capBot = capTop - 7.5, legTop = capBot + 1.6;
      const yGirt = legTop - girtDrop, yMid = (legTop + yGirt) / 2;
      gb.box(136, 7.5, 8, 0, (capTop + capBot) / 2, zz, D2, 0, 0, Math.atan(dcam(zz)));           // 帽梁
      for (const sx of [-1, 1]) {
        gb.rod(sx * 41, legTop, zz, sx * 43.4, -74, zz, 4.3, 5.0, mix(D1, D2, sx > 0 ? 0.2 : 0.55), 8);     // 桩腿上段
        gb.rod(sx * 43.4, -74, zz, sx * 47, -218, zz, 5.0, 5.8, mix(MOSS, MOSS2, sx > 0 ? 0.35 : 0.7), 8);  // 桩腿下段（苔染）
        gs.box(15, 9, 15, sx * 47, -221, zz, ST3);                                                          // 桩脚石墩
      }
      gb.box(96, 5.5, 6.5, 0, yGirt, zz, mix(D1, D2, 0.3));        // 下横系
      gb.box(92, 5.0, 6.0, 0, yMid, zz, D2);                       // 中横系
      for (const [ya, yb] of [[legTop - 4, yMid + 3.5], [yMid - 3.5, yGirt + 3.5]]) {
        gb.rod(-41, ya, zz + 1.4, 42, yb, zz + 1.4, 2.3, 2.3, mix(D1, D2, 0.45), 5);
        gb.rod(41, ya, zz - 1.4, -42, yb, zz - 1.4, 2.3, 2.3, mix(D1, D2, 0.6), 5);
      }
      for (const sx of [-1, 1]) for (const yy of [legTop - 1.5, yMid, yGirt]) gm.rod(sx * 41, yy, zz - 5.2, sx * 41, yy, zz + 5.2, 1.5, 1.5, BLT, 6);
    }
    // ⑤ 石砌桥台（两端）：座石（顶 -0.8，藏在桥面板下/路肩外）+ 翼墙 + 翼石柱
    for (const s of [-1, 1]) {
      gs.box(136, 44, 20, 0, -22.8, s * 77, ST1);
      gs.box(142, 5, 22, 0, -3.2, s * 77, ST2);
      for (const sx of [-1, 1]) {
        gs.box(20, 38, 22, sx * 67, -15, s * 74, ST2);
        gs.box(24, 5.5, 26, sx * 67, 6.4, s * 74, ST1);
        gm.rod(sx * 57.5, 1.2, s * 74, sx * 57.5, 1.2, s * 63, 1.7, 1.7, BLT, 6);
      }
    }
    // ⑥ 栏杆（两侧 x = ±60）：端柱带宝珠、中柱四棱尖帽；扶手 / 腰栏 / 地栿随拱；柱间 X 菱格；柱础与螺栓
    const POST_Z = [-56, -37.33, -18.67, 0, 18.67, 37.33, 56];
    for (const sx of [-1, 1]) {
      const X = sx * 60;
      for (let pi = 0; pi < POST_Z.length; pi++) {
        const zz = POST_Z[pi], y0 = cam(zz), end = pi === 0 || pi === POST_Z.length - 1;
        const pw = end ? 7.2 : 5.4, ph = end ? 54 : 46, py = y0 + ph / 2 - 1.6;
        gb.box(pw + 2.8, 3.6, pw + 2.8, X, y0 + 1.2, zz, D2);
        gb.box(pw, ph, pw, X, py, zz, mix(mix(R3, D1, 0.45), D2, hsh(pi * 3.3 + sx) * 0.5), 0, 0, Math.atan(dcam(zz)) * 0.6);
        const capY = py + ph / 2;
        const capG = new THREE.CylinderGeometry(0.9, pw * 0.72, 8.2, 4, 1, false); capG.rotateY(Math.PI / 4); capG.translate(X, capY + 4.1, zz);
        gb.addGeo(capG, mix(D1, D2, 0.35), [16 * UVS, 10 * UVS]);
        if (end) {
          const ball = new THREE.IcosahedronGeometry(4.6, 1); ball.translate(X, capY + 11.8, zz);
          gb.addGeo(ball, mix(R1, P1, 0.4), [1.1, 1.1]);
        }
        for (const yy of [y0 + 39, y0 + 23, y0 + 6]) gm.rod(X + sx * 1.2, yy, zz, X + sx * 5.2, yy, zz, 1.55, 1.55, BLT, 6);
      }
      for (let pi = 0; pi < POST_Z.length - 1; pi++) {
        const za = POST_Z[pi], zb = POST_Z[pi + 1], zm = (za + zb) / 2, len = zb - za + 2.4;
        const sl = Math.atan((cam(zb) - cam(za)) / (zb - za));
        const hb = hsh(pi * 2.7 + sx * 5);
        gb.box(5.0, 4.4, len, X, cam(zm) + 43.4, zm, mix(R1, R2, hb * 0.7), 0, 0, sl);
        gb.box(3.8, 3.4, zb - za - 2, X, cam(zm) + 24.5, zm, mix(R2, R3, hb * 0.6), 0, 0, sl);
        gb.box(4.6, 4.2, zb - za - 1, X, cam(zm) + 6.8, zm, mix(R3, D1, hb * 0.5), 0, 0, sl);
        gb.rod(X, cam(za) + 8.5, za + 2, X, cam(zb) + 23, zb - 2, 1.35, 1.35, mix(D1, D2, 0.3), 4);
        gb.rod(X, cam(zb) + 8.5, zb - 2, X, cam(za) + 23, za + 2, 1.35, 1.35, mix(D1, D2, 0.45), 4);
      }
    }
    kit.geoBridge = gb.build();
    kit.geoBridgeMetal = gm.p.length ? gm.build() : null;
    kit.geoBridgeStone = gs.build();
  }
  {
    // 干草卷（v2.11.0 重制；matHay 秸秆贴图×顶点色）：鼓形草捆 + 端面螺旋卷纹（贴面草条绕心 + 卷心）+ 表面叠草条（贴面）
    //   + 两道缠绳（紧贴草面 + 绳结 + 垂绳头）+ 地上散草
    const gb = new GeoBuilder();
    const S_L = [242, 214, 144], S_M = [224, 190, 118], S_D = [192, 156, 90], S_W = [250, 232, 172];
    const R = 16.2, HL = 12.2, CY = R + 0.75, SEG = 20;
    const surfR = (x) => R * (1 + 0.05 * (1 - (x / HL) * (x / HL)));
    const body = new THREE.CylinderGeometry(R, R, HL * 2, SEG, 6, false);
    body.rotateZ(Math.PI / 2);
    {
      const pa = body.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), yy = pa.getY(i), z = pa.getZ(i), a = Math.atan2(z, yy), ex = x / HL;
        const bulge = 1 + 0.05 * (1 - ex * ex) + 0.02 * Math.sin(a * 5 + x * 0.5) + 0.014 * Math.sin(a * 2.4 - x * 0.7 + 1.3);
        pa.setXYZ(i, x, yy * bulge, z * bulge);
      }
      body.computeVertexNormals();
      body.translate(0, CY, 0);                 // ★ 主体按半径抬高（草捆底面贴地 y=0）
      gb.addGeoFn(body, (x, y, z, nx, ny) => {
        const h = _h3(x * 0.8, y * 1.4, z * 0.8);
        let c = mix(mix(S_M, S_L, h), S_D, clamp(0.5 - ny, 0, 1) * 0.42);
        if (h < 0.14) c = mix(c, S_D, 0.4);
        return c;
      }, [3.0, 1.2]);
    }
    for (const sx of [-1, 1]) {
      const xb = sx * HL;
      for (let k = 0; k < 22; k++) {
        const ang = k * 0.62 + sx * 0.35, r = 1.6 + k * 0.62;
        const h = _h3(k * 1.7 + sx, 0, 3.1);
        const col = k % 3 === 0 ? mix(S_W, S_L, h) : k % 3 === 1 ? mix(S_L, S_M, h) : mix(S_M, S_D, h);
        gb.box(0.9, 2.3, 3.2, xb + sx * 0.25, CY + Math.sin(ang) * r, Math.cos(ang) * r, col, 0, 0, Math.PI / 2 - ang);
      }
      const core = new THREE.CylinderGeometry(2.0, 2.4, 1.0, 10); core.rotateZ(Math.PI / 2); core.translate(xb + sx * 0.4, CY, 0);
      gb.addGeoFn(core, (x, y, z) => mix(S_D, S_M, _h3(x, y, z)), [0.6, 0.3]);
    }
    // （v2.11.0 试过表面叠草条，贴面看像“钉在草捆上的木板”，去掉；草层感交给秸秆贴图 + 端面螺旋卷纹）

    for (const rx of [-5.6, 5.6]) {
      const rr = surfR(rx) + 0.15;
      for (let q = 0; q < 14; q++) {
        const a0 = q / 14 * TAU, a1 = (q + 1) / 14 * TAU;
        gb.rod(rx, CY + Math.sin(a0) * rr, Math.cos(a0) * rr, rx, CY + Math.sin(a1) * rr, Math.cos(a1) * rr, 0.55, 0.55, q % 2 ? [136, 110, 72] : [118, 94, 60], 4);
      }
      gb.box(1.8, 1.6, 1.6, rx, CY + rr + 0.45, 0.3, [120, 96, 62]);
      gb.rod(rx, CY + rr + 0.3, 1.0, rx + 1.0, CY + rr - 1.4, 5.2, 0.48, 0.4, [120, 96, 62], 4);
    }
    const wisps = [[4, 1.0, 16, 24, 24], [-10, 0.9, -17, -24, -22], [8, 0.9, -15, 22, -21], [-3, 1.0, 17, 6, 27]];
    for (let i = 0; i < wisps.length; i++) {
      const [x0, y0, z0, x1, z1] = wisps[i];
      gb.rod(x0, y0, z0, x1, 1.3 + (i % 2) * 0.5, z1, 0.72, 0.3, i % 2 ? S_M : S_D, 4);
    }
    kit.geoHay = gb.build();
  }
  {
    // 稻草人（v2.11.0 重制；matProp 顶点色）：木杆 + 斜撑横臂 + 粗布衬衫（圆躯干/领口/门襟纽扣/打补丁/绳腰带/破下摆）
    //   + 袖筒与稻草手 + 稻草裙 + 麻布头（纽扣眼/缝线嘴/眉毛）+ 宽檐垂边草帽（红帽带/飘带）
    const gb = new GeoBuilder();
    const wood = [128, 96, 66], woodD = [102, 76, 52];
    const S_L = [234, 204, 130], S_M = [212, 178, 106], S_D = [180, 146, 82];
    const shirt = [186, 96, 78], shirtD = [152, 74, 60], shirtL = [204, 118, 96];
    const burlap = [210, 180, 134], burlapD = [172, 140, 96];
    const strawHat = [184, 152, 98], strawHatD = [142, 112, 70], band = [196, 84, 72];
    gb.rod(0, 0, 0, 0, 86, 0, 2.3, 1.7, wood, 8);
    gb.rod(-29, 61.5, 0, 29, 61.5, 0, 1.9, 1.9, wood, 7);
    gb.rod(0, 53, 0, -9.5, 61.2, 0, 1.1, 1.1, woodD, 5);
    gb.rod(0, 53, 0, 9.5, 61.2, 0, 1.1, 1.1, woodD, 5);
    {
      const g = new THREE.CylinderGeometry(9.6, 12.2, 27, 10, 3, true);
      g.scale(1, 1, 0.56); g.translate(0, 48.6, 0);
      gb.addGeoFn(g, (x, y, z, nx, ny) => {
        const h = _h3(x * 0.5, y * 0.8, z * 0.5);
        let c = mix(shirt, shirtD, clamp((0.46 - ny) * 1.4, 0, 1) * 0.5 + h * 0.25);
        if (Math.abs(x) < 1.6) c = mix(c, shirtD, 0.35);
        if (ny > 0.55) c = mix(c, shirtL, 0.35);
        return c;
      });
    }
    gb.box(7.4, 3.2, 6.6, 0, 62.4, 0, shirtD, 0, 0, 0);
    for (let k = 0; k < 7; k++) {
      const a = (k - 3) * 0.42, x = Math.sin(a) * 11.6, z = Math.cos(a) * 6.4;
      gb.box(3.6, 5.6 + (k % 2) * 2.2, 1.3, x, 33.4 - (k % 2) * 1.2, z, k % 2 ? shirtD : shirt, 0.08 * (k - 3), 0, 0);
    }
    gb.box(6.6, 6.2, 1.2, -4.6, 49.6, 6.6, shirtL, 0.06, 0, 0.08);
    for (const [dx, dy] of [[-2.7, 2.4], [2.7, 2.4], [-2.7, -2.4], [2.7, -2.4]]) gb.box(0.9, 0.9, 1.5, -4.6 + dx, 49.6 + dy, 6.8, [236, 220, 190]);
    for (const yy of [55.4, 49.2, 43.0]) gb.cyl(0.9, 0.9, 0.8, 0, yy, 6.35, [224, 206, 170], 6);
    {
      const g = new THREE.CylinderGeometry(11.9, 12.1, 2.2, 12, 1, true); g.scale(1, 1, 0.56); g.translate(0, 41.6, 0);
      gb.addGeoFn(g, () => [150, 124, 84]);
      gb.box(2.6, 2.6, 1.8, 2.6, 41.4, 6.6, [132, 106, 70]);
      gb.rod(2.8, 40.8, 6.8, 4.2, 31.0, 7.6, 0.75, 0.55, [132, 106, 70], 4);
      gb.rod(2.2, 40.8, 6.9, 1.2, 32.4, 7.8, 0.7, 0.5, [124, 98, 64], 4);
    }
    for (const sx of [-1, 1]) {
      gb.rod(sx * 9.0, 59.6, 0, sx * 27.0, 58.2, 0, 5.6, 7.4, shirt, 9);
      gb.rod(sx * 26.4, 58.22, 0, sx * 29.6, 58.06, 0, 7.7, 7.9, shirtD, 9);
      for (let q = 0; q < 7; q++) {
        const dy = (q - 3) * 1.9 + (q % 2 ? 0.8 : -0.6), dz = (q % 3 - 1) * 3.4;
        const len = 7.5 + (q % 3) * 2.2 + (sx > 0 ? 0.8 : 0);
        gb.rod(sx * 29.0, 58.1 + dy * 0.35, dz * 0.4, sx * (29.0 + len), 58.0 + dy * 1.5, dz * 1.35, 1.35, 0.42, q % 3 === 0 ? S_L : q % 3 === 1 ? S_M : S_D, 4);
      }
      for (let q = 0; q < 3; q++) gb.rod(sx * 27.5, 56.4 - q * 1.0, (q - 1) * 3.2, sx * 30.5, 52.6 - q * 1.2, (q - 1) * 4.2, 0.9, 0.35, S_D, 4);
    }
    for (let q = 0; q < 14; q++) {
      const a = q / 14 * TAU, rr = 10.2, zz = Math.cos(a) * rr * 0.58, xx = Math.sin(a) * rr;
      const len = 9 + (q % 4) * 2.6;
      gb.rod(xx, 34.0, zz, xx * 1.55, 34.0 - len, zz * 1.6, 1.55, 0.45, q % 3 === 0 ? S_L : q % 3 === 1 ? S_M : S_D, 4);
    }
    {
      const g = new THREE.SphereGeometry(7.4, 12, 9); g.scale(1, 0.97, 0.96); g.translate(0, 75.2, 0);
      gb.addGeoFn(g, (x, y, z, nx, ny) => {
        const h = _h3(x * 0.7, y * 0.7, z * 0.7);
        return mix(burlap, burlapD, clamp((0.35 - ny) * 1.1, 0, 1) * 0.55 + h * 0.22);
      });
    }
    for (const sx of [-1, 1]) {
      gb.cyl(1.5, 1.5, 1.1, sx * 3.0, 77.2, 6.35, [56, 44, 36], 8);                          // 纽扣眼（嵌入麻布面）
      gb.cyl(0.55, 0.55, 1.3, sx * 3.0, 77.2, 6.5, [126, 108, 92], 6);                       // 扣眼亮点
      gb.box(4.0, 0.75, 0.8, sx * 2.9, 79.7, 5.1, [112, 82, 56], sx * -0.24, 0, sx * 0.16);  // 眉毛（贴面）
    }
    gb.box(5.8, 0.8, 0.8, 0, 71.7, 6.35, [96, 66, 46]);
    for (const dx of [-2.0, 0, 2.0]) gb.box(0.8, 2.2, 0.85, dx, 71.7, 6.35, [96, 66, 46], 0, 0, 0);
    {
      const prof = [[15.8, -1.3], [15.6, -0.5], [13.4, 0.9], [10.2, 2.4], [8.6, 4.4], [8.4, 7.6], [7.9, 10.8], [6.4, 12.5], [3.4, 13.3], [0.3, 13.4]].map(([x, y]) => new THREE.Vector2(x, y));
      const g = new THREE.LatheGeometry(prof, 16);
      g.translate(0, 83.2, 0);
      gb.addGeoFn(g, (x, y, z, nx, ny) => {
        const rr = Math.hypot(x, z), h = _h3(x * 0.6, y * 0.6, z * 0.6);
        let c = mix(strawHat, strawHatD, clamp(0.55 - ny, 0, 1) * 0.65 + h * 0.3);
        c = mix(c, S_L, clamp((rr - 10) / 6, 0, 1) * 0.35 * (0.4 + 0.6 * h));
        if (ny < -0.1) c = mix(c, [104, 82, 54], 0.45);
        return c;
      });
      const bnd = new THREE.CylinderGeometry(8.65, 8.8, 2.4, 16, 1, true); bnd.translate(0, 86.6, 0);
      gb.addGeoFn(bnd, () => band);
      gb.box(1.8, 7.4, 0.9, 7.0, 82.2, 3.6, band, 0.25, 0.4, 0.1);
      gb.box(1.5, 5.6, 0.8, 8.2, 82.6, 1.6, [172, 70, 60], -0.35, 0.9, 0.15);
    }
    kit.geoScare = gb.build();
  }
  {
    // 跨溪踏石（v2.11.0 重制；matStone 贴图 + 逐顶点着色）：9 块扁平卵石横跨溪面（本地 ±28，原点在溪面），大小/朝向/高矮各异；
    //   顶面踩亮、贴水处湿暗、侧面带苔
    const gb = new GeoBuilder();
    const st = [[-27.5, -2.2, 10.6, 0.55], [-19.5, 3.0, 9.4, 1.15], [-11, -2.6, 8.6, 0.35], [-2.5, 2.4, 9.6, 1.0], [6, -2.4, 8.4, 0.5], [14, 2.6, 9.2, 1.25], [21.5, -2.0, 8.2, 0.45], [28, 1.6, 9.8, 0.9], [0.5, 0.6, 5.6, 0.7]];
    for (let i = 0; i < st.length; i++) {
      const [x, z, r, y0] = st[i];
      const ry = r * (0.26 + 0.06 * _h3(i * 1.3, 0.2, 0.7));
      const g = new THREE.IcosahedronGeometry(1, 2);
      const pa = g.attributes.position;
      for (let k = 0; k < pa.count; k++) {
        const vx = pa.getX(k), vy = pa.getY(k), vz = pa.getZ(k);
        const j = 0.84 + 0.3 * _h3(vx * 2.1 + i, vy * 2.1, vz * 2.1);
        const flat = vy < 0 ? -Math.pow(-vy, 0.85) : vy;
        pa.setXYZ(k, vx * r * j * 1.06, flat * ry, vz * r * 0.74 * j);
      }
      g.computeVertexNormals();
      g.rotateY((i * 0.9) % 1.2); g.translate(x, y0 + ry * 0.15, z);
      const tint = 0.92 + 0.14 * _h3(i * 3.1, 0.4, 0.9);
      const mossK = 0.35 + 0.5 * _h3(i * 1.7 + 0.3, 2.2, 0.1);
      gb.addGeoFn(g, (px, py, pz, nx, ny) => {
        const h = _h3(px * 1.4 + i, py * 1.4, pz * 1.4);
        let c = mix([168, 164, 152], [128, 124, 114], h);
        c = [c[0] * tint, c[1] * tint, c[2] * tint];
        c = mix(c, [214, 208, 196], Math.max(0, ny - 0.45) * 0.7 * (0.4 + 0.6 * h));
        if (py < 0.4) c = mix(c, [78, 82, 76], clamp((0.4 - py) * 0.5, 0, 0.55));
        const moss = clamp((_h3(px * 0.8 + i * 2, py * 0.5, pz * 0.8) - 0.4) * 2.4, 0, 1) * clamp(0.5 - ny, 0, 1) * mossK;
        if (moss > 0.04) c = mix(c, [96, 122, 70], Math.min(0.55, moss));
        return c;
      }, [2.2, 2.2]);
    }
    kit.geoSteps = gb.build();
  }
  /* —— 指路牌：文字图集（5 个景致名 + 3 行木纹块）+ 牌面/木桩几何（共用 matSign，alphaTest 切圆角） —— */
  {
    const RH = 96, ROWS = FINGER_NAMES.length + 2, CW = 512, CHt = RH * ROWS;   // v2.12.0 起行数 = 景致名 + 2 行木纹（v2.13.0：11 名 + 2 = 13 行）
    const c = document.createElement("canvas"); c.width = CW; c.height = CHt;
    const g = c.getContext("2d");
    const rrp = (x, y, w, h, r) => {
      g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
      g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h);
      g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
    };
    for (let r = 0; r < ROWS; r++) {
      const y0 = r * RH;
      if (r < FINGER_NAMES.length) {
        g.save(); rrp(4, y0 + 6, CW - 8, RH - 12, 15); g.clip();
        const gr = g.createLinearGradient(0, y0, 0, y0 + RH);
        gr.addColorStop(0, "#dcb27c"); gr.addColorStop(0.55, "#cb9a62"); gr.addColorStop(1, "#ba8652");
        g.fillStyle = gr; g.fillRect(0, y0, CW, RH);
        for (let i = 0; i < 9; i++) {
          const yy = y0 + 9 + i * 9.5 + (i % 2) * 2;
          g.strokeStyle = i % 2 ? "rgba(110,74,44,.22)" : "rgba(255,238,204,.20)";
          g.lineWidth = 1.5 + (i % 3) * 0.6; g.beginPath();
          g.moveTo(0, yy); g.bezierCurveTo(170, yy + (i % 2 ? 5 : -5), 340, yy + (i % 2 ? -4 : 4), CW, yy + (i % 2 ? 2 : -2)); g.stroke();
        }
        g.restore();
        g.lineWidth = 5; g.strokeStyle = "#6e4a2c"; rrp(4, y0 + 6, CW - 8, RH - 12, 15); g.stroke();
        g.fillStyle = "#5a3c24";
        for (const nx of [22, CW - 22]) { g.beginPath(); g.arc(nx, y0 + RH / 2, 5, 0, TAU); g.fill(); }
        g.font = "700 46px 'Microsoft YaHei','PingFang SC','Noto Sans SC','Hiragino Sans GB',sans-serif";
        g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = "rgba(255,242,214,.38)"; g.fillText(FINGER_NAMES[r], CW / 2 + 2, y0 + RH / 2 + 4);
        g.fillStyle = "#382414"; g.fillText(FINGER_NAMES[r], CW / 2, y0 + RH / 2 + 1);
      } else {
        const b = r === FINGER_NAMES.length ? [170, 134, 94] : [130, 102, 74];
        g.fillStyle = "rgb(" + b[0] + "," + b[1] + "," + b[2] + ")"; g.fillRect(0, y0, CW, RH);
        for (let i = 0; i < 7; i++) {
          const yy = y0 + 11 + i * 12;
          g.strokeStyle = i % 2 ? "rgba(80,54,32,.20)" : "rgba(255,238,206,.14)";
          g.lineWidth = 2; g.beginPath(); g.moveTo(0, yy); g.bezierCurveTo(170, yy + 4, 340, yy - 4, CW, yy + 2); g.stroke();
        }
      }
    }
    const at = new THREE.CanvasTexture(c); at.colorSpace = THREE.SRGBColorSpace; at.anisotropy = 4;
    kit.matSign = new THREE.MeshLambertMaterial({ map: at, alphaTest: 0.5 });
    shadeFx(kit.matSign, "sign");
    const cellV = (r) => [1 - (r + 1) / ROWS + 0.004, 1 - r / ROWS - 0.004];
    // v2.10.2：桩 94→108、牌面上移到 2.5m / 2.07m（人眼 1.72m，不再横在眼前）；板长 60→50、箭头 8；
    //   dir=0（直行）按站牌所在侧（side）往路外侧伸（右侧站牌 → 本地 -x），不再伸向路面；dir±1 仍为世界 ±x（湖畔/河 +x、溪谷 -x 不变）。
    const makeFpGeo = (boards, side) => {
      const pos = [], nor = [], uv = [], idx = [];
      const vert = (p, nx, ny, nz, u, v) => { pos.push(p[0], p[1], p[2]); nor.push(nx, ny, nz); uv.push(u, v); return pos.length / 3 - 1; };
      const quad = (a, b, c2, d2, nx, ny, nz, row, uA = 0.02, uB = 0.98) => {
        const [v0, v1] = cellV(row);
        const i0 = vert(a, nx, ny, nz, uA, v0), i1 = vert(b, nx, ny, nz, uB, v0), i2 = vert(c2, nx, ny, nz, uB, v1), i3 = vert(d2, nx, ny, nz, uA, v1);
        idx.push(i0, i1, i2, i0, i2, i3);
      };
      const tri = (a, b, c2, nx, ny, nz, row) => {
        const [v0, v1] = cellV(row), va = v0 + (v1 - v0) * 0.25, vb = v0 + (v1 - v0) * 0.75;
        const i0 = vert(a, nx, ny, nz, 0.25, va), i1 = vert(b, nx, ny, nz, 0.75, va), i2 = vert(c2, nx, ny, nz, 0.5, vb);
        idx.push(i0, i1, i2);
      };
      const PW = 2.6, PH = 108;
      const WROW = FINGER_NAMES.length, DROW = FINGER_NAMES.length - 1;    // 木纹/深木行
      quad([-PW, 0, PW], [PW, 0, PW], [PW, PH, PW], [-PW, PH, PW], 0, 0, 1, DROW, 0.08, 0.42);
      quad([PW, 0, -PW], [-PW, 0, -PW], [-PW, PH, -PW], [PW, PH, -PW], 0, 0, -1, DROW, 0.08, 0.42);
      quad([PW, 0, PW], [PW, 0, -PW], [PW, PH, -PW], [PW, PH, PW], 1, 0, 0, DROW, 0.08, 0.42);
      quad([-PW, 0, -PW], [-PW, 0, PW], [-PW, PH, PW], [-PW, PH, -PW], -1, 0, 0, DROW, 0.08, 0.42);
      quad([-PW, PH, PW], [PW, PH, PW], [PW, PH, -PW], [-PW, PH, -PW], 0, 1, 0, WROW, 0.08, 0.42);
      const AP = [0, PH + 8, 0], HW = PW + 0.6;
      tri([-HW, PH, HW], [HW, PH, HW], AP, 0, 0, 1, WROW);
      tri([HW, PH, -HW], [-HW, PH, -HW], AP, 0, 0, -1, WROW);
      tri([HW, PH, HW], [HW, PH, -HW], AP, 1, 0, 0, WROW);
      tri([-HW, PH, -HW], [-HW, PH, HW], AP, -1, 0, 0, WROW);
      boards.forEach(([row, dir], bi) => {
        const yc = 96 - bi * 16.5, hh = 5.4, Z = 1.6, BL = 50;
        let x0, x1;
        if (dir < 0) { x0 = -PW - BL; x1 = -PW + 0.5; }
        else if (dir > 0) { x0 = PW - 0.5; x1 = PW + BL; }
        else if (side < 0) { x0 = -PW - BL + 4; x1 = -PW + 0.5; }     // 直行牌：往路外侧伸（站在路右侧 → 本地 -x）
        else { x0 = PW - 0.5; x1 = PW + BL - 4; }
        quad([x0, yc - hh, Z], [x1, yc - hh, Z], [x1, yc + hh, Z], [x0, yc + hh, Z], 0, 0, 1, row);
        quad([x1, yc - hh, -Z], [x0, yc - hh, -Z], [x0, yc + hh, -Z], [x1, yc + hh, -Z], 0, 0, -1, row);
        const ah = hh * 0.86, aw = 8;
        if (dir > 0) {
          tri([x1, yc - ah, Z], [x1 + aw, yc, Z], [x1, yc + ah, Z], 0, 0, 1, WROW);
          tri([x1, yc - ah, -Z], [x1, yc + ah, -Z], [x1 + aw, yc, -Z], 0, 0, -1, WROW);
        } else if (dir < 0) {
          tri([x0, yc - ah, Z], [x0, yc + ah, Z], [x0 - aw, yc, Z], 0, 0, 1, WROW);
          tri([x0, yc - ah, -Z], [x0 - aw, yc, -Z], [x0, yc + ah, -Z], 0, 0, -1, WROW);
        } else {
          const xe = x0 < 0 ? x0 : x1;      // 上箭头画在牌板外端
          tri([xe - 4.6, yc + hh, Z], [xe + 4.6, yc + hh, Z], [xe, yc + hh + 8.5, Z], 0, 0, 1, WROW);
          tri([xe + 4.6, yc + hh, -Z], [xe - 4.6, yc + hh, -Z], [xe, yc + hh + 8.5, -Z], 0, 0, -1, WROW);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx); geo.computeBoundingSphere();
      return geo;
    };
    kit.fpCache = new Map();
    kit.cabinTrailCache = new Map();     // v2.10.2：木屋门前小路几何（按木屋 z + 区块原点缓存，同一区块高低模共用）
    kit.fpGeoFor = (boards, side) => {
      const sd = side < 0 ? -1 : 1;
      const key = sd + "|" + boards.map((b) => b.join(":")).join("|");
      let geo = kit.fpCache.get(key);
      if (!geo) { geo = makeFpGeo(boards, sd); kit.fpCache.set(key, geo); }
      return geo;
    };
  }
  /* —— 小发现 —— */
  kit.pickGlowTex = radialTex(96, [[0, "rgba(255,244,196,.8)"], [0.45, "rgba(255,238,180,.28)"], [1, "rgba(255,236,170,0)"]]);
  kit.geoPick = []; for (let k = 0; k < PICKS.length; k++) kit.geoPick.push(buildPickGeo(k));
  kit.geoPickHalo = new THREE.PlaneGeometry(1, 1);
  kit.matPickHalo = new THREE.MeshBasicMaterial({ map: kit.pickGlowTex, transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
  return kit;
}

/* ------------------------------ 实例桶辅助 ------------------------------ */
const _dummy = new THREE.Object3D();
const _col = new THREE.Color();
const _upV = new THREE.Vector3(0, 1, 0), _tmpN = new THREE.Vector3();
/* 贴地暗斑 / 光晕的实例：按地形坡度倾斜（四元数把 +Y 转到地面法线），坡面上不再被地形切成一半。
   返回 {x,y,z 局部坐标, sx/sy/sz, qn 法线}；size 为圆盘直径。 */
function groundDecal(wx, wz, lx, lz, size, baseY, lift) {
  const e = 6;
  const nx = (groundH(wx - e, wz) - groundH(wx + e, wz)) / (2 * e);
  const nz = (groundH(wx, wz - e) - groundH(wx, wz + e)) / (2 * e);
  const il = 1 / Math.hypot(nx, 1, nz);
  return { x: lx, y: baseY + lift, z: lz, sx: size, sy: 1, sz: size, qn: [nx * il, il, nz * il], c: [255, 255, 255] };
}
function makeInstanced(geo, mat, list, cast, receive) {
  if (!list.length) return null;
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    _dummy.position.set(it.x, it.y, it.z);
    if (it.qn) _dummy.quaternion.setFromUnitVectors(_upV, _tmpN.set(it.qn[0], it.qn[1], it.qn[2]));
    else _dummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
    _dummy.scale.set(it.sx, it.sy, it.sz);
    _dummy.updateMatrix();
    im.setMatrixAt(i, _dummy.matrix);
    const c = it.c;
    _col.setRGB(clamp(c[0], 0, 255) / 255, clamp(c[1], 0, 255) / 255, clamp(c[2], 0, 255) / 255, THREE.SRGBColorSpace);
    im.setColorAt(i, _col);
  }
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.castShadow = !!cast; im.receiveShadow = !!receive;
  im.computeBoundingSphere();
  return im;
}
/* sRGB(0..255) → 线性 查表：instanceColor 存的是线性值（与 THREE.Color.setRGB(..., SRGBColorSpace) 等价） */
const _srgbLin = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  _srgbLin[i] = c <= 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}
/** 密集草毯专用实例填充（v2.6.1）：每实例只绕 Y 旋转 + 统一缩放（sx=sz=sy），直接写矩阵/线性色数组，
 *  省掉 Object3D.updateMatrix 与每实例 Color.setRGB(sRGB) 的 pow 转换——7000 实例的区块从 ~10ms 降到 ~1ms 级 */
function makeDenseInstanced(geo, mat, list) {
  const n = list.length; if (!n) return null;
  const im = new THREE.InstancedMesh(geo, mat, n);
  const mArr = im.instanceMatrix.array;
  im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
  const cArr = im.instanceColor.array;
  for (let i = 0; i < n; i++) {
    const it = list[i], s = it.sy;
    const c = Math.cos(it.ry), sn = Math.sin(it.ry), o = i * 16;
    mArr[o] = c * s; mArr[o + 1] = 0; mArr[o + 2] = -sn * s; mArr[o + 3] = 0;
    mArr[o + 4] = 0; mArr[o + 5] = s; mArr[o + 6] = 0; mArr[o + 7] = 0;
    mArr[o + 8] = sn * s; mArr[o + 9] = 0; mArr[o + 10] = c * s; mArr[o + 11] = 0;
    mArr[o + 12] = it.x; mArr[o + 13] = it.y; mArr[o + 14] = it.z; mArr[o + 15] = 1;
    const col = it.c, ci = i * 3;
    cArr[ci] = _srgbLin[col[0] < 0 ? 0 : col[0] > 255 ? 255 : col[0] | 0];
    cArr[ci + 1] = _srgbLin[col[1] < 0 ? 0 : col[1] > 255 ? 255 : col[1] | 0];
    cArr[ci + 2] = _srgbLin[col[2] < 0 ? 0 : col[2] > 255 ? 255 : col[2] | 0];
  }
  im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true;
  im.castShadow = false; im.receiveShadow = false;
  im.computeBoundingSphere();
  return im;
}
function jit(c, seed, amt) {
  const k = 1 + (seed - 0.5) * amt;
  return [c[0] * k, c[1] * k, c[2] * k];
}

/* ------------------------------ 植被配色：树龄 / 树况 / 换叶变化 ------------------------------
   同一片林子不该是一个绿：小树嫩绿、壮年鲜绿、老树深绿；有的正在换叶（外圈先黄、内里还绿），
   有的整棵金黄 / 橙红，有的半枯发褐；草、蕨、芦苇、灌木也各有青 / 嫩黄 / 枯黄的差别。
   全部由对象自身的 seed（+ 树高/冠幅定树龄）确定性推出：分布、尺寸、数量都不变，只变颜色。 */
const VP = {
  young: [136, 178, 88], fresh: [112, 164, 84], mid: [88, 142, 82], deep: [56, 108, 74],
  blue: [64, 116, 96], olive: [126, 148, 78],
  gold: [228, 182, 72], amber: [212, 144, 58], copper: [192, 114, 66], russet: [178, 96, 62],
  dry: [154, 136, 80], brown: [132, 100, 58], paleGold: [238, 200, 96]
};
const h01 = (seed, k) => { const v = Math.sin(seed * 127.1 + k * 311.7 + 1.37) * 43758.5453; return v - Math.floor(v); };
/** 「林分」色相（0~1，低频起伏，约 300~500 单位一片）：同一片林子里的树大多一起偏绿 / 一起换叶 / 一起金黄，
 *  而不是每棵树随机抽签——否则相邻两棵颜色反差很大、树冠一重叠就像同一棵树被塞了几种颜色。
 *  个体仍保留 ~44% 的随机性：绿林里偶有一棵黄树，金林里也有几棵还绿的，接近现实。 */
const standAt = (x, z) => 0.5 + 0.5 * (0.6 * Math.sin(x * 0.0057 + z * 0.0041 + 1.2) + 0.4 * Math.sin(z * 0.0093 - x * 0.0061 + 0.4));
const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const tintc = (c, r, g, b) => [c[0] * r, c[1] * g, c[2] * b];

/** 阔叶树 4 个叶团（c1 顶主团 / c2 左 / c3 右 / c4 底团）：
 *  ★ v2.5.2：一棵树 = 一个色系。树龄决定嫩绿→深绿；树况决定整棵是绿 / 正换叶（整棵泛黄）/ 金黄 / 红褐 / 枯黄。
 *    4 个叶团只在「明暗」上略有差别（顶团受光稍亮偏暖、底团背光压暗），不再各自用不同的 turn 比例去混绿与黄——
 *    那会让同一棵树上出现两三块明显不同的颜色（黄顶 + 绿左 + 暗绿底），像随便拼上去的。 */
function broadleafColors(seed, h, r, stand) {
  // 树龄：越高越粗越老（0 小树 → 1 老树），叠一点个体差
  const age = clamp(((h - 240) / 130) * 0.55 + ((r - 54) / 30) * 0.45 + (h01(seed, 1) - 0.5) * 0.35, 0, 1);
  // 树况：林分色相 56% + 个体 44%（同片林子一起换叶/金黄，个体仍偶有不同）
  const p = clamp(stand * 0.56 + h01(seed, 2) * 0.44, 0, 1), hue = h01(seed, 3), p4 = h01(seed, 4), p5 = h01(seed, 5), p6 = h01(seed, 6);
  let base = age < 0.5 ? mix(VP.young, VP.fresh, age / 0.5) : mix(VP.fresh, VP.deep, (age - 0.5) / 0.5);
  base = mix(base, hue < 0.5 ? VP.olive : VP.blue, Math.abs(hue - 0.5) * 0.75);
  // 树况：绿 50% / 正换叶 20% / 全金黄 10% / 红褐 7% / 枯黄 7% / 冷深绿 6%
  let turn = 0, tcol = VP.gold, shrink = 1;
  if (p >= 0.94) base = mix(base, VP.blue, 0.65);
  else if (p >= 0.50 && p < 0.70) { turn = 0.58 + p4 * 0.38; tcol = mix(mix(VP.gold, VP.amber, p5), VP.brown, 0.10); }
  else if (p >= 0.70 && p < 0.80) { turn = 1; tcol = mix(VP.gold, VP.amber, p5 * 0.75); }
  else if (p >= 0.80 && p < 0.87) { turn = 1; tcol = mix(VP.copper, VP.russet, p5); }
  else if (p >= 0.87 && p < 0.94) { turn = 0.88 + p5 * 0.10; tcol = mix(VP.dry, VP.brown, p5 * 0.55); shrink = 0.90; }
  // 整棵树的冠色（同一色相），叶团只按受光/背光做同色系明暗与轻微冷暖
  const crown = mix(base, tcol, turn);
  const v = 0.94 + p6 * 0.12;
  const top = tintc(mulc(crown, v), 1.07, 1.06, 0.97);            // 冠顶受光：略亮偏暖
  const side = mulc(crown, 0.97 * v);
  const side2 = mulc(crown, 1.02 * v);
  const low = tintc(mulc(crown, 0.78 * v), 0.98, 1.00, 0.95);     // 底团背光：同色相压暗（不再混入深绿）
  return {
    c1: jit(top, seed, 0.05),
    c2: jit(side, seed, 0.05),
    c3: jit(side2, seed, 0.05),
    c4: jit(low, seed, 0.05),
    cLo2: jit(mulc(crown, 0.91 * v), seed, 0.05),                 // 低 LOD 两团：主色 + 略暗同色
    shrink
  };
}

/** 白桦：浅绿系为主，约 25% 正在转金、10% 整棵金黄、5% 偏深绿的老桦（整棵同色系，侧团只略暗） */
function birchColors(seed, stand) {
  const p = clamp(stand * 0.46 + h01(seed, 11) * 0.54, 0, 1), p2 = h01(seed, 12), p3 = h01(seed, 13);
  let base = mix([152, 182, 106], [132, 170, 96], p2);
  if (p > 0.90) base = mix(base, VP.mid, 0.45);
  let turn = 0, tcol = VP.gold;
  if (p >= 0.55 && p < 0.80) { turn = 0.58 + p3 * 0.36; tcol = mix(VP.gold, VP.amber, p2 * 0.5); }
  else if (p >= 0.80 && p < 0.90) { turn = 1; tcol = mix(VP.gold, VP.paleGold, p3); }
  const crown = mix(base, tcol, turn);
  const v = 0.95 + p3 * 0.09;
  return {
    c1: jit(tintc(mulc(crown, v), 1.05, 1.04, 0.97), seed, 0.07),
    c2: jit(mulc(crown, 0.92 * v), seed, 0.07),
    c3: jit(mulc(crown, v), seed, 0.07)
  };
}

/** 针叶：幼树偏亮绿 → 老树墨绿；混蓝绿云杉 / 橄榄冷杉；极少数枯黄、少数发黄 */
function coniferColors(seed, h) {
  const p = h01(seed, 21), p2 = h01(seed, 22);
  const age = clamp((h - 240) / 130 + (p2 - 0.5) * 0.4, 0, 1);
  let c = mix([88, 134, 94], [44, 86, 68], age);
  c = mix(c, p2 < 0.5 ? [58, 100, 98] : [76, 104, 72], 0.35 + p2 * 0.25);
  if (p > 0.955) c = mix([152, 132, 70], [116, 102, 62], p2);       // 枯黄（虫害/枯死）
  else if (p > 0.90) c = mix(c, [140, 146, 80], 0.55);              // 发黄
  return jit(c, seed, 0.12);
}

/** 灌木：亮/深绿之间变化，约 14% 带秋色（金/铜/干枯）；整丛一个色系，底团只压暗 */
function bushColors(seed, stand) {
  const p = clamp(stand * 0.40 + h01(seed, 31) * 0.60, 0, 1), p2 = h01(seed, 32), p3 = h01(seed, 33);
  let base = mix([104, 152, 92], [74, 126, 80], p2);
  base = mix(base, p3 < 0.5 ? VP.olive : VP.fresh, 0.35);
  let turn = 0, tcol = VP.gold;
  if (p > 0.86) { turn = 0.62 + p2 * 0.34; tcol = mix(VP.gold, VP.copper, p3 * 0.8); }
  else if (p > 0.78) { turn = 0.55 + p3 * 0.30; tcol = VP.dry; }
  const crown = mix(base, tcol, turn);
  return {
    c1: jit(mulc(crown, 1.03), seed, 0.10),
    c2: jit(mulc(crown, 0.90), seed, 0.10),   // 底部/背光
    c3: jit(mulc(crown, 0.99), seed, 0.08)
  };
}

/** 树苗：嫩绿（偏黄的新叶色），两团同色系、仅顶部略亮 */
function saplingColors(seed) {
  const p = h01(seed, 41);
  const base = mix([142, 186, 98], [120, 176, 94], p);
  return { c1: jit(base, seed, 0.08), c2: jit(tintc(mulc(base, 1.06), 1.04, 1.03, 0.97), seed, 0.06) };
}

/** 树荫下的草色压暗偏冷（
@params c 颜色数组 sh 是否在树冠投影内） */
const shadeMix = (c, sh) => (sh ? [c[0] * 0.72, c[1] * 0.82, c[2] * 0.86] : c);

/** 草 / 蕨 / 芦苇的染色（乘在几何顶点色上）：鲜嫩黄绿 / 常绿 / 橄榄暗绿 / 发黄 / 枯草 / 冷深绿 */
function grassTint(seed, dryChance, goldenChance) {
  const p = h01(seed, 51), p2 = h01(seed, 52);
  let t;
  if (p < 0.36) t = [252, 252, 194];
  else if (p < 0.64) t = [240, 246, 228];
  else if (p < 0.82) t = [224, 230, 190];
  else if (p < 0.82 + goldenChance) t = [255, 228, 160];
  else if (p < 0.82 + goldenChance + dryChance) t = [255, 212, 140];
  else t = [204, 228, 236];
  const v = 0.94 + p2 * 0.12;
  return [t[0] * v, t[1] * v, t[2] * v];
}

/** 草色按地貌气候带微调（v2.9.0）：草甸偏暖黄、秋色林偏金褐、针叶林偏冷灰绿 */
function biomeTint(c, z) {
  const md = biomeMeadow(z), au = biomeAutumn(z), cf = biomeConifer(z);
  const LA = landAt(z);
  if (md <= 0.01 && au <= 0.01 && cf <= 0.01 && LA.gorge <= 0.01 && LA.alpine <= 0.01 && LA.basin <= 0.01 && LA.mesa <= 0.01 && LA.dune <= 0.01 && LA.gully <= 0.01) return c;
  let r = c;
  if (md > 0.01) r = mix(r, [255, 236, 166], md * 0.26);
  if (au > 0.01) r = mix(r, [248, 214, 146], au * 0.28);
  if (cf > 0.01) r = mix(r, [196, 206, 168], cf * 0.26);
  // v2.12.0 地貌：宽谷草更嫩绿、高山草偏干黄褐、峡谷崖脚草偏灰黄
  if (LA.basin > 0.01) r = mix(r, [222, 242, 176], LA.basin * 0.20);
  if (LA.alpine > 0.01) r = mix(r, [224, 212, 168], LA.alpine * 0.24);
  if (LA.gorge > 0.01) r = mix(r, [214, 196, 150], LA.gorge * 0.22);
  if (LA.mesa > 0.01) r = mix(r, [236, 222, 164], LA.mesa * 0.18);
  if (LA.dune > 0.01) r = mix(r, [248, 232, 176], LA.dune * 0.36);
  if (LA.gully > 0.01) r = mix(r, [230, 204, 150], LA.gully * 0.30);
  return r;
}

/** 临溪/陡坡一侧的木护栏：每块模块 = 起止木桩 + 上下两道横木（顺着路面走向与坡度），合并成 1 个顶点色网格。
 *  模块由 world.js `fenceModules()` 给出（落差够大才设、避开长椅/路灯/路牌/小发现留缺口）。 */
function buildFenceGeo(mods, ox, oz) {
  const wb = new GeoBuilder(), mb = new GeoBuilder();   // 木料 / 铁钉（分两个材质网格）
  const off = HALF + 4.2;                      // 护栏中心线：路肩外 4.2（碰撞挡在 HALF+2.2，走不到栏杆里）
  const RAIL_Y1 = 23.4, RAIL_Y2 = 11.6;        // 上下横木中心高（相对路面/桩脚地面）
  const putPost = (xw, zw, col, rnd) => {
    const gy = groundH(xw, zw);
    const lx = xw - ox, lz = zw - oz;
    const H = 41.0;
    const rotZ = (rnd() - 0.5) * 0.05, rotX = (rnd() - 0.5) * 0.04;   // 手工木桩的轻微歪斜
    // 埋地/近地受潮发暗的一段 + 地上主段（纹理沿桩身竖纹）
    wb.box(4.1, 15, 4.1, lx, gy + 1.5, lz, mix(col, [82, 88, 66], 0.32), rotZ * 0.5, 0, rotX * 0.5);
    wb.box(3.9, H - 12, 3.9, lx + Math.sin(rotZ) * (H * 0.5), gy + 12 + (H - 12) * 0.5, lz, col, rotZ, 0, rotX);
    // 四棱锥桩帽（削尖的方木顶）
    const cx = lx + Math.sin(rotZ) * H, cz = lz;
    const cap = new THREE.ConeGeometry(3.25, 4.4, 4); cap.rotateY(Math.PI / 4); cap.translate(cx, gy + H + 2.0, cz);
    wb.addGeo(cap, mix(col, [96, 78, 58], 0.32), [0.12, 0.08]);
    return gy;
  };
  for (const m of mods) {
    const rnd = mulberry(((m.k * 2 + (m.side > 0 ? 1 : 0)) * 7919 + 17) >>> 0);
    // 风化木色：暖棕 ↔ 灰褐（老木头日晒雨淋褪色），同一段护栏的两根横木分别随机
    const weather = rnd();
    const postC = mix(mix([158, 126, 94], [126, 98, 72], rnd()), [146, 134, 116], weather * 0.45);
    const railC1 = mix(mix([182, 144, 102], [148, 114, 82], rnd()), [158, 146, 128], weather * 0.35);
    const railC2 = mix(mix([172, 134, 94], [140, 108, 78], rnd()), [150, 138, 120], weather * 0.35);
    const x0 = pathX(m.z0) + m.side * off, x1 = pathX(m.z1) + m.side * off;
    const y0 = groundH(x0, m.z0), y1 = groundH(x1, m.z1);
    putPost(x0, m.z0, postC, rnd);
    if (!m.next) putPost(x1, m.z1, postC, rnd);   // 护栏收尾也补一根桩
    const dx = x1 - x0, dz = m.z1 - m.z0, hl = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz), pitch = -Math.atan2(y1 - y0, hl);
    const mx = (x0 + x1) / 2 - ox, mz = (m.z0 + m.z1) / 2 - oz, my = (y0 + y1) / 2;
    // 上横木（略宽厚）+ 下横木，顺坡度倾斜；两端各伸出桩外 1.3
    wb.box(2.1, 5.0, hl + 2.6, mx, my + RAIL_Y1, mz, railC1, 0, yaw, pitch);
    wb.box(1.9, 4.3, hl + 2.6, mx, my + RAIL_Y2, mz, railC2, 0, yaw, pitch);
    // 铁钉帽（朝护栏外侧，钉在每根桩的两道横木处）
    const oX = m.side * 2.35;   // 桩外侧偏移（沿 ±x 近似）
    const bolt = (gw, bz, gyB) => {
      const g = new THREE.CylinderGeometry(1.25, 1.4, 0.9, 8); g.rotateZ(Math.PI / 2);
      g.translate(gw - ox + oX, gyB + 0.55, bz - oz);
      mb.addGeo(g, 0x3a403d, [0.06, 0.02]);
    };
    bolt(x0, m.z0, y0 + RAIL_Y1); bolt(x0, m.z0, y0 + RAIL_Y2);
    if (!m.next) { bolt(x1, m.z1, y1 + RAIL_Y1); bolt(x1, m.z1, y1 + RAIL_Y2); }
  }
  return { wood: wb.build(), metal: mb.p.length ? mb.build() : null };
}

/** 木屋门前小路（v2.10.2）：从路缘到木屋门口的一条土路（贴地三角带 + 零星踏石），matProp 顶点色（flatShading）。
 *  中线由 world.js `cabinTrailAt(c,t)` 给出（微弯），横断面 3 列（左/中/右）各按 `terrainSurfH` 贴地并抬高 0.3~0.5；
 *  路中踩得浅亮（暖土色）、路缘渐暗偏草绿、带低频深浅斑；每 0.16 段嵌一块扁平踏石（icosahedron 压扁）。
 *  返回局部坐标（减 ox,oz）的 BufferGeometry，挂在区块 grp 下。 */
function buildCabinTrail(o, ox, oz) {
  const rnd = mulberry(((o.z * 7919 + 101) >>> 0));     // 固定种子：两处木屋各一条、每次重建一致
  const N = 22, pos = [], col = [];
  const C_MID = [192, 184, 164], C_MID2 = [172, 165, 146], C_MIDW = [150, 145, 128];   // 碎石/砾土床：浅暖灰
  const C_EDGE = [136, 130, 108], C_EDGE2 = [122, 118, 96];
  const halfW = (t) => (t < 0.05 ? 15 : 11.5 + 2.0 * Math.sin(t * Math.PI * 2.3 + 0.7));   // 路缘口略宽
  const rows = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, a = cabinTrailAt(o, t), b = cabinTrailAt(o, t + 0.02), b0 = cabinTrailAt(o, t - 0.02);
    let tx = b.x - b0.x, tz = b.z - b0.z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    const nx = -tz, nz = tx;
    const h1 = Math.abs(Math.sin(i * 12.9898 + o.z * 0.001) * 43758.5453) % 1;
    const h2 = Math.abs(Math.sin(i * 7.233 + 1.7 + o.z * 0.002) * 24634.63) % 1;
    const h3 = Math.abs(Math.sin(i * 3.71 + 2.9) * 18371.17) % 1;
    const w = halfW(t);
    const wL = w * (0.86 + 0.26 * h1), wR = w * (0.86 + 0.26 * h2);
    const m1 = mix(C_MID, C_MID2, h3), m2 = h3 < 0.22 ? mix(m1, C_MIDW, 0.5) : m1;
    const eL = mix(C_EDGE, C_EDGE2, h1), eR = mix(C_EDGE, C_EDGE2, h2);
    const cols = [[-wL, eL, 0.34], [0, m2, 0.46], [wR, eR, 0.34]];
    const row = [];
    for (const [k, c, lift] of cols) {
      const wx = a.x + nx * k, wz = a.z + nz * k;
      row.push([wx - ox, terrainSurfH(wx, wz) + lift, wz - oz, colLin(c[0], c[1], c[2])]);
    }
    rows.push(row);
  }
  const tri = (p0, p1, p2) => { pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]); col.push(...p0[3], ...p1[3], ...p2[3]); };
  for (let i = 0; i < N; i++) {
    const A = rows[i], B = rows[i + 1];
    for (let c = 0; c < 2; c++) {           // 左条带（L→M）与右条带（M→R）：逆时针朝上
      tri(A[c], A[c + 1], B[c + 1]); tri(A[c], B[c + 1], B[c]);
    }
  }
  // 石子：把压扁的 icosahedron 顶点变换后直接并进同一网格（非索引三角）
  const putStone = (arr, cxw, czw, sx, sy, sz, yaw, c, lift) => {
    const gy = terrainSurfH(cxw, czw) + lift;
    const cy = Math.cos(yaw), sn = Math.sin(yaw), cc = colLin(c[0], c[1], c[2]);
    for (let i = 0; i < arr.length; i += 9) {
      const t3 = [];
      for (let q = 0; q < 3; q++) {
        const vx = arr[i + q * 3] * sx, vy = arr[i + q * 3 + 1] * sy, vz = arr[i + q * 3 + 2] * sz;
        t3.push([cxw + vx * cy + vz * sn - ox, gy + vy, czw - vx * sn + vz * cy - oz, cc]);
      }
      tri(t3[0], t3[1], t3[2]);
    }
  };
  // ① 小石子（v2.10.3 反馈：小路改成「小石子路」）：沿路 ~140 颗小卵石（icosa detail0，20 面；半径 1.1~3.4、压扁半埋）
  const g0 = new THREE.IcosahedronGeometry(1, 0);
  const sp0 = g0.attributes.position.array;
  const pal = [[190, 184, 170], [172, 168, 156], [156, 152, 142], [202, 194, 176], [162, 154, 138], [142, 140, 132], [180, 170, 148]];
  const NP = 140;
  for (let k = 0; k < NP; k++) {
    const t = 0.02 + (k + rnd()) / NP * 0.96;
    const a = cabinTrailAt(o, t), w = halfW(t);
    const lat = (rnd() * 2 - 1) * w * 0.88;
    const r = 1.1 + Math.pow(rnd(), 1.5) * 2.3;
    const base = pal[Math.floor(rnd() * pal.length)];
    const c = mix(base, [118, 112, 98], rnd() * 0.22);
    putStone(sp0, a.x, a.z + lat, r * (0.9 + 0.35 * rnd()), r * (0.42 + 0.22 * rnd()), r * (0.8 + 0.3 * rnd()), rnd() * TAU, c, 0.44);
  }
  g0.dispose();
  // ② 稍大的扁平踏石 8 块（沿路错落、偏中线两侧 ±4 内，不排成一条直线；留出缝隙露出砾土与小石子）
  const g1 = new THREE.IcosahedronGeometry(1, 1);
  const sp1 = g1.attributes.position.array;
  for (let k = 0; k < 8; k++) {
    const t = 0.09 + (k + 0.4 * (rnd() - 0.5)) / 8 * 0.84;
    const a = cabinTrailAt(o, t);
    const lat = (rnd() * 2 - 1) * 4.0;
    const sx = 5.2 + rnd() * 2.8, sz = 4.2 + rnd() * 2.4, sy = 1.5 + rnd() * 0.9;
    const c = mix([178, 172, 158], [150, 144, 132], rnd());
    putStone(sp1, a.x, a.z + lat, sx, sy, sz, rnd() * TAU, c, 0.55);
  }
  g1.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------ 区块管理 ------------------------------ */
const C_TRUNK = [128, 98, 68];
const C_ROCK = [166, 162, 150];
const C_FLOWER = [[246, 215, 107], [242, 169, 189], [233, 236, 247]];
const C_STEM = [86, 138, 78];

export class Vegetation {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.kit = createKit();
    this.isPicked = opts.isPicked || (() => false);
    this.group = new THREE.Group(); this.group.name = "veg";
    scene.add(this.group);
    this.chunks = new Map();
    this._lodQ = new Set();
    /* 待建区块队列（v2.5.6）：跨区块边界时远端一次会缺 7 块高模，一帧同步建完实测 27ms 卡顿；
       改为排队每帧最多建 2 块（补的最远端在雾里，晚几帧出现看不出来）。传送/首帧（缺很多）仍当帧补齐。 */
    this._bldQ = new Map();
    this.buildPerFrame = 2;
    /* 密草层分帧生成队列（v2.6.1）：每块 120×120 格逐格求密度/落点，一次建完整块 ~10ms 会让跨区块时卡顿；
       拆成每帧最多 denseRowsPerFrame 行（≈1~2ms/帧），生成完才挂到区块上。*/
    this._denseQ = [];
    this.denseRowsPerFrame = 20;
    this._flushDense = false;
    this.radius = opts.radius || 2;
    /* LOD 分界（v2.6.2）：内圈 3×3 高模，外圈低模（桌面/触屏统一）；低模 → 高模 不再硬切，
       由「8×8 Bayer 抖动淡化」两段完成：新模先渐显（fadeDur 0.55s），显完后旧模再渐隐（见 _switchLod / fadeDecor）。
       这样既拿回外圈 28 块低模的性能，又不会看到树「啪」地换成高模。 */
    this.hiR = 1;
    this.fadeDur = 0.55;            // 单相时长（秒）：新模抖动渐显 0.55s → 完全显出来后旧模再抖动渐隐 0.55s
    this._fades = [];               // 正在过渡的网格：{ obj, base, mat, set, dispose, from, to, cur, t0, dur, done }
    this._now = 0;                  // update 传入的动画时间（秒），给异步完成（密草层）的淡入用
    this.stats = { chunks: 0, instances: 0, lod: { hi: 0, lo: 0 } };
  }

  _chunkKey(cx, cz) { return cx + "," + cz; }

  _buildChunk(cx, cz, hi = true, far = false) {
    const K = this.kit;
    // 近处 3×3 区块：全细节（高模叶团 + 草/花/蕨/树苗/接触阴影/灌木花点）；
    // 外圈区块：低模几何 + 只保留主干可见元素（树/灌丛/芦苇/石头），大幅减少三角面与 draw call；
    // far（v2.7.0，视野锥远景块）：在雾里 2000+ 单位外，再省掉小发现（含光晕）、芦苇、石头 —— 每块少 ~2~6 个 draw call。
    const G = hi ? K : {
      geoCanopy: K.geoCanopyLow, geoBush: K.geoBushLow, geoConifer: K.geoConiferLow,
      geoTrunk: K.geoTrunkLow, geoRock: K.geoRockLow
    };
    const ox = cx * VEG, oz = cz * VEG;
    const grp = new THREE.Group(); grp.position.set(ox, 0, oz);
    const trunks = [], birches = [], canopies = [], conifers = [], bushes = [], tufts = [], blooms = [], stems = [], petals = [], centers = [], reeds = [], ferns = [], rocks = [], aos = [];
    const logs = [], stumps = [], cairns = [], birdhouses = [], milestones = [];   // 布景小物件（v2.9.2，仅高模近景区块）
    const haybales = [], scarecrows = [];   // 草甸田园（v2.10.0，仅高模近景区块）
    const picks = [];

    // 树冠投影（给草/蕨/花做“向阳 / 树荫”分布与色调）：收本区块及外圈一格的树。
    // 低模区块不生成草/蕨/花/树苗（下面直接跳过），不需要树荫表——v2.7.0 起低模跳过这 16 个生成区块的扫描与闭包，流式建块更快
    let inShade;
    if (hi) {
      const shadeTrees = [];
      for (let j = -1; j <= 2; j++) for (let i = -1; i <= 2; i++) {
        for (const o of getGenChunk(cx * 2 + i, cz * 2 + j).objs) {
          if (o.t === "tree") { const rr = o.r * 0.86; shadeTrees.push({ x: o.x, z: o.z, r2: rr * rr }); }
        }
      }
      inShade = (x, z) => {
        for (let i = 0; i < shadeTrees.length; i++) {
          const t = shadeTrees[i], dx = x - t.x, dz = z - t.z;
          if (dx * dx + dz * dz < t.r2) return true;
        }
        return false;
      };
    } else inShade = () => false;
    // 树荫下的草更少、更暗更冷（向阳处保持鲜嫩/偏黄）

    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const cell = getGenChunk(cx * 2 + i, cz * 2 + j);
      for (const o of cell.objs) {
        if (!hi && (o.t === "tuft" || o.t === "flower" || o.t === "sapling" || o.t === "fern"
          || o.t === "log" || o.t === "stump" || o.t === "cairn" || o.t === "birdhouse" || o.t === "milestone")) continue;
        if (far && (o.t === "pick" || o.t === "reed" || o.t === "rock")) continue;   // 远景雾里看不见的小件
        const lx = o.x - ox, lz = o.z - oz;
        // 用与地形网格一致的插值高度：远离道路的列间距很大，直接 groundH 会让坡上的植被浮空/陷地
        const gy = terrainSurfH(o.x, o.z);
        const seed = o.seed || 0;
        switch (o.t) {
          case "tree": {
            const h = o.h, r = o.r;
            if (hi) aos.push(groundDecal(o.x, o.z, lx, lz, r * 1.7, gy, 1.25));
            // 三种树形：白桦（细高、浅干）/ 针叶冷杉 / 阔叶。
            // v2.9.0：树种比例随地貌气候带变化（针叶林段针叶比例高、秋色林/河岸段白桦多、草甸树稀），
            // 并用 biomeAutumn 抬整片林的「换叶/金黄」树况 → 秋色林一眼能看出来；在混交林段与原比例基本一致。
            const bmd = biomeMeadow(o.z), bau = biomeAutumn(o.z), bcf = biomeConifer(o.z), brn = riverNear(o.z);
            const pCon = clamp(0.28 + 0.50 * bcf - 0.18 * bau - 0.12 * bmd, 0.04, 0.86);
            const pBirch = clamp(0.15 + 0.12 * bau - 0.06 * bcf + 0.10 * brn, 0.03, 0.34);
            const species = seed < pBirch ? 0 : seed > 1 - pCon ? 1 : 2;
            const stand = Math.min(1, standAt(o.x, o.z) + 0.55 * bau);
            if (species === 1) {
              // 树干往上伸长一点点（v2.7.0 起；v2.8.1 校正长度）：原来只到 0.58h，低模三层伞裙之间的缝里露出天空、上层树冠像悬空。
              // 只需高过顶层伞裙底缘（低模 0.59h、高模 0.66h）就能遮住层间缝并藏进顶层锥体内部；0.84h 伸过头了——
              // 低模顶层内锥在 0.84h 处半径 ≈0.067r，正好等于树干顶端半径（0.56×0.12r），细树干会从顶尖一侧戳出来。
              // 取 0.72h：顶端处顶层锥半径仍有 ≈0.11~0.14r（≥1.6× 树干半径），完全藏在锥内，同时覆盖全部层缝。高模层密，外观不变。
              const w = clamp(r * 0.12, 2.4, 15), th = h * 0.72;
              trunks.push({ x: lx, y: gy, z: lz, sx: w, sy: th, sz: w, ry: seed * 3, c: jit(mix([98, 78, 60], [114, 92, 72], h01(seed, 7)), seed, 0.14) });
              const dk = 0.9 + seed * 0.16;
              // 针叶整棵一个实例：伞裙自带深浅叶色与受光面
              conifers.push({ x: lx, y: gy, z: lz, sx: r * 0.74 * dk, sy: h, sz: r * 0.74 * dk, ry: seed * 6, c: coniferColors(seed, h) });
            } else if (species === 0) {
              const w = clamp(r * 0.060, 1.5, 5.2), th = h * 0.72;   // 白桦细高：树干比阔叶细一半
              birches.push({ x: lx, y: gy, z: lz, sx: w, sy: th, sz: w, ry: seed * 3, c: jit([255, 250, 238], seed, 0.08) });
              const dk = 0.88 + seed * 0.2, zj = (seed - 0.5) * r * 0.28;
              const bc = birchColors(seed, stand);
              const c1 = bc.c1, c2 = bc.c2, c3 = bc.c3;
              if (hi) canopies.push(
                { x: lx, y: gy + h * 0.82, z: lz + zj * 0.30, sx: r * 0.55 * dk, sy: r * 0.70 * dk, sz: r * 0.52 * dk, ry: seed * 6, c: c1 },
                { x: lx - r * 0.27, y: gy + h * 0.74, z: lz - r * 0.12 + zj * 0.5, sx: r * 0.39 * dk, sy: r * 0.47 * dk, sz: r * 0.37 * dk, ry: seed * 6, c: c2 },
                { x: lx + r * 0.31, y: gy + h * 0.77, z: lz + r * 0.16 - zj * 0.4, sx: r * 0.36 * dk, sy: r * 0.43 * dk, sz: r * 0.35 * dk, ry: seed * 6, c: c2 },
                { x: lx - r * 0.04, y: gy + h * 0.92, z: lz + zj * 0.30, sx: r * 0.33 * dk, sy: r * 0.36 * dk, sz: r * 0.32 * dk, ry: seed * 6, c: c3 }
              );
              else canopies.push(
                { x: lx, y: gy + h * 0.83, z: lz + zj * 0.3, sx: r * 0.64 * dk, sy: r * 0.80 * dk, sz: r * 0.60 * dk, ry: seed * 6, c: c1 },
                { x: lx + r * 0.30, y: gy + h * 0.90, z: lz - r * 0.12, sx: r * 0.44 * dk, sy: r * 0.52 * dk, sz: r * 0.42 * dk, ry: seed * 6, c: c3 }
              );
            } else {
              const w = clamp(r * 0.15, 3, 20), th = Math.max(h * 0.3, h * 0.66 - r * 0.45);
              const cy = h * 0.66, ry = r * 0.86;
              trunks.push({ x: lx, y: gy, z: lz, sx: w * 0.62, sy: th, sz: w * 0.62, ry: seed * 3, c: jit(mix(C_TRUNK, [114, 88, 66], h01(seed, 7)), seed, 0.16) });
              const lc = broadleafColors(seed, h, r, stand);
              const dk = (0.9 + seed * 0.2) * lc.shrink, zj = (seed - 0.5) * r * 0.34;
              if (hi) canopies.push(
                { x: lx - w * 0.2, y: gy + cy + ry * 0.18, z: lz + zj, sx: r * 0.70 * dk, sy: ry * 0.75 * dk, sz: r * 0.67 * dk, ry: seed * 6, c: lc.c1 },
                { x: lx - r * 0.40, y: gy + cy - ry * 0.20, z: lz - r * 0.24 + zj * 0.5, sx: r * 0.51 * dk, sy: ry * 0.50 * dk, sz: r * 0.53 * dk, ry: seed * 6, c: lc.c2 },
                { x: lx + r * 0.44, y: gy + cy - ry * 0.04, z: lz + r * 0.26 - zj * 0.4, sx: r * 0.49 * dk, sy: ry * 0.46 * dk, sz: r * 0.48 * dk, ry: seed * 6, c: lc.c3 },
                { x: lx - r * 0.10, y: gy + cy - ry * 0.54, z: lz + zj * 0.3, sx: r * 0.40 * dk, sy: ry * 0.33 * dk, sz: r * 0.38 * dk, ry: seed * 6, c: lc.c4 }
              );
              else canopies.push(
                { x: lx - w * 0.2, y: gy + cy + ry * 0.14, z: lz + zj, sx: r * 0.78 * dk, sy: ry * 0.83 * dk, sz: r * 0.75 * dk, ry: seed * 6, c: lc.c1 },
                { x: lx + r * 0.36, y: gy + cy - ry * 0.24, z: lz - r * 0.22, sx: r * 0.56 * dk, sy: ry * 0.50 * dk, sz: r * 0.56 * dk, ry: seed * 6, c: lc.cLo2 }
              );
            }
            break;
          }
          case "bush": {
            const r = 26 * o.s;
            const bc = bushColors(seed, Math.min(1, standAt(o.x, o.z) + 0.35 * biomeAutumn(o.z)));
            const c1 = bc.c1, c2 = bc.c2, c3 = bc.c3;
            if (hi) {
              aos.push(groundDecal(o.x, o.z, lx, lz, r * 2.0, gy, 1.25));
              bushes.push(
                { x: lx - r * 0.42, y: gy + r * 0.40, z: lz, sx: r * 0.58, sy: r * 0.50, sz: r * 0.58, ry: seed * 6, c: c1 },
                { x: lx + r * 0.36, y: gy + r * 0.34, z: lz + r * 0.12, sx: r * 0.53, sy: r * 0.45, sz: r * 0.53, ry: seed * 6, c: c2 },
                { x: lx - r * 0.02, y: gy + r * 0.74, z: lz - r * 0.06, sx: r * 0.52, sy: r * 0.44, sz: r * 0.52, ry: seed * 6, c: c3 }
              );
              // 灌木上的小野花点缀：按 seed 分色（粉 / 白 / 黄）
              const bcol = seed < 0.34 ? [238, 162, 150] : seed < 0.62 ? [248, 244, 232] : [248, 222, 134];
              blooms.push(
                { x: lx - r * 0.26, y: gy + r * 0.62, z: lz + r * 0.50, sx: 2.5, sy: 2.5, sz: 2.5, c: bcol },
                { x: lx + r * 0.28, y: gy + r * 0.84, z: lz + r * 0.40, sx: 2.3, sy: 2.3, sz: 2.3, c: mix(bcol, [255, 255, 255], 0.16) },
                { x: lx + r * 0.06, y: gy + r * 0.60, z: lz + r * 0.58, sx: 2.1, sy: 2.1, sz: 2.1, c: bcol }
              );
            } else {
              bushes.push(
                { x: lx - r * 0.34, y: gy + r * 0.38, z: lz, sx: r * 0.64, sy: r * 0.55, sz: r * 0.64, ry: seed * 6, c: c1 },
                { x: lx + r * 0.30, y: gy + r * 0.34, z: lz + r * 0.10, sx: r * 0.58, sy: r * 0.50, sz: r * 0.58, ry: seed * 6, c: c3 }
              );
            }
            break;
          }
          case "sapling": {
            const h = 54 * o.s;
            aos.push(groundDecal(o.x, o.z, lx, lz, 40 * o.s, gy, 1.15));
            trunks.push({ x: lx, y: gy, z: lz, sx: 1.35, sy: h * 0.7, sz: 1.35, ry: seed * 3, c: jit([122, 102, 74], seed, 0.15) });
            const sc = saplingColors(seed);   // 树苗：嫩绿
            canopies.push(
              { x: lx, y: gy + h * 0.94, z: lz, sx: 12 * o.s, sy: 14 * o.s, sz: 12 * o.s, ry: seed * 6, c: sc.c1 },
              { x: lx - 3.4, y: gy + h * 1.06, z: lz + 2.6, sx: 7.6 * o.s, sy: 8.4 * o.s, sz: 7.6 * o.s, ry: seed * 6, c: sc.c2 }
            );
            break;
          }
          case "tuft": {
            // 草喜欢阳光：树冠下只留约 1/3，且颜色更暗更冷
            const sh = inShade(o.x, o.z);
            if (sh && h01(seed, 61) > 0.36) break;
            const k = 0.7 + o.s * 0.8;
            tufts.push({ x: lx, y: gy, z: lz, sx: 15, sy: 15 * k, sz: 15, ry: seed * TAU, c: jit(shadeMix(biomeTint(grassTint(seed, 0.10, 0.08), o.z), sh), seed, 0.14) });
            break;
          }
          case "flower": {
            // 野花向阳：树荫下只留不到一半
            if (inShade(o.x, o.z) && h01(seed, 63) < 0.55) break;
            const sh = 15 * o.s;
            const fcol = jit(C_FLOWER[o.c || 0], seed, 0.1);
            stems.push({ x: lx, y: gy, z: lz, sx: 1.15, sy: sh, sz: 1.15, ry: seed * 3, c: mix(C_STEM, [116, 156, 88], seed * 0.4) });
            const ps = 3.7 + o.s * 1.1;
            petals.push({ x: lx, y: gy + sh + 0.3, z: lz, sx: ps, sy: ps * 0.86, sz: ps, ry: seed * TAU, rx: (seed - 0.5) * 0.28, c: fcol });
            centers.push({ x: lx, y: gy + sh + 0.3 + ps * 0.14, z: lz, sx: 1.25, sy: 1.0, sz: 1.25, ry: seed * 6, c: jit([250, 204, 96], seed, 0.12) });
            break;
          }
          case "reed": {
            const h = 46 * o.s;
            reeds.push({ x: lx, y: gy, z: lz, sx: h * 0.82, sy: h, sz: h * 0.82, ry: seed * TAU, c: jit(grassTint(seed, 0.26, 0.24), seed, 0.10) });
            break;
          }
          case "fern": {
            // 蕨喜阴湿：树荫下都留，向阳处只留约一半
            const sh = inShade(o.x, o.z);
            if (!sh && h01(seed, 62) < 0.45) break;
            const r = 15 * o.s;
            ferns.push({ x: lx, y: gy, z: lz, sx: r, sy: r * 1.05, sz: r, ry: seed * TAU, c: jit(shadeMix(grassTint(seed, 0.18, 0.16), sh), seed, 0.08) });
            break;
          }
          case "rock": {
            const r = 17 * o.s;
            if (hi) aos.push(groundDecal(o.x, o.z, lx, lz, r * 1.9, gy, 1.05));
            let rc = jit(C_ROCK, seed, 0.16);
            if (seed > 0.42) rc = mix(rc, [104, 132, 100], 0.42 * (seed - 0.42) / 0.58);   // 部分石头带苔绿
            rocks.push({ x: lx, y: gy + r * 0.26, z: lz, sx: r, sy: r * 0.72, sz: r * 0.86, ry: seed * TAU, rx: (seed - 0.5) * 0.3, c: rc });
            break;
          }
          case "log": {
            if (!hi) break;
            const sc = o.s || 1;
            logs.push({ x: lx, y: gy + 0.4, z: lz, sx: sc, sy: sc, sz: sc, ry: seed * TAU, c: jit([255, 249, 238], seed, 0.12) });
            break;
          }
          case "stump": {
            if (!hi) break;
            const sc = o.s || 1;
            stumps.push({ x: lx, y: gy - 0.4, z: lz, sx: sc, sy: sc, sz: sc, ry: seed * TAU, c: jit([255, 250, 240], seed, 0.12) });
            break;
          }
          case "cairn": {
            if (!hi) break;
            const sc = o.s || 1;
            cairns.push({ x: lx, y: gy - 0.3, z: lz, sx: sc, sy: sc, sz: sc, ry: seed * TAU, c: jit([255, 252, 246], seed, 0.10) });
            break;
          }
          case "birdhouse": {
            if (!hi) break;
            const sc = o.s || 1;
            birdhouses.push({ x: lx, y: gy - 0.5, z: lz, sx: sc, sy: sc, sz: sc, ry: seed * TAU, rx: (seed - 0.5) * 0.05, rz: (h01(seed, 71) - 0.5) * 0.05, c: jit([255, 250, 242], seed, 0.10) });
            break;
          }
          case "milestone": {
            if (!hi) break;
            milestones.push({ x: lx, y: gy - 0.6, z: lz, sx: 1, sy: 1, sz: 1, ry: -o.side * Math.PI / 2 + (seed - 0.5) * 0.12, rz: (seed - 0.5) * 0.035, c: [255, 252, 244] });
            break;
          }
          /* —— v2.10.0 沿途地标 / 小景 —— */
          case "haybale": {
            if (!hi) break;
            const sc = o.s || 1;
            haybales.push({ x: lx, y: gy - 0.4, z: lz, sx: sc, sy: sc, sz: sc, ry: seed * TAU, c: jit([255, 250, 236], seed, 0.10) });
            break;
          }
          case "scarecrow": {
            if (!hi) break;
            const sc = o.s || 1;
            // 稻草人背对公路、面朝草场深处（不再盯着路面），再加一点随机偏转（±37°，始终背向路）
            // ★ 本地正面朝 +z：绕 Y 转 ry 后正面 = (sin ry, 0, cos ry)；sd=+1（在路右侧）要朝 +x → ry=+π/2
            const fsd = o.x >= pathX(o.z) ? 1 : -1;
            scarecrows.push({ x: lx, y: gy - 0.4, z: lz, sx: sc, sy: sc, sz: sc, ry: fsd * Math.PI / 2 + (seed - 0.5) * 1.3, c: [255, 251, 242] });
            break;
          }
          case "picnic": {
            if (!hi) break;
            const m = new THREE.Mesh(K.geoPicnic, K.matWood);
            m.position.set(lx, gy - 0.2, lz); m.rotation.y = o.a || 0; m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            break;
          }
          case "fingerpost": {
            if (!hi) break;
            // v2.10.2：牌面顺路横置（垂直于路面走向，不再垂直路面「横在路上」）；几何按侧别决定直行牌往哪边伸
            const m = new THREE.Mesh(K.fpGeoFor(o.boards || [], o.side), K.matSign);
            const tx = (pathX(o.z + 24) - pathX(o.z - 24)) / 48;      // 路面走向 dx/dz
            m.position.set(lx, gy - 1.4, lz); m.rotation.y = Math.atan(tx) + (seed - 0.5) * 0.14;
            grp.add(m);
            break;
          }
          case "cabin": {
            const m = new THREE.Mesh(K.geoCabin, K.matWood);
            m.position.set(lx, gy - 3.5, lz); m.rotation.y = o.a || 0; m.castShadow = true; m.receiveShadow = true;   // 基座底 = gy-28（盖住坡地起伏），石基露出 ~0.3m
            grp.add(m);
            // v2.10.2：门前小路（路缘 → 门口的土路 + 踏石，贴地形；同一区块两种 LOD 共用一份缓存几何）
            const tk = o.z + ":" + ox + ":" + oz;
            let tg = K.cabinTrailCache.get(tk);
            if (!tg) { tg = buildCabinTrail(o, ox, oz); K.cabinTrailCache.set(tk, tg); }
            const tm = new THREE.Mesh(tg, K.matProp);
            tm.receiveShadow = true;
            grp.add(tm);
            break;
          }
          case "pier": {
            const m = new THREE.Mesh(K.geoPier, K.matWood);
            m.position.set(lx, riverSurf(o.z) + 9, lz); m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            break;
          }
          case "bridge": {
            // 木桥跨冲沟（v2.13.1）：位置 = 桥位路中线；高度基准 = 桥中心路面高 o.y（几何本地 y=0）；朝路面走向摆
            const ry = Math.atan((pathX(o.z + 40) - pathX(o.z - 40)) / 80);
            const mw = new THREE.Mesh(K.geoBridge, K.matWood);
            mw.position.set(lx, o.y, lz); mw.rotation.y = ry; mw.castShadow = true; mw.receiveShadow = true;
            grp.add(mw);
            const ms = new THREE.Mesh(K.geoBridgeStone, K.matStone);
            ms.position.set(lx, o.y, lz); ms.rotation.y = ry; ms.castShadow = true; ms.receiveShadow = true;
            grp.add(ms);
            if (K.geoBridgeMetal) {
              const mm = new THREE.Mesh(K.geoBridgeMetal, K.matMetal);
              mm.position.set(lx, o.y, lz); mm.rotation.y = ry;
              grp.add(mm);
            }
            break;
          }
          case "steps": {
            const m = new THREE.Mesh(K.geoSteps, K.matStone);
            m.position.set(lx, creekSurf(o.z) + 1.1, lz); m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            break;
          }
          case "lamp": {
            const g = new THREE.Group();
            const dirW = -o.side;
            g.position.set(lx, gy, lz);
            g.rotation.y = dirW > 0 ? 0 : Math.PI;
            const pole = new THREE.Mesh(K.geoLamp, K.matMetal); pole.castShadow = true;
            const head = new THREE.Mesh(K.geoLampHead, K.matLampHead);
            const glow = new THREE.Sprite(K.matLampGlow); glow.position.set(26, 151.2, 0); glow.scale.setScalar(150);
            /* 地面光斑（v2.5.6 重做）：原来是一块平面正方形挂在 y=1.4，坡地上半边会被地形 depth 挡掉（硬直线切掉半边光）。
               现在改成贴地圆盘网格：逐顶点按地形高度抬高 1.5，坡上也是一整片完整柔光；UV 用环形映射（圆边 = 径向渐变外缘 0）。 */
            {
              const R0 = 132, rings = 5, seg = 16, k = g.rotation.y === 0 ? 1 : -1;
              const pos = [], uvs = [], idx = [];
              const pushV = (vx, dz) => {
                const wy = terrainSurfH(ox + lx + k * vx, oz + lz + k * dz) - gy + 1.5;
                pos.push(vx, wy, dz); uvs.push(0.5 + (vx - 26) / (2 * R0), 0.5 + dz / (2 * R0));
                return pos.length / 3 - 1;
              };
              const c0 = pushV(26, 0);
              const ringStart = [];
              for (let r = 1; r <= rings; r++) {
                const rr = (R0 * r) / rings;
                ringStart.push(pos.length / 3);
                for (let s = 0; s < seg; s++) {
                  const a = (s / seg) * TAU;
                  pushV(26 + Math.cos(a) * rr, Math.sin(a) * rr);
                }
              }
              for (let s = 0; s < seg; s++) idx.push(c0, ringStart[0] + s, ringStart[0] + ((s + 1) % seg));
              for (let r = 1; r < rings; r++) {
                const a0 = ringStart[r - 1], b0 = ringStart[r];
                for (let s = 0; s < seg; s++) {
                  const s1 = (s + 1) % seg;
                  idx.push(a0 + s, b0 + s, b0 + s1, a0 + s, b0 + s1, a0 + s1);
                }
              }
              const pg = new THREE.BufferGeometry();
              pg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
              pg.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
              pg.setIndex(idx);
              g.add(new THREE.Mesh(pg, K.matLampPool));
            }
            g.add(pole, head, glow);
            grp.add(g);
            break;
          }
          case "bench": {
            // 木料 + 铸铁两个网格（共用同一位置/朝向）；本地 +z 是椅子正面：旋转 o.a 后正好朝向路面
            const m = new THREE.Mesh(K.geoBench, K.matWood);
            m.position.set(lx, gy, lz); m.rotation.y = o.a; m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            const mf = new THREE.Mesh(K.geoBenchMetal, K.matMetal);
            mf.position.set(lx, gy, lz); mf.rotation.y = o.a; mf.castShadow = true; mf.receiveShadow = true;
            grp.add(mf);
            break;
          }
          case "sign": {
            const m = new THREE.Mesh(K.geoSign, K.matWood);
            m.position.set(lx, gy, lz); m.rotation.y = -o.side * Math.PI / 2; m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            break;
          }
          case "pick": {
            const g = new THREE.Group();
            const model = new THREE.Mesh(K.geoPick[o.k], K.matProp);
            model.castShadow = true;
            g.add(model);
            g.position.set(lx, gy + 0.5, lz);
            g.rotation.y = seed * TAU;
            g.visible = !this.isPicked(o.id);
            grp.add(g);
            // 地面光晕（v2.5.6）：贴地圆盘（逐顶点按地形高度抬 0.9），不再是一块被坡地切掉一半的平板；
            // 挂在 grp 上而不是拾取物组里，不跟着模型的偏航旋转/上下呼吸
            const HR = 15, hp = [0, terrainSurfH(o.x, o.z) + 0.9, 0], hu = [0.5, 0.5], hi2 = [];
            for (let q = 0; q < 10; q++) {
              const a = (q / 10) * TAU, dx = Math.cos(a) * HR, dz = Math.sin(a) * HR;
              hp.push(dx, terrainSurfH(o.x + dx, o.z + dz) + 0.9, dz);
              hu.push(0.5 + dx / (2 * HR), 0.5 + dz / (2 * HR));
            }
            for (let q = 0; q < 10; q++) hi2.push(0, 1 + q, 1 + ((q + 1) % 10));
            const hgeo = new THREE.BufferGeometry();
            hgeo.setAttribute("position", new THREE.Float32BufferAttribute(hp, 3));
            hgeo.setAttribute("uv", new THREE.Float32BufferAttribute(hu, 2));
            hgeo.setIndex(hi2);
            const halo = new THREE.Mesh(hgeo, K.matPickHalo);
            halo.position.set(lx, 0, lz); halo.renderOrder = 1; halo.visible = g.visible;
            grp.add(halo);
            picks.push({ id: o.id, g, baseY: gy + 0.5, ph: 1.3 + seed * 6, halo });
            break;
          }
        }
      }
    }

    /* 茂密小草层（v2.6.1：细叶小草，分帧生成）——只在附近高细节区块里铺细长小草：
       抖动网格（桌面 120×120 格 ≈ 0.10m 一格，每格 1 个 3 叶实例 → 约 120~180 片叶/m²），
       叶片细长（1~2.5cm 宽、15~45cm 高）、统一缩放。密度/高矮随「光照与水分 + 路肩/溪岸」变化：
       · 开阔草地最密；密林树冠下稀且矮（仍留少量耐阴草）；溪岸湿生带最密最高最嫩（离水线指数衰减）；
       · 路肩草带（路沿外 ~1.3m 内）额外加密加高（道旁草最喜欢路边光照）；
       · 两段低频噪声做「时密时疏」的斑块起伏（不是整齐草坪）；路面/水里不长。
       ★ 分帧：这里只登记一个生成任务（job），由 update() 每次推进 denseRowsPerFrame 行（见 _stepDense），
         避免一次在单帧里跑 1.4 万格的循环造成跨区块卡顿；flush（首帧/传送）时才一次生成完。
       沿用 matGrass（风摆 + 距离抽稀 + 云影）→ 不新增着色器程序；只在近处 ring≤1 显示（micro 层）。 */
    let denseJob = null;
    if (hi) {
      const GN = this.radius >= 3 ? 120 : 56;
      denseJob = {
        cx, cz, ox, oz, GN, cell: VEG / GN, kx: cx * 2.3 + cz * 1.7,
        dg: mulberry(((cx * 48271 + cz * 16807) >>> 0) + 917),
        gz: 0, list: [], inShade, inWater, surf: null, c: null
      };
    }

    // 路肩草边：贴着路沿两侧的矮草丛（只在近处高细节区块生成），把土路与草地的硬边揉软。
    // v2.5.0：密度大减（约原来的 1/5）——沿路低频“一丛一丛、中间留裸土”，树荫下再稀一档（草要向阳）。
    if (hi) {
      const rr = mulberry(((cx * 7349 + cz * 9151) >>> 0) + 419);
      const ph = cx * 1.7 + cz * 0.9;
      for (let zw = oz + 3; zw < oz + VEG; zw += 12.5) {
        for (let sd = -1; sd <= 1; sd += 2) {
          const clump = 0.5 + 0.5 * Math.sin(zw * 0.052 + sd * 2.3 + ph);
          const sh = inShade(pathX(zw) + sd * (HALF + 5), zw);
          const keep = rr() < (0.04 + 0.42 * clump * clump * clump) * (sh ? 0.30 : 1), t = rr(), t2 = rr(), t3 = rr(), t4 = rr(), t5 = rr();
          if (!keep) continue;
          const zz = zw + (t5 - 0.5) * 8;
          const xw = pathX(zz) + sd * (HALF + 1.0 + t * t * 15);
          if (cabinTrailDist(xw, zz) < 14) continue;    // v2.10.2/3：别长在木屋门前石子路上
          if (marvelClear(xw, zz)) continue;            // v2.14.0：飞瀑/回声洞范围里不长草
          const gy = terrainSurfH(xw, zz);
          const k = 0.45 + t2 * 0.8;    // 比通用草簇矮一些、高低错落
          tufts.push({
            x: xw - ox, y: gy, z: zz - oz, sx: 10 + t3 * 7, sy: 14 * k, sz: 10 + t3 * 7,
            ry: t4 * TAU, c: jit(shadeMix(mix([238, 246, 226], grassTint(t4, 0.06, 0.05), 0.7), sh), t3, 0.14)
          });
        }
      }
    }

    // 临溪/陡坡一侧的木护栏（不在 LOD 里跳过：远近都要看得见），缺口避开长椅/路灯/路牌/小发现
    {
      const fmods = fenceModules(oz, oz + VEG);
      if (fmods.length) {
        const fg = buildFenceGeo(fmods, ox, oz);
        const fm = new THREE.Mesh(fg.wood, K.matWood);
        fm.castShadow = true; fm.receiveShadow = true;
        grp.add(fm);
        if (fg.metal && !far) {   // 远景雾里看不到钉帽，省一个 draw call
          const fn = new THREE.Mesh(fg.metal, K.matMetal);
          fn.castShadow = true; fn.receiveShadow = true;
          grp.add(fn);
        }
      }
    }

    // 牧场木栅栏（v2.10.0）：草甸段干燥一侧、沿路（距路中线 116）一道矮木栏——细木桩 + 上下两道横木（风化浅木色）。
    // 与主护栏（临溪/陡坡侧、距路 60）分开：这里围的是牧场/草甸。逐 12 单位采样，side 变化处自然断开；
    // 跨区块边界时末段横木伸到区块边界，由下一块的起始桩接上（横栏连续）。
    if (!far) {
      const fg = new GeoBuilder();
      const P_OFF = HALF + 60, STEP = 12;
      const woodCols = [[190, 174, 150], [178, 154, 124], [172, 162, 142]];
      let prev = null, fpN = 0;
      // ★ v2.10.1 修复「栅栏悬空」：栅栏网格挂在 grp（position = (ox, 0, oz)）下，几何必须写区块局部坐标（x-ox, z-oz）。
      //   之前直接把世界坐标写进几何 → 整体再偏 (ox, oz)，被搬到 (2ox, 2oz) 的坡上（y 还是原地高度）→ 半空里一条「桥」。
      const addPost = (z, sd) => {
        const x = pathX(z) + sd * P_OFF, y = terrainSurfH(x, z);
        const lx = x - ox, lz = z - oz;
        const hsh = Math.abs(Math.sin(z * 0.137) * 9187.31) % 1;
        const col = mix(woodCols[fpN % 3], [150, 134, 112], hsh * 0.35);
        fg.box(3.0, 38, 3.0, lx, y + 15.0, lz, col, (hsh - 0.5) * 0.05, 0, (hsh - 0.5) * 0.04);   // 桩脚埋地 4（坡地不露底）
        fg.box(3.8, 2.0, 3.8, lx, y + 33.8, lz, mix(col, [122, 106, 88], 0.25));
        fpN++;
        return { x, y, z, sd };
      };
      const addRail = (a, b, sd) => {
        const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
        if (len < 1 || len > 40) return;
        const yaw = Math.atan2(dx, dz), mx = (a.x + b.x) / 2 - ox, mz = (a.z + b.z) / 2 - oz;
        for (const [ry, th, hh] of [[25.5, 4.6, 2.0], [13.0, 4.2, 1.8]]) {
          const ya = a.y + ry, yb = b.y + ry, my = (ya + yb) / 2, pitch = -Math.atan2(yb - ya, len);
          const col = mix(woodCols[(fpN + (ry > 20 ? 0 : 1)) % 3], [156, 140, 118], 0.28);
          fg.box(th, hh, len + 1.6, mx, my, mz, col, 0, yaw, pitch);
        }
      };
      let lastSide = 0;
      for (let z = oz; z < oz + VEG; z += STEP) {
        const sd0 = pastureSideAt(z);
        const sd = sd0 > 0 && !pastureGapAt(z, sd0) ? sd0 : 0;   // v2.10.1：野餐桌处留缺口（能走进牧场）
        if (sd > 0) {
          const cur = addPost(z, sd);
          if (prev && prev.sd === sd) addRail(prev, cur, sd);
          prev = cur; lastSide = sd;
        } else { prev = null; lastSide = 0; }
      }
      if (prev && lastSide > 0 && pastureSideAt(oz + VEG) === prev.sd && pastureSideAt(oz + VEG + 1) === prev.sd &&
          !pastureGapAt(oz + VEG, prev.sd) && !pastureGapAt(oz + VEG + 1, prev.sd)) {
        const xe = pathX(oz + VEG) + prev.sd * P_OFF, ye = terrainSurfH(xe, oz + VEG);
        addRail(prev, { x: xe, y: ye, z: oz + VEG, sd: prev.sd }, prev.sd);
      }
      if (fg.p.length) {
        const pm = new THREE.Mesh(fg.build(), K.matWood);
        pm.castShadow = true; pm.receiveShadow = true;
        grp.add(pm);
      }
    }

    // 合批：每类植被一个 InstancedMesh
    //   onlyMain=true → 放到 layer 3（只给主相机看）：草/花/蕨/根部 AO 这些小东西不进水面倒影的
    //   立方体拍摄，省下每帧拍倒影时的 draw call 与实例顶点（它们也都不投射/接收阴影，移层无副作用）
    let inst = 0;
    const micro = [];   // 近景才画的微型植被（草簇/花/蕨/根部 AO）：远区块隐藏，省 draw call 与实例顶点
    const add = (geo, mat, list, cast, onlyMain) => {
      const m = makeInstanced(geo, mat, list, cast, false);
      if (m) { if (onlyMain) { m.layers.set(3); micro.push(m); } grp.add(m); inst += list.length; }
    };
    if (hi) add(K.geoAO, K.matAO, aos, false, true);
    add(G.geoTrunk, K.matBark, trunks, true);
    add(G.geoTrunk, K.matBirch, birches, true);
    add(G.geoCanopy, K.matCanopy, canopies, true);
    add(G.geoConifer, K.matCanopy, conifers, true);
    add(G.geoBush, K.matCanopy, bushes, true);
    if (hi) {
      add(K.geoTuft, K.matGrass, tufts, false, true);
      add(K.geoStem, K.matStem, stems, false, true);
      add(K.geoPetal, K.matPetal, petals, false, true);
      add(K.geoCenter, K.matCenter, centers, false, true);
      add(K.geoBloom, K.matBloom, blooms, false, true);
    }
    add(K.geoReed, K.matReed, reeds, true);
    if (hi) add(K.geoFern, K.matFern, ferns, false, true);
    add(G.geoRock, K.matRock, rocks, hi);
    // 布景小物件（v2.9.2）：每类一个 InstancedMesh，空列表不建网格；低模/远景块列表为空 → 只在近处出现
    if (hi) {
      add(K.geoLog, K.matBarkVC, logs, true);
      add(K.geoStump, K.matBarkVC, stumps, true);
      add(K.geoCairn, K.matStone, cairns, true);
      add(K.geoBirdhouse, K.matWood, birdhouses, true);
      add(K.geoMile, K.matStone, milestones, true);
      add(K.geoHay, K.matHay, haybales, true);
      add(K.geoScare, K.matProp, scarecrows, true);
    }

    this.group.add(grp);
    const obj = { cx, cz, group: grp, picks, inst, hi, micro, microOn: undefined };
    this.chunks.set(this._chunkKey(cx, cz), obj);
    if (denseJob) {
      denseJob.c = obj;
      if (this._flushDense) { this._stepDense(denseJob, denseJob.GN); }
      else this._denseQ.push(denseJob);
    }
    return obj;
  }

  /** 推进一个密草生成任务（最多 rows 行格子）；生成完把 InstancedMesh 挂到区块上（放进 micro 层）。 */
  _stepDense(job, rows) {
    const { ox, oz, GN, cell, dg, kx, inShade, inWater } = job;
    if (!job.surf) job.surf = makeSurfSampler(oz, oz + VEG);
    const surf = job.surf;
    const dense = job.list;
    const end = Math.min(GN, job.gz + rows);
    for (let gz = job.gz; gz < end; gz++) for (let gx = 0; gx < GN; gx++) {
      const x = ox + (gx + 0.06 + dg() * 0.88) * cell;
      const z = oz + (gz + 0.06 + dg() * 0.88) * cell;
      const h1 = dg(), h2 = dg(), h3 = dg(), h4 = dg(), h5 = dg(), h6 = dg();
      const off = Math.abs(x - pathX(z));
      if (off < HALF + 4.2) continue;                          // 路面/路肩硬边不长
      if (cabinTrailDist(x, z) < 15) continue;                 // v2.10.2/3：木屋门前石子路上不长密草（路缘 → 门口，路半宽 ~12）
      if (marvelClear(x, z)) continue;                         // v2.14.0：飞瀑/回声洞范围里不长密草
      const cn = creekNear(z), rn = riverNear(z);
      const cd = Math.abs(x - creekX(z)) - CREEK_HALF * cn;     // 离小溪实际水线距离（水面随权重收窄）
      if (cd < 3.5 && cn > 0.03) continue;                     // 溪谷段内的水面不长草（溪谷退场时没有水）
      const zd0 = zoneAt2(x, z);
      const rip = cn * Math.exp(-Math.max(0, cd) / 85);         // 溪岸湿润增益（只在溪谷段）
      const rrip = rn > 0.03 ? rn * Math.exp(-Math.max(0, Math.abs(x - riverX(z)) - riverHalf(z) * rn) / 90) : 0;   // 河岸湿生带
      const bmd = biomeMeadow(z), bau = biomeAutumn(z), bcf = biomeConifer(z);
      const verge = Math.exp(-(off - HALF - 4.2) / 48);         // 路肩草带增益（路沿外 ~1.3m 内最强）
      const patch = 0.5 + 0.5 * (0.62 * Math.sin(x * 0.019 + z * 0.015 + kx) + 0.38 * Math.sin(x * 0.047 - z * 0.039 + 1.7));
      let dens = clamp(1.10 - zd0 * 0.52, 0.34, 1.0);
      dens *= 0.60 + 0.72 * patch * patch;                      // 两档起伏：厚处连着厚、薄处透地面
      dens *= (1 + 0.65 * rip + 0.55 * rrip + 0.35 * verge) * (1 + 0.24 * bmd - 0.28 * bcf);   // 草甸更密、针叶林下稀
      // 先按「无树荫」密度淘汰：inWater / inShade / 取高度 都放到 h1 通过之后（被淘汰的格子直接跳过）
      if (h1 > Math.min(1, dens)) continue;
      if (inWater(x, z, 4.5)) continue;
      const sh = inShade(x, z);
      if (sh) dens *= 0.42;                                     // 树冠下稀（草要阳光）
      if (sh && h1 > Math.min(1, dens)) continue;
      const gy = surf(x, z);
      // v2.12.0：陡壁（崖面/山体陡坡，坡度 > ~0.58）上不长密草 —— 岩壁只剩裸岩与苔色
      { const sx = surf(x + 7, z) - surf(x - 7, z), sz = surf(x, z + 7) - surf(x, z - 7); if (sx * sx + sz * sz > 132) continue; }   // 坡 > 0.82
      const tall = (1 + 0.42 * rip + 0.36 * rrip + 0.30 * verge) * (sh ? 0.84 : 1) * (0.86 + 0.30 * Math.sin(x * 0.013 + z * 0.015 + 1.1));
      const sy = (6.5 + h2 * 7.0 + h3 * 2.5) * tall;   // 细叶小草：15~45cm
      // 色调：常规青/嫩/枯由 grassTint 决定；再按低频「向阳暖带」把整片草毯染出金黄/暖黄绿的渐变
      const warm = clamp(0.6 * Math.sin(x * 0.009 + z * 0.011 + 2.1) + 0.4 * Math.sin(x * 0.023 - z * 0.017 + 0.4), 0, 1);
      let tint = mix(grassTint(h4, 0.06, 0.08), [252, 224, 146], warm * 0.40);
      if (bmd > 0.01) tint = mix(tint, [255, 236, 160], bmd * 0.30);     // 草甸：暖黄绿、高草
      if (bau > 0.01) tint = mix(tint, [248, 210, 138], bau * 0.32);     // 秋色林：金褐草
      if (bcf > 0.01) tint = mix(tint, [190, 202, 160], bcf * 0.30);     // 针叶林下：冷灰绿
      dense.push({
        x: x - ox, y: gy, z: z - oz, sx: sy, sy, sz: sy,   // 统一比例：细长叶片不变形
        ry: h5 * TAU, c: jit(shadeMix(tint, sh), h6, 0.15)
      });
    }
    job.gz = end;
    if (job.gz < GN) return;
    // 生成完：快速填充实例并挂到区块（micro 层：只在 ring≤1 显示、不进倒影）
    const c = job.c;
    if (c && this.chunks.get(this._chunkKey(job.cx, job.cz)) === c && dense.length) {
      const m = makeDenseInstanced(this.kit.geoDenseGrass, this.kit.matGrass, dense);
      m.layers.set(3);
      m.visible = c.microOn !== false;
      c.group.add(m); c.micro.push(m); c.inst += dense.length;
      if (!this._flushDense) this._fadeObjects([m], 0, 1, 0.7, this._now, null);   // 密草层淡入（不硬冒出来）
    }
    job.list = null; job.surf = null;
  }

  _dropChunk(key) {
    const c = this.chunks.get(key); if (!c) return;
    c.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    this.group.remove(c.group);
    this.chunks.delete(key);
    if (this._denseQ.length) this._denseQ = this._denseQ.filter((j) => j.c !== c && j.c);
  }

  /** 一组网格一起淡入/淡出（from→to，dur 秒，t0=动画时间）：同一区块里共用同一基础材质的网格
   *  共用一份克隆材质（每块只克隆 ~14 份，而不是每网格一份），全部同步一个 uFade 值。 */
  _fadeObjects(meshes, from, to, dur, t0, done) {
    const sets = new Map();
    const list = [];
    for (const o of meshes) {
      if (!o.isMesh || !o.material || o._fadeBase) continue;
      const base = o.material;
      let s = sets.get(base);
      if (!s) { const fc = fadeClone(base, from); if (!fc) continue; s = { fc, meshes: [] }; sets.set(base, s); }
      o._fadeBase = base; o.material = s.fc.mat; s.meshes.push(o);
      list.push(o);
    }
    if (!list.length) { if (done) done(); return; }
    this._fades.push({ sets: Array.from(sets.values()), from, to, cur: from, t0, dur, done });
  }

  /** 整组淡入/淡出（区块 LOD 切换 / 新块淡入） */
  _fadeGroup(grp, from, to, dur, t0, done) {
    const meshes = [];
    grp.traverse((o) => { if (o.isMesh && o.material && !o._fadeBase) meshes.push(o); });
    this._fadeObjects(meshes, from, to, dur, t0, done);
  }

  /** 低模 ↔ 高模切换（两段式，v2.6.3）：
   *   ① 新模先抖动渐显（0→1，旧模保持完整）——新模按像素逐个「长出来」；
   *   ② 新模全部显出来之后，旧模再抖动渐隐（1→0）——旧模按像素逐个「化掉」露出新模；
   *   都隐完才移除并释放旧块。不再一帧硬切。 */
  _switchLod(c, wantHi, time) {
    const oldGroup = c.group;
    const nw = this._buildChunk(c.cx, c.cz, wantHi);
    const half = this.fadeDur;
    this._fadeGroup(nw.group, 0, 1, half, time, null);                       // ① 新模渐显
    const t2 = time + half + 0.03;                                          // ② 旧模等新模显完再渐隐
    this._fadeGroup(oldGroup, 1, 0, half, t2, () => {
      oldGroup.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
      this.group.remove(oldGroup);
    });
  }

  /** 视野锥测试（v2.7.0）：相机到区块 AABB（外扩 30）的最近点，是否落在「距离上限 farP + 相机朝向水平视锥」内。
   *  · 距离用最近点 → 区块只要有一部分在雾距内就会加载（不会因为中心点偏远而漏掉）；
   *  · 横向余量 latPad 给迟滞保留用（转头/走位时不在视锥边缘反复卸载重建）。 */
  _inCone(bx, bz, camX, camZ, fx, fz, halfTan, farP, latPad) {
    const x0 = bx * VEG - 30, x1 = x0 + VEG + 60, z0 = bz * VEG - 30, z1 = z0 + VEG + 60;
    const px = camX < x0 ? x0 : camX > x1 ? x1 : camX;
    const pz = camZ < z0 ? z0 : camZ > z1 ? z1 : camZ;
    const dx = px - camX, dz = pz - camZ, d2 = dx * dx + dz * dz;
    if (d2 > farP * farP) return false;
    if (d2 < 1) return true;
    const ahead = dx * fx + dz * fz;
    if (ahead <= 0) return false;
    return Math.abs(dx * fz - dz * fx) <= ahead * halfTan + 260 + latPad;
  }

  /** 每帧：维护相机周围区块 & 小发现漂浮动画
   *  view（v2.7.0，main 传入）：{ far: 雾距 + 余量, halfTan: tan(水平 FOV/2) } —— 视野锥远景流式加载用；不传则只按圆环。 */
  update(camX, camZ, time, flush, yaw, view) {
    this._now = time;
    // 推进正在进行的淡化过渡（抖动阈值 0..1）
    if (this._fades.length) {
      for (let i = this._fades.length - 1; i >= 0; i--) {
        const e = this._fades[i];
        let k = e.dur > 0 ? (time - e.t0) / e.dur : 1;
        if (k < 0) k = 0; else if (k > 1) k = 1;
        const v = e.from + (e.to - e.from) * (k * k * (3 - 2 * k));
        e.cur = v;
        for (const s of e.sets) s.fc.set(v);
        if (k >= 1) {
          this._fades.splice(i, 1);
          for (const s of e.sets) {
            for (const o of s.meshes) { o.material = o._fadeBase; o._fadeBase = null; }
            s.fc.dispose();
          }
          if (e.done) e.done();
        }
      }
    }
    const cx = Math.floor(camX / VEG), cz = Math.floor(camZ / VEG);
    const R = this.radius;
    const yw = yaw || 0, fx = Math.sin(yw), fz = Math.cos(yw);
    /* 视野锥（v2.7.0）：除了以相机为中心的圆环（R 块，全方向），再加载「雾距内 + 相机朝向水平视锥」里的远景低模块。
       原因：圆环按区块索引算，正前方最远只有 R 块；人走到区块前半段时正前方实际只剩 (R-1)×480 ≈ 1920，比雾距 2900 短 ~1000
       → 远处林带在雾还没遮住前就整齐断掉。视锥只加朝向前方的低模块（实测 +10~20 块），绕圈/回头看时靠圆环兜底；
       低模单块只有 1~3k 面 / 6 个 draw call，增量很小。 */
    const vw = view && view.far > 0 ? view : null;
    const vFar = vw ? view.far : 0, vTan = vw ? view.halfTan : 0;
    const want = [], need = new Set();
    let missingRing = 0;
    const M = vw ? Math.max(R, Math.ceil((vFar + 400) / VEG) + 1) : R;
    for (let dz = -M; dz <= M; dz++) for (let dx = -M; dx <= M; dx++) {
      const ring = dx * dx + dz * dz <= R * R + 1;
      const bx = cx + dx, bz = cz + dz;
      if (!ring && !(vw && this._inCone(bx, bz, camX, camZ, fx, fz, vTan, vFar, 0))) continue;
      const k = this._chunkKey(bx, bz);
      need.add(k);
      const hi = Math.max(Math.abs(dx), Math.abs(dz)) <= this.hiR;   // 内圈 3×3 高模、外圈 + 视野锥远景低模（切换走抖动淡化）
      const c = this.chunks.get(k);
      if (!c) { want.push([bx, bz, k, hi]); if (ring) missingRing++; }
      else if (c.hi !== hi) this._lodQ.add(k);
    }
    if (want.length) {
      if (flush || missingRing > 12) {
        // 首帧 / 传送：内圈 ring≤1（高模 + 密草）当帧同步建好保证眼前完整；其余（外圈 + 视野锥远景）交给流式队列逐帧建
        this._flushDense = true;
        for (const [bx, bz, k, hi] of want) {
          if (Math.max(Math.abs(bx - cx), Math.abs(bz - cz)) <= 1) {
            this._bldQ.delete(k);
            if (!this.chunks.get(k)) this._buildChunk(bx, bz, hi);
          } else if (!this._bldQ.has(k)) this._bldQ.set(k, [bx, bz, hi]);
        }
        this._flushDense = false;
      } else {
        // 正常步行跨区块：缺块全部进流式队列（按距离 + 每帧时间预算建）
        for (const [bx, bz, k, hi] of want) if (!this._bldQ.has(k)) this._bldQ.set(k, [bx, bz, hi]);
      }
    }
    // 流式加载队列（v2.6.4）：由近到远、每帧时间预算（默认 5ms）内尽量建；新建的块抖动淡入，远景不会硬冒出来
    if (this._bldQ.size) {
      const t0 = performance.now();
      const budgetMs = this._streamBudgetMs || 5;
      // 方向预取（业界流式加载惯例）：朝向正前方的块优先级高于同距离的背后块（score = 距离 − 0.55·前方投影）
      for (;;) {
        let bestK = null, bestV = null, bestScore = 1e12;
        for (const [k, v] of this._bldQ) {
          if (this.chunks.has(k) || !need.has(k)) { this._bldQ.delete(k); continue; }
          const ddx = v[0] - cx, ddz = v[1] - cz, dd = Math.sqrt(ddx * ddx + ddz * ddz);
          const ahead = dd > 0 ? (ddx * fx + ddz * fz) / dd : 0;
          const score = dd - 0.55 * dd * Math.max(0, ahead);
          if (score < bestScore) { bestScore = score; bestK = k; bestV = v; }
        }
        if (!bestK) break;
        const bdx = bestV[0] - cx, bdz = bestV[1] - cz;
        const nc = this._buildChunk(bestV[0], bestV[1], Math.max(Math.abs(bdx), Math.abs(bdz)) <= this.hiR,
          bdx * bdx + bdz * bdz > R * R + 1);
        this._bldQ.delete(bestK);
        if (nc) this._fadeGroup(nc.group, 0, 1, this.fadeDur, time, null);
        if (performance.now() - t0 > budgetMs) break;
      }
    }
    // 迟滞卸载（hysteresis）：圆环外放宽一圈多（RU = R+0.55 格）；视野锥内的远景块再放宽（距离 +420、横向 +340）
    const RU = R + 0.55;
    for (const [k, c] of this.chunks) {
      const ddx = c.cx - cx, ddz = c.cz - cz;
      if (ddx * ddx + ddz * ddz <= RU * RU) continue;
      if (vw && this._inCone(c.cx, c.cz, camX, camZ, fx, fz, vTan, vFar + 420, 340)) continue;
      this._dropChunk(k); this._lodQ.delete(k);
    }
    // LOD 切换分摊到多帧（每帧最多重建 2 块），跨区块边界不卡顿
    if (this._lodQ.size) {
      let n = 1;   // 每帧只切 1 块（淡化并发进行，切块分摊到多帧不卡顿）
      for (const k of Array.from(this._lodQ)) {
        const c = this.chunks.get(k);
        if (!c) { this._lodQ.delete(k); continue; }
        const wantHi = Math.max(Math.abs(c.cx - cx), Math.abs(c.cz - cz)) <= this.hiR;
        if (c.hi === wantHi) { this._lodQ.delete(k); continue; }
        this._switchLod(c, wantHi, time);
        this._lodQ.delete(k);
        if (--n <= 0) break;
      }
    }
    // 密草层分帧生成：每帧最多 denseRowsPerFrame 行（≈1~2ms）；生成完才挂到区块 micro 层
    if (this._denseQ.length) {
      let rows = this.denseRowsPerFrame;
      while (rows > 0 && this._denseQ.length) {
        const job = this._denseQ[0];
        if (!job.c || this.chunks.get(this._chunkKey(job.cx, job.cz)) !== job.c) { this._denseQ.shift(); continue; }
        const step = Math.min(rows, job.GN - job.gz);
        this._stepDense(job, step);
        rows -= step;
        if (job.gz >= job.GN) this._denseQ.shift();
      }
    }
    // 微型植被（草簇/花/蕨/根部 AO）只在相机所在区块及其一圈（ring ≤ 1，≈480~960 单位内）显示：
    //   远处区块只留树/灌/苇/石（低模）；内圈升为高模时整块（含微层）一起抖动淡入（见 _switchLod），不再硬切；
    //   草/蕨/苇自身再按距离在顶点着色器里抽稀（见 windify）。
    for (const c of this.chunks.values()) {
      if (!c.micro || !c.micro.length) continue;
      const near = Math.max(Math.abs(c.cx - cx), Math.abs(c.cz - cz)) <= 1;
      if (c.microOn !== near) { c.microOn = near; for (const m of c.micro) m.visible = near; }
    }
    // 小发现：轻微呼吸 + 地面光晕闪动
    for (const c of this.chunks.values()) {
      if (Math.abs(c.cx - cx) > 1 || Math.abs(c.cz - cz) > 1) continue;
      for (const p of c.picks) {
        const vis = !this.isPicked(p.id);
        if (p.g.visible !== vis) { p.g.visible = vis; p.halo.visible = vis; }
        if (!vis) continue;
        // 小物件落在地上：只做很轻的呼吸（±0.5）和光晕明暗，不再上下飘在半空
        p.g.position.y = p.baseY + Math.sin(time * 1.6 + p.ph) * 0.5 + 0.3;
        p.halo.scale.setScalar(0.94 + 0.10 * Math.sin(time * 2.4 + p.ph));
      }
    }
    this.stats.chunks = this.chunks.size;
    let nh = 0;
    for (const c of this.chunks.values()) if (c.hi) nh++;
    this.stats.lod = { hi: nh, lo: this.chunks.size - nh };
  }

  /** 夜晚路灯亮度（0~1） */
  setLamp(level) {
    const K = this.kit;
    K.matLampHead.emissiveIntensity = 0.10 + level * 2.1;
    K.matLampGlow.opacity = level * 0.74;
    K.matLampPool.opacity = level * 0.24;
  }
}

export { WIND };
