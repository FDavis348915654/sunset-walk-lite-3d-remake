/* ============================================================================
 * main.js — 走到日落 · Three.js 重制版：主循环 / 输入 / 交互 / 视角 / 拍照
 * ========================================================================== */
import * as THREE from "three";
import * as W from "./world.js";
import { SkySystem } from "./sky.js";
import { TerrainSystem } from "./terrain.js";
import { Vegetation, WIND } from "./vegetation.js";
import { buildAvatar, poseAvatar, PeerViews, AmbientLife, avatarMat } from "./actors.js";
import { createAudio } from "./audio.js";
import { createNet, EMOTES } from "./net.js";
import { PostFX } from "./post.js";
import { EnvReflect } from "./reflect.js";
import { Wonders } from "./wonders.js";   // v2.14.0 彩蛋：飞瀑 / 回声洞

/* 启动计时探针（加载速度分析用）：__walk.boot() 可查各阶段耗时 */
const BOOT = { t0: performance.now(), marks: [], firstFrame: 0, frames: 0 };
const mark = (n) => { BOOT.marks.push([n, +(performance.now() - BOOT.t0).toFixed(1)]); };
mark("module");
const $ = (id) => document.getElementById(id);
const VER = "v2.14.0";
const { clamp, lerp, TAU } = W;
const TOUCH = matchMedia("(pointer:coarse)").matches || "ontouchstart" in window;
if (TOUCH) document.body.classList.add("touch");

/* ------------------------------ 渲染器 ------------------------------ */
const canvas = $("scene");
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: !TOUCH, powerPreference: "high-performance" });
} catch (e) {
  const f = $("fatal"); f.style.display = "flex";
  f.innerHTML = "这个浏览器没有可用的 WebGL，Three.js 版画面起不来。<br>换 Chrome / Edge / Safari 新版本再试试。";
  throw e;
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = TOUCH ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;

const quality = { touch: TOUCH, dpr: 1, shadowSize: TOUCH ? 1024 : 2048, fogNear: TOUCH ? 420 : 520, fogFar: TOUCH ? 1900 : 2900 };
/* 植被视野锥（v2.7.0）：{ far: 雾距 + 余量, halfTan: tan(水平 FOV/2) }，resize() 里更新 halfTan；
   Vegetation.update 用它把「相机朝向视锥内、雾距之前」的远景低模块也流式加载进来 */
const vegView = { far: quality.fogFar + 90, halfTan: 0.9 };
let vw = innerWidth, vh = innerHeight;
let resScale = 1;   // 自适应分辨率系数（帧时间持续偏高时自动降内部分辨率，最低 0.70）
/* 后期通道（HDR 缓冲 → 泛光 + 太阳光柱 + 色调映射 + 调色）；WebGL2 下 HalfFloat 缓冲，不支持时回退 RGBA8 */
const post = new PostFX(renderer, TOUCH);
mark("renderer+post");

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xffffff, quality.fogNear, quality.fogFar);
/* 水面环境倒影：低分辨率立方体贴图（实拍天空/云/远山/树线），每帧最多拍一个面（v2.5.2） */
const envRefl = new EnvReflect(renderer, scene, { touch: TOUCH, hdr: post.hdr });
let envOn = false;

const camera = new THREE.PerspectiveCamera(63, vw / vh, 1.2, 9000);
camera.rotation.order = "YXZ";
const topCam = new THREE.PerspectiveCamera(36, vw / vh, 4, 9000);
// layer 2 = 水面（倒影相机只看 layer 0，不把水面拍进倒影里）；layer 3 = 草/花/蕨等小植被（不进倒影拍摄）
camera.layers.enable(2); topCam.layers.enable(2);
camera.layers.enable(3); topCam.layers.enable(3);

function resize() {
  vw = innerWidth; vh = innerHeight;
  quality.dpr = Math.min(window.devicePixelRatio || 1, TOUCH ? 1.5 : 2) * resScale;
  renderer.setPixelRatio(quality.dpr);
  renderer.setSize(vw, vh, false);
  post.setSize(vw, vh);
  const ar = vw / vh;
  // 与原版一致的 FOV：竖屏保持宽广水平视角；横屏/桌面保证纵向至少约 63°
  const hfovWide = 2 * Math.atan(Math.tan(0.55) * ar);
  const hfov = Math.min(1.95, Math.max(1.6 - 0.22 * clamp(ar, 0.4, 2), hfovWide));
  const vfov = 2 * Math.atan(Math.tan(hfov / 2) / ar);
  camera.fov = THREE.MathUtils.radToDeg(vfov);
  camera.aspect = ar; camera.updateProjectionMatrix();
  topCam.aspect = ar; topCam.updateProjectionMatrix();
  vegView.halfTan = Math.tan(hfov / 2);   // 植被视野锥半角随宽高比更新（竖屏/宽屏都刚好盖住画面横向可视范围）
}
addEventListener("resize", resize);

/* ------------------------------ 世界系统 ------------------------------ */
const picked = new Set();
const eggsFound = new Set();   // v2.14.0 彩蛋景点（"wf" 飞瀑 / "cv" 回声洞）
let found = {};
let settings = { muted: false, paused: false, topView: false };
try { const st = JSON.parse(localStorage.getItem("sunset_set") || "{}") || {}; settings = { muted: !!st.muted, paused: !!st.paused, topView: !!st.topView }; } catch (e) {}
let distTotal = 0, steps = 0;
try { const s = JSON.parse(localStorage.getItem("sunset_stat") || "{}"); distTotal = s.dist || 0; steps = s.steps || 0; } catch (e) {}
try { found = JSON.parse(localStorage.getItem("sunset_find") || "{}") || {}; } catch (e) { found = {}; }
try { (JSON.parse(localStorage.getItem("sunset_pick") || "[]") || []).forEach((id) => picked.add(id)); } catch (e) {}
try { (JSON.parse(localStorage.getItem("sunset_eggs") || "[]") || []).forEach((id) => eggsFound.add(id)); } catch (e) {}
function save() {
  try {
    localStorage.setItem("sunset_stat", JSON.stringify({ dist: Math.round(distTotal), steps: Math.floor(steps) }));
    localStorage.setItem("sunset_find", JSON.stringify(found));
    localStorage.setItem("sunset_pick", JSON.stringify([...picked].slice(-300)));
    localStorage.setItem("sunset_eggs", JSON.stringify([...eggsFound]));
  } catch (e) {}
}

const sky = new SkySystem(scene, camera, quality);
mark("sky");
const terrain = new TerrainSystem(scene);
terrain.setEnv(envRefl.texture, 0);   // 先解析近似；第一轮立方体面拍完后切到实拍倒影
mark("terrain");
const veg = new Vegetation(scene, { isPicked: (id) => picked.has(id), radius: TOUCH ? 3 : 5 });
const wonders = new Wonders(scene);   // v2.14.0 彩蛋：飞瀑 / 回声洞（固定景点，随 prepareShaders 一起预编译）
mark("wonders");
const VIEW_AHEAD = Math.ceil(quality.fogFar / 240) + 1;   // 地形前方分段数（覆盖到雾的尽头）
mark("veg");
const peers = new PeerViews(scene);
const life = new AmbientLife(scene, quality);
mark("life");
const audio = createAudio();
// 自己的小人只在俯视时可见 → 首次进入俯视才构建（buildAvatar 实测 ~38ms，不占启动关键路径）
let ownAvatar = null;
function ensureAvatar() {
  if (!ownAvatar) { ownAvatar = buildAvatar(); ownAvatar.group.visible = false; scene.add(ownAvatar.group); mark("avatarLazy"); }
  return ownAvatar;
}
mark("systems");

