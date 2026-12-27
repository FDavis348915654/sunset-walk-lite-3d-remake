/* ============================================================================
 * post.js — 轻量后期处理（v2.3.0 光影重制）
 *   HDR 场景缓冲（HalfFloat）→ 泛光 + 太阳光柱（径向步进，自动被树冠/地形遮挡）
 *   → 电影感色调映射(ACES 拟合) → sRGB → 调色 / 冷暖分离 / 暗角 / 抖动。
 *   只用一个全屏三角形 + 单个 ShaderMaterial 通道，桌面 8+14 采样、触屏减半。
 * ========================================================================== */
import * as THREE from "three";

const VERT = `
  varying vec2 vUv;
  void main(){
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

function makeFrag(bloomN, rayN) {
  return `
  uniform sampler2D tScene;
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
    vec2 px = 1.0 / uRes;
    vec3 col = texture2D(tScene, uv).rgb;

    /* 1) 泛光：亮部环形采样（避开暗角与低亮度区域） */
    {
      vec3 bl = vec3(0.0);
      float ar = uRes.x / uRes.y;
      for (int i = 0; i < ${bloomN}; i++) {
        float a = float(i) * 6.2831853 / float(${bloomN});
        vec2 d = vec2(cos(a) / ar, sin(a));
        bl += max(texture2D(tScene, uv + d * px * 8.0).rgb - 0.70, 0.0);
        bl += 0.55 * max(texture2D(tScene, uv + d * px * 24.0).rgb - 0.70, 0.0);
      }
      bl /= float(${bloomN}) * 1.55;
      col += bl * uBloom * (0.72 + 0.28 * (1.0 - uNight));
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
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: hf ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: true, stencilBuffer: false
    });
    this.target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this.uniforms = {
      tScene: { value: this.target.texture },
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
      fragmentShader: makeFrag(touch ? 5 : 8, touch ? 9 : 16),
      depthTest: false, depthWrite: false
    });
    this.scene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.hdr = hf;
  }

  /** 按画布像素尺寸（含 pixelRatio）重建渲染目标 */
  setSize(w, h) {
    const dpr = this.renderer.getPixelRatio();
    const tw = Math.max(4, Math.round(w * dpr)), th = Math.max(4, Math.round(h * dpr));
    this.target.setSize(tw, th);
    this.uniforms.uRes.value.set(tw, th);
  }

  /** 主通道：scene → HDR target → 后期合成到画布 */
  render(scene, camera, p) {
    const r = this.renderer, u = this.uniforms;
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
    r.setRenderTarget(null);
    r.render(this.scene, this.cam);
    this.stats.msPost = +(performance.now() - _t1).toFixed(1);
  }
}
