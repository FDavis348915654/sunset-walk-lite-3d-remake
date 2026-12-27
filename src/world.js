/* ============================================================================
 * world.js — 世界数学 / 地形 / 配色 / 文案数据
 * 从 sunset-walk-lite (v1.6.3) 原样移植：同一条路、同一条溪、同一条河，
 * 这样 Three.js 里的世界和原版是同一个世界，只是换了三维呈现方式。
 * ========================================================================== */

export const HALF = 56;          // 路半宽
export const CH = 240;           // 逻辑区块长（路灯/长椅/路牌的排布周期）
export const CG = 240;           // 2D 生成区块边长（植被按它确定性随机）
export const VEG = 480;          // Three.js 合并植被区块边长（= 2×CG）
export const SCALE = 36;         // 每米对应的世界单位
export const CREEK_HALF = 15;    // 小溪半宽
export const WATER_EDGE = 0.985; // 水面比岸线略收 1.5%，避免与地形边缘互相咬出锯齿
export const BOUND = 2600;       // 世界边缘空气墙（离路中心）
export const GENPAD = 1900;

export const TAU = Math.PI * 2;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

export function mulberry(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function mix(a, b, f) {
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}
/** 原版 shade：amb=0 时只留 28%/30%/36%，amb=1 时是原色（在 sRGB 空间混合） */
export function shade(c, amb) {
  return [c[0] * (0.28 + 0.72 * amb), c[1] * (0.30 + 0.70 * amb), c[2] * (0.36 + 0.64 * amb)];
}
export function mul(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/* ------------------------------ 路 / 河 / 溪 ------------------------------ */
export function pathX(z) { return 74 * Math.sin(z * 0.0023) + 36 * Math.sin(z * 0.0061 + 1.7); }

export function riverHalf(z) {
  // 平时约 32 的河道，部分路段扩成半宽 ~180 的湖泊（湖段约每 5700 单位一处）
  const lake = Math.pow(Math.max(0, Math.sin(z * 0.0011 - 1.51)), 6);
  return 32 + lake * 150;
}
export function riverX(z) { return pathX(z) + 520 + 120 * Math.sin(z * 0.0016 + 0.9) + 40 * Math.sin(z * 0.0047 + 2.3); }
export function creekX(z) { return pathX(z) - 270 + 95 * Math.sin(z * 0.0031 + 1.4) + 30 * Math.sin(z * 0.0083 + 0.2); }
/** 路面基准高度 hxs(pathX(z))（和 groundH 里 hxs(px) 同一式子） */
function roadBaseH(z) {
  const px = pathX(z);
  const bz = 66 * Math.sin(z * 0.0013 + 0.6) + 26 * Math.sin(z * 0.0022 + 2.1);
  return bz + 16 * Math.sin(px * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + px * 0.0031 + 1.3);
}
/** 小溪水面：沿 +z 仍缓缓下降（0.0009/单位，微微一斜），但整体跟着路面高度走（比路面低 15~17+）。
 *  ★ 旧公式 64 - 0.034z 在 z=28000 处比路面低 800+，路肩到溪谷之间被拉成一道近乎垂直的绿色断崖，
 *    树影会被放大后“立”在崖壁上。v2.3.0 起溪谷只是路边一道浅谷（相对路面深 ~20），不再随 z 无限深。 */
export function creekSurf(z) {
  return roadBaseH(z) - 15 - z * 0.0009 - 2.0 * Math.sin(z * 0.0042 + 0.8);
}

export function hillsH(x, z) {
  return 66 * Math.sin(z * 0.0013 + 0.6) + 26 * Math.sin(z * 0.0022 + 2.1) +
    16 * Math.sin(x * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + x * 0.0031 + 1.3);
}

export function groundH(x, z) {
  const bz = 66 * Math.sin(z * 0.0013 + 0.6) + 26 * Math.sin(z * 0.0022 + 2.1);
  const hxs = (xx) => bz + 16 * Math.sin(xx * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + xx * 0.0031 + 1.3);
  const px = pathX(z);
  let h = hxs(x);
  // 河床/湖盆：与 riverSurf 精确对齐的 V 形剖面（中心水深 6、水边齐水面、岸外 0.38 坡）
  if (x > px) {
    const rx = px + 520 + 120 * Math.sin(z * 0.0016 + 0.9) + 40 * Math.sin(z * 0.0047 + 2.3);
    const ad = x - rx > 0 ? x - rx : rx - x;
    if (ad < 332) {
      const lk = Math.sin(z * 0.0011 - 1.51), rw = 32 + (lk > 0 ? lk * lk * lk * lk * lk * lk : 0) * 150;
      const gapL = (rx - rw) - (px + HALF + 2);
      const ext = Math.max(42, Math.min(150, gapL));
      if (ad < rw + ext) {
        const surf = hxs(rx) - 4;
        const v = ad < rw ? surf - 6 * (1 - (ad / rw) * (ad / rw)) : surf + (ad - rw) * 0.38;
        const k = ad <= rw ? 0 : clamp((ad - rw) / ext, 0, 1), e = k * k * (3 - 2 * k);
        h = lerp(v, h, e);
      }
    }
  }
  // 小溪河谷：河床贴着单调下降的水面，右岸在路面左缘前收住
  {
    const cx = px - 270 + 95 * Math.sin(z * 0.0031 + 1.4) + 30 * Math.sin(z * 0.0083 + 0.2);
    const ad = x - cx > 0 ? x - cx : cx - x;
    if (ad < 300) {
      const reach = x >= cx ? Math.max(64, Math.min(300, px - cx - HALF - 2)) : 300;
      if (ad < reach) {
        const surf = creekSurf(z), t = ad / CREEK_HALF;
        const v = t < 1 ? surf - 6 * (1 - t * t) : surf + (ad - CREEK_HALF) * 0.38;
        const st = Math.min(42, reach * 0.45);
        const k = clamp((ad - st) / (reach - st), 0, 1), e = k * k * (3 - 2 * k);
        h = lerp(v, h, e);
      }
    }
  }
  // 路面横向找平：路面与右肩削平到道路中心高度；左肩（溪侧）保留谷岸，但过渡带按谷深加宽成缓坡
  {
    const off = x - px, a = off < 0 ? -off : off;
    const hRoad = hxs(px);
    let flat, blend;
    if (off < 0) {
      flat = HALF + 4;
      // 谷底比路面深多少，就留多宽的过渡带（保证路肩→谷底坡度不超过 ~35°，不会切出垂直断崖）
      const depth = Math.max(0, hRoad - (creekSurf(z) - 6));
      blend = clamp(22 + depth * 1.15, 22, 320);
    } else { flat = HALF + 68; blend = 30; }
    if (a < flat + blend) {
      const t = clamp((a - flat) / blend, 0, 1), k = t * t * (3 - 2 * t);
      h = lerp(hRoad, h, k);
    }
  }
  return h;
}

export function riverSurf(z) { return hillsH(riverX(z), z) - 4; }

export function inWater(x, z, pad) {
  pad = pad || 0;
  if (Math.abs(x - riverX(z)) < riverHalf(z) + pad) return true;
  if (Math.abs(x - creekX(z)) < CREEK_HALF + pad) return true;
  return false;
}

/* ------------------------------ 2D 低频地貌 ------------------------------ */
export function zoneAt2(x, z) {
  // 0≈开阔草地（树少、野花多），1≈密林
  const v = Math.sin(z * 0.0017 + 1.1) + 0.55 * Math.sin(z * 0.0043 + 2.7) +
    0.8 * Math.sin(x * 0.0029 + z * 0.0013 + 3.1) + 0.5 * Math.sin(x * 0.0053 - z * 0.0027 + 1.4);
  return clamp(0.5 + 0.29 * v, 0, 1);
}
export function flowerFieldAt2(x, z) {
  // 花海强度 0~1：约两成面积有花丛，其中一成多是成片花海
  const v = Math.sin(z * 0.00115 + 0.19) + 0.5 * Math.sin(z * 0.0027 - 1.67) +
    0.9 * Math.sin(x * 0.0027 + z * 0.0013 + 4.2) + 0.55 * Math.sin(x * 0.0061 - z * 0.0023 + 0.7);
  return clamp((v - 1.0) / 0.9, 0, 1);
}

/* ------------------------------ 小发现 ------------------------------ */
export const PICKS = [
  { n: "野花", d: "路边最常见的那种小黄花。", ic: "✿", c: "#f6d76b" },
  { n: "蘑菇", d: "长在树根旁边，不建议吃。", ic: "♠", c: "#e39a86" },
  { n: "松果", d: "从松树落下时，发出很轻的一声。", ic: "◕", c: "#c18a55" },
  { n: "羽毛", d: "不知道是哪只鸟留下的。", ic: "❧", c: "#f2f0e2" },
  { n: "四叶草", d: "据说遇见它的人，今天会顺一点。", ic: "✿", c: "#8fce79" },
  { n: "橡果", d: "松鼠过冬的储蓄，先借用一下。", ic: "●", c: "#c99a5c" },
  { n: "小石子", d: "很适合在水面打水漂。", ic: "◆", c: "#b9b6a6" },
  { n: "蒲公英", d: "轻轻一吹就散成了小伞。", ic: "✽", c: "#f0e6b0" }
];

/* 路灯选址：灯杆脚下与四周必须平缓，不能立在断崖/陡坡边缘（v2.3.0 修复“路灯长在山崖上”）
   检查 9 个采样点（沿路 ±18、路外 22/40、另一侧 18、杆位 0）与杆位的最大高差 + 路外 34 处的落差。 */
function lampSpotOk(x, z, side) {
  const h0 = groundH(x, z);
  let mn = h0, mx = h0;
  for (const [dx, dz] of [[0, -18], [0, 18], [-14, 0], [14, 0], [0, -36], [0, 36], [side * 22, 0], [side * 40, 0], [-side * 18, 0]]) {
    const hh = groundH(x + dx, z + dz);
    if (hh < mn) mn = hh;
    if (hh > mx) mx = hh;
  }
  if (h0 - mn > 5.5 || mx - h0 > 6.5) return false;
  const outH = groundH(x + side * 34, z);
  if (h0 - outH > 8) return false;
  return true;
}

/* ------------------------------ 道路物件 ------------------------------ */
export function roadObjsFor(cz) {
  // 按 z 区块决定路灯 / 长椅 / 路牌 / 小发现（与 2D 区块无关，x 归属交给调用方）
  const out = [], rnd = mulberry(cz * 7919 + 1013);
  if (((cz % 6) + 6) % 6 === 0) {
    const z = cz * CH + CH * 0.5, side0 = (Math.floor(cz / 6) % 2 === 0) ? -1 : 1;
    // 先在原定一侧从路肩外侧往内找平处（105 → 92 → 80），不行再换另一侧；两边都陡就不放这盏（宁缺毋滥）
    let spot = null;
    for (const sd of [side0, -side0]) {
      for (const off of [105, 92, 80]) {
        const x = pathX(z) + sd * off;
        if (lampSpotOk(x, z, sd)) { spot = { x, z, side: sd }; break; }
      }
      if (spot) break;
    }
    if (spot) out.push({ t: "lamp", x: spot.x, z: spot.z, side: spot.side, seed: 0 });
  }
  if (((cz % 10) + 10) % 10 === 5) {
    // 长椅只摆在平缓处：四角高差 ≤ 1.7 才放，宁可少一把也不摆歪
    const zC = cz * CH, side0 = (Math.floor(cz / 10) % 2 === 0) ? 1 : -1, sides = side0 > 0 ? [1, -1] : [-1, 1];
    let best = null;
    for (let i = 0; i < 40 && !best; i++) {
      const z = zC + 12 + i * 5.6, px = pathX(z);
      for (const sd of sides) {
        const x = px + sd * 84;
        let mn = 1e9, mx = -1e9;
        for (const dx of [-36, 36]) for (const dz of [-14, 14]) {
          const hh = groundH(x + dx, z + dz); if (hh < mn) mn = hh; if (hh > mx) mx = hh;
        }
        if (mx - mn <= 1.7) { best = { z, x, side: sd }; break; }
      }
    }
    if (best) out.push({ t: "bench", x: best.x, z: best.z, side: best.side, a: best.side > 0 ? -Math.PI / 2 : Math.PI / 2, seed: 0 });
  }
  if (((cz % 12) + 12) % 12 === 4) {
    const z = cz * CH + CH * 0.55, side = (Math.floor(cz / 12) % 2 === 0) ? -1 : 1;
    out.push({ t: "sign", x: pathX(z) + side * 72, z, side, seed: 0 });
  }
  if (rnd() < 0.26) {
    const z = cz * CH + rnd() * CH, side = rnd() < 0.5 ? -1 : 1, k = Math.floor(rnd() * PICKS.length);
    out.push({ t: "pick", id: "p" + cz + ":" + Math.round(z) + ":" + side, k, x: pathX(z) + side * (62 + rnd() * 260), z, seed: rnd() });
  }
  // 小发现别落在长椅 / 路灯 / 路牌脚下（同区块内相距太近的直接不放）
  for (let i = out.length - 1; i >= 0; i--) {
    const o = out[i]; if (o.t !== "pick") continue;
    for (const q of out) {
      if (q === o || q.t === "pick") continue;
      let hit;
      if (q.t === "bench") {
        const dx = Math.max(Math.abs(o.x - q.x) - 20, 0), dz = Math.max(Math.abs(o.z - q.z) - 42, 0);
        hit = Math.hypot(dx, dz) < 18;
      } else hit = Math.hypot(o.x - q.x, o.z - q.z) < (q.t === "lamp" ? 20 : 16);
      if (hit) { out.splice(i, 1); break; }
    }
  }
  return out;
}

/* —— 道路物件缓存 & 植被避让判定 ——
   三维里植物有真实冠幅：长椅/路灯/路牌/小发现周围要留空，否则灌木、蕨、花会从椅子里长出来、
   树冠会把路灯灯头吞掉。生成区块时按「物件外廓 + 植物半径」剔除相撞的植被。 */
const roadCache = new Map();
function roadObjs(cz) {
  let v = roadCache.get(cz); if (v) return v;
  v = roadObjsFor(cz); roadCache.set(cz, v);
  if (roadCache.size > 96) roadCache.delete(roadCache.keys().next().value);
  return v;
}
function propsInZ(z0, z1) {
  const out = [];
  for (let cz = Math.floor(z0 / CH); cz <= Math.floor(z1 / CH); cz++) for (const o of roadObjs(cz)) out.push(o);
  return out;
}
/** 该植被是否与任一道路物件相撞（true = 剔除） */
function vegClipsProp(o, props) {
  const t = o.t, x = o.x, z = o.z;
  if (t === "tree") {
    const cr = o.r * 1.08;   // 树冠水平半径
    for (const p of props) {
      if (p.t === "lamp") {
        // 灯杆在 p.x（路侧 105），灯头朝路 26（高度 ~193，正好在树冠高度带里）
        const hx = p.x - p.side * 26;
        const dPole = Math.hypot(x - p.x, z - p.z), dHead = Math.hypot(x - hx, z - p.z);
        if (dPole < 18 || dHead < cr + 12 || dPole < cr + 6) return true;
      } else if (p.t === "bench") {
        const dx = Math.max(Math.abs(x - p.x) - 20, 0), dz = Math.max(Math.abs(z - p.z) - 42, 0);
        if (Math.hypot(dx, dz) < 22) return true;      // 树干离长椅留 22，树冠高 86+ 可以在椅上方遮阴
      } else if (p.t === "sign") {
        if (Math.hypot(x - p.x, z - p.z) < 24) return true;
      } else {
        if (Math.hypot(x - p.x, z - p.z) < 16) return true;
      }
    }
    return false;
  }
  let rad, pad;
  switch (t) {
    case "bush": rad = 26 * o.s * 1.12; pad = 5; break;
    case "rock": rad = 17 * o.s * 1.1; pad = 4; break;
    case "sapling": rad = 15 * o.s + 3; pad = 3; break;
    case "reed": rad = 46 * o.s * 0.32; pad = 4; break;
    case "fern": rad = 15 * o.s + 2; pad = 3; break;
    case "tuft": rad = 10; pad = 2; break;
    case "flower": rad = 4; pad = 1; break;
    default: return false;
  }
  const need = rad + pad;
  for (const p of props) {
    if (p.t === "bench") {
      const dx = Math.max(Math.abs(x - p.x) - 20, 0), dz = Math.max(Math.abs(z - p.z) - 42, 0);
      if (Math.hypot(dx, dz) < need) return true;
    } else if (p.t === "lamp") {
      if (Math.hypot(x - p.x, z - p.z) < need + 4) return true;
    } else if (p.t === "sign") {
      if (Math.hypot(x - p.x, z - p.z) < need + 6) return true;
    } else {
      if (Math.hypot(x - p.x, z - p.z) < need + 5) return true;   // 小发现周围留出看得见的空
    }
  }
  return false;
}

/* ------------------------------ 生成区块（240×240） ------------------------------ */
const genCache = new Map();
export function getGenChunk(cx, cz) {
  const key = cx + "," + cz;
  let c = genCache.get(key); if (c) return c;
  const rnd = mulberry((((cx * 73856093) ^ (cz * 19349663)) >>> 0) + 1013);
  const x0 = cx * CG, z0 = cz * CG, xc = x0 + CG * 0.5, zc = z0 + CG * 0.5;
  const offC = Math.abs(xc - pathX(zc));
  const objs = [];
  if (offC < BOUND + GENPAD) {
    const zd = zoneAt2(xc, zc), ff = flowerFieldAt2(xc, zc), near = offC < 430 ? 1 : 0;
    /* 植被分布规律（v2.5.6，参考温带林 / 河岸带生态学实测）：
       · 树「抱团」（温带林 >80% 树种聚集分布；母树周围种子掉落 + 菌根保护 → 同种小团）：母树 + 0~2 棵同种幼树
         组成小团（株距 1.2~3.7m、幼树比母树矮小），团与团之间留空隙——不再均匀随机撒点；开阔草地只偶尔一棵孤树。
       · 溪岸带（离水线按距离指数衰减，约 7m 内衰减完）：最贴水 0.2~3.6m 是湿生草/芦苇/蕨/喜湿野花，
         0.7~6m 是灌木带，再往外才过渡到普通林地；沿弯曲水线走，不是均匀铺在区块里。
       · 林缘（zd 0.25~0.75 的过渡区，edge = 4·zd·(1-zd)）：灌木带 + 更新小树苗 + 高草/野花增多（软边缘分级过渡）。
       · 密林内部：花与高草少（光照少；草簇靠 vegetation.js 的树冠遮荫剔除），蕨类与耐阴小苗略多。
       · 路旁（near）：矮草/野花/灌木偏多（受干扰的先锋草带）；高杆芦苇与树避开路肩；溪滩贴水线有砾石。 */
    const edge = 4 * zd * (1 - zd);                  // 林缘强度：纯草地 / 纯密林 = 0，半林半草 = 1

    // ---------- 树：母树 + 同种幼树小团（抱团分布） ----------
    const nTreeT = Math.max(0, (0.4 + zd * (1 - ff * 0.5) * 1.7 + rnd() * 1.0) * (1 - Math.min(0.6, ff * 0.5)) + (near ? 0.5 + rnd() * 0.5 : 0));
    const putTree = (x, z, h, r, seed) => {
      const px = pathX(z);
      if (Math.abs(x - px) < 90) x = px + (x >= px ? 1 : -1) * (92 + rnd() * 40);
      objs.push({ t: "tree", x, z, h, r, seed });
      return x;
    };
    if (nTreeT >= 1.25) {
      const nClump = Math.max(1, Math.round(nTreeT / 2.35));
      for (let c = 0; c < nClump; c++) {
        const mz = z0 + rnd() * CG;
        const h0 = 240 + rnd() * 130, r0 = 54 + rnd() * 30, s0 = rnd();
        const mx = putTree(x0 + rnd() * CG, mz, h0, r0, s0);
        // 同种幼树 0~2 棵：围着母树（越近越密），株距 1.2~3.7m，个头比母树小
        const nSat = rnd() < 0.22 ? 0 : (rnd() < 0.55 ? 1 : 2);
        for (let k = 0; k < nSat; k++) {
          const a = rnd() * TAU, d = 44 + Math.pow(rnd(), 1.35) * 88;
          const sx = mx + Math.cos(a) * d, sz = mz + Math.sin(a) * d * 0.9;
          if (sx < x0 - 24 || sx > x0 + CG + 24 || sz < z0 - 24 || sz > z0 + CG + 24) continue;
          const sc = 0.76 + rnd() * 0.20;
          putTree(sx, sz, h0 * sc, r0 * (0.78 + rnd() * 0.16), clamp(s0 + (rnd() - 0.5) * 0.09, 0, 1));
        }
      }
    } else if (rnd() < nTreeT / 1.25) {
      // 开阔草地里的孤树（老树，冠幅更大）
      putTree(x0 + rnd() * CG, z0 + rnd() * CG, 270 + rnd() * 90, 64 + rnd() * 24, rnd());
    }
    // ---------- 草簇（向阳草地；林缘略多；密林里大部分会被树冠遮荫剔除） ----------
    const nTuft = 8 + Math.floor((1 - zd) * 3 + edge * 1.6 + rnd() * 3) + near * 3;
    for (let i = 0; i < nTuft; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 6) continue;
      objs.push({ t: "tuft", x, z, s: 0.7 + rnd() * 0.8, seed: rnd() });
    }
    // ---------- 灌木：林缘带（edge）+ 林内少量散生 ----------
    const nBush = Math.floor(zd * 0.5 + edge * 1.15 + rnd() * 1.0 + (near ? 0.6 : 0));
    for (let i = 0; i < nBush; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.8 + rnd() * 0.6, seed = rnd();
      // 灌木冠幅大（半径 ≈ 26·s·1.12，最大 ~41）：整丛连边都不许压到路面/路肩（原来只按中心 < HALF+24，冠幅会伸进路面和长椅）
      if (Math.abs(x - pathX(z)) < HALF + 26 * s * 1.12 + 4) continue;
      objs.push({ t: "bush", x, z, s, seed });
    }
    // ---------- 溪岸带（离水线指数衰减）：灌木 0.7~6m ----------
    for (let i = 0; i < 4; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1;
      const d = 26 + Math.pow(rnd(), 1.5) * 190;
      const x = creekX(z) + sgn * (CREEK_HALF + d);
      if (x < x0 || x >= x0 + CG) continue;
      const s = 0.8 + rnd() * 0.6, seed = rnd();
      if (Math.abs(x - pathX(z)) < HALF + 26 * s * 1.12 + 4) continue;
      objs.push({ t: "bush", x, z, s, seed });
    }
    // ---------- 溪岸带：湿生高草 / 蕨 / 喜湿野花（贴水 0.15~3.7m） ----------
    for (let i = 0; i < 7; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1;
      const d = 5 + Math.pow(rnd(), 1.7) * 128;
      const x = creekX(z) + sgn * (CREEK_HALF + d);
      if (x < x0 || x >= x0 + CG) continue;
      if (Math.abs(x - pathX(z)) < HALF + 10) continue;
      const kind = rnd(), seed = rnd();
      if (kind < 0.52) objs.push({ t: "reed", x, z, s: 0.8 + rnd() * 0.6, seed });
      else if (kind < 0.78) objs.push({ t: "fern", x, z, s: 0.8 + rnd() * 0.7, seed });
      else objs.push({ t: "flower", x, z, s: 0.8 + rnd() * 0.5, c: Math.floor(rnd() * 3), seed });
    }
    // ---------- 小树苗：林缘更新多（靠近林缘聚集） ----------
    const nSap = Math.floor(rnd() * (0.7 + zd * 0.8) + edge * 1.3 + (near ? 0.35 : 0));
    for (let i = 0; i < nSap; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 16) continue;
      objs.push({ t: "sapling", x, z, s: 0.8 + rnd() * 0.5, seed: rnd() });
    }
    // ---------- 芦苇 / 高草丛（低洼湿地） ----------
    const nReed = Math.floor(rnd() * (0.9 + (1 - zd) * 1.7) + edge * 0.8 + (near ? 0.8 : 0));
    for (let i = 0; i < nReed; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 10) continue;
      objs.push({ t: "reed", x, z, s: 0.8 + rnd() * 0.6, seed: rnd() });
    }
    // ---------- 蕨类（喜阴湿）：林内与林缘多，开阔地少 ----------
    const nFern = Math.floor(rnd() * (1.0 + zd * 1.6 + edge * 0.8) + (near ? 0.2 : 0));
    for (let i = 0; i < nFern; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 8) continue;
      objs.push({ t: "fern", x, z, s: 0.8 + rnd() * 0.7, seed: rnd() });
    }
    // 花海 / 花丛簇：一簇一个主色（约 80% 同色）
    if (ff > 0.1) {
      const nCl = Math.max(1, Math.round(0.6 + ff * 1.3 + (near ? 0.2 : 0)));
      for (let k = 0; k < nCl; k++) {
        const cz2 = z0 + rnd() * CG; let cx2 = x0 + rnd() * CG;
        if (Math.abs(cx2 - pathX(cz2)) < HALF + 18) continue;
        const col = Math.floor(rnd() * 3), rad = 42 + rnd() * 44, cnt = 5 + Math.floor(ff * 6 + rnd() * 2);
        for (let j = 0; j < cnt; j++) {
          const ang = rnd() * TAU, rr = Math.pow(rnd(), 0.62) * rad;
          const fx = cx2 + Math.cos(ang) * rr, fz = cz2 + Math.sin(ang) * rr * 0.8;
          if (Math.abs(fx - pathX(fz)) < HALF + 4) continue;
          objs.push({ t: "flower", x: fx, z: fz, s: 0.8 + rnd() * 0.55, c: rnd() < 0.8 ? col : Math.floor(rnd() * 3), seed: rnd() });
        }
      }
    }
    // 零散野花（1~3 朵一小丛）
    if (rnd() < (0.16 + (1 - zd) * 0.25) * (1 - Math.min(1, ff))) {
      const cnt = 1 + Math.floor(rnd() * 3), z = z0 + rnd() * CG; let x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 14) x = pathX(z) + (x >= pathX(z) ? 1 : -1) * (HALF + 16 + rnd() * 30);
      const cc = Math.floor(rnd() * 3);
      for (let k = 0; k < cnt; k++) {
        const fx = x + (rnd() - 0.5) * 26, fz = z + (rnd() - 0.5) * 26;
        if (Math.abs(fx - pathX(fz)) < HALF + 4) continue;
        objs.push({ t: "flower", x: fx, z: fz, s: 0.8 + rnd() * 0.5, c: cc, seed: rnd() });
      }
    }
    // ---------- 石头：散石 + 溪滩砾石（贴水线 0.1~1.5m） ----------
    if (rnd() < 0.25) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.7 + rnd() * 0.7, seed = rnd();
      if (Math.abs(x - pathX(z)) >= HALF + 17 * s * 1.1 + 4) objs.push({ t: "rock", x, z, s, seed });
    }
    for (let i = 0; i < 2; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1, s = 0.5 + rnd() * 0.55;
      const x = creekX(z) + sgn * (CREEK_HALF + 4 + rnd() * 50);
      if (x < x0 || x >= x0 + CG) continue;
      if (Math.abs(x - pathX(z)) < HALF + 17 * s * 1.1 + 4) continue;
      objs.push({ t: "rock", x, z, s, seed: rnd() });
    }
  }
  // 植被避让道路物件：长椅/路灯/路牌/小发现周围按「外廓 + 植物冠幅」剔除相撞的植被（防止穿模）
  {
    const props = propsInZ(z0 - 100, z0 + CG + 100);
    if (props.length) for (let i = objs.length - 1; i >= 0; i--) if (vegClipsProp(objs[i], props)) objs.splice(i, 1);
  }
  // 路灯/长椅/路牌/小发现：只在路带区块（cx -2..1）里按 x 归属生成
  if (cx >= -2 && cx <= 1) {
    for (const o of roadObjs(cz)) if (o.x >= x0 && o.x < x0 + CG) objs.push(o);
  }
  // 水里不长植被、也不放物件
  for (let i = objs.length - 1; i >= 0; i--) if (inWater(objs[i].x, objs[i].z, 6)) objs.splice(i, 1);
  c = { objs };
  genCache.set(key, c);
  if (genCache.size > 1400) {
    // 清理远离相机前方的旧缓存（相机位置由 setGenFocus 提供）
    const f = genFocus;
    for (const k of genCache.keys()) {
      const i = k.indexOf(",");
      if (Math.abs(+k.slice(0, i) - f.cx) > 12 || Math.abs(+k.slice(i + 1) - f.cz) > 12) genCache.delete(k);
      if (genCache.size <= 1000) break;
    }
  }
  return c;
}
const genFocus = { cx: 0, cz: 0 };
export function setGenFocus(x, z) { genFocus.cx = Math.floor(x / CG); genFocus.cz = Math.floor(z / CG); }

