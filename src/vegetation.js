/* ============================================================================
 * vegetation.js — 植被 / 石头 / 长椅 / 路灯 / 路牌 / 小发现（Three.js 实例化区块）
 * 生成分布完全沿用原版 getChunk2 / roadObjsFor 的确定性随机，
 * 每 480×480 一个区块：所有植被用 InstancedMesh 合批，长椅/路灯/路牌/小发现是独立小模型。
 * ========================================================================== */
import * as THREE from "three";
import {
  VEG, CG, CH, HALF, TAU, clamp, lerp, mix, groundH, pathX, getGenChunk, mulberry, PICKS, CREEK_HALF,
  ATM, GLSL_CLOUD, GLSL_SHADE_VERT
} from "./world.js";
import { terrainSurfH } from "./terrain.js";

/* ------------------------------ 小工具 ------------------------------ */
const _tc = new THREE.Color();
function colLin(r, g, b) { _tc.setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, THREE.SRGBColorSpace); return [_tc.r, _tc.g, _tc.b]; }
function hexLin(hex) { _tc.set(hex); return [_tc.r, _tc.g, _tc.b]; }

class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.c = []; }
  box(w, h, d, x, y, z, hex, rotZ = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rotZ) g.rotateZ(rotZ);
    g.translate(x, y, z);
    // ★ BoxGeometry 是 24 顶点 + 36 索引：必须先展开成非索引三角形（36 个顶点）再逐个写入。
    //   之前直接遍历 attributes.position（只有 24 个顶点、忽略 index），每个盒体被拼成 8 个跨面的垃圾三角形，
    //   长椅 / 路牌 / 路灯看起来像「碎片拼的、里面朝外」——不是背面剔除反了，而是拓扑错了。
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position.array, n = ng.attributes.normal.array, c = hexLin(hex);
    for (let i = 0; i < p.length; i += 3) { this.p.push(p[i], p[i + 1], p[i + 2]); this.n.push(n[i], n[i + 1], n[i + 2]); this.c.push(c[0], c[1], c[2]); }
    g.dispose(); if (ng !== g) ng.dispose(); return this;
  }
  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    geo.computeBoundingSphere();
    return geo;
  }
}

