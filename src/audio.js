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
    } catch (e) { A.ctx = null; }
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

  A.ambient = function (anim, sky) {
    if (!A.ctx) return;
    try { A.windG.gain.value = 0.016 + sky.night * 0.008; } catch (e) {}
    if (anim - A.lastCricket > 0.55) {
      A.lastCricket = anim;
      if (sky.night > 0.6) { if (!A.muted) tone(4200 + Math.random() * 300, 0.035, "sine", 0.009); }
      else if (Math.random() < 0.25) A.sfxChirp();
    }
  };

  // 脚步音量调小一档（原 0.07/0.045 比风声/音乐突出太多，约 -9dB），时长与滤波略收柔一点
  A.sfxStep = function (onRoad) { noise(0.062, onRoad ? 0.024 : 0.016, onRoad ? 820 : 320); };
  A.sfxPick = function () { tone(680, 0.16, "triangle", 0.09); tone(920, 0.2, "triangle", 0.08, 0, 0.09); tone(1360, 0.28, "sine", 0.045, 0, 0.18); };
  A.sfxRest = function () { tone(392, 0.5, "sine", 0.05); tone(587, 0.6, "sine", 0.035, 0, 0.2); };
  A.sfxChirp = function () { tone(1500, 0.09, "sine", 0.03, 2300); tone(1900, 0.08, "sine", 0.024, 1500, 0.12); };
  A.sfxShutter = function () { noise(0.05, 0.09, 2600); tone(1200, 0.05, "square", 0.025, 0, 0.06); };
  return A;
}