/* ------------------------------ 状态 ------------------------------ */
const cam = { x: 0, z: 0, yaw: 0, pitch: 0 };
let cs = 1, sn = 0, eyeH = 62, eyeTarget = 62, bobPhase = 0, bobY = 0, camGroundY = 0, walkAmt = 0;
let clock = 0.40, paused = settings.paused;
let sitting = false, sitBench = null, sitState = "idle", sitT = 0;
const SIT_DUR = 0.52;
const sitA = { x: 0, z: 0, yaw: 0 }, sitB = { x: 0, z: 0, yaw: 0 };
let nearBench = null, nearPick = null;
let started = false, lastStep = 0, captionT = 0, toastT = 0, lineTimer = 7, lineIdx = 0, hudT = 0;
let autoWalk = false, autoSign = 1, edgeWarnT = 0, fenceWarnT = 0, autoDirX = 0, autoDirZ = 1, viewLookT = 0;
let topView = settings.topView;
let anim = 0, activeCam = camera, curSky = W.skyAt(clock), snapReq = false;
let muted = settings.muted;
const DEBUG_SPEEDS = [1, 4, 10, 24];   // 调试加速档位（v2.9.0；手机端右上「加速」按钮 / 电脑按 X）
let debugSpeed = 1;
let sitAuto = false, tapTarget = null;
const evFlags = { sunset: false, night: false };
const topPan = { x: 0, z: 0 };
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

/* ------------------------------ 文案 / UI ------------------------------ */
function say(s, dur = 5) { $("caption").textContent = s; $("caption").classList.add("show"); captionT = dur; }
function toast(s) { $("toast").innerHTML = s; $("toast").classList.add("show"); toastT = 3.4; }
function saveSettings() { settings.muted = muted; settings.paused = paused; settings.topView = topView; try { localStorage.setItem("sunset_set", JSON.stringify(settings)); } catch (e) {} }
function syncSettingsUI() {
  const ps = $("bPause"), sb = $("bSound");
  ps.textContent = paused ? "▶" : "⏸"; ps.classList.toggle("on", paused);
  sb.textContent = muted ? "♪̸" : "♪"; sb.classList.toggle("on", !muted);
}
function drawAutoBtn() { $("autoBtn").innerHTML = (autoWalk ? "停下" : "自动走") + "<small>" + (TOUCH ? "" : "F") + "</small>"; $("autoBtn").classList.toggle("on", autoWalk); }
function drawViewBtn() { $("viewBtn").innerHTML = "视角<small>" + (topView ? "俯视" : "第一人称") + "</small>"; $("viewBtn").classList.toggle("on", topView); }
function drawSpeedBtn() {
  const b = $("speedBtn"); if (!b) return;
  $("speedMul").textContent = "×" + debugSpeed;
  b.classList.toggle("on", debugSpeed > 1);
}
$("ver").textContent = VER; $("veilVer").textContent = VER;
syncSettingsUI(); drawAutoBtn(); drawViewBtn(); drawSpeedBtn();
if (muted) audio.setMuted(true);

/* ------------------------------ 输入 ------------------------------ */
const keys = Object.create(null);
addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase(); keys[k] = true;
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
  if (k === " " || k === "e") doInteract();
  if (k === "t") togglePause();
  if (k === "f") toggleAuto();
  if (k === "v") toggleView();
  if (k === "p") snap();
  if (k === "m") toggleSound();
  if (k === "x") cycleDebugSpeed();
  if (k === "g") toggleEmotePanel();
  if (k === "escape") { $("panel").classList.remove("show"); toggleEmotePanel(false); }
});
addEventListener("keyup", (e) => { keys[e.key.toLowerCase()] = false; });
addEventListener("blur", () => { for (const k in keys) keys[k] = false; });

const joy = { x: 0, y: 0, id: null };
const joyEl = $("joy"), joyKnob = joyEl.querySelector("i");
function joySet(e) {
  const r = joyEl.getBoundingClientRect();
  let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const l = Math.hypot(dx, dy), m = r.width * 0.4; if (l > m) { dx = dx / l * m; dy = dy / l * m; }
  joy.x = dx / m; joy.y = dy / m; joyKnob.style.transform = "translate(" + dx + "px," + dy + "px)";
}
joyEl.addEventListener("pointerdown", (e) => { e.preventDefault(); joy.id = e.pointerId; try { joyEl.setPointerCapture(e.pointerId); } catch (_) {} joySet(e); });
joyEl.addEventListener("pointermove", (e) => { if (joy.id === e.pointerId) joySet(e); });
function joyEnd(e) { if (joy.id === e.pointerId) { joy.id = null; joy.x = joy.y = 0; joyKnob.style.transform = "translate(0,0)"; } }
joyEl.addEventListener("pointerup", joyEnd); joyEl.addEventListener("pointercancel", joyEnd);

const drag = { id: null, x: 0, y: 0, sx: 0, sy: 0, moved: false, t: 0, vel: 0 };
canvas.addEventListener("pointerdown", (e) => {
  if (!started) return;
  audio.init(); audio.resume();
  drag.id = e.pointerId; drag.x = e.clientX; drag.y = e.clientY; drag.sx = e.clientX; drag.sy = e.clientY;
  drag.moved = false; drag.t = performance.now(); drag.vel = 0; sitAuto = false;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});
canvas.addEventListener("pointermove", (e) => {
  if (drag.id !== e.pointerId) return;
  const now = performance.now(), dt = Math.max(0.004, (now - drag.t) / 1000), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY; drag.t = now;
  if (topView) {
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 7) drag.moved = true;
    if (drag.moved) {
      const ppu = vh / (2 * 560 * Math.tan(THREE.MathUtils.degToRad(18)));
      // 屏幕右 = 世界 -x、屏幕下 = 世界 -z：往哪边拖动，视野就往哪边移
      topPan.x = clamp(topPan.x - dx / ppu, -520, 520);
      topPan.z = clamp(topPan.z - dy / (ppu * 0.62), -420, 420);
    }
    return;
  }
  // 相机朝 +z 时屏幕右 = 世界 -x，所以 yaw 减小 = 向右转；拖动方向 = 转向（往左拖左转）
  const dA = -dx * 0.0052; cam.yaw += dA;
  const pm = 1.05;
  cam.pitch = clamp(cam.pitch - dy * 0.0035, -pm, pm);
  drag.vel = clamp(drag.vel * 0.55 + (dA / dt) * 0.45, -4, 4);
});
function dragEnd(e, cancel) {
  if (drag.id !== e.pointerId) return;
  const wasTap = topView && !drag.moved && !cancel;
  drag.id = null;
  if (wasTap) topTap(drag.sx, drag.sy);
}
canvas.addEventListener("pointerup", (e) => dragEnd(e, false));
canvas.addEventListener("pointercancel", (e) => dragEnd(e, true));

function topTap(sx, sy) {
  const r = canvas.getBoundingClientRect();
  ndc.x = ((sx - r.left) / r.width) * 2 - 1;
  ndc.y = -((sy - r.top) / r.height) * 2 + 1;
  raycaster.setFromCamera(ndc, topCam);
  const hit = terrain.raycast(raycaster);
  if (!hit) return;
  let wx = hit.point.x, wz = hit.point.z;
  const px = W.pathX(wz), off = wx - px;
  if (off > W.BOUND) wx = px + W.BOUND; else if (off < -W.BOUND) wx = px - W.BOUND;
  if (wz < cam.z - 900 || wz > cam.z + 1600) return;
  if (sitting) standUp();
  stopAuto();
  tapTarget = { x: wx, z: wz };
}