/* ------------------------------ 风吹摆动注入 + 云影 ------------------------------ */
const WIND = { value: 0 };
function cloudUniforms(sh) { sh.uniforms.uCloudT = ATM.uCloudT; sh.uniforms.uCloudSh = ATM.uCloudSh; }
function windify(mat, amp) {
  // ★ 摆幅 uWindAmp 走 uniform（不再拼进 shader 源码）：草/芦苇/蕨参数完全相同 → 共用 1 个着色器程序，
  //   少编译几个程序 = 启动首帧明显更快（v2.4.2 加载提速）
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindT = WIND; shader.uniforms.uWindAmp = { value: amp }; cloudUniforms(shader);
    shader.vertexShader = "uniform float uWindT, uWindAmp;\nvarying vec3 vShW;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float wph = instanceMatrix[3].x * 0.071 + instanceMatrix[3].z * 0.093;
        float wk = max(0.0, position.y);
        float wv = sin(uWindT * 1.35 + wph) + 0.45 * sin(uWindT * 2.2 + wph * 1.7);
        transformed.x += wv * wk * wk * uWindAmp;
        transformed.z += wv * wk * 0.55 * uWindAmp;
      #endif
      ${GLSL_SHADE_VERT}`
    );
    shader.fragmentShader = "uniform float uCloudT, uCloudSh;\nvarying vec3 vShW;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>",
      "#include <color_fragment>\n" + GLSL_CLOUD
    );
  };
  mat.customProgramCacheKey = () => "wind2";
}
/** 不加风摆的静态 Lambert 材质（树皮 / 花冠 / 石 / 道具）只注入云影。
 *  ★ 程序 key 按「会影响 GLSL 的参数组合」归类（贴图/顶点色/平面着色/双面），不按用途命名：
 *    树皮与桦皮共用 1 个程序、茎与花心共用 1 个（原先 7 个变体 → 5 个，启动编译更快）。 */
function shadeFx(mat, key) {
  mat.onBeforeCompile = (shader) => {
    cloudUniforms(shader);
    shader.vertexShader = "varying vec3 vShW;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\n" + GLSL_SHADE_VERT);
    shader.fragmentShader = "uniform float uCloudT, uCloudSh;\nvarying vec3 vShW;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>", "#include <color_fragment>\n" + GLSL_CLOUD);
  };
  mat.customProgramCacheKey = () => "shade2-" + (mat.map ? "m" : "") + (mat.vertexColors ? "v" : "") + (mat.flatShading ? "f" : "") + (mat.side === THREE.DoubleSide ? "d" : "");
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
    const rings = [[0, 0.085 * wr], [0.44, 0.074 * wr], [0.78, 0.042 * wr]];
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
  };
  mat.customProgramCacheKey = () => "canopy-" + key;
}

/* ------------------------------ 共享材质 / 几何 ------------------------------ */
function createKit() {
  const kit = {};

  kit.matCanopy = new THREE.MeshLambertMaterial({ vertexColors: true }); canopyFx(kit.matCanopy, 0.055, 0.24, "tree");
  kit.matBark = new THREE.MeshLambertMaterial({ map: barkTexture(false) }); shadeFx(kit.matBark, "bark");
  kit.matBirch = new THREE.MeshLambertMaterial({ map: barkTexture(true) }); shadeFx(kit.matBirch, "birch");
  kit.matStem = new THREE.MeshLambertMaterial({ color: 0xffffff }); shadeFx(kit.matStem, "stem");
  kit.matGrass = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matGrass, 0.14);
  kit.matReed = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matReed, 0.11);
  kit.matFern = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matFern, 0.07);
  kit.matBloom = new THREE.MeshLambertMaterial({ flatShading: true }); windify(kit.matBloom, 0.085);
  kit.matPetal = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); shadeFx(kit.matPetal, "petal");
  kit.matCenter = new THREE.MeshLambertMaterial({ color: 0xffffff }); shadeFx(kit.matCenter, "center");
  kit.matRock = new THREE.MeshLambertMaterial({ flatShading: true }); shadeFx(kit.matRock, "rock");
  kit.matProp = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }); shadeFx(kit.matProp, "prop");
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
  kit.geoReed = buildReedGeo();
  kit.geoFern = buildFernGeo();
  kit.geoRock = rockGeo();

  /* —— 长椅（重新建模：本地 +z = 椅子正面/朝向路面，坐板顶 y=14 与人物坐高一致） ——
     三块坐板条 + 三块靠背横板 + 两侧扶手 + 前腿(兼扶手前撑) + 后腿(兼靠背立柱) + 坐板下横撑，
     金属腿架把扶手和靠背真的托住了，不再是悬空的盒子拼图。 */
  {
    const B = [
      // 坐板 3 条（顶面 y=14；总进深 19.6：-9.8..9.8，Q 版短腿坐上去小腿正好垂在椅面前缘）
      [-40, 40, 8.4, 14, -9.8, -4.2, 0xb08052],
      [-40, 40, 8.4, 14, -2.8, 2.8, 0xa8784a],
      [-40, 40, 8.4, 14, 4.2, 9.8, 0xb08052],
      // 靠背 3 条横板（z 负侧；正面 +z 朝路）
      [-40, 40, 16.0, 21.6, -13.6, -10.0, 0x9e7046],
      [-40, 40, 23.2, 28.6, -13.6, -10.0, 0xa8784c],
      [-40.5, 40.5, 30.2, 37.4, -13.6, -10.0, 0x966a42],
      // 两侧扶手（前端探出坐板一点当扶手头）
      [-37, -30, 25.0, 29.0, -10.2, 10.2, 0x7a5a3c],
      [30, 37, 25.0, 29.0, -10.2, 10.2, 0x7a5a3c],
      // 前腿（金属，顶到扶手底 y=25）
      [-37, -30, 0, 25.0, 4.6, 9.4, 0x5c605c],
      [30, 37, 0, 25.0, 4.6, 9.4, 0x5c605c],
      // 后腿 / 靠背立柱（金属，托住靠背横板与扶手后端）
      [-37, -30, 0, 36.2, -13.8, -9.6, 0x54585a],
      [30, 37, 0, 36.2, -13.8, -9.6, 0x54585a],
      // 坐板下横撑
      [-30.5, 30.5, 3.2, 6.6, -2.6, 0.6, 0x6e5238]
    ];
    const gb = new GeoBuilder();
    for (const [x0, x1, y0, y1, z0, z1, hex] of B) gb.box(x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, hex);
    kit.geoBench = gb.build();
  }
  /* —— 路灯（灯臂朝本地 +x，按路侧旋转；灯头单独发光材质） —— */
  {
    const gb = new GeoBuilder();
    gb.box(4.6, 198, 4.6, 0, 99, 0, 0x484f54);
    gb.box(27, 4.2, 3.4, 12.5, 196.4, 0, 0x484f54);
    gb.box(7, 5, 7, 0, 4, 0, 0x3e4448);
    kit.geoLamp = gb.build();
    const hg = new THREE.BoxGeometry(13, 4.6, 10); hg.translate(26, 192.6, 0);
    kit.geoLampHead = hg;
    kit.matLampHead = new THREE.MeshLambertMaterial({ color: 0xfaf0c8, emissive: 0xffd98a, emissiveIntensity: 0 });
    kit.lampGlowTex = radialTex(128, [[0, "rgba(255,232,170,.95)"], [0.3, "rgba(255,214,140,.42)"], [0.62, "rgba(255,206,130,.12)"], [1, "rgba(255,200,120,0)"]]);
    kit.matLampGlow = new THREE.SpriteMaterial({ map: kit.lampGlowTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    kit.matLampPool = new THREE.MeshBasicMaterial({ map: kit.lampGlowTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
  }
  /* —— 路牌 —— */
  {
    const gb = new GeoBuilder();
    gb.box(5, 62, 3, 0, 31, 0, 0x8c6846);
    gb.box(54, 20, 2.6, 0, 68, 1.4, 0xc49868);
    gb.box(12, 12, 2.4, 33, 68, 1.4, 0xc49868, Math.PI / 4);
    gb.box(32, 2.4, 1, -7, 73, 2.9, 0x785a3c);
    gb.box(22, 2.4, 1, -12, 66, 2.9, 0x785a3c);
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
function makeInstanced(geo, mat, list, cast, receive) {
  if (!list.length) return null;
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    _dummy.position.set(it.x, it.y, it.z);
    _dummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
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
function jit(c, seed, amt) {
  const k = 1 + (seed - 0.5) * amt;
  return [c[0] * k, c[1] * k, c[2] * k];
}

/* ------------------------------ 区块管理 ------------------------------ */
const C_LEAF1 = [86, 136, 80], C_LEAF2 = [108, 158, 96], C_LEAF3 = [130, 178, 106];
const C_TRUNK = [128, 98, 68];
const C_BUSH1 = [84, 132, 82], C_BUSH2 = [102, 150, 92], C_BUSH3 = [122, 168, 106];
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
    this.radius = opts.radius || 2;
    this.stats = { chunks: 0, instances: 0, lod: { hi: 0, lo: 0 } };
  }

  _chunkKey(cx, cz) { return cx + "," + cz; }

  _buildChunk(cx, cz, hi = true) {
    const K = this.kit;
    // 近处 3×3 区块：全细节（高模叶团 + 草/花/蕨/树苗/接触阴影/灌木花点）；
    // 外圈区块：低模几何 + 只保留主干可见元素（树/灌丛/芦苇/石头），大幅减少三角面与 draw call
    const G = hi ? K : {
      geoCanopy: K.geoCanopyLow, geoBush: K.geoBushLow, geoConifer: K.geoConiferLow,
      geoTrunk: K.geoTrunkLow, geoRock: K.geoRockLow
    };
    const ox = cx * VEG, oz = cz * VEG;
    const grp = new THREE.Group(); grp.position.set(ox, 0, oz);
    const trunks = [], birches = [], canopies = [], conifers = [], bushes = [], tufts = [], blooms = [], stems = [], petals = [], centers = [], reeds = [], ferns = [], rocks = [], aos = [];
    const picks = [];

    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const cell = getGenChunk(cx * 2 + i, cz * 2 + j);
      for (const o of cell.objs) {
        if (!hi && (o.t === "tuft" || o.t === "flower" || o.t === "sapling" || o.t === "fern")) continue;
        const lx = o.x - ox, lz = o.z - oz;
        // 用与地形网格一致的插值高度：远离道路的列间距很大，直接 groundH 会让坡上的植被浮空/陷地
        const gy = terrainSurfH(o.x, o.z);
        const seed = o.seed || 0;
        switch (o.t) {
          case "tree": {
            const h = o.h, r = o.r;
            if (hi) aos.push({ x: lx, y: gy + 0.7, z: lz, sx: r * 1.7, sy: 1, sz: r * 1.7, c: [255, 255, 255] });
            // 三种树形：白桦（细高、浅色树皮带横斑、黄绿疏冠）/ 针叶冷杉（叠层伞裙深绿）/ 阔叶（团簇圆冠，少量带秋色）
            const species = seed < 0.15 ? 0 : seed > 0.72 ? 1 : 2;
            if (species === 1) {
              const w = clamp(r * 0.12, 2.4, 15), th = h * 0.58;
              trunks.push({ x: lx, y: gy, z: lz, sx: w, sy: th, sz: w, ry: seed * 3, c: jit([104, 82, 62], seed, 0.14) });
              const dk = 0.9 + seed * 0.16;
              const cc = mix(jit([62, 104, 78], seed, 0.14), [94, 138, 100], seed * 0.35);
              // 针叶整棵一个实例：5 层伞裙自带深浅叶色与受光面
              conifers.push({ x: lx, y: gy, z: lz, sx: r * 0.74 * dk, sy: h, sz: r * 0.74 * dk, ry: seed * 6, c: cc });
            } else if (species === 0) {
              const w = clamp(r * 0.060, 1.5, 5.2), th = h * 0.72;   // 白桦细高：树干比阔叶细一半
              birches.push({ x: lx, y: gy, z: lz, sx: w, sy: th, sz: w, ry: seed * 3, c: jit([255, 250, 238], seed, 0.08) });
              const dk = 0.88 + seed * 0.2, zj = (seed - 0.5) * r * 0.28;
              const c1 = mix(jit([148, 176, 102], seed, 0.12), [160, 186, 110], seed * 0.30);
              const c2 = mix(jit([166, 190, 114], seed, 0.10), [182, 200, 122], seed * 0.30);
              const c3 = jit([192, 208, 130], seed, 0.08);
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
              trunks.push({ x: lx, y: gy, z: lz, sx: w * 0.62, sy: th, sz: w * 0.62, ry: seed * 3, c: jit(C_TRUNK, seed, 0.16) });
              const dk = 0.9 + seed * 0.2, zj = (seed - 0.5) * r * 0.34;
              // 少量阔叶带秋色（金黄化），在绿色里点几棵暖色
              const au = seed > 0.90 ? (seed - 0.90) / 0.10 * 0.42 : 0;
              const tone = (seed * 7.31) % 1;          // 每棵树基色：0 偏橄榄暖绿 → 1 偏深冷绿
              const base = mix([132, 162, 86], [76, 130, 94], tone);
              const tint = (c) => (au > 0 ? mix(c, [206, 170, 88], au) : c);
              const c1 = tint(mix(jit(base, seed, 0.12), [120, 168, 100], 0.30));
              const c2 = tint(mix(jit(base, seed, 0.12), [96, 146, 92], 0.45));
              const c3 = tint(mix(jit(base, seed, 0.10), [158, 190, 116], 0.40));
              const c4 = tint(mix(jit(base, seed, 0.12), [62, 110, 78], 0.60));
              if (hi) canopies.push(
                { x: lx - w * 0.2, y: gy + cy + ry * 0.18, z: lz + zj, sx: r * 0.70 * dk, sy: ry * 0.75 * dk, sz: r * 0.67 * dk, ry: seed * 6, c: c1 },
                { x: lx - r * 0.40, y: gy + cy - ry * 0.20, z: lz - r * 0.24 + zj * 0.5, sx: r * 0.51 * dk, sy: ry * 0.50 * dk, sz: r * 0.53 * dk, ry: seed * 6, c: c2 },
                { x: lx + r * 0.44, y: gy + cy - ry * 0.04, z: lz + r * 0.26 - zj * 0.4, sx: r * 0.49 * dk, sy: ry * 0.46 * dk, sz: r * 0.48 * dk, ry: seed * 6, c: c2 },
                { x: lx - r * 0.10, y: gy + cy - ry * 0.54, z: lz + zj * 0.3, sx: r * 0.40 * dk, sy: ry * 0.33 * dk, sz: r * 0.38 * dk, ry: seed * 6, c: c4 }
              );
              else canopies.push(
                { x: lx - w * 0.2, y: gy + cy + ry * 0.14, z: lz + zj, sx: r * 0.78 * dk, sy: ry * 0.83 * dk, sz: r * 0.75 * dk, ry: seed * 6, c: c1 },
                { x: lx + r * 0.36, y: gy + cy - ry * 0.24, z: lz - r * 0.22, sx: r * 0.56 * dk, sy: ry * 0.50 * dk, sz: r * 0.56 * dk, ry: seed * 6, c: c2 }
              );
            }
            break;
          }
          case "bush": {
            const r = 26 * o.s;
            const c1 = mix(jit(C_BUSH2, seed, 0.16), [98, 148, 90], seed * 0.3);
            const c2 = mix(jit(C_BUSH1, seed, 0.14), [82, 132, 82], seed * 0.3);
            const c3 = mix(jit(C_BUSH3, seed, 0.12), [130, 174, 110], seed * 0.25);
            if (hi) {
              aos.push({ x: lx, y: gy + 0.6, z: lz, sx: r * 2.0, sy: 1, sz: r * 2.0, c: [255, 255, 255] });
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
            aos.push({ x: lx, y: gy + 0.55, z: lz, sx: 40 * o.s, sy: 1, sz: 40 * o.s, c: [255, 255, 255] });
            trunks.push({ x: lx, y: gy, z: lz, sx: 1.35, sy: h * 0.7, sz: 1.35, ry: seed * 3, c: jit([128, 102, 72], seed, 0.15) });
            canopies.push(
              { x: lx, y: gy + h * 0.94, z: lz, sx: 12 * o.s, sy: 14 * o.s, sz: 12 * o.s, ry: seed * 6, c: jit([96, 150, 88], seed, 0.14) },
              { x: lx - 3.4, y: gy + h * 1.06, z: lz + 2.6, sx: 7.6 * o.s, sy: 8.4 * o.s, sz: 7.6 * o.s, ry: seed * 6, c: jit([120, 170, 104], seed, 0.1) }
            );
            break;
          }
          case "tuft": {
            const k = 0.7 + o.s * 0.8;
            tufts.push({ x: lx, y: gy, z: lz, sx: 15, sy: 15 * k, sz: 15, ry: seed * TAU, c: jit([255, 255, 255], seed, 0.22) });
            break;
          }
          case "flower": {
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
            reeds.push({ x: lx, y: gy, z: lz, sx: h * 0.82, sy: h, sz: h * 0.82, ry: seed * TAU, c: [255, 255, 255] });
            break;
          }
          case "fern": {
            const r = 15 * o.s;
            ferns.push({ x: lx, y: gy, z: lz, sx: r, sy: r * 1.05, sz: r, ry: seed * TAU, c: [255, 255, 255] });
            break;
          }
          case "rock": {
            const r = 17 * o.s;
            if (hi) aos.push({ x: lx, y: gy + 0.45, z: lz, sx: r * 1.9, sy: 1, sz: r * 1.9, c: [255, 255, 255] });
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
            const pole = new THREE.Mesh(K.geoLamp, K.matProp); pole.castShadow = true;
            const head = new THREE.Mesh(K.geoLampHead, K.matLampHead);
            const glow = new THREE.Sprite(K.matLampGlow); glow.position.set(26, 190, 0); glow.scale.setScalar(170);
            const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), K.matLampPool);
            pool.rotation.x = -Math.PI / 2; pool.position.set(26, 1.4, 0); pool.scale.setScalar(250);
            g.add(pole, head, glow, pool);
            grp.add(g);
            break;
          }
          case "bench": {
            const m = new THREE.Mesh(K.geoBench, K.matProp);
            // 本地 +z 是椅子正面：旋转 o.a 后正好朝向路面（原来取反了，靠背对着路）
            m.position.set(lx, gy, lz); m.rotation.y = o.a; m.castShadow = true; m.receiveShadow = true;
            grp.add(m);
            break;
          }
          case "sign": {
            const m = new THREE.Mesh(K.geoSign, K.matProp);
            m.position.set(lx, gy, lz); m.rotation.y = -o.side * Math.PI / 2; m.castShadow = true;
            grp.add(m);
            break;
          }
          case "pick": {
            const g = new THREE.Group();
            const model = new THREE.Mesh(K.geoPick[o.k], K.matProp);
            model.castShadow = true;
            const halo = new THREE.Mesh(K.geoPickHalo, K.matPickHalo);
            halo.rotation.x = -Math.PI / 2; halo.position.y = 0.6; halo.scale.setScalar(30); halo.renderOrder = 1;
            g.add(model, halo);
            g.position.set(lx, gy + 0.5, lz);
            g.rotation.y = seed * TAU;
            g.visible = !this.isPicked(o.id);
            grp.add(g);
            picks.push({ id: o.id, g, baseY: gy + 0.5, ph: 1.3 + seed * 6, halo });
            break;
          }
        }
      }
    }

    // 路肩草边：紧贴路沿两侧的矮草丛（只在近处高细节区块生成），把土路与草地的硬交界揉软。
    // 密度沿路用低频起伏调制成“一丛一丛、时疏时密”，不排成整齐的一行。
    if (hi) {
      const rr = mulberry(((cx * 7349 + cz * 9151) >>> 0) + 419);
      const ph = cx * 1.7 + cz * 0.9;
      for (let zw = oz + 3; zw < oz + VEG; zw += 8) {
        for (let sd = -1; sd <= 1; sd += 2) {
          const clump = 0.5 + 0.5 * Math.sin(zw * 0.043 + sd * 2.3 + ph);
          const keep = rr() < 0.16 + 0.78 * clump * clump, t = rr(), t2 = rr(), t3 = rr(), t4 = rr(), t5 = rr();
          if (!keep) continue;
          const zz = zw + (t5 - 0.5) * 7;
          const xw = pathX(zz) + sd * (HALF + 0.6 + t * t * 15);
          const gy = terrainSurfH(xw, zz);
          const k = 0.45 + t2 * 0.8;    // 比通用草簇矮一些、高低错落
          tufts.push({
            x: xw - ox, y: gy, z: zz - oz, sx: 10 + t3 * 7, sy: 14 * k, sz: 10 + t3 * 7,
            ry: t4 * TAU, c: jit([236, 244, 224], t3, 0.18)
          });
        }
      }
    }

    // 合批：每类植被一个 InstancedMesh
    let inst = 0;
    const add = (geo, mat, list, cast) => { const m = makeInstanced(geo, mat, list, cast, false); if (m) { grp.add(m); inst += list.length; } };
    if (hi) add(K.geoAO, K.matAO, aos, false, false);
    add(G.geoTrunk, K.matBark, trunks, true);
    add(G.geoTrunk, K.matBirch, birches, true);
    add(G.geoCanopy, K.matCanopy, canopies, true);
    add(G.geoConifer, K.matCanopy, conifers, true);
    add(G.geoBush, K.matCanopy, bushes, true);
    if (hi) {
      add(K.geoTuft, K.matGrass, tufts, false);
      add(K.geoStem, K.matStem, stems, false);
      add(K.geoPetal, K.matPetal, petals, false);
      add(K.geoCenter, K.matCenter, centers, false);
      add(K.geoBloom, K.matBloom, blooms, false);
    }
    add(K.geoReed, K.matReed, reeds, true);
    if (hi) add(K.geoFern, K.matFern, ferns, false);
    add(G.geoRock, K.matRock, rocks, hi);

    this.group.add(grp);
    const obj = { cx, cz, group: grp, picks, inst, hi };
    this.chunks.set(this._chunkKey(cx, cz), obj);
    return obj;
  }

  _dropChunk(key) {
    const c = this.chunks.get(key); if (!c) return;
    c.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    this.group.remove(c.group);
    this.chunks.delete(key);
  }

  /** 每帧：维护相机周围区块 & 小发现漂浮动画 */
  update(camX, camZ, time) {
    const cx = Math.floor(camX / VEG), cz = Math.floor(camZ / VEG);
    const R = this.radius;
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dz * dz > R * R + 1) continue;
      const hi = Math.max(Math.abs(dx), Math.abs(dz)) <= 1;   // 近处 3×3 区块高细节，外圈低模
      const k = this._chunkKey(cx + dx, cz + dz);
      const c = this.chunks.get(k);
      if (!c) this._buildChunk(cx + dx, cz + dz, hi);
      else if (c.hi !== hi) this._lodQ.add(k);
    }
    for (const [k, c] of this.chunks) {
      // 严格按可见晶格（与上方生成条件一致）回收，避免外圈残留区块白白占 draw call
      const ddx = c.cx - cx, ddz = c.cz - cz;
      if (ddx * ddx + ddz * ddz > R * R + 1) { this._dropChunk(k); this._lodQ.delete(k); }
    }
    // LOD 切换分摊到多帧（每帧最多重建 2 块），跨区块边界不卡顿
    if (this._lodQ.size) {
      let n = 2;
      for (const k of Array.from(this._lodQ)) {
        const c = this.chunks.get(k);
        if (!c) { this._lodQ.delete(k); continue; }
        const wantHi = Math.max(Math.abs(c.cx - cx), Math.abs(c.cz - cz)) <= 1;
        if (c.hi === wantHi) { this._lodQ.delete(k); continue; }
        this._dropChunk(k);
        this._buildChunk(c.cx, c.cz, wantHi);
        this._lodQ.delete(k);
        if (--n <= 0) break;
      }
    }
    // 小发现：轻微呼吸 + 地面光晕闪动
    for (const c of this.chunks.values()) {
      if (Math.abs(c.cx - cx) > 1 || Math.abs(c.cz - cz) > 1) continue;
      for (const p of c.picks) {
        const vis = !this.isPicked(p.id);
        if (p.g.visible !== vis) p.g.visible = vis;
        if (!vis) continue;
        // 小物件落在地上：只做很轻的呼吸（±0.5）和光晕明暗，不再上下飘在半空
        p.g.position.y = p.baseY + Math.sin(time * 1.6 + p.ph) * 0.5 + 0.3;
        p.halo.scale.setScalar(30 * (0.92 + 0.10 * Math.sin(time * 2.4 + p.ph)));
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
    K.matLampHead.emissiveIntensity = 0.15 + level * 1.6;
    K.matLampGlow.opacity = level * 0.85;
    K.matLampPool.opacity = level * 0.20;
  }
}

export { WIND };