/* ------------------------------ 临崖护栏（v2.5.0） ------------------------------
   现实里路外侧落差大的路段要装护栏。世界里“临崖”取路肩外 3~125 单位的最大落差：
   溪谷侧（左）常年在路面下 14~30（约 0.4~0.8 m，坡脚是小溪），右侧临河/湖处偶有落差。
   护栏按 26 单位一个模块沿路生成（vegetation.js 用 fenceModules() 建木栅栏），
   大落差一侧才有；长椅/路牌/路灯/小发现附近留缺口可进出；行走时 main.js 用 fenceAt() 挡住。 */
export const FENCE_STEP = 52;
export function roadDropAt(z, side) {
  const px = pathX(z), h0 = groundH(px + side * (HALF + 3), z);
  let mn = h0;
  for (const d of [12, 22, 34, 50, 70, 95, 125]) { const h = groundH(px + side * (HALF + d), z); if (h < mn) mn = h; }
  return h0 - mn;
}
/** 模块附近（世界 z ±34）该侧有没有道路物件：有则护栏留缺口（长椅/小发现能走过去坐/捡） */
function fencePropGap(zc, side) {
  const c0 = Math.floor((zc - 40) / CH), c1 = Math.floor((zc + 40) / CH);
  for (let cz = c0; cz <= c1; cz++) for (const o of roadObjs(cz)) {
    if ((o.x - pathX(o.z) > 0 ? 1 : -1) !== side) continue;
    const dz = Math.abs(o.z - zc);
    if (o.t === "bench" ? dz < 58 : o.t === "pick" ? dz < 30 : dz < 28) return true;
  }
  return false;
}
/** 第 k 个护栏模块（z ∈ [k*FENCE_STEP, (k+1)*FENCE_STEP]）在 side 侧是否存在（side: -1 左/溪谷侧，+1 右/河湖侧） */
export function fenceModule(k, side) {
  const zc = (k + 0.5) * FENCE_STEP;
  const th = side < 0 ? 14 : 13;
  return roadDropAt(zc, side) >= th && !fencePropGap(zc, side);
}
/** 行走碰撞：世界 z 处 side 侧有没有护栏 */
export function fenceAt(z, side) { return fenceModule(Math.floor(z / FENCE_STEP), side); }
/** 收集中心落在 [z0, z1) 内的护栏模块（给区块建几何用）；next 表示同侧下一模块是否存在（决定要不要补收尾桩） */
export function fenceModules(z0, z1, out) {
  out = out || [];
  const k0 = Math.floor(z0 / FENCE_STEP) - 1, k1 = Math.floor(z1 / FENCE_STEP) + 1;
  for (let k = k0; k <= k1; k++) {
    const zc = (k + 0.5) * FENCE_STEP;
    if (zc < z0 || zc >= z1) continue;
    for (const side of [-1, 1]) if (fenceModule(k, side)) out.push({ k, side, z0: k * FENCE_STEP, z1: (k + 1) * FENCE_STEP, next: fenceModule(k + 1, side) });
  }
  return out;
}