/* ------------------------------ 按钮 / 面板 ------------------------------ */
$("act").addEventListener("pointerdown", (e) => { e.preventDefault(); doInteract(); });
function beginGame(opts) {
  started = true; audio.init(); audio.resume(); if (muted) audio.setMuted(true);
  const q = new URLSearchParams(location.search);
  const z0 = q.has("z") ? +q.get("z") : 16 + Math.random() * 144;
  const off = q.has("x") ? +q.get("x") : (Math.random() * 2 - 1) * 30;
  cam.z = z0; cam.x = W.pathX(z0) + off; cam.pitch = 0;
  cam.yaw = q.has("yaw") ? +q.get("yaw") : Math.atan2(W.pathX(z0 + 140) - W.pathX(z0), 140);
  if (q.has("clock")) clock = +q.get("clock");
  if (q.has("top")) { topView = q.get("top") === "1"; drawViewBtn(); }
  if (opts) {
    if (opts.clock !== undefined) clock = opts.clock;
    if (opts.z !== undefined) { cam.z = opts.z; cam.x = W.pathX(opts.z) + (opts.x || 0); }
    if (opts.yaw !== undefined && opts.yaw !== null) cam.yaw = opts.yaw;
    if (opts.pitch !== undefined) cam.pitch = opts.pitch;
  }
  camGroundY = W.surfaceH(cam.x, cam.z); bobPhase = 0; bobY = 0; eyeH = 62; eyeTarget = 62;
  $("veil").classList.add("hide"); say("路在脚下，太阳在前面。", 5);
  setTimeout(() => { $("veil").style.display = "none"; }, 900);
}
$("bStart").addEventListener("click", () => {
  if (!ready) { pendingStart = true; pendingOpts = null; $("bStart").textContent = "准备中…"; return; }   // 着色器还在并行编译，先排队
  beginGame(null);
});
function togglePause() {
  paused = !paused; syncSettingsUI(); saveSettings();
  say(paused ? "时间停住了。天色不会再变，慢慢看。" : "时间继续走，太阳往山那边去了。", 4.2);
}
$("bPause").addEventListener("click", togglePause);
function pathFacingSign() {
  // 自动走的方向 = 你现在面朝的路的方向：把面朝方向投影到路面切线（+z 指向）上，
  // 朝日落那头（+z）就沿路往前，转过身朝来路（-z）就沿路往回走
  const dx = W.pathX(cam.z + 8) - W.pathX(cam.z - 8);
  return (Math.sin(cam.yaw) * dx + Math.cos(cam.yaw) * 16) >= 0 ? 1 : -1;
}
function toggleAuto() {
  if (!started) return;
  autoWalk = !autoWalk; viewLookT = 0;
  if (autoWalk) { tapTarget = null; autoSign = pathFacingSign(); }
  if (autoWalk && sitting) standUp();
  drawAutoBtn();
  if (autoWalk) say(autoSign > 0 ? "自动走：沿路朝你面朝的方向（前头）走。可以随时拖动画面上下左右看风景，松手一会儿视线会回到路上；推摇杆或再按一次才停下。"
    : "自动走：沿路朝你面朝的方向（来路那头）走。可以随时拖动画面上下左右看风景，松手一会儿视线会回到路上；推摇杆或再按一次才停下。", 5.5);
  else say("停下来了，自己走。", 3);
}
$("autoBtn").addEventListener("click", (e) => { e.preventDefault(); toggleAuto(); });
$("speedBtn").addEventListener("click", (e) => { e.preventDefault(); cycleDebugSpeed(); });
function stopAuto() { if (autoWalk) { autoWalk = false; drawAutoBtn(); } }
function toggleView() {
  if (!started) return;
  topView = !topView; topPan.x = 0; topPan.z = 0; cam.pitch = 0; drawViewBtn(); saveSettings();
  say(topView ? "俯视角：点地面就朝那里走；WASD / 摇杆也能走，拖画面平移看周围。" : "回到第一人称，继续走。", 3.6);
}
$("viewBtn").addEventListener("click", (e) => { e.preventDefault(); toggleView(); });
function toggleSound() {
  audio.init(); audio.resume();
  muted = !muted; audio.setMuted(muted); syncSettingsUI(); saveSettings();
}
/* 调试加速（v2.9.0）：按 X 在 ×1 / ×4 / ×10 / ×24 间循环——用来快速走远，检查沿途水文/生物群落的连续变化。
   只放大移动速度（sp），地形/植被流式、护栏碰撞、小发现拾取、动物等逻辑不变。 */
function cycleDebugSpeed() {
  if (!started) return;
  const i = DEBUG_SPEEDS.indexOf(debugSpeed);
  debugSpeed = DEBUG_SPEEDS[(i + 1) % DEBUG_SPEEDS.length];
  drawSpeedBtn();
  toast("调试加速 <b>×" + debugSpeed + "</b>（再点「加速」或按 X 切换）");
}
function setDebugSpeed(m) {
  debugSpeed = clamp(+m || 1, 0.25, 40);
  drawSpeedBtn();
  toast("调试加速 <b>×" + debugSpeed + "</b>");
  return debugSpeed;
}
$("bSound").addEventListener("click", toggleSound);
$("bHelp").addEventListener("click", () => showPanel());

function showPanel() {
  const n = Object.keys(found).length;
  let h = "<h2>怎么玩</h2><div class='sub'>沿着路走就行，没有终点</div>" +
    "<p>· 电脑：<b>W/S</b>（或 ↑/↓）前后走，<b>A/D</b>（或 ←/→）左右平移，<b>Shift</b> 走慢一点；按住画面拖动可以上下左右看。</p>" +
    "<p>· 手机：左下<b>摇杆</b>上下走路、左右平移；手指在画面上<b>左右滑动</b>转视角、<b>上下滑动</b>抬头/低头（松手带一点横向惯性）。</p>" +
    "<p>· 路边有长椅，走近了按 <b>E / 空格</b>（或右下按钮）坐下歇一会儿。</p>" +
    "<p>· 太阳会自己落下去，天会黑，路灯会亮。按 <b>T</b> 可以把时间停住。</p>" +
    "<p>· 路上藏着 " + W.PICKS.length + " 种小东西，走近会自动捡起来；按 <b>P</b> 可以存一张照片。</p>" +
    "<p>· 右下<b>自动走</b>（或按 <b>F</b>）：沿路朝你当前面朝的方向走——面朝哪头就往哪头走（朝向日落或转身朝来路都行）；走的时候可以自由拖动/左右推摇杆看风景，松手一会儿视线会回到路上，只有推前后或再按一次才停下。</p>" +
    "<p>· 右下<b>视角</b>（或按 <b>V</b>）：在第一人称和俯视角之间切换——同一片三维世界，只是换了个机位。</p>" +
    "<p>· <b>调试加速</b>（电脑按 <b>X</b>，手机点右上角「<b>加速</b>」按钮）：×1 / ×4 / ×10 / ×24 循环，方便快速走远看沿途地貌、水系与林相的变化。</p>" +
    "<p>· 俯视角下：直接<b>点地面</b>，人就会走到那里；也可以用 <b>WASD / 方向键 / 摇杆</b>按屏幕上下左右走（斜向也行）；拖着画面平移看周围，松手会回到你身上。</p>" +
    "<p>· 把链接发给朋友，大家会出现在同一个世界里，头顶有名字、左上角显示在线人数。</p>" +
    "<h2 style='margin-top:14px'>小发现 " + n + " / " + W.PICKS.length + "</h2><div class='grid' style='margin-top:8px'>";
  W.PICKS.forEach((p, i) => { h += "<div class='item " + (found[i] ? "" : "lock") + "'><b>" + (found[i] ? p.ic + " " + p.n : "？ ？ ？") + "</b><span>" + (found[i] ? p.d : "还没遇见") + "</span></div>"; });
  h += "</div><div class='stats'><div><b>" + Math.floor(steps) + "</b><span>累计步数</span></div><div><b>" + Math.round(distTotal) + " m</b><span>累计里程</span></div></div>" +
    "<button class='close' id='bClose'>继续走</button>";
  $("panelCard").innerHTML = h; $("panel").classList.add("show");
  $("bClose").addEventListener("click", () => $("panel").classList.remove("show"));
}
$("panel").addEventListener("pointerdown", (e) => { if (e.target.id === "panel") $("panel").classList.remove("show"); });

