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
/** 谷地高程起伏（v2.12.0）：在原来的 66+26 缓波之上再叠两级长波爬坡——约每 8000~20000 单位一次「上坡 → 垭口 → 下坡」，
 *  振幅 ±390 单位（≈±11m），路面、河面、谷底同升同降（只与 z 有关，不改变水体相对路面的深度）。 */
export function elevAt(z) {
  return 300 * Math.sin(z * 0.00031 + 2.35) + 90 * Math.sin(z * 0.00083 + 0.6);   // ±390 单位（≈±11m）；最大纵坡 ~16%
}
/** 谷地基准（只与 z 有关）：hillsH / roadBaseH / groundH 共用，保证路面、坡地、水面抬升量严格一致 */
function roadBaseZ(z) {
  return 66 * Math.sin(z * 0.0013 + 0.6) + 26 * Math.sin(z * 0.0022 + 2.1) + elevAt(z);
}
/** 路面基准高度 hxs(pathX(z))（和 groundH 里 hxs(px) 同一式子） */
function roadBaseH(z) {
  const px = pathX(z);
  const bz = roadBaseZ(z);
  return bz + 16 * Math.sin(px * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + px * 0.0031 + 1.3);
}
/** 小溪水面：沿 +z 仍缓缓下降（0.0009/单位，微微一斜），但整体跟着路面高度走（比路面低 15~17+）。
 *  ★ 旧公式 64 - 0.034z 在 z=28000 处比路面低 800+，路肩到溪谷之间被拉成一道近乎垂直的绿色断崖，
 *    树影会被放大后“立”在崖壁上。v2.3.0 起溪谷只是路边一道浅谷（相对路面深 ~20），不再随 z 无限深。 */
export function creekSurf(z) {
  return roadBaseH(z) - 15 - z * 0.0009 - 2.0 * Math.sin(z * 0.0042 + 0.8);
}
/** 当前实际水面半宽（v2.9.0）：溪谷段外权重→0 时溪面收窄到没有（丰水期宽、枯水期只剩细流再消失）。 */
export function creekHalf(z) { return CREEK_HALF * creekNear(z); }

export function hillsH(x, z) {
  return roadBaseZ(z) +
    16 * Math.sin(x * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + x * 0.0031 + 1.3);
}

/* ------------------------------ 自然地形工具箱（v2.13.0） ------------------------------
   规则 + 随机：参考程序化地形常用做法（Quílez fBM / domain warping、Musgrave ridged multifractal、
   生物群系/地貌分区选型 + 种子化随机参数）。全部是 (x, z, seed) 的纯函数，无状态：
     · ihash  整数哈希 → [0,1)
     · n2     2D 平滑值噪声 [-1,1]（五次 fade 插值）
     · fbm2   经典分形布朗运动：每阶频率 ×2.03（并转 ~0.6rad 打破轴向）、振幅 ×0.5
     · ridged2 脊状多重分形：每阶 (1−|n|)²，并用上一阶结果加权下一阶 → 脊线锐利、谷地平滑（山脉/崖脊/沙垄/冲沟）
     · warp2  域翘曲：低频 fBm 偏移采样坐标 → 脊与谷弯折、分叉，不再笔直等距
   规则（每 7 段一组，7 种地貌各恰好出现一次，次序按组号哈希洗牌）；
   随机（每组内的顺序、每段的振幅/尺度/朝向/相位/噪声种子都由段号哈希决定）。 */
function ihash(i, j, s) {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) * 2.3283064365386963e-10;
}
const _NC = 0.8253356, _NS = 0.5646425;      // 每阶旋转 0.6 rad（cos/sin），避免各阶峰谷重叠
function n2(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = ihash(ix, iz, s), b = ihash(ix + 1, iz, s), c = ihash(ix, iz + 1, s), d = ihash(ix + 1, iz + 1, s);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return (ab + (cd - ab) * v) * 2 - 1;
}
function fbm2(x, z, s, oct) {
  let t = 0, a = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    const rx = (x * _NC - z * _NS) * f, rz = (x * _NS + z * _NC) * f;
    t += a * n2(rx, rz, s + i * 17);
    norm += a; a *= 0.5; f *= 2.03;
  }
  return t / norm;
}
function ridged2(x, z, s, oct) {
  let sum = 0, amp = 0.5, f = 1, w = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    const rx = (x * _NC - z * _NS) * f, rz = (x * _NS + z * _NC) * f;
    let n = 1 - Math.abs(n2(rx, rz, s + i * 29));
    n = n * n;
    sum += n * w * amp; norm += amp;
    w = n * 2; if (w > 1) w = 1;              // 高阶细节主要集中在脊线附近
    amp *= 0.5; f *= 2.02;
  }
  return sum / norm;                           // 0..1（典型均值 ~0.45）
}

/* ------------------------------ 地貌起伏场（v2.9.2；v2.13.0 改为分形噪声 + 七类地貌原型） ------------------------------
   叠加多级地形，且按「离公路距离」与「地貌气候带」分区生效（不改变路面高度与水体剖面）：
     · 大尺度山脊 / 中尺度丘陵 / 近路细起伏 / 远处山地 uplift：全部由 fbm2 / ridged2 + 域翘曲采样，起伏不再有周期感；
     · 草甸带整体压低振幅（开阔缓坡），针叶林带最高（起伏山地），秋色林中等。
   返回相对 hillsH 的增量（单位同 groundH）；路面找平 / 河道剖面混合会自然把它压回路面与水面岸线内。 */
