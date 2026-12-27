/* ============================================================================
 * actors.js — 玩家小模型 / 联机伙伴（名字牌 + 表情气泡）/ 蝴蝶 / 落叶 / 萤火虫
 * 人物比例与配色沿用原版 drawPeer：珊瑚色上衣、蓝灰裤子、深棕头发。
 * ========================================================================== */
import * as THREE from "three";
import {
  TAU, clamp, lerp, mix, mulberry, groundH, pathX, getGenChunk, CG, shade
} from "./world.js";

/* ------------------------------ 小工具 ------------------------------ */
function lam(color, flat = false) {
  return new THREE.MeshLambertMaterial({ color, flatShading: flat });
}
const _ac = new THREE.Color();
function colLin(r, g, b) { _ac.setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, THREE.SRGBColorSpace); return [_ac.r, _ac.g, _ac.b]; }
const _hc = new THREE.Color();
function hexLin(hex) { _hc.set(hex); return [_hc.r, _hc.g, _hc.b]; }
function rrPath(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}

export function nameTexture(name) {
  const c = document.createElement("canvas"), g = c.getContext("2d");
  const font = "600 34px -apple-system,'PingFang SC','Microsoft YaHei',sans-serif";
  g.font = font; const w = Math.ceil(g.measureText(name).width);
  c.width = w + 36; c.height = 56;
  g.font = font; g.textAlign = "center"; g.textBaseline = "middle";
  g.lineWidth = 7; g.lineJoin = "round"; g.strokeStyle = "rgba(30,25,20,.62)";
  g.strokeText(name, c.width / 2, c.height / 2 + 2);
  g.fillStyle = "rgba(255,250,240,.97)"; g.fillText(name, c.width / 2, c.height / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return { tex: t, aspect: c.width / c.height };
}
export function emoteTexture(e) {
  const s = 96, c = document.createElement("canvas"); c.width = c.height = s;
  const g = c.getContext("2d");
  rrPath(g, 5, 5, s - 10, s - 10, 24);
  g.fillStyle = "rgba(255,250,240,.97)"; g.fill();
  g.lineWidth = 3.5; g.strokeStyle = "rgba(150,96,62,.62)"; g.stroke();
  g.font = "50px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(e, s / 2, s / 2 + 3);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ------------------------------ 人物小模型 ------------------------------ */
/* 顶点色合批的低模小人（所有玩家共用同一套几何模板；每个小人 12 个刚体段 mesh）：
   - 头：Lathe 头型 + 耳朵 / 眼白 + 虹膜 + 瞳孔 + 高光 / 眉毛 / 鼻 / 腮红 / 微笑；
     头发：后倾发盖 + 侧分刘海四缕 + 鬓角 + 后颈发尾 + 头顶碎发；
   - 珊瑚色连帽衫：立领（含内折）、堆在后颈的兜帽、抽绳和绳结、袋鼠兜、下摆/袖口收边；
   - 蓝灰长裤 + 奶白底运动鞋（鞋头、鞋带、珊瑚色后跟）+ 长袖 + 手；
   - 骨架：髋→膝→踝（脚掌单独关节）、肩→肘（前臂连手），支撑自然走路/坐姿。 */
const AV = {
  skin: 0xf3cfae, skinSh: 0xe6bd99, blush: 0xee9e89, lip: 0x99584c,
  hair: 0x5a4436, hairDk: 0x49372c, brow: 0x4c392d,
  white: 0xfff8f0, iris: 0x5a3f2c, pupil: 0x241a14, glint: 0xffffff,
  hoodie: 0xe2866c, hoodieDk: 0xcb7058, hoodieLt: 0xea927a, hoodieLn: 0xb65f49,
  cream: 0xfbf1e1, string: 0xf7ead6,
  pants: 0x46546e, pantsDk: 0x3a475d,
  shoe: 0x4c596b, sole: 0xf1ead9, accent: 0xe2866c
};
class Seg {
  constructor() { this.p = []; this.n = []; this.c = []; }
  add(geo, hex, pos = [0, 0, 0], rot = [0, 0, 0], scl = [1, 1, 1]) {
    const g = geo.clone();
    const _q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
    const _m = new THREE.Matrix4().compose(new THREE.Vector3(pos[0], pos[1], pos[2]), _q, new THREE.Vector3(scl[0], scl[1], scl[2]));
    g.applyMatrix4(_m);
    const ng = g.index ? g.toNonIndexed() : g;
    const pa = ng.attributes.position.array, na = ng.attributes.normal.array, c = hexLin(hex);
    for (let i = 0; i < pa.length; i += 3) {
      this.p.push(pa[i], pa[i + 1], pa[i + 2]);
      this.n.push(na[i], na[i + 1], na[i + 2]);
      this.c.push(c[0], c[1], c[2]);
    }
    g.dispose(); if (ng !== g) ng.dispose();
    return this;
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
let _avMat = null, _avParts = null;
export function avatarMat() { if (!_avMat) _avMat = new THREE.MeshLambertMaterial({ vertexColors: true }); return _avMat; }
const V2 = (r, y) => new THREE.Vector2(Math.max(0.001, r), y);
function buildAvatarParts() {
  const P = {};
  const Sph = new THREE.SphereGeometry(1, 16, 12);
  const SphLo = new THREE.SphereGeometry(1, 12, 9);

  /* —— 头（局部原点 = 头中心） —— */
  {
    const sb = new Seg();
    const headProf = [[0,-8.3],[2.2,-8.05],[4.3,-7.5],[6.1,-6.1],[7.15,-4.2],[7.8,-1.8],[8.05,0.9],[7.9,3.6],[7.3,6.1],[5.9,7.8],[3.5,8.55],[0,8.85]]
      .map((q) => V2(q[0], q[1]));
    sb.add(new THREE.LatheGeometry(headProf, 28), AV.skin, [0, 0, 0], [0, 0, 0], [1, 1, 0.94]);
    // 耳朵
    for (const s of [-1, 1]) {
      sb.add(Sph, AV.skinSh, [s * 7.82, 0.1, -0.2], [0, 0, 0], [0.95, 2.0, 1.25]);
      sb.add(Sph, AV.skin, [s * 8.02, 0.15, 0.45], [0, 0, 0], [0.42, 0.95, 0.62]);
    }
    // 腮红 / 鼻子
    for (const s of [-1, 1]) sb.add(Sph, AV.blush, [s * 4.85, -1.75, 6.55], [0, 0, 0], [1.45, 0.9, 0.32]);
    sb.add(Sph, AV.skinSh, [0, -0.85, 7.7], [0, 0, 0], [0.95, 0.8, 0.85]);
    // 眼睛：眼白 / 虹膜 / 瞳孔 / 高光 / 眉
    for (const s of [-1, 1]) {
      const ex = s * 3.05, ey = 0.85;
      sb.add(Sph, AV.white, [ex, ey, 7.08], [0, 0, 0], [1.58, 1.86, 0.5]);
      sb.add(Sph, AV.iris, [ex, ey - 0.03, 7.5], [0, 0, 0], [0.82, 1.06, 0.4]);
      sb.add(Sph, AV.pupil, [ex, ey - 0.03, 7.68], [0, 0, 0], [0.46, 0.62, 0.3]);
      sb.add(SphLo, AV.glint, [ex + 0.28, ey + 0.45, 7.86], [0, 0, 0], [0.26, 0.3, 0.18]);
      sb.add(new THREE.CapsuleGeometry(0.2, 1.12, 3, 8), AV.brow, [ex, 2.72, 7.3], [0, 0, Math.PI / 2 - s * 0.10], [1, 1, 0.5]);
    }
    // 微笑（Torus 圆弧底部朝下）
    const mArc = 1.95;
    sb.add(new THREE.TorusGeometry(1.35, 0.27, 6, 14, mArc), AV.lip, [0, -3.2, 7.0], [0, 0, -Math.PI / 2 - mArc / 2], [1, 1, 0.8]);
    // 头发：后倾发盖（露出脸）+ 后颈发尾 + 鬓角 + 侧分刘海 + 头顶碎发
    sb.add(new THREE.SphereGeometry(9.2, 28, 18, 0, TAU, 0, Math.PI * 0.5), AV.hair, [0, 0.6, -0.25], [-0.30, 0, 0], [1.0, 1.0, 0.98]);
    sb.add(Sph, AV.hairDk, [0, -4.6, -4.85], [0.25, 0, 0], [4.7, 3.4, 2.5]);
    for (const s of [-1, 1]) sb.add(Sph, AV.hair, [s * 6.9, -0.9, 3.1], [0, 0, s * 0.15], [1.55, 3.2, 2.35]);
    sb.add(Sph, AV.hair, [-3.8, 5.1, 5.7], [0.15, 0, -0.35], [3.0, 2.15, 2.15]);
    sb.add(Sph, AV.hair, [-0.5, 5.5, 6.12], [0.12, 0, 0.28], [2.9, 2.0, 1.95]);
    sb.add(Sph, AV.hair, [2.7, 5.2, 5.82], [0.1, 0, 0.5], [2.5, 1.85, 2.05]);
    sb.add(Sph, AV.hair, [5.2, 4.55, 4.7], [0, 0, 0.55], [1.65, 1.65, 1.8]);
    // 头顶发量（盖住发盖与头型之间的空隙，避免露头皮）
    sb.add(Sph, AV.hair, [0, 6.75, 0.25], [0, 0, 0], [7.9, 2.7, 6.4]);
    sb.add(Sph, AV.hair, [0.9, 9.25, -0.7], [0, 0, 0.5], [2.0, 0.9, 1.6]);
    P.head = sb.build();
  }

  /* —— 躯干（连帽衫 + 颈部 + 兜帽 + 抽绳 + 袋鼠兜） —— */
  {
    const sb = new Seg();
    const bodyProf = [[6.9,15.2],[7.35,15.8],[7.05,18.0],[6.72,22.0],[6.9,26.5],[7.5,31.0],[7.45,34.6],[6.75,37.0],[5.35,38.7],[3.9,39.4],[3.1,39.7]]
      .map((q) => V2(q[0], q[1]));
    sb.add(new THREE.LatheGeometry(bodyProf, 24), AV.hoodie, [0, 0, 0], [0, 0, 0], [1, 1, 0.66]);
    const hemProf = [[7.3,15.12],[7.55,15.6],[7.26,16.45],[7.0,16.3]].map((q) => V2(q[0], q[1]));
    sb.add(new THREE.LatheGeometry(hemProf, 24), AV.hoodieDk, [0, 0, 0], [0, 0, 0], [1, 1, 0.66]);
    // 裤腰/胯（填住两腿之间，被下摆遮住大半）
    sb.add(Sph, AV.pants, [0, 16.55, 0], [0, 0, 0], [5.6, 2.75, 4.1]);
    // 脖子
    sb.add(new THREE.CylinderGeometry(2.55, 2.95, 4.8, 16), AV.skin, [0, 41.5, 0.2], [0, 0, 0], [1, 1, 1]);
    // 立领（外侧翻起 + 内折）
    const colProf = [[3.4,38.5],[4.45,38.8],[4.65,39.65],[4.05,40.4],[3.35,40.15],[3.05,39.75],[3.1,38.9]].map((q) => V2(q[0], q[1]));
    sb.add(new THREE.LatheGeometry(colProf, 22), AV.hoodieDk, [0, 0, 0], [0, 0, 0], [1, 1, 0.72]);
    // 兜帽堆在后颈
    sb.add(Sph, 0xc06650, [0, 36.9, -4.55], [-0.34, 0, 0], [5.6, 2.85, 2.85]);
    sb.add(Sph, AV.hoodieLt, [0, 38.0, -3.45], [-0.24, 0, 0], [3.7, 1.35, 1.55]);
    // 抽绳 + 绳结
    for (const s of [-1, 1]) {
      sb.add(new THREE.CapsuleGeometry(0.19, 3.9, 3, 8), AV.string, [s * 1.35, 34.35, 4.55], [0.1, 0, s * 0.05], [1, 1, 1]);
      sb.add(SphLo, AV.string, [s * 1.5, 32.25, 4.62], [0, 0, 0], [0.4, 0.4, 0.4]);
    }
    // 袋鼠兜 + 两道斜插袋口
    sb.add(Sph, AV.hoodieDk, [0, 22.6, 4.0], [0, 0, 0], [4.85, 2.9, 1.05]);
    for (const s of [-1, 1]) sb.add(new THREE.BoxGeometry(0.32, 3.0, 0.3), AV.hoodieLn, [s * 3.3, 22.6, 4.72], [0, 0, s * 0.5], [1, 1, 1]);
    P.torso = sb.build();
  }

  /* —— 上臂 / 前臂+手 —— */
  {
    const su = new Seg();
    su.add(new THREE.CapsuleGeometry(2.45, 2.2, 5, 16), AV.hoodie, [0, -2.95, 0], [0, 0, 0], [1, 1, 1]);
    P.upperArm = su.build();
    const sf = new Seg();
    sf.add(new THREE.CapsuleGeometry(2.08, 2.4, 5, 16), AV.hoodie, [0, -2.95, 0], [0, 0, 0], [1, 1, 1]);
    sf.add(new THREE.CylinderGeometry(2.18, 2.05, 1.15, 16), AV.hoodieDk, [0, -5.72, 0], [0, 0, 0], [1, 1, 1]);
    sf.add(Sph, AV.skin, [0, -7.15, 0.15], [0, 0, 0], [1.95, 2.3, 2.4]);
    P.foreArm = sf.build();
  }

  /* —— 大腿 / 小腿+裤脚 / 运动鞋 —— */
  {
    const st = new Seg();
    st.add(new THREE.CapsuleGeometry(3.12, 1.55, 5, 16), AV.pants, [0, -3.42, 0], [0, 0, 0], [1, 1, 1]);
    P.thigh = st.build();
    const ss = new Seg();
    ss.add(new THREE.CapsuleGeometry(2.85, 2.0, 5, 16), AV.pants, [0, -3.45, 0], [0, 0, 0], [1, 1, 1]);
    ss.add(new THREE.CylinderGeometry(2.92, 2.8, 0.95, 16), AV.pantsDk, [0, -6.62, 0], [0, 0, 0], [1, 1, 1]);
    P.shin = ss.build();
    const sf = new Seg();
    sf.add(new THREE.BoxGeometry(5.9, 1.35, 10.6), AV.sole, [0, -2.02, 1.7], [0, 0, 0], [1, 1, 1]);
    sf.add(Sph, AV.shoe, [0, -0.62, 1.25], [0, 0, 0], [2.92, 1.9, 4.85]);
    sf.add(Sph, AV.sole, [0, -1.22, 4.15], [0, 0, 0], [2.62, 1.35, 2.1]);
    sf.add(new THREE.BoxGeometry(1.5, 1.5, 0.6), AV.accent, [0, -0.42, -3.32], [0, 0, 0], [1, 1, 1]);
    for (const zz of [1.0, 2.25]) sf.add(new THREE.BoxGeometry(2.35, 0.32, 0.62), AV.cream, [0, 0.66, zz], [-0.18, 0, 0], [1, 1, 1]);
    P.foot = sf.build();
  }
  return P;
}

export function buildAvatar() {
  if (!_avParts) _avParts = buildAvatarParts();
  const P = _avParts, mat = avatarMat();
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const mk = (geo) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; return m; };
  const torso = mk(P.torso); body.add(torso);
  // 头组：绕头心（供走路轻微反向点头 / 待机东张西望）
  const head = new THREE.Group(); head.position.set(0, 48.2, 0); body.add(head);
  const headMesh = mk(P.head); head.add(headMesh);
  // 手臂：肩 → 肘（前臂连手）
  const arms = [], elbows = [];
  for (const s of [-1, 1]) {
    const sh = new THREE.Group(); sh.position.set(s * 8.6, 36.2, 0); body.add(sh);
    sh.add(mk(P.upperArm));
    const el = new THREE.Group(); el.position.set(0, -6.35, 0); sh.add(el);
    el.add(mk(P.foreArm));
    arms.push(sh); elbows.push(el);
  }
  // 腿：髋 → 膝 → 踝（脚掌单独关节）
  const legs = [], shins = [], feet = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(s * 4.45, 17.2, 0); body.add(hip);
    hip.add(mk(P.thigh));
    const sh = new THREE.Group(); sh.position.set(0, -7.2, 0); hip.add(sh);
    sh.add(mk(P.shin));
    const ft = new THREE.Group(); ft.position.set(0, -7.3, 0); sh.add(ft);
    ft.add(mk(P.foot));
    legs.push(hip); shins.push(sh); feet.push(ft);
  }
  return {
    group: root, body, torso, head, headMesh,
    armL: arms[0], armR: arms[1], elbowL: elbows[0], elbowR: elbows[1],
    legL: legs[0], legR: legs[1], shinL: shins[0], shinR: shins[1], footL: feet[0], footR: feet[1]
  };
}

/** 自然散步姿态。
 *  walk: 0..1 行走权重；phase: 步频相位（每 2π 一个完整左右步，建议 ≈1Hz 即 6.3 rad/s）；
 *  sitV: 0..1 坐姿过渡；time: 呼吸/待机时间 */
export function poseAvatar(av, walk, phase, sitV, time) {
  const w = clamp(walk, 0, 1);
  const sv = sitV * sitV * (3 - 2 * sitV);
  const p = phase;
  /* 腿：步幅放松（0.46 rad），支撑相几乎伸直、摆动相屈膝；落地下沉少、不赶路 */
  const stride = 0.46 * w;
  const legL = -Math.sin(p) * stride, legR = Math.sin(p) * stride;
  const bendL = Math.pow(Math.max(0, Math.cos(p)), 1.6) * 0.9 * w;
  const bendR = Math.pow(Math.max(0, -Math.cos(p)), 1.6) * 0.9 * w;
  const softKnee = 0.035 * w;
  const HIP_SIT = -1.48, KNEE_SIT = 1.34;
  av.legL.rotation.x = lerp(legL, HIP_SIT, sv);
  av.legR.rotation.x = lerp(legR, HIP_SIT, sv);
  av.shinL.rotation.x = lerp(bendL + softKnee, KNEE_SIT, sv);
  av.shinR.rotation.x = lerp(bendR + softKnee, KNEE_SIT, sv);
  /* 脚掌：支撑相贴地、蹬地时脚尖略下压、坐着放平 */
  const footWalkL = clamp(-(legL + bendL + softKnee) * 0.8, -0.42, 0.42);
  const footWalkR = clamp(-(legR + bendR + softKnee) * 0.8, -0.42, 0.42);
  av.footL.rotation.x = lerp(footWalkL, 0.14, sv);
  av.footR.rotation.x = lerp(footWalkR, 0.14, sv);
  /* 手臂：与同侧腿反向摆（左腿前 → 左臂后），肘部放松微屈、前摆时屈得多一点 */
  const swing = 0.34 * w;
  av.armL.rotation.x = lerp(Math.sin(p) * swing, -0.34, sv);
  av.armR.rotation.x = lerp(-Math.sin(p) * swing, -0.34, sv);
  av.armL.rotation.z = lerp(-0.09, 0.13, sv);
  av.armR.rotation.z = lerp(0.09, -0.13, sv);
  av.elbowL.rotation.x = lerp(-0.19 - 0.26 * Math.max(0, -Math.sin(p)) * w, -0.82, sv);
  av.elbowR.rotation.x = lerp(-0.19 - 0.26 * Math.max(0, Math.sin(p)) * w, -0.82, sv);
  /* 躯干：支撑中点略高、双脚着地略低；肩胯轻扭 + 头反向稳一稳；待机呼吸 */
  const breathe = Math.sin(time * 1.5) * 0.22 * (1 - w) * (1 - sv);
  const bob = (0.72 * Math.cos(2 * p) + 0.10) * w * (1 - sv);
  av.body.position.y = bob + breathe;
  av.body.rotation.x = 0.032 * w * (1 - sv) + 0.02 * sv;
  av.body.rotation.z = Math.sin(p) * 0.026 * w * (1 - sv);
  av.body.rotation.y = -Math.sin(p) * 0.05 * w * (1 - sv);
  if (av.head) {
    av.head.rotation.y = Math.sin(p) * 0.042 * w * (1 - sv) + Math.sin(time * 0.42) * 0.045 * (1 - w) * (1 - sv);
    av.head.rotation.x = -Math.sin(2 * p) * 0.014 * w + Math.sin(time * 1.5) * 0.010 * (1 - w) * (1 - sv);
  }
}

/* ------------------------------ 联机伙伴视图 ------------------------------ */
export class PeerViews {
  constructor(scene) {
    this.scene = scene;
    this.views = new Map();
    this._emoteCache = new Map();
  }

  _create(pr) {
    const av = buildAvatar();
    const group = new THREE.Group();
    group.add(av.group);
    const nt = nameTexture(pr.n || "散步者");
    const labelMat = new THREE.SpriteMaterial({ map: nt.tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
    const label = new THREE.Sprite(labelMat);
    const H = 15; label.scale.set(H * nt.aspect, H, 1);
    label.renderOrder = 60;
    group.add(label);
    const bubbleMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false, opacity: 0 });
    const bubble = new THREE.Sprite(bubbleMat);
    bubble.scale.setScalar(1); bubble.renderOrder = 61; bubble.visible = false;
    group.add(bubble);
    this.scene.add(group);
    const v = { group, av, label, labelMat, labelH: H, bubble, bubbleMat, name: pr.n, yaw: pr.yaw || 0, sitV: 0, emoteKey: null };
    this.views.set(pr.id ?? pr._id, v);
    return v;
  }

  /** 每帧同步 net.peers → 3D 小人 */
  sync(peers, time, dt) {
    const alive = new Set();
    for (const [id, pr] of peers) {
      pr._id = id; alive.add(id);
      let v = this.views.get(id);
      if (!v) v = this._create(pr);
      const gy = groundH(pr.x, pr.z);
      v.group.position.set(pr.x, gy, pr.z);
      // 朝向：始终跟本人同步过来的相机 yaw（站、走、坐都一样）——两个人面对面站/走时，
      // 各自看到的就是对方正看着自己的方向；不再用位移方向去猜（原地转身/停下会看不到脸）
      {
        const targetYaw = pr.yaw || 0;
        let d = targetYaw - v.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
        v.yaw += d * Math.min(1, dt * 12);
      }
      v.av.group.rotation.y = v.yaw;
      v.sitV = pr.sitV || 0;
      poseAvatar(v.av, pr.walk || 0, pr.ph || 0, v.sitV, time);
      const headY = 64.4 - 0.3 * v.sitV;   // 新模型发顶 ~57.2（坐姿髋高 17.2 直接落在椅面 14 上）
      v.label.position.set(0, headY, 0);

      // 表情气泡
      if (pr.emote) {
        const age = (performance.now() - pr.emote.t0) / 1000;
        if (age > 2.8) { pr.emote = null; }
        else {
          const key = pr.emote.e;
          if (v.emoteKey !== key) {
            v.emoteKey = key;
            let tex = this._emoteCache.get(key);
            if (!tex) { tex = emoteTexture(key); this._emoteCache.set(key, tex); }
            v.bubbleMat.map = tex; v.bubbleMat.needsUpdate = true;
          }
          const k = Math.min(1, age / 2.8), rise = 15 * (1 - (1 - k) * (1 - k));
          const pop = age < 0.18 ? (age / 0.18) * 1.15 : age < 0.32 ? 1.15 - ((age - 0.18) / 0.14) * 0.15 : 1;
          const al = Math.min(1, age / 0.08) * clamp((2.8 - age) / 0.5, 0, 1);
          v.bubble.visible = true;
          v.bubble.scale.setScalar(23 * pop);
          v.bubble.position.set(0, headY + v.labelH * 0.5 + 9 + rise, 0);
          v.bubbleMat.opacity = al;
        }
      } else { v.bubble.visible = false; }
    }
    for (const [id, v] of this.views) {
      if (!alive.has(id)) {
        this.scene.remove(v.group);
        v.labelMat.map.dispose(); v.labelMat.dispose(); v.bubbleMat.dispose();
        this.views.delete(id);
      }
    }
  }

  remove(id) {
    const v = this.views.get(id); if (!v) return;
    this.scene.remove(v.group); this.views.delete(id);
  }
}

/* ------------------------------ 蝴蝶 / 落叶 / 萤火虫 ------------------------------ */
/** 单侧翅膀（前翅大、后翅小，绕体轴上下扇动）：顶点色 翅根深 → 翅尖浅 */
function wingGeo(set, side) {
  const polys = [
    [[0.30, 0.15], [1.5, 1.55], [3.65, 2.15], [4.55, 1.05], [4.05, -0.15], [2.1, -0.35]],
    [[0.30, -0.35], [2.5, -0.45], [3.35, -1.35], [2.55, -2.35], [1.25, -1.95], [0.35, -1.15]]
  ];
  const cR = colLin(set[0][0], set[0][1], set[0][2]), cM = colLin(set[1][0], set[1][1], set[1][2]), cT = colLin(set[2][0], set[2][1], set[2][2]);
  const p = [], c = [], idx = [];
  for (const poly of polys) {
    const o = p.length / 3;
    poly.forEach(([x, z], i) => {
      p.push(x * side, 0, z);
      const cc = i < 2 ? cR : i < 4 ? cM : cT;
      c.push(cc[0], cc[1], cc[2]);
    });
    for (let i = 1; i < poly.length - 1; i++) idx.push(o, o + i, o + i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/** 微拱的叶片：中心一条脊，六片三角围成落叶形（长 4、宽 ~1.9） */
function leafGeo(rim, mid) {
  const pts = [[-2.0, 0.20, 0], [-0.55, 0.10, 0.92], [0.85, 0.06, 0.78], [2.0, 0.0, 0], [0.85, 0.06, -0.78], [-0.55, 0.10, -0.92]];
  const cR = colLin(rim[0], rim[1], rim[2]), cM = colLin(mid[0], mid[1], mid[2]);
  const p = [], c = [], idx = [];
  for (const v of pts) { p.push(v[0], v[1], v[2]); c.push(cR[0], cR[1], cR[2]); }
  p.push(0.0, 0.36, 0.0); c.push(cM[0], cM[1], cM[2]);
  const n = pts.length;
  for (let i = 0; i < n; i++) idx.push(i, (i + 1) % n, n);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

export class AmbientLife {
  constructor(scene, quality) {
    this.scene = scene;
    /* 蝴蝶：小身体 + 前后两对翼，绕体轴上下扇动，有真实轮廓和翅根→翅尖的渐变色 */
    this.flies = [];
    {
      const sets = [
        [[204, 158, 64], [246, 214, 118], [255, 238, 190]],   // 菜粉黄
        [[210, 134, 160], [242, 186, 202], [252, 224, 232]],  // 粉
        [[182, 194, 228], [222, 232, 248], [246, 250, 255]]   // 淡蓝白
      ];
      const wingSets = sets.map((st) => ({
        R: wingGeo(st, 1), L: wingGeo(st, -1),
        mat: new THREE.MeshLambertMaterial({
          vertexColors: true, side: THREE.DoubleSide,
          emissive: new THREE.Color(st[1][0] / 255, st[1][1] / 255, st[1][2] / 255), emissiveIntensity: 0.16
        })
      }));
      const bodyGeo = new THREE.CapsuleGeometry(0.42, 2.3, 3, 8);
      const mBody = new THREE.MeshLambertMaterial({ color: 0x4a3c2e });
      const r = mulberry(777);
      for (let i = 0; i < 9; i++) {
        const ws = wingSets[Math.floor(r() * 3)];
        const g = new THREE.Group();
        const wingR = new THREE.Mesh(ws.R, ws.mat), wingL = new THREE.Mesh(ws.L, ws.mat);
        const body = new THREE.Mesh(bodyGeo, mBody); body.rotation.x = Math.PI / 2;   // 身体沿 z 轴
        g.add(wingR, wingL, body);
        g.scale.setScalar(0.9 + r() * 0.35);
        g.userData = {
          wl: wingL, wr: wingR, off: (r() < 0.5 ? -1 : 1) * (48 + r() * 150), ph: r() * 6, sp: 0.5 + r() * 0.7,
          bz: i * 97 + r() * 70, h: 16 + r() * 14
        };
        scene.add(g); this.flies.push(g);
      }
    }

    /* 落叶：带中脊的叶片模型（取代原来的矩形纸片） */
    this.leaves = [];
    {
      const sets = [
        [[224, 196, 118], [246, 222, 146]],   // 黄
        [[212, 146, 98], [236, 174, 122]],    // 橙
        [[216, 150, 170], [244, 186, 204]]    // 粉
      ];
      this.leafGeos = sets.map((st) => leafGeo(st[0], st[1]));
      this.matLeaf = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const r = mulberry(31);
      const n = quality.touch ? 7 : 12;
      for (let i = 0; i < n; i++) {
        const m = new THREE.Mesh(this.leafGeos[i % 3], this.matLeaf);
        m.visible = false; scene.add(m);
        this.leaves.push({ mesh: m, live: false, delay: r() * 5, x: 0, z: 0, h: 0, vx: 0, vz: 0, vy: 0.5 + r() * 0.5, ph: r() * 6, rot: (r() - 0.5) * 3, s: 0.85 + r() * 0.5 });
      }
    }

    /* 萤火虫（Points，夜晚路两侧） */
    {
      const N = 64, r = mulberry(55);
      const pos = new Float32Array(N * 3), ph = new Float32Array(N), off = new Float32Array(N), bz = new Float32Array(N);
      for (let i = 0; i < N; i++) { ph[i] = r() * 6; off[i] = (r() < 0.5 ? -1 : 1) * (45 + r() * 170); bz[i] = i * 17 + r() * 20; }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
      this.flyData = { off, bz, geo, N };
      this.fireflyMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uNight: { value: 0 }, uPixelRatio: { value: 1 } },
        vertexShader: `
          attribute float aPhase; uniform float uTime, uNight, uPixelRatio; varying float vA;
          void main(){
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mv;
            float tw = 0.3 + 0.7 * abs(sin(uTime * 1.7 + aPhase));
            vA = tw * uNight;
            gl_PointSize = clamp(820.0 / -mv.z, 2.5, 16.0) * uPixelRatio;
          }`,
        fragmentShader: `
          varying float vA;
          void main(){
            float d = length(gl_PointCoord - 0.5);
            float core = smoothstep(0.16, 0.03, d);
            float halo = smoothstep(0.5, 0.08, d) * 0.36;
            float a = (core + halo) * vA;
            gl_FragColor = vec4(pow(vec3(1.0, 0.93, 0.55), vec3(2.2)), a);
          }`
      });
      this.fireflies = new THREE.Points(geo, this.fireflyMat);
      this.fireflies.frustumCulled = false;
      scene.add(this.fireflies);
    }

    /* 阳光里的浮尘 / 花粉：白天与金色时刻的近景氛围（很淡的暖色光点，夜里收掉） */
    {
      const N = quality.touch ? 36 : 76, r = mulberry(909);
      const pos = new Float32Array(N * 3), ph = new Float32Array(N), sz = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        pos[i * 3] = (r() - 0.5) * 560; pos[i * 3 + 1] = 24 + r() * 150; pos[i * 3 + 2] = (r() - 0.5) * 600;
        ph[i] = r() * 6; sz[i] = 0.55 + r() * 1.15;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
      geo.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
      this.moteMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 }, uPixelRatio: { value: 1 }, uWarm: { value: new THREE.Color(1, 0.9, 0.68) } },
        vertexShader: `
          attribute float aPhase; attribute float aSize;
          uniform float uTime, uPixelRatio; varying float vA;
          void main(){
            vec3 p = position;
            p.x += sin(uTime * 0.33 + aPhase * 2.0) * 16.0 + sin(uTime * 0.12 + aPhase) * 14.0;
            p.z += cos(uTime * 0.27 + aPhase) * 16.0;
            p.y += sin(uTime * 0.46 + aPhase * 1.7) * 10.0;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            vA = 0.55 + 0.45 * sin(uTime * 0.85 + aPhase * 3.0);
            gl_PointSize = clamp(aSize * 300.0 / max(-mv.z, 1.0), 1.4, 7.0) * uPixelRatio;
          }`,
        fragmentShader: `
          uniform vec3 uWarm; uniform float uOpacity; varying float vA;
          void main(){
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.05, d) * vA * uOpacity;
            gl_FragColor = vec4(pow(max(uWarm, 0.0), vec3(2.2)), a);
          }`
      });
      this.motes = new THREE.Points(geo, this.moteMat);
      this.motes.frustumCulled = false; this.motes.renderOrder = 3;
      scene.add(this.motes);
    }
  }

  _spawnLeaf(l, camZ) {
    for (let tries = 0; tries < 4; tries++) {
      const tx = Math.floor((pathX(camZ + 200) + (Math.random() - 0.5) * 700) / CG);
      const tz = Math.floor((camZ + 100 + Math.random() * 760) / CG);
      let tree = null, cnt = 0;
      for (const o of getGenChunk(tx, tz).objs) if (o.t === "tree") { cnt++; if (Math.random() * cnt < 1) tree = o; }
      if (!tree) continue;
      l.x = tree.x + (Math.random() - 0.5) * tree.r * 1.3; l.z = tree.z + (Math.random() - 0.5) * tree.r;
      l.h = tree.h * 0.5 + Math.random() * tree.h * 0.12;
      l.vx = (Math.random() < 0.5 ? -1 : 1) * (9 + Math.random() * 15); l.vz = (Math.random() - 0.3) * 7;
      l.live = true; l.mesh.visible = true; return;
    }
    l.delay = 0.4 + Math.random();
  }

  update(dt, time, cam, sky, quality) {
    /* 蝴蝶 */
    for (const b of this.flies) {
      const ud = b.userData;
      const span = 860;
      let rel = (ud.bz - cam.z) % span; if (rel < 0) rel += span;
      const z = cam.z + rel - 90;
      const x = pathX(z) + ud.off + Math.sin(time * ud.sp + ud.ph) * 22;
      const y = groundH(x, z) + ud.h + Math.sin(time * 1.7 + ud.ph) * 10;
      b.position.set(x, y, z);
      // 沿路缓缓飞、左右轻摆；绕体轴（z）上下扇翅，并带一点侧倾
      b.rotation.set(0, Math.sin(time * ud.sp * 0.5 + ud.ph) * 0.55, Math.sin(time * 1.3 + ud.ph) * 0.18);
      const flap = 0.12 + Math.abs(Math.sin(time * 8.5 + ud.ph)) * 1.05;
      ud.wr.rotation.z = flap; ud.wl.rotation.z = -flap;
      b.visible = sky.night < 0.6;
    }

    /* 落叶 */
    for (const l of this.leaves) {
      if (!l.live) {
        l.delay -= dt; if (l.delay > 0) continue;
        if (sky.night > 0.65) { l.delay = 1.2; continue; }   // 入夜不飘落叶
        this._spawnLeaf(l, cam.z);
      }
      if (!l.live) continue;
      if (sky.night > 0.65) { l.live = false; l.mesh.visible = false; l.delay = 1.0; continue; }
      l.h -= (14 + 12 * l.vy) * dt; l.x += l.vx * dt; l.z += l.vz * dt;
      if (l.h <= 1 || l.z < cam.z - 160 || l.z > cam.z + 920) {
        l.live = false; l.mesh.visible = false; l.delay = 0.3 + Math.random() * 2.5; continue;
      }
      l.mesh.position.set(l.x, groundH(l.x, l.z) + l.h + Math.sin(time * 2.2 + l.ph) * 6, l.z);
      l.mesh.rotation.set(time * 1.7 * l.rot + l.ph, l.ph + time * 0.8, Math.sin(time * 2.6 + l.ph) * 0.9);
      l.mesh.scale.setScalar(l.s);
    }

    /* 萤火虫：只在夜里工作 */
    const n = sky.night;
    this.fireflyMat.uniforms.uNight.value = clamp((n - 0.3) / 0.5, 0, 1);
    this.fireflyMat.uniforms.uTime.value = time;
    this.fireflyMat.uniforms.uPixelRatio.value = quality.dpr;
    this.fireflies.visible = n > 0.3;
    if (n > 0.3) {
      const d = this.flyData, arr = d.geo.attributes.position.array, span = 900;
      for (let i = 0; i < d.N; i++) {
        let rel = (d.bz[i] - cam.z) % span; if (rel < 0) rel += span;
        const z = cam.z + rel - 50;
        const x = pathX(z) + d.off[i] + Math.sin(time * 0.8 + i) * 16;
        arr[i * 3] = x; arr[i * 3 + 1] = groundH(x, z) + 12 + Math.sin(time * 1.9 + i) * 10; arr[i * 3 + 2] = z;
      }
      d.geo.attributes.position.needsUpdate = true;
    }

    /* 浮尘 / 花粉：太阳出来时淡淡浮在镜头周围，入夜收掉 */
    {
      const mo = clamp((1 - n * 1.35) * 0.46, 0, 1) * (0.72 + 0.28 * clamp(sky.amb, 0, 1));
      this.moteMat.uniforms.uOpacity.value = mo;
      this.moteMat.uniforms.uTime.value = time;
      this.moteMat.uniforms.uPixelRatio.value = quality.dpr;
      this.motes.visible = mo > 0.02;
      if (this.motes.visible) this.motes.position.set(cam.x, groundH(cam.x, cam.z), cam.z);
    }
  }
}