/* ------------------------------ 表情 / 联机 ------------------------------ */
const net = createNet({});
function showMyEmote(e) {
  const el = $("myEmote"); el.textContent = e;
  el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
}
function sendEmote(e) {
  if (!started || !e) return;
  showMyEmote(e); net.sendEmote(e); say("你发出：" + e, 1.8);
}
function toggleEmotePanel(show) {
  const p = $("emotePanel"), b = $("emoteBtn");
  const on = typeof show === "boolean" ? show : !p.classList.contains("show");
  p.classList.toggle("show", on); b.classList.toggle("on", on);
}
(function initEmoteUI() {
  const grid = $("emoteGrid");
  for (const e of EMOTES) {
    const b = document.createElement("button"); b.className = "ebtn"; b.textContent = e;
    b.setAttribute("aria-label", "发送表情 " + e);
    b.addEventListener("click", (ev) => { ev.preventDefault(); sendEmote(e); toggleEmotePanel(false); });
    grid.appendChild(b);
  }
  $("emoteBtn").addEventListener("click", (e) => { e.preventDefault(); toggleEmotePanel(); });
  $("emoteClose").addEventListener("click", () => toggleEmotePanel(false));
  $("emotePanel").addEventListener("pointerdown", (e) => { if (e.target.id === "emotePanel") toggleEmotePanel(false); });
})();
net.start();
let badgeT = 0;

/* ------------------------------ 互动与拍照 ------------------------------ */
/* 长椅 4 个座位（沿椅面宽度等距排开，19.5 间距 ≥ 人物含手臂宽度，坐一起也不穿模）：
   坐着的人位姿 = 本地 (槽位 x, +1.5 进深)，朝向 = 椅子正面 o.a（朝路）。 */
const SEAT_SLOTS = [-29.25, -9.75, 9.75, 29.25];
function benchSeat(o, slot) {
  const sa = Math.sin(o.a), ca = Math.cos(o.a), lx = SEAT_SLOTS[slot], lz = 1.5;
  return { x: o.x + lx * ca + lz * sa, z: o.z - lx * sa + lz * ca, a: o.a };
}
/** 这张长椅已经被哪些座位占了（按联机伙伴广播的位置 + s=1 推断；不依赖协议改动） */
function occupiedSeatSlots(o) {
  const sa = Math.sin(o.a), ca = Math.cos(o.a), occ = new Array(SEAT_SLOTS.length).fill(false);
  for (const pr of net.peers.values()) {
    if (!(pr.s || pr.sitV > 0.5)) continue;
    const dx = pr.x - o.x, dz = pr.z - o.z;
    const lx = dx * ca - dz * sa, lz = dx * sa + dz * ca;
    if (lx < -44 || lx > 44 || lz < -12 || lz > 20) continue;   // 不在这张椅子的座面范围内
    let best = 0, bd = 1e9;
    for (let i = 0; i < SEAT_SLOTS.length; i++) { const d = Math.abs(SEAT_SLOTS[i] - lx); if (d < bd) { bd = d; best = i; } }
    if (bd < 10) occ[best] = true;
  }
  return occ;
}
function standUp() {
  if (!sitting || sitState === "up") return;
  sitState = "up"; sitAuto = false; eyeTarget = 62;
  say("起身，继续往前。", 3);
}
function doInteract() {
  if (!started) return;
  if (sitting) { standUp(); return; }
  if (!nearBench) { say("这里没什么可坐的，继续走吧。", 3); return; }
  // 空位选择：长椅 4 个座位，先排除联机伙伴已坐的位子，再挑离自己最近的一个空位；坐满就不让坐
  const occ = occupiedSeatSlots(nearBench);
  const sa = Math.sin(nearBench.a), ca = Math.cos(nearBench.a);
  const myLx = (cam.x - nearBench.x) * ca - (cam.z - nearBench.z) * sa;
  let slot = -1, bd = 1e9;
  for (let i = 0; i < SEAT_SLOTS.length; i++) {
    if (occ[i]) continue;
    const d = Math.abs(SEAT_SLOTS[i] - myLx);
    if (d < bd) { bd = d; slot = i; }
  }
  if (slot < 0) { say("长椅坐满了，等别人起身或者换一张吧。", 3.5); return; }
  stopAuto(); tapTarget = null;
  sitA.x = cam.x; sitA.z = cam.z; sitA.yaw = cam.yaw;
  const st = benchSeat(nearBench, slot);
  sitB.x = st.x; sitB.z = st.z; sitB.yaw = st.a;            // 自己的座位槽：面朝椅子正面（路）
  sitBench = nearBench; sitting = true; sitState = "down"; sitT = 0; eyeTarget = 42; sitAuto = true;
  say(W.BENCH_LINES[Math.floor(Math.random() * W.BENCH_LINES.length)], 5.5);
  audio.sfxRest();
}
function snap() {
  if (!started) return;
  audio.init(); if (!muted) audio.sfxShutter();
  snapReq = true;
}
function snapNow() {
  const src = renderer.domElement, dpr = quality.dpr;
  const pad = Math.round(16 * dpr), foot = Math.round(54 * dpr);
  const c = document.createElement("canvas"); c.width = src.width + pad * 2; c.height = src.height + pad * 2 + foot;
  const g = c.getContext("2d");
  g.fillStyle = "#fffaf2"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, pad, pad);
  g.strokeStyle = "rgba(90,60,35,.18)"; g.lineWidth = Math.max(1, dpr); g.strokeRect(pad, pad, src.width, src.height);
  g.save(); g.scale(dpr, dpr);
  const d = new Date(), p2 = (n) => String(n).padStart(2, "0");
  const cw = src.width / dpr, chh = src.height / dpr, pd = pad / dpr;
  g.fillStyle = "#5a4330"; g.font = '600 13px -apple-system,"PingFang SC",sans-serif';
  g.fillText("走到日落", pd + 4, pd + chh + 22);
  g.fillStyle = "#9a836c"; g.font = '11px -apple-system,"PingFang SC",sans-serif';
  g.fillText(d.getFullYear() + "." + p2(d.getMonth() + 1) + "." + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) +
    "  ·  " + W.phaseName(clock) + "  ·  已走 " + Math.round(distTotal) + " m", pd + 4, pd + chh + 40);
  g.textAlign = "right"; g.fillStyle = "#c96f45";
  g.fillText("● " + (topView ? "俯视散步" : "第一人称散步") + " · Three.js", cw + pd - 4, pd + chh + 30);
  g.restore();
  const url = c.toDataURL("image/png");
  const a = document.createElement("a"); a.href = url;
  a.download = "走到日落-" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + "-" + p2(d.getHours()) + p2(d.getMinutes()) + ".png";
  document.body.appendChild(a); a.click(); a.remove();
  const fl = $("flash"); fl.classList.add("on"); setTimeout(() => fl.classList.remove("on"), 90);
  toast("照片已保存");
}
$("bSnap").addEventListener("click", snap);

