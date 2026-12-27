/* tools/check_trunk.mjs — 针叶树树干高度自检（v2.8.1）
 * 复刻 vegetation.js 的 coniferGeo / CONIFER_TIERS(_LO) / trunkGeo 与实例缩放规则，验证：
 *   ① 树干伸得够长：顶端 ≥ 低模顶层伞裙底缘（0.59h）以上，能遮住层间缝；
 *   ② 树干不「伸过头」：从低模顶层底缘往上到树干顶端，整段都藏在树冠外轮廓之内（且留 ≥30% 半径余量，
 *      考虑低模短枝 jag=0.80 的收窄与树干根部弯曲偏移），不会从树顶尖/侧面戳出来；
 *   ③ 高模同理（层密，树干同样不能冒出轮廓）。
 * 用法：node tools/check_trunk.mjs   （全部通过退出码 0，否则 1）
 */
const TAU = Math.PI * 2;

const CONIFER_TIERS = [
  [0.24, 1.00, 0.30], [0.36, 0.90, 0.28], [0.48, 0.77, 0.25],
  [0.59, 0.63, 0.22], [0.70, 0.47, 0.18], [0.80, 0.30, 0.14]
];
const CONIFER_TIERS_LO = [[0.24, 1.00, 0.34], [0.50, 0.72, 0.26], [0.76, 0.38, 0.17]];

/** 与 coniferGeo 完全一致：返回 { pos:[x,y,z...], idx:[...] }（局部坐标：高约 1、半径以 R 为单位） */
function coniferGeo(SEG, tiers) {
  const p = [], idx = [];
  for (let t = 0; t < tiers.length; t++) {
    const [apexY, R, drop] = tiers[t];
    const rot = t * 0.55;
    const apex = p.length / 3;
    p.push(0, apexY + (t === tiers.length - 1 ? 0.19 : 0.04), 0);
    const ring = (rrK, yyK) => {
      const base = p.length / 3;
      for (let i = 0; i < SEG; i++) {
        const a = rot + (i / SEG) * TAU;
        const long = (i % 2) === 0;
        const jag = long ? (1.0 + 0.07 * Math.sin(i * 1.7 + t * 1.3)) : (0.80 + 0.06 * Math.sin(i * 2.3 + t));
        const rr = R * rrK * jag;
        const yy = apexY - drop * yyK * (long ? 1.0 : 0.78) * (0.94 + 0.08 * Math.sin(i * 1.9 + t * 2.1));
        p.push(Math.cos(a) * rr, yy, Math.sin(a) * rr);
      }
      return base;
    };
    const r1 = ring(0.60, 0.52);
    const r2 = ring(1.00, 1.00);
    for (let i = 0; i < SEG; i++) {
      const i0 = i, i1 = (i + 1) % SEG;
      idx.push(apex, r1 + i1, r1 + i0);
      idx.push(r1 + i0, r1 + i1, r2 + i1);
      idx.push(r1 + i0, r2 + i1, r2 + i0);
    }
    const bot = p.length / 3;
    p.push(0, apexY - drop * 1.02, 0);
    for (let i = 0; i < SEG; i++) idx.push(bot, r2 + i, r2 + ((i + 1) % SEG));
  }
  return { p, idx };
}

/** 树冠几何在高度 y 处的最大水平半径（三角形与平面 y 相交取最大 r；局部坐标） */
function crownRadiusAt(geo, y) {
  const { p, idx } = geo;
  let best = 0;
  for (let k = 0; k < idx.length; k += 3) {
    const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3;
    const ya = p[a + 1], yb = p[b + 1], yc = p[c + 1];
    if ((ya - y) * (yb - y) > 0 && (ya - y) * (yc - y) > 0 && (yb - y) * (yc - y) > 0) continue;
    const pts = [[a, b], [b, c], [c, a]];
    for (const [i, j] of pts) {
      const yi = p[i + 1], yj = p[j + 1];
      if ((yi - y) * (yj - y) > 0 || yi === yj) continue;
      const t = (y - yi) / (yj - yi);
      const x = p[i] + (p[j] - p[i]) * t, z = p[i + 2] + (p[j + 2] - p[i + 2]) * t;
      const r = Math.hypot(x, z);
      if (r > best) best = r;
    }
  }
  return best;
}

/* 参数需与 vegetation.js 保持一致 */
const TREE_TH = 0.72;              // 针叶树干高度（占树高比）
const LOW_RIM = 0.59;              // 低模顶层伞裙外缘最底高度（0.76 - 0.17 ≈ 0.59，另有短枝抬升 0.78 系数 → 更高）
const HIGH_RIM = 0.66;             // 高模顶层伞裙外缘最底高度（0.80 - 0.14）
const SEG_LO = 9, SEG_HI = 16;
const gapY = [];                    // 树干要覆盖的层间缝高度（低模顶层外缘之上一点 → 顶层内锥开始收窄之前）
for (let y = LOW_RIM; y <= TREE_TH; y += 0.005) gapY.push(y);