/* ------------------------------ 天空与时间 ------------------------------ */
export const SKY_K = [
  { t: 0.00, top: [8, 14, 40], mid: [16, 26, 60], hor: [30, 40, 80], amb: 0.18, night: 1 },
  { t: 0.10, top: [50, 90, 170], mid: [120, 150, 210], hor: [230, 190, 180], amb: 0.55, night: 0.25 },
  { t: 0.22, top: [92, 160, 224], mid: [160, 205, 238], hor: [225, 238, 238], amb: 1, night: 0 },
  { t: 0.40, top: [80, 130, 210], mid: [190, 190, 225], hor: [255, 214, 160], amb: 0.95, night: 0 },
  { t: 0.56, top: [62, 72, 160], mid: [210, 130, 140], hor: [255, 150, 86], amb: 0.75, night: 0.05 },
  { t: 0.68, top: [34, 38, 96], mid: [120, 76, 130], hor: [200, 100, 110], amb: 0.48, night: 0.35 },
  { t: 0.80, top: [14, 22, 58], mid: [30, 42, 90], hor: [52, 62, 112], amb: 0.26, night: 0.85 },
  { t: 0.90, top: [8, 14, 40], mid: [16, 26, 60], hor: [30, 40, 80], amb: 0.18, night: 1 },
  { t: 1.00, top: [8, 14, 40], mid: [16, 26, 60], hor: [30, 40, 80], amb: 0.18, night: 1 }
];
export function skyAt(t) {
  t = clamp(t, 0, 1); let i = 0;
  while (i < SKY_K.length - 2 && t > SKY_K[i + 1].t) i++;
  const a = SKY_K[i], b = SKY_K[i + 1], f = clamp((t - a.t) / (b.t - a.t), 0, 1);
  return {
    top: mix(a.top, b.top, f), mid: mix(a.mid, b.mid, f), hor: mix(a.hor, b.hor, f),
    amb: lerp(a.amb, b.amb, f), night: lerp(a.night, b.night, f)
  };
}
export function fogCol(s) { return mix(mix(s.hor, s.mid, 0.22), shade([118, 158, 96], s.amb), 0.22 * s.amb); }
export function phaseName(t) {
  if (t < 0.02 || t >= 0.86) return "深夜";
  if (t < 0.12) return "清晨";
  if (t < 0.24) return "上午";
  if (t < 0.40) return "下午";
  if (t < 0.55) return "傍晚";
  if (t < 0.66) return "日落";
  if (t < 0.78) return "暮色";
  return "入夜";
}
export function lampLevel(t) {
  // 路灯亮灯程度 0~1：入夜（.78 起）渐亮、深夜全亮；清晨（.02 起）彻底熄灭
  if (t >= 0.78) return clamp((t - 0.78) / 0.07, 0, 1);
  if (t < 0.03) return t <= 0.02 ? clamp((0.02 - t) / 0.02, 0, 1) : 0;
  return 0;
}
export const SUN_AZ = 0.12, MOON_AZ = -0.5;
/** 太阳高度 e：0=地平线，+1=正午，-1=夜半；全程连续（与原始 drawSun 同一公式） */
export function sunElev(clock) {
  if (clock >= 0.01 && clock <= 0.67) return Math.sin(Math.PI * (clock - 0.01) / 0.66);
  const w = clock > 0.67 ? (clock - 0.67) / 0.33 : (clock + 1 - 0.67) / 0.33;
  return -Math.sin(Math.PI * w);
}
/** 太阳方位角（东升西落）：
 *  玩家沿 +z 朝西走（日落方向 = SUN_AZ，前方偏左）；日出在正后方偏右（SUN_AZ + π），
 *  白天方位角从东匀速转到西（经过南侧 +x 上空），日落后继续转到地平线下回到东侧，
 *  整天 360° 连续，跨 0 点不会瞬移。返回弧度；用 (sin az, cos az) 得水平方向。 */