/* ------------------------------ 每帧逻辑 ------------------------------ */
function update(dt) {
  anim += dt; WIND.value = anim;
  // 时间
  if (!paused && started) { clock += dt / 175; if (clock >= 1) clock -= 1; }
  if (!evFlags.sunset && clock > 0.60 && clock < 0.80) { evFlags.sunset = true; say("太阳快挨到山脊了，影子被拉得很长。", 5.5); }
  if (!evFlags.night && clock > 0.79) { evFlags.night = true; say("天黑了，路灯一盏盏亮起来。", 5.5); }
  if (evFlags.night && clock < 0.24) { evFlags.night = false; evFlags.sunset = false; say("天又亮了。回头看，已经走了很远。", 5); }
  curSky = W.skyAt(clock);   // v2.12.1：去掉了「进入 XX」地貌飘字（玩家自己感受地貌变化）

  // 输入
  let mv = 0, strafe = 0, ivx = 0, ivz = 0;
  if (keys["w"] || keys["arrowup"]) { mv += 1; ivz += 1; }
  if (keys["s"] || keys["arrowdown"]) { mv -= 1; ivz -= 1; }
  if (keys["a"] || keys["arrowleft"]) { strafe -= 1; ivx -= 1; }
  if (keys["d"] || keys["arrowright"]) { strafe += 1; ivx += 1; }
  if (joy.id !== null) {
    const jx = Math.abs(joy.x) < 0.12 ? 0 : joy.x; if (jx) sitAuto = false;
    strafe += jx; mv -= joy.y; ivx += jx; ivz -= joy.y;
  }
  if (!topView) {
    if (drag.id === null && Math.abs(drag.vel) > 0.05) { cam.yaw += drag.vel * dt; drag.vel *= Math.exp(-dt * 7); }
  } else if (drag.id === null) {
    topPan.x += (0 - topPan.x) * Math.min(1, dt * 5);
    topPan.z += (0 - topPan.z) * Math.min(1, dt * 5);
  }
  if (sitting) {
    if (sitState !== "up" && (Math.abs(mv) > 0.3 || Math.abs(strafe) > 0.3 || Math.abs(ivx) > 0.3 || Math.abs(ivz) > 0.3)) standUp();
    mv = 0; strafe = 0; ivx = 0; ivz = 0;
  }
  // 坐下 / 起身过渡
  if (sitState === "down" || sitState === "up") {
    sitT = clamp(sitT + (sitState === "down" ? 1 : -1) * dt / SIT_DUR, 0, 1);
    const e = sitT * sitT * (3 - 2 * sitT);
    cam.x = lerp(sitA.x, sitB.x, e); cam.z = lerp(sitA.z, sitB.z, e);
    if (sitState === "down") {
      let d = sitB.yaw - sitA.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
      cam.yaw = sitA.yaw + d * e;
    }
    eyeH = lerp(62, 42, e);
    if (sitState === "down" && sitT >= 1) sitState = "sit";
    else if (sitState === "up" && sitT <= 0) { sitState = "idle"; sitting = false; sitBench = null; }
  }
  // 自动走
  if (autoWalk) {
    if (Math.abs(mv) > 0.25 || Math.abs(strafe) > 0.25 || (topView && Math.hypot(ivx, ivz) > 0.25)) { stopAuto(); say("好，交给你了。", 2.5); }
    else {
      const ahead = cam.z + autoSign * 140, tx = W.pathX(ahead);
      let hx = tx - cam.x, hz = ahead - cam.z; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
      autoDirX = hx; autoDirZ = hz;
      const turning = !topView && (drag.id !== null || Math.abs(drag.vel) > 0.2);
      if (turning) viewLookT = 2.2; else viewLookT = Math.max(0, viewLookT - dt);
      if (viewLookT <= 0) {
        let d = Math.atan2(hx, hz) - cam.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
        const k = (topView ? 4 : 1.6) * dt;
        cam.yaw += clamp(d, -k, k);
        cam.pitch += (0 - cam.pitch) * Math.min(1, dt * 1.6);
      }
      mv = 1;
    }
  }
  const sp = (keys["shift"] ? 44 : 76) * debugSpeed;
  let vx = 0, vz = 0, spd = 0;
  if (topView) {
    const il = Math.hypot(ivx, ivz);
    if (autoWalk) { vx = autoDirX; vz = autoDirZ; spd = 1; }
    else if (il > 0.12) {
      tapTarget = null;
      // 俯视相机朝 +z：屏幕右 = 世界 -x，屏幕上 = 世界 +z
      const k = Math.min(1, il) / il; vx = -ivx * k; vz = ivz * k; spd = Math.min(1, il);
      let d = Math.atan2(vx, vz) - cam.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
      cam.yaw += clamp(d, -7 * dt, 7 * dt);
    } else if (tapTarget && !sitting) {
      const tx = tapTarget.x - cam.x, tz = tapTarget.z - cam.z, td = Math.hypot(tx, tz);
      if (td < 8) tapTarget = null;
      else {
        vx = tx / td; vz = tz / td; spd = 1;
        let d = Math.atan2(vx, vz) - cam.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
        cam.yaw += clamp(d, -7 * dt, 7 * dt);
      }
    }
  } else {
    mv = clamp(mv, -1, 1); strafe = clamp(strafe, -1, 1);
    const il = Math.hypot(mv, strafe);
    if (il > 0.08) {
      tapTarget = null;
      if (autoWalk) { vx = autoDirX; vz = autoDirZ; spd = 1; }
      else {
        // 相机本地 +X（屏幕右）在世界里是 (-cos yaw, 0, sin yaw)，D/摇杆右推才是真的往右平移
        const hx = Math.sin(cam.yaw), hz = Math.cos(cam.yaw), rx = -Math.cos(cam.yaw), rz = Math.sin(cam.yaw);
        const k = Math.min(1, il) / il;
        vx = (hx * mv + rx * strafe) * k; vz = (hz * mv + rz * strafe) * k; spd = Math.min(1, il);
      }
    } else if (!sitting && tapTarget) {
      const tx = tapTarget.x - cam.x, tz = tapTarget.z - cam.z, td = Math.hypot(tx, tz);
      if (td < 8) tapTarget = null;
      else {
        vx = tx / td; vz = tz / td; spd = 1;
        let d = Math.atan2(vx, vz) - cam.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
        cam.yaw += clamp(d, -4 * dt, 4 * dt);
      }
    }
  }
  const moving = spd > 0.08;
  if (moving) {
    let nx = cam.x + vx * sp * spd * dt, nz = cam.z + vz * sp * spd * dt;
    let pz = W.pathX(nz); const off = nx - pz;
    let hx = nx, hitWall = false, hitFence = false;
    /* 临溪/陡坡一侧的木护栏：只当一堵「墙」——挡的是**这一次移动跨过了栏杆线**（路内侧 ↔ 栏杆外侧）。
       ★ 以前只要落点在 flim 之外就硬把人拉回 flim：绕过护栏外侧散步、或沿缺口走到栏外后顺着走，
         一进到有护栏的路段就会被瞬移拽回路边（「离护栏很远也被拽过去」）。v2.5.6 改为只在跨线时挡。 */
    {
      const flim = W.HALF + 2.2;
      const oldOff = cam.x - W.pathX(cam.z);
      for (const side of [-1, 1]) {
        const wall = side * flim;
        const prevRel = oldOff - wall, nextRel = off - wall;
        const cross = prevRel * nextRel < 0 || (prevRel === 0 && nextRel !== 0);
        if (cross && W.fenceAt(nz, side)) {              // 护栏在缺口处（长椅/小发现）不挡
          hx = pz + wall + (prevRel > 0 ? 0.6 : -0.6);   // 退回穿越前那一侧，留 0.6 余量不贴死在线上
          hitFence = true; break;
        }
      }
    }
    // 木桥两侧护栏（v2.13.1）：桥面上把 |off| = 60 当墙，防止从桥侧掉进冲沟（与临崖木护栏同一套「跨线才挡」规则）
    for (const b of W.BRIDGES) {
      if (Math.abs(nz - b.z) > b.half + 4) continue;
      const oldO = cam.x - W.pathX(cam.z), newO = hx - pz;
      for (const side of [-1, 1]) {
        const wall = side * 60, a = oldO - wall, c2 = newO - wall;
        if (Math.abs(c2) < 30 && (a * c2 < 0 || (a === 0 && c2 !== 0))) { hx = pz + wall + (a > 0 ? 0.6 : -0.6); hitFence = true; }
      }
    }
    // 彩蛋景点碰撞（v2.14.0）：回声洞的巨石外壳是实心的、洞厅是走廊；从洞里撞墙贴墙滑，从外面撞石被挡住
    {
      const mcl = W.marvelClamp(cam.x, cam.z, hx, nz);
      if (mcl[0] !== hx || mcl[1] !== nz) { hx = mcl[0]; nz = mcl[1]; pz = W.pathX(nz); }
    }
    const off2 = hx - pz;
    if (Math.abs(off2) > W.BOUND) { hx = pz + Math.sign(off2) * W.BOUND; hitWall = true; }
    const dx = hx - cam.x, dz = nz - cam.z, moved = Math.hypot(dx, dz);
    cam.x = hx; cam.z = nz;
    if (hitWall && anim - edgeWarnT > 8) { edgeWarnT = anim; say("已经到世界边缘了，再往外走会被空气墙挡住。", 3.5); }
    if (hitFence) {
      tapTarget = null;
      if (anim - fenceWarnT > 6) { fenceWarnT = anim; say("护栏挡着——这边坡太陡，走不过去。", 3.2); }
    }
    if (moved > 1e-3) {
      distTotal += moved / W.SCALE; steps += moved / (0.78 * W.SCALE);
      bobPhase += moved * 0.086;   // 步频放缓：76 单位/秒 ≈ 1.04 个完整步态/秒（原来太快）
      if (anim - lastStep > 0.46) { lastStep = anim; audio.sfxStep(Math.abs(cam.x - W.pathX(cam.z)) < W.HALF + 0.5); }
      if (Math.random() < 0.002) save();
    }
  }
  walkAmt += ((moving ? spd : 0) - walkAmt) * Math.min(1, dt * 7);
  cs = Math.cos(cam.yaw); sn = Math.sin(cam.yaw);
  if (sitState !== "down" && sitState !== "up") eyeH = lerp(eyeH, eyeTarget, Math.min(1, dt * 4));
  camGroundY = W.surfaceH(cam.x, cam.z);   // v2.10.0：地面或栈桥桥面（取高者）
  bobY = lerp(bobY, moving ? Math.sin(bobPhase) * 1.3 : 0, Math.min(1, dt * 8));
  if (sitting && sitState === "sit" && sitAuto && drag.id === null && sitBench && !topView) {
    let d = sitBench.a - cam.yaw; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
    cam.yaw += d * Math.min(1, dt * 1.6);
  }

  // 附近的长椅 / 小发现
  nearBench = null; nearPick = null;
  W.setGenFocus(cam.x, cam.z);
  {
    const tz0 = Math.floor((cam.z - 210) / W.CG), tz1 = Math.floor((cam.z + 210) / W.CG);
    const tx0 = Math.floor((cam.x - 190) / W.CG), tx1 = Math.floor((cam.x + 190) / W.CG);
    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) {
      for (const o of W.getGenChunk(tx, tz).objs) {
        if (o.t === "bench" && !nearBench && Math.abs(o.z - cam.z) < 85 && Math.abs(o.x - cam.x) < 120) nearBench = o;
        if (o.t === "pick" && !picked.has(o.id)) {
          const dx = o.x - cam.x, dz = o.z - cam.z;
          if (dx * dx + dz * dz < 44 * 44) {
            picked.add(o.id); found[o.k] = 1; save(); audio.sfxPick();
            toast("捡到了 <b>" + W.PICKS[o.k].n + "</b> · " + W.PICKS[o.k].d);
          }
        }
      }
    }
  }
  // 彩蛋景点（v2.14.0）：走近水潭 / 走进洞厅时一次性提示「发现隐藏景点」（之后再靠近不重复弹；与地貌飘字无关）
  for (const wf of W.WATERFALLS) {
    if (eggsFound.has("wf")) continue;
    const dx = cam.x - wf.x, dz = cam.z - wf.z;
    if (dx * dx + dz * dz < 165 * 165) {
      eggsFound.add("wf"); save(); audio.sfxEgg();
      toast("彩蛋 · 你找到了隐藏的 <b>" + wf.name + "</b>");
    }
  }
  for (const cv of W.CAVES) {
    if (eggsFound.has("cv")) continue;
    const lx = cam.z - cv.z, lz = -(cam.x - cv.x);
    if (lz > -158 && lz < 34 && Math.abs(lx) < 58) {
      eggsFound.add("cv"); save(); audio.sfxEgg();
      toast("彩蛋 · 你找到了隐藏的 <b>" + cv.name + "</b>");
    }
  }
  // 提示
  const hintEl = $("hint");
  if (nearBench || sitting) {
    hintEl.classList.add("show");
    $("hintText").textContent = sitting ? "起身" : "坐一会儿";
    $("hint").querySelector("em").textContent = TOUCH ? "点" : "E";
    $("act").innerHTML = (sitting ? "起身" : "坐一会儿") + "<small>互动</small>";
  } else { hintEl.classList.remove("show"); $("act").innerHTML = "坐一会儿<small>互动</small>"; }

  // 声音（v2.10.0：声景随位置走——溪水/湖浪/林间鸟鸣/夜间蛙鸣与猫头鹰）
  {
    const zc = cam.z, xc = cam.x;
    const envS = { creek: 0, lake: 0, forest: 0, meadow: 0, fall: 0, cave: 0 };
    const cn = W.creekNear(zc);
    if (cn > 0.02) envS.creek = cn * W.clamp(1 - (Math.abs(xc - W.creekX(zc)) - W.CREEK_HALF * cn) / 300, 0, 1);
    const rn = W.riverNear(zc);
    if (rn > 0.02) envS.lake = rn * W.clamp(1 - (Math.abs(xc - W.riverX(zc)) - W.riverHalf(zc) * rn) / 420, 0, 1);
    envS.forest = Math.max(W.biomeConifer(zc), W.biomeAutumn(zc) * 0.85);
    envS.meadow = W.biomeMeadow(zc);
    // v2.14.0 彩蛋声景：飞瀑的水声（靠近水潭渐起）、回声洞的洞穴低频（靠近洞口/洞厅）
    for (const wf of W.WATERFALLS) envS.fall = Math.max(envS.fall, W.clamp(1 - (Math.hypot(xc - wf.x, zc - wf.z) - wf.R) / 620, 0, 1));
    for (const cv of W.CAVES) envS.cave = Math.max(envS.cave, W.clamp(1 - (Math.hypot(xc - cv.x, zc - cv.z) - 70) / 260, 0, 1));
    audio.updateScene(envS);
    audio.ambient(anim, curSky, envS);
  }
  audio.musicUpdate(dt, curSky);

  // 联机
  net.update(dt, cam, sitting);
  badgeT -= dt;
  if (badgeT <= 0) {
    badgeT = 0.5;
    $("netBadge").textContent = net.ok ? "一起走 · 在线 " + (net.peers.size + 1) + " 人" : (net.tries > 0 ? "联机重连中…" : "单机散步");
  }

  // 文案轮换
  lineTimer -= dt;
  if (lineTimer <= 0 && captionT <= 0) { lineTimer = 14 + Math.random() * 10; say(W.LINES[lineIdx % W.LINES.length], 6); lineIdx++; }
  if (captionT > 0) { captionT -= dt; if (captionT <= 0) $("caption").classList.remove("show"); }
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $("toast").classList.remove("show"); }
  hudT++; if (hudT % 8 === 0) {
    $("sDist").textContent = Math.round(distTotal) + " m"; $("sSteps").textContent = Math.floor(steps);
    $("sTime").textContent = W.phaseName(clock); $("sFind").textContent = Object.keys(found).length + " / " + W.PICKS.length;
  }
}

