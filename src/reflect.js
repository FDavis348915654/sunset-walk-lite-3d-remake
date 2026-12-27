/* ============================================================================
 * reflect.js — 水面环境倒影（v2.5.2 引入，v2.5.3 修正朝向与拍摄点）
 * 在最近水体的水面上方放一台 three 的 CubeCamera（6 个面子相机，fov=-90 翻转投影 + WebGL 朝向约定，
 * 与 three 的 envMap/background 采样严格配套——自己手摆相机会镜像/倒置），把场景（天空穹顶 + 云 + 晚霞 +
 * 远山 + 岸边树线/路灯…）渲染进一张低分辨率立方体贴图（桌面 256² / 触屏 96²，线性 HalfFloat）。
 * 水面片元按波法线扰动后的反射方向采样它做倒影：
 *   · 倒影就是「同一帧、同一套灯光与颜色」的实景 → 水色自然跟天空一致（暮色偏紫粉、夜色偏暗），并走同一套后期；
 *   · 每帧最多渲染 1 个面（6 帧完成一轮），避免一次 +6 次场景绘制的卡顿；
 *   · 相机移动 > moveDist、天色变化 > clockDelta 或过 interval 秒才重拍（静止时零开销）；
 *   · 水面网格在 layer 2、草/花/蕨等小植被在 layer 3 → 倒影相机只看 layer 0，倒影里不出现水面自己。
 * ========================================================================== */
import * as THREE from "three";

/* 六个面的相机直接用 three 的 CubeCamera 子相机（每面一台）：它们用 fov=-90 的翻转投影 + 各自的 up/lookAt
   （WebGL 坐标系分支），与 three 的 envMap / scene.background 采样约定严格配套，自己手摆会镜像/倒置。 */

export class EnvReflect {
  constructor(renderer, scene, { touch = false, hdr = true } = {}) {
    this.renderer = renderer; this.scene = scene;
    this.enabled = !!hdr;                       // 没有半浮点渲染目标（老设备）时退回解析近似
    this.size = touch ? 96 : 256;
    this.moveDist2 = (touch ? 96 : 42) ** 2;    // 相机水平移动超过它才重拍
    this.clockDelta = touch ? 0.03 : 0.012;     // 天色变化超过它才重拍（云漂 / 早晚变色）
    this.interval = touch ? 6.0 : 3.0;          // 秒；最迟多久重拍一轮（v2.5.6：1.5→3.0，减少重拍次数）
    this.blendDur = touch ? 1.8 : 1.2;          // 新倒影淡入时长（秒）：旧 → 新交叉淡入，占每轮的 40%，慢到看不出切换
    const mkRT = () => new THREE.WebGLCubeRenderTarget(this.size, {
      type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: false, depthBuffer: true, stencilBuffer: false
    });
    // 双缓冲：水面采样的始终是“拍完整的” cur；新的一轮拍到 work 里，拍完再交换并交叉淡入。
    // 这样既不会拍到一半时半新半旧（6 帧闪烁），也不会因风摆/云漂/位置变化而硬跳。
    this.cur = mkRT(); this.work = mkRT();
    this.prevTex = null;                        // 上一张（淡出中）；null = 无
    this.curTex = this.cur.texture;
    this.blend = 1;                             // 0 → 1：刚交换时 0（仍显示旧），到 1 用新
    this.cubeCam = new THREE.CubeCamera(0.8, 9000, this.cur);
    this.cubeCam.layers.set(0);                 // 只看 layer 0：水面（layer 2）与小植被（layer 3）不进倒影
    this.cubeCam.coordinateSystem = renderer.coordinateSystem;
    this.cubeCam.updateCoordinateSystem();      // 初始化 6 个面子相机的朝向（WebGL 约定）
    this.ready = false;                         // 第一轮 6 个面全部拍完才为 true
    this.capturing = false; this.face = 0;
    this.cx = 0; this.cy = 0; this.cz = 0;
    this.lx = 1e9; this.lz = 1e9; this.lc = -1; this.lt = -1e9;
    this.frames = 0;                            // 累计渲染的面数（调试用）
  }

  /** 每帧调用：推进淡入；满足条件就开始（或继续）一轮重拍，本帧最多拍 1 个面。
   *  x/z/y：拍摄点（放在河道中心上方——倒影高度才够真，远处对岸的树线会正确地映进湖里，
   *  又不会被窄河两岸挡住地平线）；clock：时刻；now：秒（anim）；dt：秒（本帧） */
  step(x, z, y, clock, now, dt) {
    if (!this.enabled) return;
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + (dt > 0 ? dt : 0.016) / this.blendDur);
      if (this.blend >= 1) { this.blend = 1; this.prevTex = null; }
    }
    if (!this.capturing) {
      if (this.blend < 1) return;               // 淡入中不开始新一轮（避免旧立方体被覆盖）
      const moved = (x - this.lx) ** 2 + (z - this.lz) ** 2 > this.moveDist2;
      const tChg = Math.abs(clock - this.lc) > this.clockDelta;
      const stale = now - this.lt > this.interval;
      if (this.ready && !moved && !tChg && !stale) return;
      this.capturing = true; this.face = 0;
      this.lx = x; this.lz = z; this.lc = clock; this.lt = now;
      this.cx = x; this.cy = y; this.cz = z;
    }
    const r = this.renderer, s = this.scene, cc = this.cubeCam;
    cc.position.set(this.cx, this.cy, this.cz);
    cc.updateMatrixWorld(true);                 // 把位置传给 6 个子相机
    const cam = cc.children[this.face];
    const prevAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;             // 复用主通道上一帧的阴影贴图，不为倒影重绘阴影
    r.setRenderTarget(this.work, this.face);
    r.render(s, cam);
    r.setRenderTarget(null);
    r.shadowMap.autoUpdate = prevAuto;
    this.frames++;
    if (++this.face >= 6) {
      // 一轮拍完：交换缓冲；有旧图就交叉淡入（blend 0→1），第一轮直接启用
      const old = this.cur; this.cur = this.work; this.work = old;
      this.curTex = this.cur.texture;
      if (this.ready) { this.prevTex = old.texture; this.blend = 0; }
      this.capturing = false; this.face = 0; this.ready = true;
    }
  }

  /** 当前正在采样的立方体贴图（兼容旧接口） */
  get texture() { return this.cur.texture; }
}
