/* ============================================================================
 * vegetation.js — 植被 / 石头 / 长椅 / 路灯 / 路牌 / 小发现（Three.js 实例化区块）
 * 生成分布完全沿用原版 getChunk2 / roadObjsFor 的确定性随机，
 * 每 480×480 一个区块：所有植被用 InstancedMesh 合批，长椅/路灯/路牌/小发现是独立小模型。
 * ========================================================================== */
import * as THREE from "three";
import {
  VEG, CG, CH, HALF, TAU, clamp, lerp, mix, groundH, pathX, getGenChunk, mulberry, PICKS, CREEK_HALF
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

/* ------------------------------ 风吹摆动注入 ------------------------------ */
const WIND = { value: 0 };
function windify(mat, amp) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindT = WIND;
    shader.vertexShader = "uniform float uWindT;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float wph = instanceMatrix[3].x * 0.071 + instanceMatrix[3].z * 0.093;
        float wk = max(0.0, position.y);
        float wv = sin(uWindT * 1.35 + wph) + 0.45 * sin(uWindT * 2.2 + wph * 1.7);
        transformed.x += wv * wk * wk * ${amp.toFixed(3)};
        transformed.z += wv * wk * 0.55 * ${amp.toFixed(3)};
      #endif`
    );
  };
  mat.customProgramCacheKey = () => "wind" + amp;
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
function buildTuftGeo() {
  const p = [], c = [], idx = [];
  const cb = colLin(70, 116, 64), cm = colLin(88, 140, 80), ct = colLin(122, 172, 98);
  const N = 5;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * TAU + 0.5, ca = Math.cos(a), sa = Math.sin(a);
    const px = -sa, pz = ca;                    // 宽度方向
    const h = 0.72 + 0.28 * ((i * 37) % 5) / 5;
    const lean = 0.28 + 0.22 * ((i * 13) % 4) / 3;
    const w = 0.13;
    const base = [ca * 0.10, 0, sa * 0.10];
    const mid = [ca * (0.10 + lean * 0.45), h * 0.55, sa * (0.10 + lean * 0.45)];
    const tip = [ca * (0.10 + lean), h, sa * (0.10 + lean)];
    const o = p.length / 3;
    p.push(base[0] - px * w, 0, base[2] - pz * w, base[0] + px * w, 0, base[2] + pz * w);
    p.push(mid[0] - px * w * 0.62, mid[1], mid[2] - pz * w * 0.62, mid[0] + px * w * 0.62, mid[1], mid[2] + pz * w * 0.62);
    p.push(tip[0], tip[1], tip[2]);
    c.push(...cb, ...cb, ...cm, ...cm, ...ct);
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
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
    // 顶盖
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
  const cd = colLin(70, 122, 74), cm = colLin(88, 142, 84), ct = colLin(116, 170, 106);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + 0.35, ca = Math.cos(a), sa = Math.sin(a);
    const px = -sa, pz = ca;
    const L = 0.82 + 0.18 * ((i * 3) % 4) / 3;
    const segs = 4, o = p.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const rad = 0.06 + t * L;
      const y = 0.08 + Math.sin(t * Math.PI * 0.9) * 0.40 - t * t * 0.22;
      const w = 0.20 * Math.sin(Math.min(1, t * 1.15 + 0.12) * Math.PI) + 0.02;
      const cx = ca * rad, cz = sa * rad;
      p.push(cx - px * w, y, cz - pz * w, cx + px * w, y, cz + pz * w);
      const cc = s < 2 ? cd : s < 3 ? cm : ct;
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

/* ------------------------------ 共享材质 / 几何 ------------------------------ */
function createKit() {
  const kit = {};
  const blob = () => new THREE.IcosahedronGeometry(1, 1);

  kit.matCanopy = new THREE.MeshLambertMaterial({ flatShading: true }); windify(kit.matCanopy, 0.055);
  kit.matBark = new THREE.MeshLambertMaterial({ flatShading: true });
  kit.matGrass = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matGrass, 0.14);
  kit.matReed = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matReed, 0.11);
  kit.matFern = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); windify(kit.matFern, 0.07);
  kit.matBloom = new THREE.MeshLambertMaterial({ flatShading: true }); windify(kit.matBloom, 0.085);
  kit.matRock = new THREE.MeshLambertMaterial({ flatShading: true });
  kit.matProp = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

  kit.geoBlob = blob();
  kit.geoBloom = new THREE.IcosahedronGeometry(1, 0);
  kit.geoTrunk = new THREE.CylinderGeometry(0.68, 1, 1, 6, 1); kit.geoTrunk.translate(0, 0.5, 0);
  kit.geoTuft = buildTuftGeo();
  kit.geoReed = buildReedGeo();
  kit.geoFern = buildFernGeo();
  kit.geoRock = new THREE.DodecahedronGeometry(1, 0);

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
const C_LEAF1 = [74, 124, 72], C_LEAF2 = [94, 146, 86], C_LEAF3 = [112, 164, 100];
const C_TRUNK = [128, 98, 68];
const C_BUSH1 = [78, 128, 78], C_BUSH2 = [96, 146, 90], C_BUSH3 = [112, 162, 102];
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
    this.radius = opts.radius || 2;
    this.stats = { chunks: 0, instances: 0 };
  }

  _chunkKey(cx, cz) { return cx + "," + cz; }

  _buildChunk(cx, cz) {
    const K = this.kit;
    const ox = cx * VEG, oz = cz * VEG;
    const grp = new THREE.Group(); grp.position.set(ox, 0, oz);
    const trunks = [], canopies = [], tufts = [], blooms = [], stems = [], reeds = [], ferns = [], rocks = [];
    const picks = [];

    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const cell = getGenChunk(cx * 2 + i, cz * 2 + j);
      for (const o of cell.objs) {
        const lx = o.x - ox, lz = o.z - oz;
        // 用与地形网格一致的插值高度：远离道路的列间距很大，直接 groundH 会让坡上的植被浮空/陷地
        const gy = terrainSurfH(o.x, o.z);
        const seed = o.seed || 0;
        switch (o.t) {
          case "tree": {
            const h = o.h, r = o.r, w = clamp(r * 0.15, 3, 20), th = Math.max(h * 0.3, h * 0.66 - r * 0.45);
            const cy = h * 0.66, ry = r * 0.86;
            trunks.push({ x: lx, y: gy, z: lz, sx: w * 0.62, sy: th, sz: w * 0.62, ry: seed * 3, c: jit(C_TRUNK, seed, 0.16) });
            const dk = 0.9 + seed * 0.2, zj = (seed - 0.5) * r * 0.34;
            const c1 = mix(jit(C_LEAF1, seed, 0.14), [84, 134, 80], seed * 0.25);
            const c2 = mix(jit(C_LEAF2, seed, 0.12), [102, 152, 88], seed * 0.2);
            const c3 = jit(C_LEAF3, seed, 0.1);
            canopies.push(
              { x: lx - w * 0.2, y: gy + cy + ry * 0.1, z: lz + zj, sx: r * dk, sy: ry * dk, sz: r * 0.92 * dk, ry: seed * 6, c: c1 },
              { x: lx - r * 0.34, y: gy + cy - ry * 0.26, z: lz - r * 0.18 + zj * 0.5, sx: r * 0.66 * dk, sy: ry * 0.6 * dk, sz: r * 0.66 * dk, ry: seed * 6, c: c2 },
              { x: lx + r * 0.4, y: gy + cy - ry * 0.1, z: lz + r * 0.22 - zj * 0.4, sx: r * 0.6 * dk, sy: ry * 0.54 * dk, sz: r * 0.6 * dk, ry: seed * 6, c: c2 },
              { x: lx - r * 0.1, y: gy + cy - ry * 0.56, z: lz + zj * 0.3, sx: r * 0.42 * dk, sy: ry * 0.36 * dk, sz: r * 0.42 * dk, ry: seed * 6, c: c3 }
            );
            break;
          }
          case "bush": {
            const r = 26 * o.s;
            canopies.push(
              { x: lx - r * 0.42, y: gy + r * 0.42, z: lz, sx: r * 0.78, sy: r * 0.66, sz: r * 0.78, ry: seed * 6, c: jit(C_BUSH1, seed, 0.14) },
              { x: lx + r * 0.36, y: gy + r * 0.36, z: lz + r * 0.12, sx: r * 0.72, sy: r * 0.6, sz: r * 0.72, ry: seed * 6, c: jit(C_BUSH2, seed, 0.12) },
              { x: lx - r * 0.02, y: gy + r * 0.82, z: lz - r * 0.06, sx: r * 0.62, sy: r * 0.52, sz: r * 0.62, ry: seed * 6, c: C_BUSH3 }
            );
            // 灌木上的小粉花点
            blooms.push(
              { x: lx - r * 0.24, y: gy + r * 0.56, z: lz + r * 0.66, sx: 2.7, sy: 2.7, sz: 2.7, c: [230, 150, 140] },
              { x: lx + r * 0.3, y: gy + r * 0.82, z: lz + r * 0.5, sx: 2.5, sy: 2.5, sz: 2.5, c: [236, 160, 148] }
            );
            break;
          }
          case "sapling": {
            const h = 54 * o.s;
            trunks.push({ x: lx, y: gy, z: lz, sx: 1.25, sy: h * 0.7, sz: 1.25, ry: seed * 3, c: jit([128, 102, 72], seed, 0.15) });
            canopies.push(
              { x: lx, y: gy + h * 0.96, z: lz, sx: 15 * o.s, sy: 17 * o.s, sz: 15 * o.s, ry: seed * 6, c: jit([92, 146, 86], seed, 0.12) },
              { x: lx - 4, y: gy + h * 1.08, z: lz + 3, sx: 9 * o.s, sy: 10 * o.s, sz: 9 * o.s, ry: seed * 6, c: jit([112, 164, 102], seed, 0.1) }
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
            stems.push({ x: lx, y: gy, z: lz, sx: 0.85, sy: sh, sz: 0.85, c: C_STEM });
            blooms.push({
              x: lx, y: gy + sh + 1.0, z: lz, sx: 3.9, sy: 3.3, sz: 3.9,
              ry: seed * 6, c: jit(C_FLOWER[o.c || 0], seed, 0.1)
            });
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
            rocks.push({ x: lx, y: gy + r * 0.26, z: lz, sx: r, sy: r * 0.72, sz: r * 0.86, ry: seed * TAU, rx: (seed - 0.5) * 0.3, c: jit(C_ROCK, seed, 0.14) });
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

    // 合批：每类植被一个 InstancedMesh
    let inst = 0;
    const add = (geo, mat, list, cast) => { const m = makeInstanced(geo, mat, list, cast, false); if (m) { grp.add(m); inst += list.length; } };
    add(K.geoTrunk, K.matBark, trunks, true);
    add(K.geoBlob, K.matCanopy, canopies, true);
    add(K.geoTuft, K.matGrass, tufts, false);
    add(K.geoTrunk, K.matBark, stems, false);
    add(K.geoBloom, K.matBloom, blooms, false);
    add(K.geoReed, K.matReed, reeds, true);
    add(K.geoFern, K.matFern, ferns, false);
    add(K.geoRock, K.matRock, rocks, true);

    this.group.add(grp);
    const obj = { cx, cz, group: grp, picks, inst };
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
      const k = this._chunkKey(cx + dx, cz + dz);
      if (!this.chunks.has(k)) this._buildChunk(cx + dx, cz + dz);
    }
    for (const [k, c] of this.chunks) {
      if (Math.abs(c.cx - cx) > R + 1 || Math.abs(c.cz - cz) > R + 1) this._dropChunk(k);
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