/* ------------------------------ 相机与场景同步 ------------------------------ */
const topTarget = new THREE.Vector3();
function applyCamera(dt) {
  if (!topView) {
    activeCam = camera;
    camera.position.set(cam.x, camGroundY + eyeH + bobY, cam.z);
    camera.rotation.set(cam.pitch, cam.yaw + Math.PI, 0);
  } else {
    activeCam = topCam;
    const tx = cam.x + topPan.x, tz = cam.z + topPan.z;
    const gy = W.groundH(tx, tz);
    const dist = 560, el = 0.95;
    topCam.position.set(tx, gy + 30 + dist * Math.sin(el), tz - dist * Math.cos(el));
    topTarget.set(tx, gy + 26, tz + 14);
    topCam.lookAt(topTarget);
  }
}

const clip01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const _sunW = new THREE.Vector3(), _sunUV = new THREE.Vector2(), _sunColLin = new THREE.Color(), _camFwd = new THREE.Vector3();

function render(dt) {
  curSky = W.skyAt(clock);
  applyCamera(dt);
  const focus = topView
    ? { x: cam.x + topPan.x, gy: W.groundH(cam.x + topPan.x, cam.z + topPan.z), z: cam.z + topPan.z }
    : { x: cam.x, gy: camGroundY, z: cam.z };

  const skyInfo = sky.update(activeCam.position, focus, clock, anim, curSky, scene.fog, dt);
  wonders.update(anim, dt, activeCam, cam, curSky, skyInfo, scene.fog);   // v2.14.0 彩蛋：飞瀑/水潭/洞穴光柱与晶簇动画

  // 地形走廊（沿 z 方向分段维护，前方覆盖到雾的尽头）
  terrain.update(cam.z, VIEW_AHEAD);
  terrain.updateLook(curSky, anim, scene.fog.near, scene.fog.far, activeCam.position, skyInfo);

  // 植被区块 / 路灯（yaw + vegView：圆环 + 视野锥远景流式加载，朝向前方的块优先）
  veg.update(cam.x, cam.z, anim, false, cam.yaw, vegView);
  veg.setLamp(W.lampLevel(clock));

  // 联机伙伴
  peers.sync(net.peers, anim, dt);

  // 环境小生命
  life.update(dt, anim, cam, curSky, quality);

  // 自己的小模型（只有俯视时可见；首次进入俯视才构建）
  if (topView && started) {
    const av = ensureAvatar();
    av.group.visible = true;
    const sitV = sitting ? (sitState === "down" ? sitT : sitState === "up" ? sitT : 1) : 0;
    av.group.position.set(cam.x, camGroundY, cam.z);
    av.group.rotation.y = cam.yaw;
    poseAvatar(av, walkAmt, bobPhase, sitV, anim);   // 与行走同频（去掉原来 ×3.2 的急促步频）
  } else if (ownAvatar) ownAvatar.group.visible = false;

  /* 光影后期参数：太阳屏幕位置 + 朝向 + 曝光（夜里略提，保住暗部可读） */
  _sunW.copy(activeCam.position).addScaledVector(skyInfo.sunDir, 1500);
  _sunW.project(activeCam);
  const sunUVx = _sunW.x * 0.5 + 0.5, sunUVy = _sunW.y * 0.5 + 0.5;
  activeCam.getWorldDirection(_camFwd);
  const facing = _camFwd.dot(skyInfo.sunDir);
  const sunEdge = clip01(1 - (Math.max(Math.abs(_sunW.x), Math.abs(_sunW.y)) - 1.05) / 0.35);
  const sunVisP = clip01((skyInfo.e + 0.03) / 0.06) * clip01(facing * 3) * sunEdge * 0.95;
  const nightF = clip01(-skyInfo.e * 2.0);
  _sunColLin.setRGB(
    clip01(skyInfo.sunCol[0] / 255), clip01(skyInfo.sunCol[1] / 255), clip01(skyInfo.sunCol[2] / 255), THREE.SRGBColorSpace);
  _sunUV.set(sunUVx, sunUVy);
  post.render(scene, activeCam, {
    time: anim, sunUV: _sunUV, sunVis: sunVisP, sunCol: _sunColLin,
    exposure: 1.08 + 0.60 * nightF, night: nightF
  });
  /* 水面环境倒影：每帧最多拍 1 个立方体面（移动/天色/超时才拍）；第一轮拍完后水面改用实拍倒影。
     拍摄点放在离玩家最近那片水的靠岸水面处（略高于水面）：对岸树线与天空按正确高度映进湖里。 */
  {
    const zc = cam.z, rx = W.riverX(zc), cx = W.creekX(zc);
    const wRn = W.riverNear(zc), wCn = W.creekNear(zc);
    const rw = W.riverHalf(zc) * wRn, cw = W.CREEK_HALF * wCn;   // 实际水面半宽（随水文段收窄）
    const dR = Math.abs(cam.x - rx) - rw, dC = Math.abs(cam.x - cx) - cw;
    // v2.9.0：只从「当前路段存在的水体」里挑拍摄点（溪谷段拍溪、河岸段拍河；陆地段随便取一个当环境近似）
    const useRiver = (wRn > 0.08 && wCn > 0.08) ? dR <= dC : wRn > wCn;
    let ex, ey;
    if (wRn < 0.05 && wCn < 0.05) {
      // 陆地段：附近没有水，倒影相机就放在人物上方当「天空/远山环境」用（反正水面不可见），
      // 避免把拍摄点留在已干涸的溪谷地下方拍到泥土色。
      ex = cam.x; ey = W.groundH(cam.x, cam.z) + 70;
    } else if (useRiver) {
      // 河道中心附近、水面之上 8~20（宽湖 8、窄河 20）：★ 拍得太低（水面+3）时人站在窄河的“槽”里，
      // 两侧河岸比镜头还高，会把地平线方向的树线与晚霞全挡住 → 倒影只剩河岸土坡的灰色；
      // 抬高到 20 后树线与天空能正常进入倒影，又不至于像眼睛高度那样把树影压扁。
      ex = rx + (cam.x >= rx ? 1 : -1) * Math.max(0.2, Math.min(Math.max(0, rw - 6), rw * 0.35));
      ey = W.riverSurf(zc) + (rw > 70 ? 8 : 20);
    } else {
      ex = cx + (cam.x >= cx ? 1 : -1) * Math.max(0.2, Math.min(Math.max(0, cw - 4), cw * 0.35));
      ey = W.creekSurf(zc) + 12;
    }
    envRefl.step(ex, zc, ey, clock, anim, dt);
    if (envRefl.ready) {
      if (!envOn) envOn = true;
      terrain.setEnv(envRefl.curTex, 1);
      terrain.setEnvBlend(envRefl.prevTex, envRefl.blend);   // 新倒影淡入 / 淡入完成后清掉 prev
    }
  }
  if (snapReq) { snapReq = false; snapNow(); }
}

