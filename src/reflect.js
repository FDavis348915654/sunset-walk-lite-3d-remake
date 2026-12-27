/* ============================================================================
 * reflect.js — 水面环境倒影（v2.5.2）
 * 在水面附近放一台 90° 透视相机，把场景（天空穹顶 + 云 + 晚霞 + 远山 + 岸边树线/路灯…）
 * 渲染进一张低分辨率立方体贴图（128²，线性 HDR HalfFloat），水面片元按反射方向采样它做倒影：
 *   · 倒影就是「同一帧、同一套灯光与颜色」的实景 → 水面颜色自然跟天空一致（暮色偏紫、夜色偏暗）；
 *   · 倒影直接走 post 统一色调映射，亮度/色相与天上看到的天空、岸边树一模一样；
 *   · 每帧最多渲染 1 个面（6 帧完成一轮），避免一次 +6 次场景绘制的卡顿；
 *   · 相机移动 > moveDist、天色变化 > clockDelta 或过 interval 秒才重拍（静止时零开销）；
 *   · 水面网格放在 layer 2（主相机也启用 layer 2），倒影相机只看 layer 0 → 倒影里不出现水面自己。
 * ========================================================================== */
import * as THREE from "three";

const FACES = [
  [[1, 0, 0], [0, -1, 0]], [[-1, 0, 0], [0, -1, 0]],
  [[0, 1, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, -1]],
  [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]]
];

export class EnvReflect {
  constructor(renderer, scene, { touch = false, hdr = true } = {}) {
    this.renderer = renderer; this.scene = scene;
    this.enabled = !!hdr;                       // 没有半浮点渲染目标（老设备）时退回解析近似
    this.size = touch ? 96 : 256;
    this.moveDist2 = (touch ? 110 : 56) ** 2;   // 相机水平移动超过它才重拍
    this.clockDelta = touch ? 0.035 : 0.015;    // 天色变化超过它才重拍（云漂 / 早晚变色）
    this.interval = touch ? 5.0 : 2.8;          // 秒；最迟多久重拍一次（云在动）
    this.rt = new THREE.WebGLCubeRenderTarget(this.size, {
      type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: false, depthBuffer: true, stencilBuffer: false
    });
    this.cam = new THREE.PerspectiveCamera(90, 1, 0.8, 9000);
    this.cam.layers.set(0);                     // 只看 layer 0：水面（layer 2）不进倒影
    this.ready = false;                         // 第一轮 6 个面全部拍完才为 true
    this.capturing = false; this.face = 0;
    this.cx = 0; this.cy = 0; this.cz = 0;
    this.lx = 1e9; this.lz = 1e9; this.lc = -1; this.lt = -1e9;
    this.frames = 0;                            // 累计渲染的面数（调试用）
  }

  /** 每帧调用：满足条件就开始（或继续）一轮重拍，本帧最多拍 1 个面。
   *  x/z/y：拍摄点（放在离玩家最近的水面靠岸处、略高于水面——倒影高度才够真，
   *  远处对岸的树线会正确地映进湖里；拍在玩家眼睛高度只能映出天空）；
   *  clock：时刻；now：秒（anim） */
  step(x, z, y, clock, now) {
    if (!this.enabled) return;
    if (!this.capturing) {
      const moved = (x - this.lx) ** 2 + (z - this.lz) ** 2 > this.moveDist2;
      const tChg = Math.abs(clock - this.lc) > this.clockDelta;
      const stale = now - this.lt > this.interval;
      if (this.ready && !moved && !tChg && !stale) return;
      this.capturing = true; this.face = 0;
      this.lx = x; this.lz = z; this.lc = clock; this.lt = now;
      this.cx = x; this.cy = y; this.cz = z;
    }
    const r = this.renderer, cam = this.cam, s = this.scene;
    const f = FACES[this.face], d = f[0], up = f[1];
    cam.position.set(this.cx, this.cy, this.cz);
    cam.up.set(up[0], up[1], up[2]);
    cam.lookAt(this.cx + d[0], this.cy + d[1], this.cz + d[2]);
    cam.updateMatrixWorld();
    const prevAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;             // 复用主通道上一帧的阴影贴图，不为倒影重绘阴影
    r.setRenderTarget(this.rt, this.face);
    r.render(s, cam);
    r.setRenderTarget(null);
    r.shadowMap.autoUpdate = prevAuto;
    this.frames++;
    if (++this.face >= 6) { this.capturing = false; this.face = 0; this.ready = true; }
  }

  get texture() { return this.rt.texture; }
}
