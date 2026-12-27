/* ============================================================================
 * vegetation.js — 植被 / 石头 / 长椅 / 路灯 / 路牌 / 小发现（Three.js 实例化区块）
 * 生成分布完全沿用原版 getChunk2 / roadObjsFor 的确定性随机，
 * 每 480×480 一个区块：所有植被用 InstancedMesh 合批，长椅/路灯/路牌/小发现是独立小模型。
 * ========================================================================== */
import * as THREE from "three";
import {
  VEG, CG, CH, HALF, TAU, clamp, lerp, mix, groundH, pathX, getGenChunk, mulberry, PICKS, CREEK_HALF,
  ATM, GLSL_CLOUD, GLSL_SHADE_VERT, fenceModules, creekX, inWater, zoneAt2
} from "./world.js";
import { terrainSurfH, makeSurfSampler } from "./terrain.js";

/* ------------------------------ 小工具 ------------------------------ */
const _tc = new THREE.Color();
function colLin(r, g, b) { _tc.setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, THREE.SRGBColorSpace); return [_tc.r, _tc.g, _tc.b]; }
function hexLin(hex) { _tc.set(hex); return [_tc.r, _tc.g, _tc.b]; }

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(0, 1, 0), _q1 = new THREE.Quaternion();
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
        if (!hi && (o.t === "tuft" || o.t === "flower" || o.t === "sapling" || o.t === "fern")) continue;
        if (far && (o.t === "pick" || o.t === "reed" || o.t === "rock")) continue;   // 远景雾里看不见的小件
        const lx = o.x - ox, lz = o.z - oz;
        // 用与地形网格一致的插值高度：远离道路的列间距很大，直接 groundH 会让坡上的植被浮空/陷地
        const gy = terrainSurfH(o.x, o.z);
        const seed = o.seed || 0;
        switch (o.t) {
          case "tree": {
            const h = o.h, r = o.r;
            if (hi) aos.push(groundDecal(o.x, o.z, lx, lz, r * 1.7, gy, 1.25));
            // 三种树形（分布/尺寸仍由 seed 决定，不改）：白桦（细高、浅干）/ 针叶冷杉 / 阔叶。
            // 颜色改由「树龄 + 树况」各自决定（见 broadleafColors / birchColors / coniferColors）
            const species = seed < 0.15 ? 0 : seed > 0.72 ? 1 : 2;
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
              const bc = birchColors(seed, standAt(o.x, o.z));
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
              const lc = broadleafColors(seed, h, r, standAt(o.x, o.z));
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
            const bc = bushColors(seed, standAt(o.x, o.z));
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
            tufts.push({ x: lx, y: gy, z: lz, sx: 15, sy: 15 * k, sz: 15, ry: seed * TAU, c: jit(shadeMix(grassTint(seed, 0.10, 0.08), sh), seed, 0.14) });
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
      const cd = Math.abs(x - creekX(z)) - CREEK_HALF;          // 离小溪水线距离（<0 在水里）
      if (cd < 3.5) continue;
      const zd0 = zoneAt2(x, z);
      const rip = Math.exp(-Math.max(0, cd) / 85);              // 溪岸湿润增益
      const verge = Math.exp(-(off - HALF - 4.2) / 48);         // 路肩草带增益（路沿外 ~1.3m 内最强）
      const patch = 0.5 + 0.5 * (0.62 * Math.sin(x * 0.019 + z * 0.015 + kx) + 0.38 * Math.sin(x * 0.047 - z * 0.039 + 1.7));
      let dens = clamp(1.10 - zd0 * 0.52, 0.34, 1.0);
      dens *= 0.60 + 0.72 * patch * patch;                      // 两档起伏：厚处连着厚、薄处透地面
      dens *= 1 + 0.65 * rip + 0.35 * verge;
      // 先按「无树荫」密度淘汰：inWater / inShade / 取高度 都放到 h1 通过之后（被淘汰的格子直接跳过）
      if (h1 > Math.min(1, dens)) continue;
      if (inWater(x, z, 4.5)) continue;
      const sh = inShade(x, z);
      if (sh) dens *= 0.42;                                     // 树冠下稀（草要阳光）
      if (sh && h1 > Math.min(1, dens)) continue;
      const gy = surf(x, z);
      const tall = (1 + 0.42 * rip + 0.30 * verge) * (sh ? 0.84 : 1) * (0.86 + 0.30 * Math.sin(x * 0.013 + z * 0.015 + 1.1));
      const sy = (6.5 + h2 * 7.0 + h3 * 2.5) * tall;   // 细叶小草：15~45cm
      // 色调：常规青/嫩/枯由 grassTint 决定；再按低频「向阳暖带」把整片草毯染出金黄/暖黄绿的渐变
      const warm = clamp(0.6 * Math.sin(x * 0.009 + z * 0.011 + 2.1) + 0.4 * Math.sin(x * 0.023 - z * 0.017 + 0.4), 0, 1);
      const tint = mix(grassTint(h4, 0.06, 0.08), [252, 224, 146], warm * 0.40);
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