/* ------------------------------ 主循环 ------------------------------ */
let last = performance.now();
let emaMs = 16, framesSinceAdapt = 0;
const frameMs = { upd: 0, rnd: 0, js: 0, maxJs: 0 };
function adaptQuality(ms) {
  emaMs += (ms - emaMs) * 0.05;
  if (++framesSinceAdapt < 150) return;
  if (emaMs > 26 && resScale > 0.70) { resScale = Math.max(0.70, resScale - 0.12); framesSinceAdapt = 0; resize(); }
  else if (emaMs < 15.0 && resScale < 1) { resScale = Math.min(1, resScale + 0.08); framesSinceAdapt = 0; resize(); }
  else framesSinceAdapt = 90;
}
function loop(now) {
  requestAnimationFrame(loop);
  const rawMs = now - last;
  let dt = rawMs / 1000; last = now;
  if (!(dt > 0)) dt = 0.016;
  if (dt > 0.05) dt = 0.05;
  if (!ready) return;   // 着色器还在 GPU 进程并行编译：主线程让出，界面（面纱/按钮）保持可点
  if (started && rawMs > 0 && rawMs < 200) adaptQuality(rawMs);
  const t0 = performance.now();
  update(dt);
  const t1 = performance.now();
  render(dt);
  const t2 = performance.now();
  if (!BOOT.firstFrame) { BOOT.firstFrame = t2 - BOOT.t0; mark("firstFrame:progs=" + renderer.info.programs.length + ",scene=" + (post.stats && post.stats.msScene) + ",post=" + (post.stats && post.stats.msPost)); }
  if (BOOT.frames < 6) { BOOT.frames++; mark("frame" + BOOT.frames + ":" + (t2 - t1).toFixed(1)); }
  // JS 主线程耗时（update + render 调用本身；GPU 异步完成不计入）
  frameMs.upd += (t1 - t0 - frameMs.upd) * 0.05;
  frameMs.rnd += (t2 - t1 - frameMs.rnd) * 0.05;
  frameMs.js += (t2 - t0 - frameMs.js) * 0.05;
  if (t2 - t0 > frameMs.maxJs) frameMs.maxJs = t2 - t0;
}
addEventListener("pagehide", () => { if (started) save(); });
resize();
// 初始化相机位置（未开始时也把世界摆好，出发时无缝衔接）
cam.z = 40; cam.x = W.pathX(40); cam.yaw = Math.atan2(W.pathX(180) - W.pathX(40), 140); camGroundY = W.surfaceH(cam.x, cam.z);   // v2.10.0：地面或栈桥桥面（取高者）