export function landRelief(x, z, px) {
  const cf = biomeConifer(z), au = biomeAutumn(z), md = biomeMeadow(z);
  const off = x - px, aoff = off < 0 ? -off : off;
  const nearK = 1 - smooth((aoff - 110) / 90);     // 路两侧 ~110..200 渐隐（MID 密列区）
  const midK = 1 - smooth((aoff - 520) / 600);
  const far = smooth((aoff - 300) / 650);

  // 域翘曲（v2.13.0）：用两层低频 fBm 偏移采样坐标 → 山脊/丘岗弯折、分叉、疏密不均
  const wx = x * 0.00105, wz = z * 0.00105;
  const qx = fbm2(wx, wz, 101, 2), qz = fbm2(wx + 5.2, wz + 1.3, 137, 2);
  const xw = x + qx * 420, zw = z + qz * 420;
  const ridge = ridged2(xw * 0.0013, zw * 0.0013, 7, 4);            // 脊线（0..1，锐利）
  const knoll = 0.5 + 0.5 * fbm2(xw * 0.0026 + 31.7, zw * 0.0026 + 11.3, 53, 3);
  const hum = fbm2(x * 0.021, z * 0.021, 91, 2);
  const uplift = far * (12 + 34 * cf + 14 * au);
  let r = (ridge - 0.40) * (14 + 26 * cf + 12 * au - 5 * md)
        + (knoll - 0.5) * (14 + 26 * cf + 13 * au - 7 * md) * midK
        + hum * (1.6 + 2.8 * cf + 2.0 * au) * nearK
        + (ridge - 0.36) * uplift;

  /* —— 地貌原型（v2.12.0 峡谷/高山/宽谷；v2.13.0 加 台地/沙丘/冲沟，形状全部改由分形噪声 + 段内随机参数塑造） —— */
  const LA = landAt(z), gg = LA.gorge, al = LA.alpine, bs = LA.basin, me = LA.mesa, du = LA.dune, gu = LA.gully;
  const za = LA.amp, zs = LA.sc, zsd = LA.sd, zph = LA.ph;
  if (gg > 0.002) {
    // 峡谷：两侧岩壁（右基 152 / 左基 150+190·creekNear）。崖线沿 z 前后摆动（fbm 翘曲）、壁面由脊状噪声刻出扶壁沟槽、
    // 崖顶高度随 fbm 起伏 → 没有一段崖壁是笔直等高的；顶部再缓缓抬 150。
    if (off > 0) {
      const w = gg * (1 - smooth((riverNear(z) - 0.18) / 0.42));     // 河/湖段右侧让位给水面（峡谷湖 = 湖在崖下）
      if (w > 0.002) {
        const sw = fbm2(z * 0.0027, 7.3, 211, 2) * 54 + fbm2(z * 0.011 + zph, 1.7, 223, 2) * 16;
        const t = smooth(clamp((off - 152 - sw) / (300 * zs), 0, 1));
        const flute = clamp(0.42 + ridged2(z * 0.0056 + zph, off * 0.0072, 241, 3) * 1.5, 0.42, 1.95);
        const H = (392 + 96 * fbm2(z * 0.0021 + zph * 0.3, 9.1, 257, 2)) * za;
        r += w * (t * H * flute + smooth(clamp((off - 452 - sw * 0.5) / 420, 0, 1)) * 150);
      }
    } else if (-off > 60) {
      const b0 = 150 + 190 * creekNear(z);
      const sw = fbm2(z * 0.0027, 2.3, 271, 2) * 54 + fbm2(z * 0.011 + zph, 8.7, 283, 2) * 16;
      const t = smooth(clamp((-off - b0 - sw) / (300 * zs), 0, 1));
      const flute = clamp(0.42 + ridged2(z * 0.0052 + zph, -off * 0.007 + 5.5, 293, 3) * 1.5, 0.42, 1.95);
      const H = (356 + 88 * fbm2(z * 0.0021 + zph * 0.3, 4.6, 307, 2)) * za;
      r += gg * (t * H * flute + smooth(clamp((-off - b0 - 300 - sw * 0.5) / 400, 0, 1)) * 150);
    }
  }
  if (al > 0.002) {
    // 高山：域翘曲坐标上的 ridged 多重分形做质量块（主脊 + 次峰 + 鞍部）；左侧 540 宽内拔起（420~1180），
    // 右侧 330 外缓缓抬起山脚（80~440）→ 一侧压山、一侧敞谷；段内 amp/sc 决定这一段是高峻还是低缓。
    const massif = 0.28 + 0.72 * ridged2(xw * 0.00122, zw * 0.00122, 331, 4);
    if (off < 0) {
      const b0 = 150 + 240 * creekNear(z);
      const t = smooth(clamp((-off - b0) / (540 * zs), 0, 1));
      r += al * t * (420 + 760 * massif) * za;
    } else if (off > 120) {
      const t = smooth(clamp((off - 330) / 900, 0, 1));
      r += al * t * (80 + 360 * massif) * za;
    }
  }
  if (bs > 0.002) {
    // 宽谷盆地：道路在宽浅谷底（两侧 70→290 缓沉 ~-88），560 之外立起由 ridged 噪声塑形、内界沿 z 摆动的草坡环缘（170~600）
    if (aoff > 70 && aoff < 1000) {
      r += bs * -88 * (0.72 + 0.36 * za) * smooth(clamp((aoff - 70) / 220, 0, 1)) * (1 - smooth(clamp((aoff - 500) / 380, 0, 1)));
    }
    if (aoff > 520) {
      const rimN = ridged2(xw * 0.0016, zw * 0.0016, 353, 3);
      const sw = fbm2(z * 0.0017 + zph, 4.1, 367, 2) * 190;
      r += bs * smooth(clamp((aoff - 600 - sw) / (1100 * zs), 0, 1)) * (170 + 430 * rimN) * za;
    }
  }
  if (me > 0.002) {
    // 台地（方山）：只长在干燥一侧（随机左/右；若该侧临水，则换到另一侧）。崖脚线 fbm 摆动，剖面做 3 级「陡坎 + 平阶」：
    // s∈[0,1] 三等分，每等分前 38% 是陡坎（smoothstep 陡升），其余是平阶 → 台地/阶地地貌；顶面还有缓起伏。
    const sd = LA.side, toward = off * sd;
    if (toward > 60) {
      const b0 = 235 + fbm2(z * 0.0024 + zph, 3.7, 401, 2) * 70 + fbm2(z * 0.0093, 8.1, 409, 2) * 22;
      const s = clamp((toward - b0) / (560 * zs), 0, 1);
      if (s > 0) {
        const q = s * 3, i0 = Math.min(2, Math.floor(q)), fr = q - i0;
        const stp = (i0 + smooth(clamp(fr / 0.38, 0, 1))) / 3;
        const band = 1 - Math.abs(2 * ((i0 + fr) % 1) - 1);                  // 每级台阶的凸/凹
        const H = (300 + 110 * fbm2(z * 0.002 + zph, 6.3, 419, 2)) * za * (0.85 + 0.3 * zs);
        const rough = 26 * fbm2(x * 0.0052 + zph, z * 0.0052, 421, 3) * s;
        r += me * (stp * H + band * 16 * s + rough);
      }
    }
  }
  if (du > 0.002) {
    // 沙丘：离路 80~560 带内，用域翘曲后的 ridged 噪声拉出 ~200 单位波长的沙垄，再把剖面「迎风缓、背风陡」非对称化
    const band = smooth(clamp((aoff - 80) / 120, 0, 1)) * (1 - smooth(clamp((aoff - 520) / 420, 0, 1)));
    if (band > 0.002) {
      const dn = ridged2((x + qx * 260) * 0.0042, (z + qz * 300) * 0.0042, 439 + (zsd & 15), 3);
      const asym = dn * dn * (3 - 2 * dn);
      r += du * band * (asym - 0.42) * (76 + 34 * za) * (0.8 + 0.4 * zs);
    }
  }
  if (gu > 0.002) {
    // 冲沟劣地：80~760 带内先由 fbm 抬起一层缓台，再把脊状噪声的高值线三次方收窄成 V 形冲沟下切（最深 ~150~190）
    const band = smooth(clamp((aoff - 80) / 140, 0, 1)) * (1 - smooth(clamp((aoff - 620) / 340, 0, 1)));
    if (band > 0.002) {
      const gn = ridged2(xw * 0.0026, zw * 0.0026, 449, 4);
      const cut = gn * gn * gn;
      const gn2 = ridged2(xw * 0.0062 + 3.3, zw * 0.0062, 461, 3);      // 次级细沟
      const cut2 = gn2 * gn2 * gn2 * gn2;
      const plat = fbm2((x + qx * 240) * 0.0016, (z + qz * 240) * 0.0016, 457, 3);
      r += gu * band * (plat * 44 * za - cut * (262 + 68 * za) - cut2 * 58);
    }
  }
  return r;
}

/* ------------------------------ 地貌分区（v2.12.0；v2.13.0 改为「规则牌组 + 随机洗牌 + 随机参数」） ------------------------------
   规则：每 7 段为一组，组内 7 种地貌原型各恰好出现一次：平原 / 峡谷 / 高山 / 宽谷 / 台地 / 沙丘 / 冲沟；
        相邻两段不同（跨组交界也错开），段间 14% 权重 smoothstep 升降；第 0 段固定为平原（开场温和）。
   随机：每组的排列由组号哈希洗牌决定（mulberry）；每段的振幅 amp(0.86~1.16)、尺度 sc(0.85~1.20)、
        干燥侧 side(±1)、相位 ph、噪声种子 sd 都由段号哈希决定 → 同一类地貌每次出现都不一样。
   段长 LAND_L=4600，再叠两级慢波扭曲（段长 1800~9000）。 */