export function sunAz(clock) {
  clock = ((clock % 1) + 1) % 1;
  if (clock >= 0.01 && clock <= 0.67) {
    const p = (clock - 0.01) / 0.66;              // 0 日出 → 1 日落
    return SUN_AZ + Math.PI * (1 - p);
  }
  const pn = clock > 0.67 ? (clock - 0.67) / 0.34 : (clock + 1 - 0.67) / 0.34;   // 0 日落 → 1 次日日出
  return SUN_AZ - Math.PI * pn;
}

/* ------------------------------ 文案 ------------------------------ */
export const LINES = [
  "路上只有你的脚步声。", "两边的树慢慢往后退，天也慢慢变颜色。",
  "风从前面吹过来，带着草的味道。", "太阳离山脊越来越近了。",
  "走累了就坐一会儿，路不会跑。", "远处好像有只鸟，叫了一声就飞走了。",
  "路还长，但不着急。", "这种时候，什么都不想也很好。",
  "影子被拉得很长，跟在你脚边。", "前面拐个弯，不知道会看见什么。",
  "天黑之前，再走一段吧。", "有些风景，得走过去才看得见。"
];
export const BENCH_LINES = [
  "你在长椅上坐下。风从背后绕到前面来。",
  "坐下来的瞬间，整条路都安静了。",
  "长椅还有一点太阳的余温。",
  "从这个角度看，树影正好铺在路中间。"
];
export const EMOTES = ["👋", "❤️", "😄", "👍", "😮", "😢", "🙏", "✨"];

