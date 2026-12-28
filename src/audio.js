/* ============================================================================
 * audio.js — 纯 WebAudio 实时合成：风声、分解和弦、脚步、鸟鸣、虫鸣、拾取/坐下音效
 * 逻辑与原版一致（C 大调 C–Am–F–G 分解和弦，统一走 master 增益，静音时全部归零）。
 * ========================================================================== */
export function createAudio() {
  const A = {
    ctx: null, master: null, windG: null, muted: false,
    musicT: 0.35, musicStep: 0, lastCricket: 0, noteCount: 0
  };
  const MASTER_VOL = 0.62;
  // 静音 / 取消静音的过渡：不再直接改 gain.value（硬切会有「啪」的跳变、音乐瞬间断掉），
  // 改在 master 增益上做指数趋近（setTargetAtTime，时间常数 0.10s ≈ 0.35s 基本走完）——
  // 和真实响度感知（对数）更接近，淡出淡入都自然，反复快速切换也从当前值平滑接续。
  const FADE_TAU = 0.10;
  const CHORDS = [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]];
  const ARP = [0, 1, 2, 1, 0, 2, 1, 2];

  A.init = function () {
    if (A.ctx) return;
    try {
      const AC = new (window.AudioContext || window.webkitAudioContext)();
      A.ctx = AC;
      A.master = AC.createGain(); A.master.gain.value = A.muted ? 0 : MASTER_VOL; A.master.connect(AC.destination);
      const len = AC.sampleRate * 2, b = AC.createBuffer(1, len, AC.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const s = AC.createBufferSource(); s.buffer = b; s.loop = true;
      const f = AC.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 280;
      A.windG = AC.createGain(); A.windG.gain.value = 0.018;
      s.connect(f); f.connect(A.windG); A.windG.connect(A.master); s.start();
      /* 声景层（v2.10.0）：沿路「跟着位置走」的环境声——溪水潺潺 / 湖浪拍岸。
         都是环回噪声 + 滤波（溪：带通 ~760Hz 中高频水声；湖：低通 ~420Hz 缓慢起伏的浪），
         每个声层 = 基础增益（updateScene 里按与水面的距离平滑推进）+ 缓慢 LFO 调制（由单独的 modG 控制幅度，
         离得远 / 无水时基础与幅度一起趋 0 → 完全静音，不会漏出底噪）。 */
      const mkBed = (type, freq, q, lfoHz) => {
        const src = AC.createBufferSource(); src.buffer = b; src.loop = true;
        const flt = AC.createBiquadFilter(); flt.type = type; flt.frequency.value = freq; flt.Q.value = q;
        const g = AC.createGain(); g.gain.value = 0;
        const lfo = AC.createOscillator(); lfo.frequency.value = lfoHz;
        const modG = AC.createGain(); modG.gain.value = 0;
        lfo.connect(modG); modG.connect(g.gain);
        src.connect(flt); flt.connect(g); g.connect(A.master);
        src.start(); lfo.start();
        return { g, modG };
      };
      A.creekBed = mkBed("bandpass", 760, 0.6, 0.33);
      A.lakeBed = mkBed("lowpass", 420, 0.45, 0.14);
      // v2.14.0 彩蛋声景：飞瀑（低频水帘轰鸣 + 中高频水花，两路噪声音量缓慢起伏）、回声洞（很低的洞穴空气声）
      A.fallLo = mkBed("lowpass", 340, 0.55, 0.72);
      A.fallHi = mkBed("bandpass", 1150, 0.7, 1.35);
      A.caveBed = mkBed("lowpass", 130, 0.8, 0.09);
    } catch (e) { A.ctx = null; A.creekBed = A.lakeBed = A.fallLo = A.fallHi = A.caveBed = null; }
  };
  /* 声景随位置更新（main.js 每帧算好 env：creek/lake 0..1 贴近水面的强度，forest/meadow 0..1 林相权重）。
     增益用 setTargetAtTime 平滑（~0.35s 常数）→ 走近溪边水声渐渐起来、离开又慢慢退远。 */
  A.updateScene = function (env) {
    if (env) A.env = env;
    if (!A.ctx || !A.creekBed) return;
    try {
      const now = A.ctx.currentTime, e = A.env || {};
      A.creekBed.g.gain.setTargetAtTime((e.creek || 0) * 0.070, now, 0.35);
      A.creekBed.modG.gain.setTargetAtTime((e.creek || 0) * 0.020, now, 0.35);
      A.lakeBed.g.gain.setTargetAtTime((e.lake || 0) * 0.095, now, 0.5);
      A.lakeBed.modG.gain.setTargetAtTime((e.lake || 0) * 0.034, now, 0.5);
      // 彩蛋声景（v2.14.0）：瀑布的双层水声 / 洞穴的低频空气声
      if (A.fallLo) {
        const f = (e.fall || 0);
        A.fallLo.g.gain.setTargetAtTime(f * 0.16, now, 0.4);
        A.fallLo.modG.gain.setTargetAtTime(f * 0.045, now, 0.5);
        A.fallHi.g.gain.setTargetAtTime(f * 0.040, now, 0.4);
        A.fallHi.modG.gain.setTargetAtTime(f * 0.018, now, 0.6);
      }
      if (A.caveBed) {
        const cv = (e.cave || 0) * (e.cave || 0);
        A.caveBed.g.gain.setTargetAtTime(cv * 0.13, now, 0.6);
        A.caveBed.modG.gain.setTargetAtTime(cv * 0.035, now, 0.8);
      }
    } catch (e) {}
  };
  A.resume = function () { if (A.ctx && A.ctx.state === "suspended") A.ctx.resume(); };
  A.setMuted = function (m, instant) {
    A.muted = !!m;
    if (!A.master) return;
    try {
      const g = A.master.gain, now = A.ctx.currentTime, target = A.muted ? 0 : MASTER_VOL;
      if (instant) { g.cancelScheduledValues(now); g.setValueAtTime(target, now); return; }   // 初始化阶段直接设值
      // 从「当前正在过渡的值」接着走，不会因为连按而跳变
      if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(now); else g.cancelScheduledValues(now);
      // 静音时从当前值指数趋近 0；取消静音从当前值趋近 MASTER_VOL
      g.setTargetAtTime(target, now, FADE_TAU);
    } catch (e) { A.master.gain.value = A.muted ? 0 : MASTER_VOL; }
  };

  function tone(f, dur, type, vol, slide, at) {
    if (!A.ctx || A.muted) return;
    try {
      A.noteCount++;
      const AC = A.ctx, st = AC.currentTime + (at || 0), o = AC.createOscillator(), g = AC.createGain();
      o.type = type || "sine"; o.frequency.setValueAtTime(f, st);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, st + dur);
      g.gain.setValueAtTime(0, st); g.gain.linearRampToValueAtTime(vol || 0.08, st + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
      o.connect(g); g.connect(A.master); o.start(st); o.stop(st + dur + 0.02);
    } catch (e) {}
  }
  function noise(dur, vol, freq) {
    if (!A.ctx || A.muted) return;
    try {
      const AC = A.ctx, len = Math.ceil(AC.sampleRate * dur), b = AC.createBuffer(1, len, AC.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const s = AC.createBufferSource(); s.buffer = b;
      const f = AC.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = freq || 500;
      const g = AC.createGain(); g.gain.value = vol || 0.06;
      s.connect(f); f.connect(g); g.connect(A.master); s.start();
    } catch (e) {}
  }
  function softTone(f, dur, vol, at) {
    if (!A.ctx || A.muted) return;
    try {
      A.noteCount++;
      const AC = A.ctx, t0 = AC.currentTime + (at || 0), o = AC.createOscillator(), g = AC.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + dur * 0.28);
      g.gain.linearRampToValueAtTime(0, t0 + dur);
      o.connect(g); g.connect(A.master); o.start(t0); o.stop(t0 + dur + 0.05);
    } catch (e) {}
  }

  A.musicUpdate = function (dt, sky) {
    if (!A.ctx || A.muted) return;
    A.musicT -= dt;
    if (A.musicT > 0) return;
    const night = sky.night, low = night > 0.55;
    A.musicT = (low ? 1.15 : 0.85) * (0.85 + Math.random() * 0.4);
    const ch = CHORDS[Math.floor(A.musicStep / 4) % CHORDS.length];
    const deg = ch[ARP[A.musicStep % ARP.length]] + (Math.random() < 0.12 ? 12 : 0);
    const f = 262 * Math.pow(2, deg / 12);
    softTone(f, 1.8 + Math.random() * 0.4, low ? 0.15 : 0.2);
    if (Math.random() < 0.3) softTone(f * 2, 1.3, 0.035);
    if (A.musicStep % 4 === 0) softTone(262 * Math.pow(2, (ch[0] - 12) / 12), 2.6, 0.075);
    A.musicStep++;
  };

  A.lastEvt = { bird: 0, frog: 0, owl: 0 };
  A.ambient = function (anim, sky, env) {
    if (!A.ctx) return;
    const e = env || A.env || {};
    try { A.windG.gain.value = 0.016 + sky.night * 0.008; } catch (err) {}
    if (anim - A.lastCricket > 0.55) {
      A.lastCricket = anim;
      if (sky.night > 0.6) { if (!A.muted) tone(4200 + Math.random() * 300, 0.035, "sine", 0.009); }
      else if (Math.random() < 0.25 + 0.20 * (e.forest || 0)) A.sfxChirp();
    }
    // 白天：林间 / 草甸的短句鸟鸣（2~4 个音，音高与节奏随机；林越密、草甸越开阔越常听到）
    if (sky.night < 0.45 && anim - A.lastEvt.bird > 1.4) {
      A.lastEvt.bird = anim + Math.random() * 1.2;
      const p = 0.20 + 0.50 * (e.forest || 0) + 0.24 * (e.meadow || 0);
      if (Math.random() < p) A.sfxBirds(Math.random());
    }
    // 夜里：水边蛙鸣（靠近溪/湖时）与林间猫头鹰（针叶/秋色林深处）
    if (sky.night > 0.55) {
      if (anim - A.lastEvt.frog > 2.2) {
        A.lastEvt.frog = anim + Math.random() * 1.6;
        if (Math.random() < (e.creek || 0) * 0.75 + (e.lake || 0) * 0.65) A.sfxFrog();
      }
      if (anim - A.lastEvt.owl > 5 && Math.random() < 0.16 * (e.forest || 0)) { A.lastEvt.owl = anim; A.sfxOwl(); }
    }
  };

  // 脚步音量调小一档（原 0.07/0.045 比风声/音乐突出太多，约 -9dB），时长与滤波略收柔一点
  A.sfxStep = function (onRoad) { noise(0.062, onRoad ? 0.024 : 0.016, onRoad ? 820 : 320); };
  A.sfxPick = function () { tone(680, 0.16, "triangle", 0.09); tone(920, 0.2, "triangle", 0.08, 0, 0.09); tone(1360, 0.28, "sine", 0.045, 0, 0.18); };
  // 发现隐藏彩蛋（v2.14.0）：一串上行的五声音阶铃音，比拾取更空灵、带一点回声
  A.sfxEgg = function () {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => { tone(f, 0.42, "sine", 0.07 - i * 0.008, 0, i * 0.11); tone(f * 2, 0.3, "sine", 0.02, 0, i * 0.11 + 0.04); });
    tone(1567.98, 0.8, "sine", 0.032, 0, 0.46);
  };
  A.sfxRest = function () { tone(392, 0.5, "sine", 0.05); tone(587, 0.6, "sine", 0.035, 0, 0.2); };
  A.sfxChirp = function () { tone(1500, 0.09, "sine", 0.03, 2300); tone(1900, 0.08, "sine", 0.024, 1500, 0.12); };
  A.sfxBirds = function (v) {
    const base = 2100 + v * 1600, n = 2 + Math.floor(v * 3);
    let at = 0;
    for (let i = 0; i < n; i++) {
      const f = base * (0.86 + (i % 2 ? 0.24 : 0) + (v - 0.5) * 0.2), d = 0.055 + (i % 2) * 0.035;
      tone(f, d, "sine", 0.022, f * (i % 2 ? 0.82 : 1.14), at);
      at += 0.08 + (i % 2) * 0.035;
    }
  };
  A.sfxFrog = function () {
    for (let i = 0; i < 3; i++) tone(168 + i * 9, 0.07, "triangle", 0.020, 130, i * 0.105);
    tone(210, 0.12, "triangle", 0.011, 150, 0.035);
  };
  A.sfxOwl = function () {
    tone(392, 0.26, "sine", 0.030, 352, 0);
    tone(372, 0.34, "sine", 0.026, 330, 0.42);
    tone(364, 0.22, "sine", 0.016, 344, 0.86);
  };
  A.sfxShutter = function () { noise(0.05, 0.09, 2600); tone(1200, 0.05, "square", 0.025, 0, 0.06); };
  return A;
}