const LAND_L = 4600;
export const LAND_NAME = ["平原", "峡谷", "高山", "宽谷", "台地", "沙丘", "冲沟"];
function zoneOrderRaw(g) {
  const a = [0, 1, 2, 3, 4, 5, 6];
  const r = mulberry((Math.imul(g | 0, 2654435761) ^ 0x51ed270b) >>> 0);
  for (let i = 6; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
function zoneOrder(g) {
  const a = zoneOrderRaw(g);
  if (g > 0) {
    const last = zoneOrderRaw(g - 1)[6];
    if (a[0] === last) { let k = 2; while (a[k] === last) k++; const t = a[0]; a[0] = a[k]; a[k] = t; }
  }
  return a;
}
function zoneRnd(zi) {
  const r = mulberry((Math.imul(zi | 0, 374761393) + 0x2545f491) >>> 0);
  return [r(), r(), r(), r(), r(), r(), r()];
}
export function landAt(z) {
  const u = (z + 900 * Math.sin(z * 0.00041 + 1.3) + 260 * Math.sin(z * 0.00117 + 0.4)) / LAND_L;
  const fl = Math.floor(u), f = u - fl;
  const g = Math.floor(fl / 7), zi = ((fl % 7) + 7) % 7;
  let k = zoneOrder(g)[zi];
  if (fl <= 0) k = 0;                                          // 起点段固定平原
  const e = smooth(clamp(f / 0.14, 0, 1)) * smooth(clamp((1 - f) / 0.14, 0, 1));
  const rr = zoneRnd(fl);
  // 台地选干燥侧：右临河/湖 → 左；左临溪 → 右；否则按哈希
  let side = rr[1] < 0.5 ? -1 : 1;
  if (riverNear(z) > 0.3) side = -1; else if (creekNear(z) > 0.3) side = 1;
  return {
    gorge: k === 1 ? e : 0, alpine: k === 2 ? e : 0, basin: k === 3 ? e : 0,
    mesa: k === 4 ? e : 0, dune: k === 5 ? e : 0, gully: k === 6 ? e : 0,
    kind: k, zone: u, e, amp: 0.86 + 0.30 * rr[0], side, sc: 0.85 + 0.35 * rr[2], ph: rr[3] * 6.283, sd: (fl * 7919 + 13) | 0
  };
}
export function landGorge(z) { return landAt(z).gorge; }
export function landAlpine(z) { return landAt(z).alpine; }
export function landBasin(z) { return landAt(z).basin; }

export function groundH(x, z) {
  const bz = roadBaseZ(z);
  const hxs = (xx) => bz + 16 * Math.sin(xx * 0.0019 + z * 0.0009 + 0.9) + 6 * Math.sin(z * 0.0042 + xx * 0.0031 + 1.3);
  const px = pathX(z);
  let h = hxs(x) + landRelief(x, z, px);   // v2.9.2：在缓丘上叠山脊/丘陵/草垄/远处山地
  // 河床/湖盆：与 riverSurf 精确对齐的 V 形剖面（中心水深 6、水边齐水面、岸外 0.38 坡）。
  // ★ v2.9.0 水文分布：河道只在与「河岸段」权重 riverNear(z) 内下切（其余路段是丘陵/田野，河道退场），
  //   权重 0→1 平滑过渡 → 河道由浅到深渐渐出现/退去，不再是一条永远平行公路的大河。
  if (x > px) {
    const rn = riverNear(z);
    if (rn > 0.002) {
      const rx = riverX(z);
      const ad = x - rx > 0 ? x - rx : rx - x;
      if (ad < 332 * rn) {
        // 径向坐标按权重放大 s = ad/rn：整个河谷/湖盆（含岸坡混合带）的占地随 rn 收窄，rn→0 时平滑回到原丘陵，
        // 同时水面高度不变、岸线（s=rw）始终与水面精确相交、中心水深恒为 6（河面收窄成溪→干涸，而不是变浅的泥滩）。
        const s = ad / rn;
        const lk = Math.sin(z * 0.0011 - 1.51), rw = 32 + (lk > 0 ? lk * lk * lk * lk * lk * lk : 0) * 150;
        const gapL = (rx - rw) - (px + HALF + 2);
        const ext = Math.max(42, Math.min(150, gapL));
        if (s < rw + ext) {
          const surf = hxs(rx) - 4;
          const v = s < rw ? surf - 6 * (1 - (s / rw) * (s / rw)) : surf + (s - rw) * 0.38;
          const k = s <= rw ? 0 : clamp((s - rw) / ext, 0, 1), e = k * k * (3 - 2 * k);
          h = lerp(v, h, e);
        }
      }
    }
  }
  // 小溪河谷：河床贴着单调下降的水面，右岸在路面左缘前收住。
  // ★ v2.9.0：只在「溪谷段」权重 creekNear(z) 内下切（其余路段是缓坡草地/林地，溪谷退场）。
  {
    const cn = creekNear(z);
    if (cn > 0.002) {
      const cx = creekX(z);
      const ad = x - cx > 0 ? x - cx : cx - x;
      if (ad < 300 * cn) {
        // 同河流：径向坐标 s = ad/cn —— 溪谷占地随权重收窄，溪面从宽溪慢慢缩成细流再消失，岸线始终贴合水面。
        const s = ad / cn;
        const reach = x >= cx ? Math.max(64, Math.min(300, px - cx - HALF - 2)) : 300;
        if (s < reach) {
          const surf = creekSurf(z), t = s / CREEK_HALF;
          const v = t < 1 ? surf - 6 * (1 - t * t) : surf + (s - CREEK_HALF) * 0.38;
          const st = Math.min(42, reach * 0.45);
          const k = clamp((s - st) / (reach - st), 0, 1), e = k * k * (3 - 2 * k);
          h = lerp(v, h, e);
        }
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
      // 谷底比路面深多少，就留多宽的过渡带（保证路肩→谷底坡度不超过 ~35°，不会切出垂直断崖）；溪谷退场时不再拉宽
      const depth = Math.max(0, hRoad - (creekSurf(z) - 6)) * creekNear(z);
      blend = clamp(22 + depth * 1.15, 22, 320);
    } else { flat = HALF + 68; blend = 30; }
    if (a < flat + blend) {
      const t = clamp((a - flat) / blend, 0, 1), k = t * t * (3 - 2 * t);
      h = lerp(hRoad, h, k);
    }
  }
  // 木桥跨冲沟（v2.13.1）：桥位处冲沟从路下横切（沟心线随 x 缓摆、底部窄陡；向两侧渐浅 55% 并融进冲沟带地形）
  for (let bi = 0; bi < BRIDGES.length; bi++) {
    const b = BRIDGES[bi], dz = z - b.z;
    if (dz <= -b.half || dz >= b.half) continue;
    const dx = x - px;
    const zc = dz - (13 * Math.sin(dx * 0.013 + bi * 2.1) + 5 * Math.sin(dx * 0.031 + 1.7)) * (1 - (dz * dz) / (b.half * b.half));
    const tt = zc / b.half;
    if (tt <= -1 || tt >= 1) continue;
    const pf = 1 - tt * tt, p15 = pf * Math.sqrt(pf);
    const fade = 1 - 0.58 * smooth(clamp((Math.abs(dx) - 140) / 300, 0, 1));
    const wob = 0.84 + 0.32 * (0.5 + 0.5 * Math.sin(dx * 0.021 + bi * 1.3));   // 沿沟深浅不一
    h -= b.depth * p15 * fade * wob;
  }
  /* —— 彩蛋地貌（v2.14.0）：飞瀑的水潭台地 / 回声洞的洞前平台（整平 + 水潭下挖，自定义岩体/水面盖住接缝） —— */
  for (let wi = 0; wi < WATERFALLS.length; wi++) {
    const wf = WATERFALLS[wi], dx = x - wf.x, dz = z - wf.z;
    const r = Math.sqrt(dx * dx + dz * dz);
    if (r > wf.R + 92) continue;
    const rr = r / wf.R;
    const target = rr < 1 ? wf.ySurf + 1.6 - (wf.depth + 1.6) * (1 - rr * rr) : wf.ySurf + 2.2;
    const k = 1 - smooth(clamp((r - (wf.R + 6)) / 84, 0, 1));
    h = lerp(h, target, k);
  }
  for (let ci = 0; ci < CAVES.length; ci++) {
    const cv = CAVES[ci], lx = z - cv.z, lz = -(x - cv.x);
    const e = Math.sqrt((lx / 188) * (lx / 188) + ((lz + 92) / 158) * ((lz + 92) / 158));
    if (e < 1.07) {
      const k = 1 - smooth(clamp((e - 0.78) / 0.29, 0, 1));
      h = lerp(h, cv.floorY - 1.4, k);
    }
  }
  return h;
}

/* ------------------------------ 彩蛋：飞瀑 / 回声洞（v2.14.0） ------------------------------
   两个不在路边的隐藏景点（世界坐标固定，各自在路右侧 240 左右；不走主路也能远远看见）：
     · 飞瀑（z=60800，峡谷段）：路右台地上的水潭 + 从崖壁跌落的瀑布。groundH 在池心周围整出一块台地并下挖潭盆；
       岩壁、水帘、水潭、水雾、彩虹由 src/wonders.js 用世界坐标拼装（不依赖区块流式，始终在场）。
     · 回声洞（z=48000，秋色林平原）：路右一座长满苔藓的巨石堆，正面留一个洞口通向约 5m 深的洞厅；
       groundH 把巨石脚下整平为洞前平台（比地面低 1.4 给地形网格垫底），surfaceH 在洞内/洞口走洞厅地面；
       marvelClamp() 把巨石外壳当实心、洞厅当走廊做简单碰撞（只能从洞口进出）。
   彩蛋区的植被清空（marvelClear），两枚隐藏小发现（虹彩石 / 萤石）在 getGenChunk 末尾补进所属区块。 */
const WF_Z = 60800;
export const WATERFALLS = [(() => {
  const ySurf = roadBaseH(WF_Z) + 26;      // 池面比路面高 26（约 0.7m 的台地水潭）
  return { t: "waterfall", name: "飞瀑", z: WF_Z, side: 1, x: pathX(WF_Z) + 240, R: 86, depth: 24, ySurf, topY: ySurf + 286, seed: 7721 };
})()];
const CV_Z = 48000;
export const CAVES = [(() => {
  const floorY = roadBaseH(CV_Z) + 11.2;   // 洞厅地面比路面高 11（约 0.3m，与两侧缓坡自然接上）
  return { t: "cave", name: "回声洞", z: CV_Z, side: 1, x: pathX(CV_Z) + 238, floorY, seed: 9917 };
})()];
const EGG_PICKS = (() => {
  const wf = WATERFALLS[0], cv = CAVES[0];
  return [
    { t: "pick", id: "egg:rainbow", k: 11, x: wf.x - 76, z: wf.z - 58, seed: 0.37, egg: 1 },   // 潭边浅滩
    { t: "pick", id: "egg:fluor", k: 10, x: cv.x + 128, z: cv.z + 20, seed: 0.63, egg: 1 }      // 洞厅深处（local x=20, z=-128）
  ];
})();
/** 彩蛋区清场：飞瀑（池 + 台地 + 崖脚，半径 R+92）与回声洞（巨石与洞前平台，椭圆 205×175，中心后移）内不长植被、不摆随机物件 */
export function marvelClear(x, z) {
  for (let i = 0; i < WATERFALLS.length; i++) {
    const wf = WATERFALLS[i], dx = x - wf.x, dz = z - wf.z;
    if (dx * dx + dz * dz < (wf.R + 92) * (wf.R + 92)) return true;
  }
  for (let i = 0; i < CAVES.length; i++) {
    const cv = CAVES[i], lx = z - cv.z, lz = -(x - cv.x);
    const e = (lx / 206) * (lx / 206) + ((lz + 100) / 176) * ((lz + 100) / 176);
    if (e < 1) return true;
  }
  return false;
}
/** 彩蛋碰撞（v2.14.0）：回声洞的巨石外壳是实心的，洞厅是一条走廊（只能从洞口进出、不能穿墙）。返回修正后的 [x, z]。 */
export function marvelClamp(ox, oz, nx, nz) {
  for (let i = 0; i < CAVES.length; i++) {
    const cv = CAVES[i];
    let lx = nz - cv.z, lz = -(nx - cv.x);
    const olx = oz - cv.z, olz = -(ox - cv.x);
    const ex = lx / 200, ez = (lz + 102) / 180;
    if (ex * ex + ez * ez >= 1) continue;                 // 在巨石轮廓之外
    const inTunnel = (x, z) => z > -152 && z < 86 && Math.abs(x) <= 42;
    if (inTunnel(lx, lz)) continue;                       // 洞厅走廊内自由行走
    if (inTunnel(olx, olz)) {
      const clz = clamp(lz, -150, 86), clx = clamp(lx, -42, 42);
      nx = cv.x - clz; nz = cv.z + clx;                   // 在洞里撞墙 → 贴墙滑
    } else { nx = ox; nz = oz; }                          // 从外面撞上巨石 → 挡住
  }
  return [nx, nz];
}

export function riverSurf(z) { return hillsH(riverX(z), z) - 4; }
/** 当前实际水面半宽（v2.9.0）：河岸段外权重→0 时河道/湖面按权重收窄（退回成小溪流→干涸草地）。 */
export function riverHalfEff(z) { return riverHalf(z) * riverNear(z); }

/* ------------------------------ 沿途地标：湖岸木栈桥（v2.10.0） ------------------------------
   两处湖泊（z≈2800 / z≈8720）的近岸伸出一座木栈桥：桥面高出水面 9、从「湖岸往陆地退 24」处起向湖心伸 150，
   桥头地面高度 ≈ 水面+9.1（岸坡 0.38×24）→ 走上桥面与走上岸几乎平齐；主路右侧护栏在桥头留缺口。
   PIERS: { z, x（桥面起点世界 x）, y（桥面顶高）, side:+1（湖在路右） }。 */
export const PIERS = [2800, 8720].map((z) => {
  const rn = riverNear(z);
  const shore = riverX(z) - riverHalf(z) * rn;     // 湖岸近侧水线（有效宽度）
  return { z, x: shore - 24, y: riverSurf(z) + 9, side: 1 };
});
/** 是否站在栈桥桥面上：是则返回桥面顶高（给人物落地高度用），否则 -1e9 */
export function deckYAt(x, z) {
  for (const p of PIERS) if (x >= p.x - 16 && x <= p.x + 154 && Math.abs(z - p.z) <= 29) return p.y;
  return -1e9;
}
/** 人物实际站立面高度（v2.10.0）：地面 or 栈桥桥面（取高者） */
export function surfaceH(x, z) {
  const d = deckYAt(x, z); if (d > -1e8) return d;
  const b = bridgeDeckY(x, z); if (b > -1e8) return b;   // v2.13.1：木桥面
  // v2.14.0 彩蛋：回声洞洞厅/洞口走洞厅地面；飞瀑水潭里按「涉水到小腿」给高度（不沉到潭底）
  for (let i = 0; i < CAVES.length; i++) {
    const cv = CAVES[i], lx = z - cv.z, lz = -(x - cv.x);
    if (lz > -182 && lz < 46 && Math.abs(lx) < 64) return cv.floorY;
  }
  for (let i = 0; i < WATERFALLS.length; i++) {
    const wf = WATERFALLS[i], dx = x - wf.x, dz = z - wf.z;
    if (dx * dx + dz * dz < (wf.R + 3) * (wf.R + 3)) return Math.max(groundH(x, z), wf.ySurf - 10);
  }
  return groundH(x, z);
}

/** 跨溪踏石（v2.10.0）：两处溪谷段（z=900 草甸溪谷 / z=6600 林间溪谷）一排扁平卵石横跨溪面 */
export const STEPS_Z = [900, 6600];
/** 针叶林小木屋（v2.10.0；v2.10.1 放大 1.75× 并退到离路 250）：两处针叶林里、路右侧林间空地，正面朝路 */
export const CABINS = [3480, 15420].map((z) => ({ t: "cabin", z, x: pathX(z) + 250, side: 1, a: -Math.PI / 2, seed: 0.5 }));   // v2.10.1：离路 210→250，给 1.75× 大屋留出林间空地；v2.12.0：第二座 10460→15420（原位置落在峡谷岩壁里）

/* ------------------------------ 木桥跨冲沟（v2.13.1） ------------------------------
   两处固定的「冲沟段」路桥（z=7950 / 35250，都在 gully 带内、离其它道路物件 210+ 单位、路面纵坡平缓）：
     · 桥位处由 groundH 在路面下方横切一条冲沟（沟心线沿 x 缓缓摆动，两岸陡、沟底窄，向两侧渐浅并融回冲沟地形）；
     · 桥面是一条缓拱木桥：行走高度走 bridgeDeckY（两端与路面齐平、中间缓拱 camber），桥体几何见 vegetation.js kit.geoBridge；
     · 路面带在桥跨内由木桥面盖住（terrain.js 把该行路面带压到桥面下隐藏）；护栏在桥头留缺口（fencePropGap）；
       主循环在桥面上把 |off|=60 当墙（两侧木栏杆），不会从桥侧掉进冲沟。 */
export const BRIDGES = [7950, 35250].map((z) => ({ t: "bridge", x: pathX(z), z, half: 62, depth: 158, camber: 7, y: roadBaseH(z), seed: 0.5 }));
/** 木桥面行走高度：桥面沿 z 缓拱 camber（两端 = 路面高 roadBaseH(z)）；不在桥面上返回 -1e9 */
export function bridgeDeckY(x, z) {
  for (const b of BRIDGES) {
    const dz = z - b.z;
    if (dz > -b.half - 3 && dz < b.half + 3 && Math.abs(x - pathX(z)) <= 70) {
      const t = clamp(dz / b.half, -1, 1);
      return roadBaseH(z) + b.camber * (1 - t * t);
    }
  }
  return -1e9;
}

/* ------------------------------ 木屋门前小路（v2.10.2） ------------------------------
   路缘外 2 单位 → 木屋门口的一张土路（带一点 S 形弯曲），门口在木屋本地 x=-24 ×1.75 = -42
   → 世界 z = c.z-42（木屋 a=-π/2：本地 +x → 世界 +z、本地 +z → 世界 -x，正面朝路 = 朝 -x）。
   小路中线：x 线性（xa→xb），z = zDoor + (1-t)·16 + sin(πt)·5；xb = c.x-104 塞进踏步/石基下面不留缝。
   cabinTrailDist(x,z)：离中线的横向距离（≈|z-zc|），给植被/草毯/布景避让用（不在任何小路附近 → 1e9）。 */
const CABIN_DOOR_DZ = -42, CABIN_TRAIL_X1 = 104;
function cabinTrailX0(c) { return pathX(c.z - 26) + HALF + 2; }   // 路缘起点（t=0 处 z = c.z-26 处的路沿）
export function cabinTrailAt(c, t) {
  const xa = cabinTrailX0(c), xb = c.x - CABIN_TRAIL_X1;
  const tt = clamp(t, 0, 1);
  const x = lerp(xa, xb, tt);
  const z = c.z + CABIN_DOOR_DZ + (1 - tt) * 16 + Math.sin(tt * Math.PI) * 5;
  return { x, z };
}
export function cabinTrailDist(x, z) {
  for (const c of CABINS) {
    if (Math.abs(z - c.z) > 100) continue;
    const xa = cabinTrailX0(c), xb = c.x - CABIN_TRAIL_X1;
    if (x < xa - 14 || x > xb + 18) continue;
    const t = clamp((x - xa) / (xb - xa), 0, 1);
    const zc = c.z + CABIN_DOOR_DZ + (1 - t) * 16 + Math.sin(t * Math.PI) * 5;
    return Math.abs(z - zc);
  }
  return 1e9;
}

/* ------------------------------ 沿途地标：牧场木栅栏 / 指路牌（v2.10.0） ------------------------------
   不加新路，只在沿线加「沿途会遇到的场景」：
     · pastureSideAt(z)：草甸段（暖黄草甸）在干燥的一侧沿路摆一道牧场木栅栏（距路中线 116）——把草甸变成有边界的牧场；
       靠水一侧不摆（留出看水/下滩的空当）；非草甸段为 0；
     · 指路牌文案：按「往前 2800 单位内下一个不同景致」挑两块牌（溪谷←/湖畔→/针叶林↑…）。 */
export function pastureSideAt(z) {
  const md = biomeMeadow(z);
  if (md < 0.52) return 0;
  const px = pathX(z), rn = riverNear(z), cn = creekNear(z);
  const shoreR = riverX(z) - riverHalf(z) * rn, shoreL = creekX(z) + CREEK_HALF * cn;
  if (rn < 0.16 && shoreR - (px + 230) > 60) return 1;       // 右侧干燥且湖/河还远 → 右
  if (cn < 0.16 && (px - 230) - shoreL > 60) return -1;      // 否则左侧干燥且溪还远 → 左
  return 0;
}
/** 牧场栅栏缺口（v2.10.1 野餐桌 / v2.10.2 指路牌）：野餐桌（离路 150、牧场里）与指路牌（离路 124）所在 z 留个口子，
 *  人（和视线）能从缺口进出牧场，牌子正好立在开口处当「入口路标」。 */
export function pastureGapAt(z, side) {
  const c0 = Math.floor((z - 34) / CH), c1 = Math.floor((z + 34) / CH);
  for (let cz = c0; cz <= c1; cz++) for (const o of roadObjs(cz)) {
    if (o.t !== "picnic" && o.t !== "fingerpost") continue;
    const reach = o.t === "picnic" ? 30 : 26;
    if ((o.x - pathX(o.z) > 0 ? 1 : -1) !== side) continue;
    if (Math.abs(o.z - z) < reach) return true;
  }
  return false;
}
/** 指路牌文字行（顺序要和 vegetation.js 的牌面图集一致） */
export const FINGER_NAMES = ["溪谷", "湖畔", "针叶林", "秋色林", "草甸", "河岸", "峡谷", "高山", "台地", "沙丘", "冲沟"];
function scenicAt(zz) {
  const rn = riverNear(zz), rw = riverHalf(zz) * rn;
  if (rn > 0.75 && rw > 80) return { name: "湖畔", dir: 1 };
  if (creekNear(zz) > 0.8) return { name: "溪谷", dir: -1 };
  const LA = landAt(zz);
  if (LA.gorge > 0.62) return { name: "峡谷", dir: 0 };
  if (LA.alpine > 0.62) return { name: "高山", dir: 0 };
  if (LA.mesa > 0.62) return { name: "台地", dir: 0 };
  if (LA.dune > 0.62) return { name: "沙丘", dir: 0 };
  if (LA.gully > 0.62) return { name: "冲沟", dir: 0 };
  const cf = biomeConifer(zz), au = biomeAutumn(zz), md = biomeMeadow(zz);
  if (cf > 0.60) return { name: "针叶林", dir: 0 };
  if (au > 0.65) return { name: "秋色林", dir: 0 };
  if (md > 0.70) return { name: "草甸", dir: 0 };
  return null;
}
function nextScenic(z, skip) {
  for (let d = 100; d <= 2800; d += 80) {
    const s = scenicAt(z + d);
    if (s && s.name !== skip) return s;
  }
  return null;
}

export function inWater(x, z, pad) {
  pad = pad || 0;
  const rn = riverNear(z), cn = creekNear(z);
  if (rn > 0.03 && Math.abs(x - riverX(z)) < riverHalf(z) * rn + pad) return true;
  if (cn > 0.03 && Math.abs(x - creekX(z)) < CREEK_HALF * cn + pad) return true;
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

/* ------------------------------ 水文分布：溪谷段 / 河岸段 / 陆地段 交替（v2.9.0） ------------------------------
   原来路左永远有一条小溪（约 -270）、路右永远有一条大河（约 +520），一条路上两边同时挂着两种水，很不真实。
   现在沿 z 用一个慢变「水势场」把沿线分成三种路段（自然交错、平滑过渡）：
     · 溪谷段（creekNear→1）：路沿一条小嗡嗡的溪谷走（左侧浅谷 + 小溪 + 湿生带），右侧只是起伏的丘陵/田野；
     · 河岸段（riverNear→1）：路贴近大河/湖岸（右侧开阔水面 + 沙滩），左侧是缓坡草地/林缘；
     · 陆地段（两者都≈0）：过渡带上既没有近溪也没有近河，只有草甸/林地与远山（大约占两成）。
   主周期约 6000 单位（≈167m，慢走约 1 分钟一换），再叠一层 1650 单位的次级起伏让段长不机械。
   权重全部 smoothstep 0→1，河道/溪谷的下切深度、水面透明度、两岸植被都按权重渐变 → 不会看到水「啪」地出现或消失。 */
export function waterField(z) {
  return Math.sin(z * 0.00105 + 1.0) + 0.38 * Math.sin(z * 0.0038 + 2.2);
}
export function creekNear(z) { return smooth(clamp((waterField(z) - 0.10) / 0.50, 0, 1)); }
export function riverNear(z) { return smooth(clamp((-waterField(z) - 0.10) / 0.50, 0, 1)); }

/* ------------------------------ 地貌气候带（v2.9.0） ------------------------------
   原来整条路只有一套「普通落叶混交林 + 草地」地貌，走多远都差不多。现在叠三套长波「气候/群落」场（各 4400~6000 周期，
   相位错开 → 沿路依次出现、也会两两交叠形成过渡林），返回 0..1 权重（smoothstep 平滑，自然过渡带）：
     · meadow（草甸）：开阔、树稀、草高而密、野花成片、地表偏暖黄绿；
     · autumn（秋色林）：落叶阔叶林换叶期 —— 金黄/橙红/锈褐树的占比显著提高、地面铺落叶色；
     · conifer（针叶林）：冷杉/云杉为主的针叶林 —— 针叶比例高、岩石与蕨类多、林下暗冷、草稀。
   基准（三者都≈0）就是原来的落叶混交林/草地。三者之间可自由线性混合（颜色/比例都是标量插值，不会突变）。 */
export function biomeMeadow(z) {
  return smooth(clamp((Math.sin(z * 0.00142 + 0.35) + 0.36 * Math.sin(z * 0.0031 + 2.0) - 0.10) / 0.62, 0, 1));
}
export function biomeAutumn(z) {
  return smooth(clamp((Math.sin(z * 0.00118 + 2.55) + 0.34 * Math.sin(z * 0.0029 + 0.7) - 0.06) / 0.60, 0, 1));
}
export function biomeConifer(z) {
  return smooth(clamp((Math.sin(z * 0.00104 + 4.35) + 0.36 * Math.sin(z * 0.0027 + 4.1) - 0.05) / 0.62, 0, 1));
}
/** 当前 z 处的主地貌名（调试/文案用） */
export function biomeNameAt(z) {
  const md = biomeMeadow(z), au = biomeAutumn(z), cf = biomeConifer(z), rn = riverNear(z), cn = creekNear(z);
  const LA = landAt(z), gg = LA.gorge, al = LA.alpine, bs = LA.basin, me = LA.mesa, du = LA.dune, gu = LA.gully;
  const arr = [["草甸", md], ["秋色林", au], ["针叶林", cf], ["河岸湿地", rn * 0.85], ["溪谷", cn * 0.8], ["混交林", 0.35],
    ["峡谷", gg * 1.05], ["高山", al * 1.04], ["宽谷", bs * 1.03], ["台地", me * 1.02], ["沙丘", du * 1.02], ["冲沟", gu * 1.02]];
  let best = arr[0];
  for (const a of arr) if (a[1] > best[1]) best = a;
  return { name: best[0], meadow: md, autumn: au, conifer: cf, river: rn, creek: cn, gorge: gg, alpine: al, basin: bs, mesa: me, dune: du, gully: gu };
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
  { n: "蒲公英", d: "轻轻一吹就散成了小伞。", ic: "✽", c: "#f0e6b0" },
  { n: "贝壳", d: "湖岸冲上来的小贝壳，内壁还留着淡淡的珠光。", ic: "◐", c: "#f0e2d0" },   // v2.10.0：湖/河岸
  { n: "秋叶", d: "叶脉还很清楚的一片落叶，被风夹进了书里。", ic: "❧", c: "#e0a45e" },       // v2.10.0：秋色林
  { n: "萤石", d: "洞壁深处透出的冷光，像把一小块夜色攥在了手心里。", ic: "◆", c: "#7af2e2" },   // v2.14.0：回声洞彩蛋
  { n: "虹彩石", d: "被瀑布的水雾磨得圆润，对着光会翻出七种颜色。", ic: "◈", c: "#ffd08a" }        // v2.14.0：飞瀑彩蛋
];
/* 小发现按「所在生态」挑种类（v2.10.0）：湖边多贝壳/卵石/羽毛，针叶林多松果/蘑菇，秋色林多落叶/橡果，草甸多野花/四叶草/蒲公英，溪谷多卵石/四叶草 */
function pickKindAt(x, z, r) {
  const n = PICKS.length, w = new Array(n).fill(0);
  const addW = (m) => { for (const k in m) w[+k] += m[k]; };
  const rn = riverNear(z), cn = creekNear(z), cf = biomeConifer(z), au = biomeAutumn(z), md = biomeMeadow(z);
  if (rn > 0.25 && x > pathX(z) + 110) addW({ 8: 0.34 * rn, 6: 0.28 * rn, 3: 0.16 * rn, 0: 0.10 * rn, 7: 0.10 * rn });
  if (cn > 0.35) addW({ 6: 0.28 * cn, 0: 0.24 * cn, 4: 0.20 * cn, 3: 0.16 * cn, 7: 0.12 * cn });
  if (cf > 0.35) addW({ 2: 0.50 * cf, 1: 0.26 * cf, 5: 0.14 * cf, 3: 0.10 * cf });
  if (au > 0.35) addW({ 9: 0.40 * au, 5: 0.22 * au, 1: 0.22 * au, 4: 0.16 * au });
  if (md > 0.35) addW({ 0: 0.30 * md, 4: 0.24 * md, 7: 0.24 * md, 3: 0.10 * md, 6: 0.12 * md });
  let tot = 0; for (let i = 0; i < n; i++) tot += w[i];
  if (tot < 0.05) return Math.floor(r * 10) % 10;   // 随机只从 10 种常规小发现里挑；萤石(10)/虹彩石(11) 只在彩蛋点固定出现
  let acc = 0, k = 0;
  for (let i = 0; i < n; i++) { acc += w[i]; if (w[i] > 0) k = i; if (r * tot <= acc) break; }
  return w[k] > 0 ? k : 0;
}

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
  if (((cz % 18) + 18) % 18 === 4) {   // v2.10.3：路牌密度减半以下（12→18 区块 / ~4320 单位）
    const z = cz * CH + CH * 0.55, side = (Math.floor(cz / 18) % 2 === 0) ? -1 : 1;
    out.push({ t: "sign", x: pathX(z) + side * 72, z, side, seed: 0 });
  }
  // 里程碑（v2.9.2）：路肩外的圆顶小石碑，每 7 个逻辑区块（~1680 单位）一块，左右交替
  if (((cz % 14) + 14) % 14 === 3) {   // v2.10.3：里程碑 7→14 区块（~3360 单位一块）
    const z = cz * CH + CH * 0.42, side = (Math.floor(cz / 14) % 2 === 0) ? -1 : 1;
    const x = pathX(z) + side * (HALF + 24);   // v2.10.1：路缘外 16 → 24，不紧贴路面
    if (!inWater(x, z, 8)) out.push({ t: "milestone", x, z, side, seed: 0.37 });   // 别插进涨水时的溪/河
  }
  /* —— 湖岸木栈桥 / 林间小木屋（v2.10.0）：各两处，挂在其 z 所属的区块里 —— */
  for (const p of PIERS) {
    if (p.z >= cz * CH && p.z < (cz + 1) * CH) out.push({ t: "pier", x: p.x, z: p.z, side: 1, seed: 0.5 });
  }
  for (const p of CABINS) {
    if (p.z >= cz * CH && p.z < (cz + 1) * CH) out.push(p);
  }
  for (const b of BRIDGES) {
    if (b.z >= cz * CH && b.z < (cz + 1) * CH) out.push(b);   // v2.13.1：木桥
  }
  /* —— 草甸野餐桌（v2.10.0；v2.10.1 离路远一点）：草甸段干燥的右侧路肩内，每 13 个区块一处 —— */
  if (((cz % 21) + 21) % 21 === 8) {   // v2.10.3：野餐桌 13→21 区块（~5040 单位一处）
    const z = cz * CH + 70, px = pathX(z);
    const x = px + (pastureSideAt(z) === 1 ? 150 : 134);   // 有牧场栅栏时摆在栏外草场里（栅栏在该处留缺口）、否则路缘外 78
    const gapR = (riverX(z) - riverHalf(z) * riverNear(z)) - (px + HALF);
    let ok = riverNear(z) < 0.22 && gapR > 190 && !inWater(x, z, 26);
    if (ok) for (const q of out) if (q.x > px && Math.abs(q.z - z) < 58 && q.t !== "pick") { ok = false; break; }
    if (ok) out.push({ t: "picnic", x, z, side: 1, a: Math.PI / 2, seed: 0.42 });
  }
  /* —— 木制指路牌（v2.10.0；v2.10.2 退到路缘外 68、牌面顺路横置不再横在路上）：每 9 个区块（~2160 单位）一处，竖在干燥一侧；牌面指向下一处景致 —— */
  if (((cz % 15) + 15) % 15 === 6) {   // v2.10.3：指路牌 9→15 区块（~3600 单位一块）
    const z = cz * CH + 144, px = pathX(z);
    const dry = creekNear(z) > 0.45 ? 1 : riverNear(z) > 0.45 ? -1 : ((Math.floor(cz / 15) % 2 === 0) ? 1 : -1);
    const sides = dry > 0 ? [1, -1] : [-1, 1];
    let side = 0;
    for (const sd of sides) {
      const x = px + sd * (HALF + 68);   // v2.10.2：路缘外 30 → 68（牌板最长 60，朝路一侧也探不到路面：124-60.4=63.6 > 56）
      if (inWater(x, z, 12)) continue;
      let busy = false;
      for (const q of out) {
        if (q.t === "pick") continue;
        if ((q.x - px > 0 ? 1 : -1) !== sd) continue;
        if (Math.abs(q.z - z) < 58) { busy = true; break; }
      }
      if (!busy) { side = sd; break; }
    }
    if (side) {
      const cur = scenicAt(z);
      const a = nextScenic(z, cur ? cur.name : null) || cur;
      const b = a ? nextScenic(z, a.name) : null;
      const boards = [];
      if (a && FINGER_NAMES.includes(a.name)) boards.push([FINGER_NAMES.indexOf(a.name), a.dir]);
      if (b && FINGER_NAMES.includes(b.name) && b.name !== (a && a.name)) boards.push([FINGER_NAMES.indexOf(b.name), b.dir]);
      if (boards.length) out.push({ t: "fingerpost", x: px + side * (HALF + 68), z, side, seed: 0.31 + (cz % 5) * 0.09, boards });
    }
  }
  if (rnd() < 0.26) {
    const z = cz * CH + rnd() * CH, side = rnd() < 0.5 ? -1 : 1, k = pickKindAt(pathX(z) + side * 150, z, rnd());
    let off = 78 + rnd() * 250;   // v2.10.1：小发现也离路远一点（路缘外 6 → 22 起）
    if (pastureSideAt(z) === side && Math.abs(off - 116) < 15) off += 34;   // 别落在牧场栅栏线上
    out.push({ t: "pick", id: "p" + cz + ":" + Math.round(z) + ":" + side, k, x: pathX(z) + side * off, z, seed: rnd() });
  }
  // 小发现别落在长椅 / 路灯 / 路牌 / 栈桥 / 野餐桌 / 指路牌脚下（同区块内相距太近的直接不放）
  for (let i = out.length - 1; i >= 0; i--) {
    const o = out[i]; if (o.t !== "pick") continue;
    for (const q of out) {
      if (q === o || q.t === "pick") continue;
      if (propHitPick(o, q)) { out.splice(i, 1); break; }
    }
  }
  return out;
}
/** 小发现与其它道路物件的避让判定（v2.10.0：新增大件按矩形/椭圆范围） */
function propHitPick(o, q) {
  if (q.t === "bench") {
    const dx = Math.max(Math.abs(o.x - q.x) - 20, 0), dz = Math.max(Math.abs(o.z - q.z) - 42, 0);
    return Math.hypot(dx, dz) < 18;
  }
  if (q.t === "pier") return o.x > q.x - 24 && o.x < q.x + 164 && Math.abs(o.z - q.z) < 42;
  if (q.t === "cabin") return Math.abs(o.x - q.x) < 150 && Math.abs(o.z - q.z) < 175;   // v2.10.1：1.75× 大屋（基座半宽 108×133）
  if (q.t === "picnic") return Math.abs(o.x - q.x) < 34 && Math.abs(o.z - q.z) < 46;
  if (q.t === "bridge") return Math.abs(o.x - q.x) < 150 && Math.abs(o.z - q.z) < q.half + 40;   // v2.13.1：木桥（含冲沟与桥头）
  return Math.hypot(o.x - q.x, o.z - q.z) < (q.t === "lamp" ? 20 : q.t === "milestone" ? 15 : q.t === "fingerpost" ? 18 : 16);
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
      } else if (p.t === "log") {
        if (Math.hypot(x - p.x, z - p.z) < 62 * (p.s || 1)) return true;
      } else if (p.t === "cabin") {
        // v2.10.1：放大 1.75× 后基座半宽（世界 x）108.5 / 半深（世界 z）133 → 矩形避让 122 × 146
        const dx = Math.max(Math.abs(x - p.x) - 122, 0), dz = Math.max(Math.abs(z - p.z) - 146, 0);
        if (Math.hypot(dx, dz) < cr * 0.35 + 16) return true;      // 小木屋周围不长树
      } else if (p.t === "pier") {
        if (x > p.x - 30 && x < p.x + 170 && Math.abs(z - p.z) < 34 + cr * 0.2) return true;   // 栈桥两岸留空
      } else if (p.t === "picnic") {
        const dx = Math.max(Math.abs(x - p.x) - 32, 0), dz = Math.max(Math.abs(z - p.z) - 42, 0);
        if (Math.hypot(dx, dz) < cr * 0.25 + 10) return true;
      } else if (p.t === "fingerpost") {
        if (Math.hypot(x - p.x, z - p.z) < cr * 0.35 + 30) return true;   // v2.10.2：指路牌四周留空（牌面 50 长，别让树干贴着牌、树冠压着牌）
      } else if (p.t === "haybale") {
        if (Math.hypot(x - p.x, z - p.z) < 30 + cr * 0.3) return true;
      } else if (p.t === "bridge") {
        if (Math.abs(x - p.x) < 150 + cr * 0.2 && Math.abs(z - p.z) < p.half + 34 + cr * 0.2) return true;   // v2.13.1：木桥与冲沟口留空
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
    case "log": rad = 54 * (o.s || 1); pad = 8; break;      // 倒木（v2.9.2）：长 ~92 的半宽
    case "stump": rad = 15 * (o.s || 1); pad = 4; break;
    case "cairn": rad = 14 * (o.s || 1); pad = 4; break;
    case "birdhouse": rad = 11 * (o.s || 1); pad = 4; break;
    case "milestone": rad = 10; pad = 3; break;
    // —— v2.10.0 沿途地标 / 小景 ——
    case "cabin": rad = 88; pad = 8; break;
    case "pier": rad = 58; pad = 4; break;
    case "picnic": rad = 34; pad = 5; break;
    case "fingerpost": rad = 14; pad = 5; break;
    case "haybale": rad = 32 * (o.s || 1); pad = 5; break;
    case "scarecrow": rad = 16 * (o.s || 1); pad = 5; break;
    case "steps": rad = 24; pad = 2; break;
    default: return false;
  }
  const need = rad + pad;
  for (const p of props) {
    if (p.t === "bench") {
      const dx = Math.max(Math.abs(x - p.x) - 20, 0), dz = Math.max(Math.abs(z - p.z) - 42, 0);
      if (Math.hypot(dx, dz) < need) return true;
    } else if (p.t === "cabin") {
      // v2.10.1：1.75× 大屋基座半宽（世界 x）108.5 / 半深（世界 z）133 —— 外廓内不长灌木/石头/踏石/干草
      const dx = Math.max(Math.abs(x - p.x) - 112, 0), dz = Math.max(Math.abs(z - p.z) - 137, 0);
      if (Math.hypot(dx, dz) < need) return true;
    } else if (p.t === "lamp") {
      if (Math.hypot(x - p.x, z - p.z) < need + 4) return true;
    } else if (p.t === "sign") {
      if (Math.hypot(x - p.x, z - p.z) < need + 6) return true;
    } else if (p.t === "bridge") {
      if (Math.abs(x - p.x) < 150 + need && Math.abs(z - p.z) < p.half + 34 + need) return true;   // v2.13.1：桥/冲沟周围不长灌木石头草花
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
    const zd = zoneAt2(xc, zc), near = offC < 430 ? 1 : 0;
    const md = biomeMeadow(zc), au = biomeAutumn(zc), cf = biomeConifer(zc), cn = creekNear(zc), rn = riverNear(zc);
    const LA = landAt(zc), gg = LA.gorge, al = LA.alpine, bs = LA.basin, me = LA.mesa, du = LA.dune, gu = LA.gully;   // v2.12.0/13.0 地貌分区（生态随地形骨架走）
    const ff = clamp(flowerFieldAt2(xc, zc) + md * 0.35 + bs * 0.32 - du * 0.2 - gu * 0.25, 0, 1);   // 草甸段/宽谷谷底野花成片更多；沙丘/冲沟少花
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
    const nTreeAdj = nTreeT * (1 - 0.55 * md) * (1 + 0.10 * cf) * (1 - 0.42 * gg) * (1 - 0.30 * bs) * (1 + 0.14 * al) * (1 - 0.38 * me) * (1 - 0.62 * du) * (1 - 0.58 * gu);   // 草甸树稀、针叶林略密；峡谷/宽谷/沙丘/冲沟开阔、高山略密、台地顶稀树
    const putTree = (x, z, h, r, seed) => {
      const px = pathX(z);
      if (Math.abs(x - px) < 90) x = px + (x >= px ? 1 : -1) * (92 + rnd() * 40);
      objs.push({ t: "tree", x, z, h, r, seed });
      return x;
    };
    if (nTreeAdj >= 1.25) {
      const nClump = Math.max(1, Math.round(nTreeAdj / 2.35));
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
    } else if (rnd() < nTreeAdj / 1.25) {
      // 开阔草地里的孤树（老树，冠幅更大）
      putTree(x0 + rnd() * CG, z0 + rnd() * CG, 270 + rnd() * 90, 64 + rnd() * 24, rnd());
    }
    // ---------- 草簇（向阳草地；林缘略多；密林里大部分会被树冠遮荫剔除） ----------
    const nTuft = Math.round((8 + Math.floor((1 - zd) * 3 + edge * 1.6 + rnd() * 3) + near * 3) * (1 + 0.50 * md - 0.15 * cf + 0.22 * bs - 0.26 * al - 0.18 * gg + 0.30 * du - 0.30 * gu - 0.15 * me));
    for (let i = 0; i < nTuft; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 6) continue;
      objs.push({ t: "tuft", x, z, s: 0.7 + rnd() * 0.8, seed: rnd() });
    }
    // ---------- 灌木：林缘带（edge）+ 林内少量散生 ----------
    const nBush = Math.floor((zd * 0.5 + edge * 1.15 + rnd() * 1.0 + (near ? 0.6 : 0)) * (1 - 0.30 * md + 0.25 * au - 0.30 * al - 0.25 * gg + 0.12 * bs - 0.45 * du - 0.45 * gu - 0.15 * me));
    for (let i = 0; i < nBush; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.8 + rnd() * 0.6, seed = rnd();
      // 灌木冠幅大（半径 ≈ 26·s·1.12，最大 ~41）：整丛连边都不许压到路面/路肩（原来只按中心 < HALF+24，冠幅会伸进路面和长椅）
      if (Math.abs(x - pathX(z)) < HALF + 26 * s * 1.12 + 4) continue;
      objs.push({ t: "bush", x, z, s, seed });
    }
    // ---------- 溪岸带（离水线指数衰减）：灌木 0.7~6m（只在溪谷段，数量随 creekNear 渐变） ----------
    const cw = CREEK_HALF * cn;   // 当前实际溪面半宽（随权重收窄）
    for (let i = 0, nCB = Math.round(4 * cn); i < nCB; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1;
      const d = 26 + Math.pow(rnd(), 1.5) * 190;
      const x = creekX(z) + sgn * (CREEK_HALF * Math.max(0.25, cn) + d);
      if (x < x0 || x >= x0 + CG) continue;
      const s = 0.8 + rnd() * 0.6, seed = rnd();
      if (Math.abs(x - pathX(z)) < HALF + 26 * s * 1.12 + 4) continue;
      objs.push({ t: "bush", x, z, s, seed });
    }
    // ---------- 溪岸带：湿生高草 / 蕨 / 喜湿野花（贴水 0.15~3.7m） ----------
    for (let i = 0, nCG = Math.round(7 * cn); i < nCG; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1;
      const d = 5 + Math.pow(rnd(), 1.7) * 128;
      const x = creekX(z) + sgn * (cw + d * Math.max(0.3, cn));
      if (x < x0 || x >= x0 + CG) continue;
      if (Math.abs(x - pathX(z)) < HALF + 10) continue;
      const kind = rnd(), seed = rnd();
      if (kind < 0.52) objs.push({ t: "reed", x, z, s: 0.8 + rnd() * 0.6, seed });
      else if (kind < 0.78) objs.push({ t: "fern", x, z, s: 0.8 + rnd() * 0.7, seed });
      else objs.push({ t: "flower", x, z, s: 0.8 + rnd() * 0.5, c: Math.floor(rnd() * 3), seed });
    }
    // ---------- 河岸带（v2.9.0，仅河岸段）：芦苇 / 蕨 / 灌木 / 砾石沿大河-湖泊水线，数量随 riverNear 渐变 ----------
    for (let i = 0, nRB = Math.round(10 * rn); i < nRB; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1;
      const d = 6 + Math.pow(rnd(), 1.5) * 130;
      const x = riverX(z) + sgn * (riverHalf(z) * Math.max(0.25, rn) + d);
      if (x < x0 || x >= x0 + CG) continue;
      if (Math.abs(x - pathX(z)) < HALF + 12) continue;
      const kind = rnd(), seed = rnd(), s = 0.75 + rnd() * 0.6;
      if (kind < 0.42) objs.push({ t: "reed", x, z, s, seed });
      else if (kind < 0.64) objs.push({ t: "fern", x, z, s, seed });
      else if (kind < 0.84) objs.push({ t: "bush", x, z, s: 0.7 + rnd() * 0.45, seed });
      else objs.push({ t: "rock", x, z, s: 0.5 + rnd() * 0.55, seed });
    }
    // ---------- 小树苗：林缘更新多（靠近林缘聚集） ----------
    const nSap = Math.floor((rnd() * (0.7 + zd * 0.8) + edge * 1.3 + (near ? 0.35 : 0)) * (1 - 0.25 * md + 0.15 * cf));
    for (let i = 0; i < nSap; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 16) continue;
      objs.push({ t: "sapling", x, z, s: 0.8 + rnd() * 0.5, seed: rnd() });
    }
    // ---------- 芦苇 / 高草丛（低洼湿地） ----------
    const nReed = Math.floor((rnd() * (0.9 + (1 - zd) * 1.7) + edge * 0.8 + (near ? 0.8 : 0)) * (1 + 0.35 * md + 0.25 * rn));
    for (let i = 0; i < nReed; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 10) continue;
      objs.push({ t: "reed", x, z, s: 0.8 + rnd() * 0.6, seed: rnd() });
    }
    // ---------- 蕨类（喜阴湿）：林内与林缘多，开阔地少 ----------
    const nFern = Math.floor((rnd() * (1.0 + zd * 1.6 + edge * 0.8) + (near ? 0.2 : 0)) * (1 + 0.65 * cf + 0.20 * rn - 0.40 * md - 0.45 * al - 0.30 * gg - 0.65 * du - 0.60 * gu));
    for (let i = 0; i < nFern; i++) {
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 8) continue;
      objs.push({ t: "fern", x, z, s: 0.8 + rnd() * 0.7, seed: rnd() });
    }
    // 花海 / 花丛簇：一簇一个主色（约 80% 同色）
    if (ff > 0.1) {
      const nCl = Math.max(1, Math.round((0.6 + ff * 1.3 + (near ? 0.2 : 0)) * (1 + 0.55 * md - 0.45 * cf)));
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
    if (rnd() < (0.16 + (1 - zd) * 0.25 + 0.30 * md - 0.12 * cf) * (1 - Math.min(1, ff))) {
      const cnt = 1 + Math.floor(rnd() * 3), z = z0 + rnd() * CG; let x = x0 + rnd() * CG;
      if (Math.abs(x - pathX(z)) < HALF + 14) x = pathX(z) + (x >= pathX(z) ? 1 : -1) * (HALF + 16 + rnd() * 30);
      const cc = Math.floor(rnd() * 3);
      for (let k = 0; k < cnt; k++) {
        const fx = x + (rnd() - 0.5) * 26, fz = z + (rnd() - 0.5) * 26;
        if (Math.abs(fx - pathX(fz)) < HALF + 4) continue;
        objs.push({ t: "flower", x: fx, z: fz, s: 0.8 + rnd() * 0.5, c: cc, seed: rnd() });
      }
    }
    // ---------- 石头：散石（针叶林多砾石/漂石）+ 溪滩砾石（贴水线 0.1~1.5m） ----------
    if (rnd() < 0.25 + 0.45 * cf + 0.10 * al + 0.08 * gg + 0.04 * bs + 0.20 * me + 0.05 * du + 0.30 * gu) {   // 高山/峡谷/台地/冲沟碎石略多
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.7 + rnd() * 0.7, seed = rnd();
      if (Math.abs(x - pathX(z)) >= HALF + 17 * s * 1.1 + 18
        && Math.hypot(groundH(x + 10, z) - groundH(x - 10, z), groundH(x, z + 10) - groundH(x, z - 10)) < 26)   // 陡壁（坡 >1.3）上不落石
        objs.push({ t: "rock", x, z, s, seed });   // v2.10.1：散石退到路缘外 ~18
    }
    for (let i = 0, nCR = Math.round(2 * cn); i < nCR; i++) {
      const z = z0 + rnd() * CG, sgn = rnd() < 0.5 ? -1 : 1, s = 0.5 + rnd() * 0.55;
      const x = creekX(z) + sgn * (cw + 4 + rnd() * 50 * Math.max(0.35, cn));
      if (x < x0 || x >= x0 + CG) continue;
      if (Math.abs(x - pathX(z)) < HALF + 17 * s * 1.1 + 18) continue;
      objs.push({ t: "rock", x, z, s, seed: rnd() });
    }
    // 针叶林 / 河岸段：额外漂石（苔石、裸岩更多，符合冷凉山地与河滩地貌）
    for (let i = 0, nEx = Math.round(2.6 * cf + 1.2 * rn + 0.6 * al + 0.4 * gg + 0.3 * bs + 0.8 * me + 0.9 * gu); i < nEx; i++) {   // 高山/峡谷/宽谷/台地/冲沟略多漂石
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.55 + rnd() * 0.75, seed = rnd();
      if (Math.abs(x - pathX(z)) < HALF + 17 * s * 1.1 + 18) continue;
      if (Math.hypot(groundH(x + 10, z) - groundH(x - 10, z), groundH(x, z + 10) - groundH(x, z - 10)) > 25) continue;   // 陡壁不落石
      objs.push({ t: "rock", x, z, s, seed });
    }
    // 陡坡露头岩块（v2.9.2）：新地貌的山脊/崖坡上随机撒 1~3 块较大的岩石（按地面坡度筛选）
    for (let i = 0, nOut = 4 + Math.round(1.2 * al + 1.2 * gg + 0.8 * me + 0.6 * gu); i < nOut; i++) {   // 高山/峡谷/台地/冲沟多探查几次坡面露头
      const z = z0 + rnd() * CG, x = x0 + rnd() * CG, s = 0.8 + rnd() * 0.85, seed = rnd();
      if (Math.abs(x - pathX(z)) < HALF + 50) continue;   // v2.10.1：陡坡露头岩块别贴着路（30 → 50）
      const gx = (groundH(x + 9, z) - groundH(x - 9, z)) / 18, gz = (groundH(x, z + 9) - groundH(x, z - 9)) / 18;
      const slope = Math.hypot(gx, gz);
      if (slope < 0.34 + rnd() * 0.18 || slope > 1.15 + rnd() * 0.22) continue;   // v2.12.0：太陡的崖面（>1.2）立不住石块 → 只落在坡脚/坡肩
      if (inWater(x, z, 12)) continue;
      objs.push({ t: "rock", x, z, s, seed });
    }
    // 峡谷崖脚落石带（v2.12.0）：贴着两侧岩壁脚下撒几块较大的崩石（主要集中在岩壁底面 155~215）
    if (gg > 0.05 && rnd() < 0.55 * gg) {
      const z = z0 + rnd() * CG, sd = rnd() < 0.5 ? -1 : 1;
      const x = pathX(z) + sd * (158 + rnd() * 64), s = 0.85 + rnd() * 0.75, seed = rnd();
      if (!inWater(x, z, 12) && Math.abs(x - pathX(z)) >= HALF + 17 * s * 1.1 + 18) objs.push({ t: "rock", x, z, s, seed });
    }
    // ---------- 场景布景小物件（v2.9.2）：倒木 / 树桩 / 石堆 / 鸟屋桩（近景高模区块才实例化绘制） ----------
    // 自然规律：倒木与树桩在密林/林缘（针叶林、秋色林更多，腐木多）；石堆在草甸高处/针叶林山坡（路径标记/牧区界石）；
    // 鸟屋桩在开阔草甸/林缘（有人管的步道旁）；都避开路面、水面，后面再由 vegClipsProp 避开长椅/路灯/路牌/小发现。
    {
      const placeDecor = (t, pad, s0, s1) => {
        for (let k = 0; k < 5; k++) {
          const z = z0 + rnd() * CG, x = x0 + rnd() * CG;
          if (Math.abs(x - pathX(z)) < HALF + pad) continue;
          if (inWater(x, z, 10)) continue;
          // v2.12.0：陡坡（坡度 > 0.53）上不放倒木/树桩/石堆/鸟屋 —— 它们是平放的，斜搭在崖壁上会一头悬空
          if (Math.hypot(groundH(x + 9, z) - groundH(x - 9, z), groundH(x, z + 9) - groundH(x, z - 9)) > 9.5) continue;
          objs.push({ t, x, z, s: s0 + rnd() * (s1 - s0), seed: rnd() });
          return;
        }
      };
      // v2.10.1：布景小物件整体往草坡/林子里退一点（离路缘 30~74 → 62~104），不堵在路边
      if (rnd() < 0.15 + 0.42 * zd + 0.20 * cf) placeDecor("log", 104, 0.82, 1.24);
      if (rnd() < 0.16 + 0.36 * zd + 0.12 * au) placeDecor("stump", 62, 0.82, 1.28);
      // v2.10.3：人工布景密度下调——石堆 7%→3% 档、鸟屋桩 3%→1.4% 档（倒木/树桩是自然物保留）
      if (rnd() < 0.03 + 0.06 * md + 0.05 * cf) placeDecor("cairn", 84, 0.78, 1.25);
      if (rnd() < 0.014 + 0.024 * md + 0.01 * au) placeDecor("birdhouse", 70, 0.82, 1.12);
    }
    // ---------- 草甸田园（v2.10.0；v2.10.1 往牧场深处挪）：干草卷 / 稻草人 —— 不再贴着栅栏/路肩摆 ----------
    // v2.10.1：草场物件离路 180~340，可能落在中心离路 430~570 的区块里（原来 near=offC<430 会漏掉），单独给一个 nearF
    if (md > 0.45 && offC < 570) {
      // 在「本区块 ∩ 离路 dMin~dMax 的环带」里直接取 x（先随机定 z 与侧别，再夹到区块内），落点均匀且不会因出界白跑
      const tryField = (t, dMin, dMax, s0, s1, pad, pastureOnly) => {
        for (let k = 0; k < 8; k++) {
          const z = z0 + rnd() * CG;
          const ps = pastureOnly ? pastureSideAt(z) : 0;
          if (pastureOnly && !ps) continue;      // 稻草人只站在有牧场栅栏的草场里（没有栅栏就不放）
          const sd = pastureOnly ? ps : (rnd() < 0.5 ? 1 : -1), px = pathX(z);
          const xa = sd > 0 ? px + dMin : px - dMax, xb = sd > 0 ? px + dMax : px - dMin;
          const lo = Math.max(x0 + 12, xa), hi = Math.min(x0 + CG - 12, xb);
          if (hi - lo < 8) continue;
          const x = lo + rnd() * (hi - lo);
          if (inWater(x, z, 16)) continue;
          if (Math.abs(x - px) < HALF + pad) continue;
          if (Math.hypot(groundH(x + 9, z) - groundH(x - 9, z), groundH(x, z + 9) - groundH(x, z - 9)) > 9.5) continue;   // v2.12.0：陡坡不摆草垛/稻草人
          objs.push({ t, x, z, s: s0 + rnd() * (s1 - s0), seed: rnd() });
          return;
        }
      };
      const nHay = rnd() < 0.28 + 0.22 * md ? 1 : 0;   // v2.10.3：干草卷 0~3 → 0/1（每区块 28%~50% 概率 1 卷；原来一行草场 2~3 卷太多）
      for (let i = 0; i < nHay; i++) tryField("haybale", 180, 340, 0.85, 1.2, 90);       // 干草卷：离路 180~340（原 128~280）
      if (rnd() < 0.04 + 0.075 * md) tryField("scarecrow", 200, 320, 0.9, 1.15, 100, true);   // 稻草人：栅栏外 200~320，v2.10.3 概率略降（0.05+0.10md → 0.04+0.075md）
    }
    // ---------- 跨溪踏石（v2.10.0）：固定两处溪谷段（z=900 / z=6600），一排卵石横跨溪面 ----------
    for (const zs of STEPS_Z) {
      if (zs >= z0 && zs < z0 + CG) {
        const xs = creekX(zs);
        if (xs >= x0 && xs < x0 + CG) objs.push({ t: "steps", x: xs, z: zs, seed: 0.5 });   // 严格归属唯一区块（避免跨边界重复建）
      }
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
  // 陡壁（v2.12.0）：岩壁坡面（坡度 > 0.82）上不长树/灌木/小苗，草花蕨苇在更陡（> 1.05）处也不长 —— 崖壁只剩裸岩与苔色
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i], t = o.t;
    if (t !== "tree" && t !== "bush" && t !== "sapling" && t !== "tuft" && t !== "flower" && t !== "fern" && t !== "reed") continue;
    const gx = (groundH(o.x + 10, o.z) - groundH(o.x - 10, o.z)) / 20, gz = (groundH(o.x, o.z + 10) - groundH(o.x, o.z - 10)) / 20;
    const sl = Math.hypot(gx, gz);
    if ((t === "tree" || t === "sapling") ? sl > 0.72 : t === "bush" ? sl > 0.82 : sl > 1.36) objs.splice(i, 1);   // 树线/灌木随坡度退让，崖壁上只剩草与裸岩
  }
  // 水里不长植被、也不放物件（踏石就是摆在溪里的，例外）
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i]; if (o.t === "steps") continue;
    if (inWater(o.x, o.z, 6)) objs.splice(i, 1);
  }
  // 木屋门前小路（v2.10.2）：沿小路清掉挡道的树/灌木/石头/布景/草花（小发现与踏石例外）→ 人从路缘一眼能望见木屋门
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    const lim = o.t === "tree" ? 30 : o.t === "bush" ? 24 : o.t === "rock" ? 20 : o.t === "log" ? 38 : o.t === "stump" ? 20
      : o.t === "cairn" ? 18 : o.t === "birdhouse" ? 16 : o.t === "sapling" ? 16
      : (o.t === "tuft" || o.t === "flower" || o.t === "fern" || o.t === "reed") ? 12 : 0;
    if (lim && cabinTrailDist(o.x, o.z) < lim) objs.splice(i, 1);
  }
  // 彩蛋区（v2.14.0）：飞瀑/回声洞范围里清掉自然物件与随机小发现（道路设施照常保留），换成一枚固定的隐藏小发现
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (o.t === "lamp" || o.t === "bench" || o.t === "sign" || o.t === "milestone" || o.t === "pier" || o.t === "cabin"
      || o.t === "bridge" || o.t === "fingerpost" || o.t === "picnic" || o.t === "steps") continue;
    if (marvelClear(o.x, o.z)) objs.splice(i, 1);
  }
  for (let i = 0; i < EGG_PICKS.length; i++) {
    const ep = EGG_PICKS[i];
    if (ep.x >= x0 && ep.x < x0 + CG && ep.z >= z0 && ep.z < z0 + CG) objs.push(ep);
  }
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
  const c0 = Math.floor((zc - 110) / CH), c1 = Math.floor((zc + 110) / CH);   // v2.13.1：窗口 ±40→±110（木桥半跨 62 + 余量，原来跨区块时漏判）
  for (let cz = c0; cz <= c1; cz++) for (const o of roadObjs(cz)) {
    if (o.t === "bridge") { if (Math.abs(o.z - zc) < o.half + 34) return true; continue; }   // v2.13.1：木桥两侧都留缺口（桥两侧冲沟落差大，不立临崖护栏）
    if ((o.x - pathX(o.z) > 0 ? 1 : -1) !== side) continue;
    const dz = Math.abs(o.z - zc);
    // v2.10.2：木屋整段正面（含门前小路，门口在 z-42）所在 z ±140 不留护栏 —— 不然护栏拦在木屋门前、小路穿栏而过
    if (o.t === "bench" ? dz < 58 : o.t === "pick" ? dz < 30 : o.t === "pier" ? dz < 68 : o.t === "cabin" ? dz < 140 : dz < 28) return true;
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