/* 启动流程（v2.4.2 加载提速）：
   ① 先把初始视野的地形段 / 植被区块搭好（几十~百来毫秒，反正首帧也要）
   ② renderer.compileAsync()：让 GPU 进程并行编译全部着色器程序——以前首帧同步编译要阻塞 1.6s+，
      这段时间主线程被占死，面纱上的「开始散步」点了没反应
   ③ 编译完成前 loop 直接让出主线程（不画、不跑 update）；面纱与按钮都能点，点了会排队
   ④ 编译完成 → ready → 如果有排队的开始就立刻开始，随后正常出帧 */
let ready = false, pendingStart = false, pendingOpts = null;
terrain.update(cam.z, VIEW_AHEAD);
veg.update(cam.x, cam.z, 0, true, cam.yaw, vegView);   // flush：内圈当帧建好，外圈 + 视野锥远景流式加载（见 Vegetation.update）
mark("warmWorld");
(function prepareShaders() {
  const r = renderer, canAsync = typeof r.compileAsync === "function";
  let chain = Promise.resolve();
  // 小人材质预热：自己小人首次切俯视才构建，这里先挂个空几何把它（Lambert+vertexColors）一起预编译，
  // 免得第一次按 V 切俯视时卡 ~300ms 编译（坐标系/程序参数与真实小人一致）
  const warmGeo = new THREE.BufferGeometry();
  warmGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
  warmGeo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(3), 3));
  warmGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(3), 3));
  const warmMesh = new THREE.Mesh(warmGeo, avatarMat());
  warmMesh.visible = false; warmMesh.frustumCulled = false; scene.add(warmMesh);
  try {
    if (canAsync) {
      // ★ 程序缓存键包含「当前渲染目标的输出色彩空间」：场景真正画进 post 的线性 HalfFloat 缓冲，
      //   所以先把 RT 指到 post.target 再编译场景——否则编译出来的是画布(srgb)变体，真画时全部重编
      //   （v2.4.2 实测：不设 RT 时 23 个程序白编、首帧又重编 23 个）。
      r.setRenderTarget(post.target);
      chain = r.compileAsync(scene, camera).catch(() => {}).then(() => {
        r.setRenderTarget(null);
        return r.compileAsync(post.scene, post.cam).catch(() => {});   // post 合成画到画布（srgb）
      });
    } else {
      r.compile(scene, camera); r.setRenderTarget(null); r.compile(post.scene, post.cam);
    }
  } catch (e) { mark("compileErr"); r.setRenderTarget(null); }
  const done = () => {
    if (ready) return;
    scene.remove(warmMesh); warmGeo.dispose();
    ready = true; mark("compiled:" + renderer.info.programs.length);
    last = performance.now();
    if (pendingStart) { pendingStart = false; const o = pendingOpts; pendingOpts = null; beginGame(o); }
  };
  chain.then(done, done);
})();
requestAnimationFrame(loop);

/* ------------------------------ 自动化测试钩子 ------------------------------ */
window.__walk = {
  get state() {
    return {
      ready, started, clock, x: cam.x, z: cam.z, yaw: cam.yaw, pitch: cam.pitch, topView, sitting, sitState,
      paused, autoWalk, dist: distTotal, steps, found: Object.keys(found).length, picked: picked.size,
      nearBench: nearBench ? { x: nearBench.x, z: nearBench.z, a: nearBench.a } : null,
      seats: nearBench ? occupiedSeatSlots(nearBench) : null,
      peers: net.peers.size, netOk: net.ok, peerViews: peers.views.size,
      topPan: { x: +topPan.x.toFixed(1), z: +topPan.z.toFixed(1) },
      chunks: veg.stats.chunks, fpsHint: 0,
      speed: debugSpeed, biome: W.biomeNameAt(cam.z).name, eggs: [...eggsFound]
    };
  },
  start(opts = {}) {
    if (!ready) { pendingStart = true; pendingOpts = opts || {}; return; }
    $("bStart").click();
    if (opts.clock !== undefined) clock = opts.clock;
    if (opts.z !== undefined) { cam.z = opts.z; cam.x = W.pathX(opts.z) + (opts.x || 0); camGroundY = W.surfaceH(cam.x, cam.z); }
    if (opts.yaw !== undefined && opts.yaw !== null) cam.yaw = opts.yaw;
    if (opts.pitch !== undefined) cam.pitch = opts.pitch;
  },
  setClock(t) { clock = t; },
  setSpeed(m) { return setDebugSpeed(m); },
  cycleSpeed() { cycleDebugSpeed(); return debugSpeed; },
  biome(z) { return W.biomeNameAt(z === undefined ? cam.z : z); },
  setPaused(v) { paused = !!v; syncSettingsUI(); },
  tp(x, z, yaw) {
    if (x !== undefined && x !== null) cam.x = x;
    if (z !== undefined && z !== null) cam.z = z;
    if (yaw !== undefined && yaw !== null) cam.yaw = yaw;
    camGroundY = W.surfaceH(cam.x, cam.z);   // v2.10.0：地面或栈桥桥面（取高者）
  },
  look(yaw, pitch) { if (yaw !== undefined) cam.yaw = yaw; if (pitch !== undefined) cam.pitch = pitch; },
  setTop(v) { topView = !!v; topPan.x = 0; topPan.z = 0; drawViewBtn(); },
  sitNearest() {
    if (!nearBench) return false;
    doInteract(); return true;
  },
  stand() { standUp(); },
  info() {
    const i = renderer.info, st = post.stats || { calls: i.render.calls, tris: i.render.triangles, points: i.render.points };
    return {
      calls: st.calls, tris: st.tris, points: st.points,
      geometries: i.memory.geometries, textures: i.memory.textures,
      chunks: veg.stats.chunks, fog: [scene.fog.near, scene.fog.far],
      dpr: +quality.dpr.toFixed(2), res: +resScale.toFixed(2), post: true, hdr: post.hdr, lod: veg.stats.lod || null,
      env: envRefl.ready ? 1 : 0, envFrames: envRefl.frames,
      ms: { upd: +frameMs.upd.toFixed(2), rnd: +frameMs.rnd.toFixed(2), js: +frameMs.js.toFixed(2), maxJs: +frameMs.maxJs.toFixed(1) }
    };
  },
  post,
  boot() {
    const nav = performance.getEntriesByType("navigation")[0] || {};
    return { now: +performance.now().toFixed(0), t0: +BOOT.t0.toFixed(1), firstFrame: +BOOT.firstFrame.toFixed(1), marks: BOOT.marks, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, respEnd: nav.responseEnd };
  },
  get activeCam() { return activeCam; },
  resetPerf() { frameMs.maxJs = 0; },
  /** 同步压测：连续渲染 n 帧并 gl.finish()，返回平均每帧毫秒（绕过 rAF 节流，含 GPU 等待） */
  bench(n = 30) {
    const gl = renderer.getContext();
    update(0.016); render(0.016); gl.finish();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { update(0.016); render(0.016); gl.finish(); }
    const ms = (performance.now() - t0) / n;
    return +ms.toFixed(2);
  },
  pick(nx, ny) {
    ndc.x = nx; ndc.y = ny;
    raycaster.setFromCamera(ndc, activeCam);
    const hits = raycaster.intersectObjects(scene.children, true).slice(0, 4);
    return hits.map((h) => ({
      d: Math.round(h.distance), name: h.object.name || h.object.type, inst: h.instanceId,
      mat: h.object.material ? (h.object.material.type + (h.object.material.color ? "#" + h.object.material.color.getHexString() : "")) : "",
      scale: h.object.scale ? [h.object.scale.x, h.object.scale.y, h.object.scale.z].map((v) => Math.round(v)) : null
    }));
  },
  net, sky, terrain, veg, life, peers, cam, scene, renderer, envRefl, audio, wonders
};