/* ------------------------------ 小工具：颜色 ------------------------------ */
/** sRGB(0..255 数组) → 十六进制数值（给 THREE.Color） */
export function css(c, a) {
  const r = Math.round(clamp(c[0], 0, 255)), g = Math.round(clamp(c[1], 0, 255)), b = Math.round(clamp(c[2], 0, 255));
  if (a === undefined) return "rgb(" + r + "," + g + "," + b + ")";
  return "rgba(" + r + "," + g + "," + b + "," + a + ")";
}

/* ============================================================================
 * 全局大气 / 云影（v2.2.0）
 * sky.update 每帧写 ATM；地形 / 植被 / 道具的 Lambert 着色器共享同一份 GLSL，
 * 让大片柔和的云影按世界坐标缓慢漂过地面与树冠，统一整体光色。
 * ========================================================================== */
export const ATM = { uCloudT: { value: 0 }, uCloudSh: { value: 0 } };
/** 顶点：把世界坐标写入 vShW（兼容 InstancedMesh 与普通 Mesh） */
export const GLSL_SHADE_VERT = `
  #ifdef USE_INSTANCING
    vec4 _shp = instanceMatrix * vec4(transformed, 1.0);
  #else
    vec4 _shp = vec4(transformed, 1.0);
  #endif
  vShW = (modelMatrix * _shp).xyz;
`;
/** 片元：三向正弦调制的云影斑块（依赖 vShW / uCloudT / uCloudSh） */
export const GLSL_CLOUD = `
  {
    float _cc1 = sin(vShW.x * 0.0215 + sin(vShW.z * 0.0170) * 1.65 + uCloudT * 0.055);
    float _cc2 = sin(vShW.z * 0.0245 + sin(vShW.x * 0.0190) * 1.50 + 1.3 - uCloudT * 0.040);
    float _cc3 = sin((vShW.x + vShW.z) * 0.0131 + 0.7 + uCloudT * 0.030);
    float _cv = _cc1 * _cc2 * 0.58 + _cc2 * _cc3 * 0.27 + _cc1 * _cc3 * 0.15;
    float _csh = smoothstep(0.20, 0.78, _cv) * uCloudSh;
    diffuseColor.rgb *= 1.0 - _csh;
    diffuseColor.rgb += vec3(-0.004, 0.000, 0.010) * _csh;
  }
`;
