/**
 * Halftone renderer. A scene (a GLSL function) is ray marched into a tiny texture, a few pixels per
 * dot, and a second pass draws that texture as a grid of round dots whose size is the darkness of the
 * cell. The expensive part therefore runs on thousands of pixels, not millions.
 */

export type Frame = {
  /** Seconds since the scene first became visible. */
  t: number;
  /** Free values for the scene, read as u.x, u.y, u.z, u.w. */
  u: [number, number, number, number];
  /** 0..1: how much of the picture has been revealed, from the bottom up. */
  reveal: number;
};

export type DotOptions = {
  scene: string;
  /** Distance between dots in CSS pixels. */
  cell: number;
  /** Size of the faint dots where the scene is empty, 0 for none. */
  base?: number;
  /** Called before every frame to set the uniforms. */
  onFrame?: (f: Frame) => void;
  still?: boolean;
};

const VERT = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 res;uniform float t;uniform vec4 u;uniform vec2 mouse;
out vec4 o;
`;

const DOTS = `#version 300 es
precision highp float;
uniform sampler2D tex;uniform vec2 px;uniform float cell,base,reveal;uniform vec3 blob;
out vec4 o;
float hash(float n){return fract(sin(n*91.7)*4375.5);}
void main(){
  vec2 grid=gl_FragCoord.xy/cell,id=floor(grid),n=floor(px/cell);
  vec4 c=texture(tex,(id+.5)/(px/cell));
  float y=id.y/n.y,edge=reveal*1.35-.1*hash(id.x);
  float shown=smoothstep(edge,edge-.16,y);
  // columns still falling into place
  float streak=step(y,edge+.28)*step(edge,y)*step(.45,hash(id.x+floor(y*9.)*.37))*.22*(1.-step(.999,reveal));
  float a=c.a*shown+c.a*streak;
  vec2 d=(id+.5)*cell-blob.xy;
  a+=a*blob.z*1.5*smoothstep(cell*9.,cell*2.,length(d));
  float r=max(sqrt(clamp(a,0.,2.2))*.62,base);
  float q=length(fract(grid)-.5);
  float aa=.75/cell;
  float m=smoothstep(r+aa,r-aa,q);
  vec3 rgb=a>.012?c.rgb/max(c.a,.001):vec3(.62,.64,.76);
  float alpha=m*(a>.012?1.:.55);
  if(r<=0.||(a<=.012&&base<=0.))alpha=0.;
  o=vec4(clamp(rgb,0.,1.)*alpha,alpha);
}`;

function program(gl: WebGL2RenderingContext, frag: string) {
  const p = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, frag],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return p;
}

/** Runs a scene on a canvas while it is on screen. Returns a function that stops it. */
export function runDots(canvas: HTMLCanvasElement, opts: DotOptions): () => void {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, powerPreference: "high-performance" });
  if (!gl) return () => {};
  const SS = 2;
  const frag = HEAD + opts.scene;
  const scene = program(gl, frag);
  const dots = program(gl, DOTS);
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  let cols = 0;
  let rows = 0;
  let cell = opts.cell;
  let raf = 0;
  let start = 0;
  let last = 0;
  let visible = false;
  let linked = false;
  let dead = false;
  const target = { x: -9999, y: -9999, on: 0 };
  const blob = { x: -9999, y: -9999, on: 0 };
  const frame: Frame = { t: 0, u: [0, 0, 0, 0], reveal: 1 };

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    cell = opts.cell * dpr;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    cols = Math.ceil(w / cell) * SS;
    rows = Math.ceil(h / cell) * SS;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (opts.still && linked) draw();
  };

  const draw = () => {
    const w = canvas.width;
    const h = canvas.height;
    const U = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, cols, rows);
    gl.useProgram(scene);
    // The texture covers whole cells, so its size in canvas pixels is slightly larger than the canvas.
    const sx = (cols / SS) * cell;
    const sy = (rows / SS) * cell;
    gl.uniform2f(U(scene, "res"), cols * (w / sx), rows * (h / sy));
    gl.uniform1f(U(scene, "t"), frame.t);
    gl.uniform4f(U(scene, "u"), ...frame.u);
    gl.uniform2f(U(scene, "mouse"), (blob.x / w) * 2 - 1, (blob.y / h) * 2 - 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(dots);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform2f(U(dots, "px"), sx, sy);
    gl.uniform1f(U(dots, "cell"), cell);
    gl.uniform1f(U(dots, "base"), opts.base ?? 0);
    gl.uniform1f(U(dots, "reveal"), frame.reveal);
    gl.uniform3f(U(dots, "blob"), blob.x, blob.y, blob.on);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const loop = (now: number) => {
    raf = 0;
    if (dead || !visible || document.hidden) return;
    raf = requestAnimationFrame(loop);
    if (!linked) {
      if (parallel && !gl.getProgramParameter(scene, parallel.COMPLETION_STATUS_KHR)) return;
      if (!gl.getProgramParameter(scene, gl.LINK_STATUS) || !gl.getProgramParameter(dots, gl.LINK_STATUS)) {
        dead = true;
        return;
      }
      linked = true;
      start = last = now;
      resize();
      canvas.dataset.ready = "1";
    }
    // A hidden tab or an off-screen canvas pauses the clock instead of skipping ahead.
    const dt = Math.min(now - last, 100);
    start += now - last - dt;
    last = now;
    frame.t = (now - start) / 1000;
    const k = 1 - Math.exp(-dt / 110);
    if (blob.x < -9000) {
      blob.x = target.x;
      blob.y = target.y;
    }
    blob.x += (target.x - blob.x) * k;
    blob.y += (target.y - blob.y) * k;
    blob.on += (target.on - blob.on) * k;
    opts.onFrame?.(frame);
    draw();
    if (opts.still) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  const wake = () => {
    if (!raf && visible && !document.hidden && !dead && !(opts.still && linked)) {
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  const move = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const s = canvas.width / r.width;
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    target.on = x >= 0 && y >= 0 && x <= r.width && y <= r.height ? 1 : 0;
    if (target.on) {
      target.x = x * s;
      target.y = canvas.height - y * s;
    }
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  const io = new IntersectionObserver(
    ([e]) => {
      visible = e.isIntersecting;
      wake();
    },
    { rootMargin: "80px" },
  );
  io.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  if (!opts.still) window.addEventListener("pointermove", move, { passive: true });

  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    io.disconnect();
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("pointermove", move);
    gl.deleteProgram(scene);
    gl.deleteProgram(dots);
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
  };
}