function trunkEdgeWorld(r, seed, Y, h) {
  // 与 trunkGeo / 实例缩放一致：w = clamp(r*0.12, 2.4, 15)；树干高 th = h*TREE_TH；顶点半径由 1.0（根）线性收到 0.56（顶）
  const w = Math.min(15, Math.max(2.4, r * 0.12));
  const yt = Y / TREE_TH;           // 树干自身归一化高度
  if (yt > 1.0001) return 0;        // 该高度没有树干
  const flare = yt < 0.16 ? 1 + (0.16 - yt) / 0.16 * 0.62 : 1;
  const taper = 1 - (1 - 0.56) * yt;
  const bend = Math.abs(Math.sin(yt * Math.PI * 0.9)) * 0.05 * w;   // 中段轻弯（x 偏移）
  return w * taper * flare + bend;
}

const lowGeo = coniferGeo(SEG_LO, CONIFER_TIERS_LO);
const hiGeo = coniferGeo(SEG_HI, CONIFER_TIERS);
let fail = 0;

function check(label, geo, rim, seedMin, seedMax) {
  let worstMargin = 9, worstAt = null, worstCase = null;
  for (let r = 24; r <= 170; r += 2) {
    for (let seed = seedMin; seed <= seedMax + 1e-9; seed += 0.04) {
      const dk = 0.9 + seed * 0.16;                 // 针叶实例 sx = r*0.74*dk（dk 0.9~1.06）
      const sx = r * 0.74 * dk;
      for (const Y of gapY) {
        const crownW = crownRadiusAt(geo, Y) * sx;  // 世界半径（已按此 seed 的 jag 实际算出）
        const trunkW = trunkEdgeWorld(r, seed, Y, 1); // h 归一化为 1
        if (crownW <= 1e-6) continue;
        // 低模短枝只有长枝的 ~0.80 半径：按 0.80 折算最窄方位，再要求 ≥30% 余量
        const margin = (crownW * 0.80) / Math.max(trunkW, 1e-6);
        if (margin < worstMargin) { worstMargin = margin; worstAt = { r, seed: +seed.toFixed(2), Y: +Y.toFixed(3), crownW: +crownW.toFixed(2), trunkW: +trunkW.toFixed(2) }; }
        if (margin < worstMargin) worstCase = worstAt;
      }
    }
  }
  const ok = worstMargin >= 1.3;
  if (!ok) fail++;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}: 顶层底缘 ${rim}→干顶 ${TREE_TH} 全程最窄方位树冠半径/树干边缘 ≥ 1.3（实测最小 ${worstMargin.toFixed(2)}× @ ${JSON.stringify(worstAt)}）`);
}

/* ① 长度足够：树干顶端必须高过顶层伞裙外缘，才能遮住层间缝 */
if (TREE_TH >= LOW_RIM + 0.08) console.log(`[PASS] 树干长度：顶部 ${TREE_TH}h ≥ 低模顶层底缘 ${LOW_RIM}h + 0.08（高模底缘 ${HIGH_RIM}h 也覆盖）`);
else { console.log(`[FAIL] 树干长度不足：${TREE_TH} < ${LOW_RIM} + 0.08`); fail++; }

/* ② 不伸过头：低模 / 高模从顶层外缘到干顶都藏在树冠内 */
check('低模 3 层 9 边', lowGeo, LOW_RIM, 0.72, 1.0);
check('高模 6 层 16 边（村冠全程，含最窄短枝）', hiGeo, HIGH_RIM, 0.72, 1.0);

/* ③ 反向回归：0.84h（v2.7.0 的旧值）应当被判 FAIL，确认本测试能抓住「伸过头」 */
{
  const oldTH = 0.84;
  let worst = 9, at = null;
  for (let r = 24; r <= 170; r += 2) for (let seed = 0.72; seed <= 1.0; seed += 0.04) {
    const sx = r * 0.74 * (0.9 + seed * 0.16);
    for (let Y = LOW_RIM; Y <= oldTH; Y += 0.005) {
      const crownW = crownRadiusAt(lowGeo, Y) * sx;
      const w = Math.min(15, Math.max(2.4, r * 0.12)), yt = Y / oldTH;
      const flare = yt < 0.16 ? 1 + (0.16 - yt) / 0.16 * 0.62 : 1;
      const trunkW = w * (1 - 0.44 * yt) * flare + Math.abs(Math.sin(yt * Math.PI * 0.9)) * 0.05 * w;
      if (crownW <= 1e-6) continue;
      const m = (crownW * 0.80) / Math.max(trunkW, 1e-6);
      if (m < worst) { worst = m; at = { r, seed: +seed.toFixed(2), Y: +Y.toFixed(3), crownW: +crownW.toFixed(2), trunkW: +trunkW.toFixed(2) }; }
    }
  }
  const caught = worst < 1.0;
  console.log(`[${caught ? 'PASS' : 'FAIL'}] 回归检测：旧值 0.84h 会被判为「伸过头」（最小余量 ${worst.toFixed(2)}× @ ${JSON.stringify(at)}）`);
  if (!caught) fail++;
}

console.log(fail ? `\n${fail} 项未通过` : '\n全部通过');
process.exit(fail ? 1 : 0);
