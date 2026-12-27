/* ============================================================================
 * post.js — 轻量后期处理（v2.3.0 光影重制；v2.8.0 泛光改多级降采样高斯）
 *   HDR 场景缓冲（HalfFloat）→ 多级降采样泛光（1/4、1/8 分辨率，13 点 tent 降采样 + 5 点高斯模糊）
 *   → 合成：泛光叠加 + 太阳光柱（径向步进，自动被树冠/地形遮挡）+ ACES 色调映射 + sRGB + 调色 / 暗角 / 抖动。
 *   ★ 旧实现是单通道里「绕一圈 8 个方向各采一次」的环形泛光：对太阳/大片亮斑没问题，
 *     但对月亮、路灯灯晕这类小而亮的点光源，8 个采样方向会各自把亮点复制一份到一圈上 →
 *     看起来像「很多层半透明的月亮 / 灯晕重影」。现在改为业界常规的降采样 + 可分离高斯：
 *     先 13 点 tent 平滑降采样到 1/4，再横竖两次 5 点高斯模糊（1/8 再扩一圈大光晕），
 *     小而亮的点被真正「抹开」成柔和光晕，不再出现重影。
 * ========================================================================== */
import * as THREE from "three";

const VERT = `
  varying vec2 vUv;
  void main(){
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/* 13 点 tent 降采样（COD/Jimenez 常用权重）；uThr>0 时逐点做亮部提取（min 上限压住 firefly） */
const DOWN_FRAG = `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  uniform float uThr;
  varying vec2 vUv;
  vec3 tap(vec2 o){
    vec3 c = texture2D(tSrc, vUv + o * uTexel).rgb;
    c = min(c, vec3(12.0));
    return uThr > 0.0 ? max(c - vec3(uThr), vec3(0.0)) : c;
  }
  void main(){
    vec3 d = tap(vec2(0.0)) * 0.125
      + (tap(vec2(-2.0, -2.0)) + tap(vec2(2.0, -2.0)) + tap(vec2(-2.0, 2.0)) + tap(vec2(2.0, 2.0))) * 0.03125
      + (tap(vec2(0.0, -2.0)) + tap(vec2(-2.0, 0.0)) + tap(vec2(2.0, 0.0)) + tap(vec2(0.0, 2.0))) * 0.0625
      + (tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0))) * 0.125;
    gl_FragColor = vec4(d, 1.0);
  }`;

/* 5 点可分离高斯（线性采样合并） */
const BLUR_FRAG = `
  uniform sampler2D tSrc;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main(){
    vec3 c = texture2D(tSrc, vUv).rgb * 0.227027;
    c += (texture2D(tSrc, vUv + uDir * 1.384615).rgb + texture2D(tSrc, vUv - uDir * 1.384615).rgb) * 0.316216;
    c += (texture2D(tSrc, vUv + uDir * 3.230769).rgb + texture2D(tSrc, vUv - uDir * 3.230769).rgb) * 0.070270;
    gl_FragColor = vec4(c, 1.0);
  }`;

function makeFrag(rayN) {
  return `
  uniform sampler2D tScene, tBloomA, tBloomC;
  uniform vec2 uRes, uSunUV;
  uniform vec3 uSunCol;
  uniform float uSunVis, uExposure, uTime, uBloom, uRays, uNight;
  varying vec2 vUv;

  float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  /* mediump 安全的逐像素哈希（小系数 + mod 256；旧的 sin/fract 大数写法在低精度手机上会退化成色块/常数） */
  float hash21(vec2 p){ vec3 p3 = fract(vec3(mod(p, 256.0).xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec3 aces(vec3 x){
    x *= 0.72;
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  void main(){
    vec2 uv = vUv;
    vec3 col = texture2D(tScene, uv).rgb;

    /* 1) 泛光：1/4 分辨率（较紧的光晕）+ 1/8 分辨率（更宽更柔的辉光），都在离屏低分辨率里做过高斯模糊 */
    {
      vec3 bA = texture2D(tBloomA, uv).rgb;
      vec3 bC = texture2D(tBloomC, uv).rgb;
      col += (bA * 0.78 + bC * 0.85) * uBloom * (0.72 + 0.28 * (1.0 - uNight));
    }

    /* 2) 太阳光柱：朝太阳屏幕位置步进，只累计明亮像素（树冠/山体会自然把它切成光束） */
    if (uSunVis > 0.002) {
      vec2 dir = uSunUV - uv;
      float dist = length(dir);
      vec3 acc = vec3(0.0);
      float ws = 0.0;
      // 每像素随机起始相位（抖动）：把大步长的径向采样在亮斑（水面反光带）上的“条带”打散成细噪声，
      // 否则步进落在/错过亮带会形成一条条与太阳方向垂直的平行条纹（v2.3.0 遗留）
      float jit = hash21(gl_FragCoord.xy + 0.37);
      for (int i = 1; i <= ${rayN}; i++) {
        float t = (float(i) - jit) / float(${rayN});
        vec2 p = clamp(uv + dir * t * 0.86, vec2(0.001), vec2(0.999));
        vec3 s = texture2D(tScene, p).rgb;
        float m = smoothstep(0.50, 1.30, luma(s));
        float w = 1.0 - t * 0.72;
        acc += s * m * w;
        ws += w;
      }
      acc /= max(ws, 0.001);
      float fall = exp(-dist * 1.85) * 0.82 + 0.18;
      col += acc * uSunCol * uSunVis * fall * uRays;
    }

    /* 3) 色调映射 + gamma */
    col = aces(col * uExposure);
    col = pow(col, vec3(1.0 / 2.2));

    /* 4) 调色：饱和度 / 对比 / 暗部偏冷亮部偏暖 / 暗角 */
    float lum = luma(col);
    col = mix(vec3(lum), col, 1.025);
    col = (col - 0.5) * 1.03 + 0.5;
    col += vec3(-0.010, -0.004, 0.014) * (1.0 - smoothstep(0.0, 0.50, lum)) * (1.0 - 0.45 * uNight);
    col += vec3(0.008, 0.005, -0.004) * smoothstep(0.55, 1.0, lum);
    vec2 q = (uv - 0.5) * vec2(1.0, 0.86);
    col *= 1.0 - dot(q, q) * 0.50;
    col += (hash21(uv * uRes + fract(uTime) * 13.7) - 0.5) * 0.010;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }`;
}

export class PostFX {
  constructor(renderer, touch) {
    this.renderer = renderer;
    const gl = renderer.getContext();
    const hf = !!(gl.getExtension("EXT_color_buffer_half_float") || gl.getExtension("EXT_color_buffer_float"));
    const rtOpt = {
      type: hf ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: false, stencilBuffer: false
    };
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: hf ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: true, stencilBuffer: false
    });
    this.target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    // 泛光链：A/B = 1/4 分辨率双缓冲（横竖模糊 ping-pong），C/D = 1/8 分辨率（大一圈的柔光）
    this.rtA = new THREE.WebGLRenderTarget(2, 2, rtOpt);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, rtOpt);
    this.rtC = new THREE.WebGLRenderTarget(2, 2, rtOpt);
    this.rtD = new THREE.WebGLRenderTarget(2, 2, rtOpt);
    for (const rt of [this.rtA, this.rtB, this.rtC, this.rtD]) rt.texture.colorSpace = THREE.LinearSRGBColorSpace;

    this.uniforms = {
      tScene: { value: this.target.texture },
      tBloomA: { value: this.rtA.texture },
      tBloomC: { value: this.rtC.texture },
      uRes: { value: new THREE.Vector2(4, 4) },
      uSunUV: { value: new THREE.Vector2(0.5, 0.5) },
      uSunCol: { value: new THREE.Color(1.0, 0.82, 0.58) },
      uSunVis: { value: 0 },
      uExposure: { value: 1.12 },
      uTime: { value: 0 },
      uBloom: { value: 0.85 },
      uRays: { value: 0.9 },
      uNight: { value: 0 }
    };
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: makeFrag(touch ? 9 : 16),
      depthTest: false, depthWrite: false
    });
    this.downMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThr: { value: 0.7 } },
      vertexShader: VERT, fragmentShader: DOWN_FRAG, depthTest: false, depthWrite: false
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false
    });
    this.scene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.hdr = hf;
    this._size = { tw: 4, th: 4, qw: 1, qh: 1, ew: 1, eh: 1 };
  }

  /** 按画布像素尺寸（含 pixelRatio）重建渲染目标 */
  setSize(w, h) {
    const dpr = this.renderer.getPixelRatio();
    const tw = Math.max(4, Math.round(w * dpr)), th = Math.max(4, Math.round(h * dpr));
    const qw = Math.max(2, tw >> 2), qh = Math.max(2, th >> 2);
    const ew = Math.max(2, qw >> 1), eh = Math.max(2, qh >> 1);
    this.target.setSize(tw, th);
    this.rtA.setSize(qw, qh); this.rtB.setSize(qw, qh);
    this.rtC.setSize(ew, eh); this.rtD.setSize(ew, eh);
    this.uniforms.uRes.value.set(tw, th);
    this._size = { tw, th, qw, qh, ew, eh };
  }

  /** 主通道：scene → HDR target → 降采样/高斯模糊泛光 → 合成到画布 */
  render(scene, camera, p) {
    const r = this.renderer, u = this.uniforms, sz = this._size;
    u.uTime.value = p.time;
    u.uSunVis.value = p.sunVis;
    u.uSunUV.value.copy(p.sunUV);
    u.uSunCol.value.copy(p.sunCol);
    u.uExposure.value = p.exposure;
    u.uNight.value = p.night;
    const _t0 = performance.now();
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    const _t1 = performance.now();
    // 记录主场景一帧的渲染统计（切到全屏合成后会覆盖 renderer.info）
    this.stats = { calls: r.info.render.calls, tris: r.info.render.triangles, points: r.info.render.points, msScene: +(_t1 - _t0).toFixed(1), msPost: 0 };

    // —— 泛光链（都在低分辨率离屏里做，成本很低）——
    const dn = this.downMat.uniforms, bl = this.blurMat.uniforms;
    const pass = (mat, rt) => { this.quad.material = mat; r.setRenderTarget(rt); r.render(this.scene, this.cam); };
    // ① 场景 → rtA（1/4，13 点 tent 降采样 + 亮部提取）
    dn.tSrc.value = this.target.texture; dn.uTexel.value.set(1 / sz.tw, 1 / sz.th); dn.uThr.value = 0.70;
    pass(this.downMat, this.rtA);
    // ② 1/4 横向 + 纵向高斯（rtA→rtB→rtA）
    bl.tSrc.value = this.rtA.texture; bl.uDir.value.set(1 / sz.qw, 0); pass(this.blurMat, this.rtB);
    bl.tSrc.value = this.rtB.texture; bl.uDir.value.set(0, 1 / sz.qh); pass(this.blurMat, this.rtA);
    // ③ rtA → rtC（1/8 降采样，已提亮过 → uThr=0）→ 横向 + 纵向高斯（rtC→rtD→rtC）
    dn.tSrc.value = this.rtA.texture; dn.uTexel.value.set(1 / sz.qw, 1 / sz.qh); dn.uThr.value = 0;
    pass(this.downMat, this.rtC);
    bl.tSrc.value = this.rtC.texture; bl.uDir.value.set(1.15 / sz.ew, 0); pass(this.blurMat, this.rtD);
    bl.tSrc.value = this.rtD.texture; bl.uDir.value.set(0, 1.15 / sz.eh); pass(this.blurMat, this.rtC);

    // —— 合成到画布 ——
    this.quad.material = this.mat;
    r.setRenderTarget(null);
    r.render(this.scene, this.cam);
    this.stats.msPost = +(performance.now() - _t1).toFixed(1);
  }
}
