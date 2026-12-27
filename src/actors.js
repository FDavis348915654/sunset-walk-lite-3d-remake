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
/* Q 版比例（对齐原版 2D 小人的卡通比例），但面数提高、关节拆开：
   - 躯干胶囊 24 段、头 28×20、头发 28×16、四肢胶囊 16 段、圆头鞋；
   - 腰/大腿/小腿三段式：站立时腿占身高 1/4，走路时小腿自然屈膝，坐姿时大腿横放、小腿垂下；
   - 领口 + 脖子把头和肩分开；正面有眼睛；头发后倾露脸。 */
export function buildAvatar() {
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const mShirt = lam(0xe8886f), mCollar = lam(0xd6795f), mArm = lam(0xd2745e), mSkin = lam(0xf5d2ac), mHair = lam(0x5e4b3d);
  const mPants = lam(0x46546e), mShoe = lam(0x3e362e), mEye = lam(0x33271f);
  const addPart = (mesh, parent) => { mesh.castShadow = true; parent.add(mesh); return mesh; };

  // 躯干：圆角胶囊（宽 16.4、高 26，前后压扁），下缘 y=13、肩顶 y=39.1
  const torso = addPart(new THREE.Mesh(new THREE.CapsuleGeometry(8.2, 9.6, 8, 24), mShirt), body);
  torso.position.y = 26; torso.scale.set(1, 1, 0.62);
  // 圆领 + 脖子：让头和肩之间有清楚的过渡
  const collar = addPart(new THREE.Mesh(new THREE.CylinderGeometry(4.5, 5.0, 1.8, 20), mCollar), body);
  collar.position.y = 39.25;
  const neck = addPart(new THREE.Mesh(new THREE.CylinderGeometry(3.0, 3.3, 3.6, 14), mSkin), body);
  neck.position.y = 39.9;
  // 头
  const head = addPart(new THREE.Mesh(new THREE.SphereGeometry(8.0, 28, 20), mSkin), body);
  head.position.y = 48.1; head.scale.set(1, 0.98, 0.97);
  // 头发：圆顶盖住头顶 + 后脑勺，略向后倾，正面露脸
  const hair = addPart(new THREE.Mesh(new THREE.SphereGeometry(8.42, 28, 16, 0, TAU, 0, Math.PI * 0.58), mHair), body);
  hair.position.set(0, 48.35, -0.3); hair.rotation.x = -0.30;
  // 眼睛（正面才有；回头/俯视/面对面时能看到脸）
  for (const sgn of [-1, 1]) {
    const eye = addPart(new THREE.Mesh(new THREE.SphereGeometry(0.95, 12, 8), mEye), body);
    eye.position.set(sgn * 2.85, 48.35, 7.36); eye.scale.set(1, 1.3, 0.5); eye.castShadow = false;
  }
  // 手臂：肩在 y≈35.4，自然垂到胯侧（上袖 + 圆手）
  const armGeo = new THREE.CapsuleGeometry(2.45, 8.2, 6, 16);
  const handGeo = new THREE.SphereGeometry(2.45, 14, 10);
  const arms = [];
  for (const sgn of [-1, 1]) {
    const g = new THREE.Group(); g.position.set(sgn * 9.5, 35.4, 0); body.add(g);
    const arm = addPart(new THREE.Mesh(armGeo, mArm), g); arm.position.y = -6.4;
    const hand = addPart(new THREE.Mesh(handGeo, mSkin), g); hand.position.y = -12.8;
    arms.push(g);
  }
  // 腿：髋(大腿) → 膝(小腿) 两段关节，圆头鞋；站立时脚底刚好落在地面
  const thighGeo = new THREE.CapsuleGeometry(3.05, 2.6, 5, 16);
  const shinGeo = new THREE.CapsuleGeometry(2.85, 4.6, 5, 16);
  const shoeGeo = new THREE.SphereGeometry(3.1, 16, 12);
  const legs = [], shins = [];
  for (const sgn of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(sgn * 4.4, 15.6, 0); body.add(hip);
    const thigh = addPart(new THREE.Mesh(thighGeo, mPants), hip); thigh.position.y = -3.3;
    const shin = new THREE.Group(); shin.position.set(0, -6.6, 0); hip.add(shin);
    const calf = addPart(new THREE.Mesh(shinGeo, mPants), shin); calf.position.y = -3.5;
    const shoe = addPart(new THREE.Mesh(shoeGeo, mShoe), shin);
    shoe.position.set(0, -7.1, 1.35); shoe.scale.set(1.05, 0.62, 1.6);
    legs.push(hip); shins.push(shin);
  }
  return { group: root, body, torso, head, hair, armL: arms[0], armR: arms[1], legL: legs[0], legR: legs[1], shinL: shins[0], shinR: shins[1] };
}

/** walk: 0..1 行走权重；phase: 步频相位；sitV: 0..1 坐姿过渡；time: 呼吸 */
export function poseAvatar(av, walk, phase, sitV, time) {
  const sL = Math.sin(phase) * 0.66 * walk, sR = -sL;
  // 走路：大腿前后摆，后摆那一条小腿顺势屈膝
  const kneeL = Math.max(0, -Math.sin(phase + 0.5)) * 0.8 * walk;
  const kneeR = Math.max(0, Math.sin(phase + 0.5)) * 0.8 * walk;
  // 坐姿：大腿抬平前伸（-1.48），小腿相对大腿弯回垂下（+1.34）→ 膝盖屈起来坐在椅面上
  av.legL.rotation.x = lerp(sL, -1.48, sitV);
  av.legR.rotation.x = lerp(sR, -1.48, sitV);
  av.shinL.rotation.x = lerp(kneeL, 1.34, sitV);
  av.shinR.rotation.x = lerp(kneeR, 1.34, sitV);
  av.armL.rotation.x = lerp(-sL * 0.85, -0.62, sitV);
  av.armR.rotation.x = lerp(-sR * 0.85, -0.62, sitV);
  av.armL.rotation.z = lerp(-0.07, 0.26, sitV);     // 坐着时双臂自然内收、手搭在腿上
  av.armR.rotation.z = lerp(0.07, -0.26, sitV);
  const bob = Math.abs(Math.sin(phase)) * 1.4 * walk + Math.sin(time * 1.6) * 0.3 * (1 - walk) * (1 - sitV);
  // 坐姿：躯干下缘 y=13、椅面顶 y=14 → 整体抬高 1 坐实在椅面上
  av.body.position.y = bob + 1.0 * sitV;
  av.body.rotation.x = 0.028 * walk + 0.05 * sitV;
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
      const headY = 64.2 - 1.2 * v.sitV;   // 发顶：站姿 ~56.8、坐姿 ~57.8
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
            gl_FragColor = vec4(1.0, 0.93, 0.55, a);
          }`
      });
      this.fireflies = new THREE.Points(geo, this.fireflyMat);
      this.fireflies.frustumCulled = false;
      scene.add(this.fireflies);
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
  }
}
