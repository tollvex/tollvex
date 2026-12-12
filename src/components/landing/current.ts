/**
 * The current: thousands of particles that flow behind the whole page, bend around everything written
 * on it and run along the section dividers. They are never drawn one by one. Each leaves ink in a small
 * texture, a pixel per dot, and the page shows that texture as the same halftone the scenes use.
 */

const VERT = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

// Page geometry, shared by the simulation and the picture. Positions are CSS pixels from the top left
// of the window. solid.r is where content sits, solid.g the same thing with a wide soft edge.
const PAGE = `#version 300 es
precision highp float;
uniform vec2 view,doc;uniform float t,dt,scroll;uniform sampler2D solid;
uniform vec4 gates[4];
vec2 wall(vec2 p){return texture(solid,(p+vec2(0.,scroll))/doc).rg;}
// The stream function. Its level lines are the paths; the ones around zero are the rivers.
float span(){return clamp(view.x*.24,150.,330.);}
float stream(vec2 p){
  vec2 q=(p+vec2(0.,scroll))/span();
  return sin(q.x*.8+sin(q.y*1.05+t*.13)*1.4+t*.08)+sin(q.y*1.2-t*.1+sin(q.x*.75-t*.07)*1.5)+.35*sin(q.x*1.7-q.y*1.4+t*.16);
}
// A phone has little empty room, so its rivers are wider.
float river(vec2 p){float f=stream(p);return exp(-f*f*mix(.28,.95,smoothstep(500.,1100.,view.x)));}
float strand(float x,float y,float id){return sin(x*.021-t*1.5+id)*(.72+.28*sin(x*.006+t*.5));}
`;

const MOVE = `${PAGE}
uniform float seedT;uniform vec4 hand;uniform vec4 ring;
layout(location=0) in vec4 a;layout(location=1) in vec2 b;
out vec4 va;out vec2 vb;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float path(vec2 p){return stream(p)*(1.-wall(p).g);}
void main(){
  vec2 p=a.xy,v=a.zw;float life=b.x-dt,seed=b.y;
  if(life<=0.){
    p=vec2(hash(vec2(seed*913.,seedT)),hash(vec2(seedT,seed*577.)))*(view+80.)-40.;
    v=vec2(0);life=3.+6.*hash(vec2(seed*71.,seedT+3.));
  }
  float e=5.,f=path(p);
  vec2 g=vec2(path(p+vec2(e,0))-f,path(p+vec2(0,e))-f)/e;
  // along the stream, and slightly towards the nearest thread, which is what gathers the particles into silk
  float steep=length(g)*span();
  vec2 n=g/(length(g)+1e-5);
  vec2 want=(vec2(n.y,-n.x)*(55.+50.*seed)-n*sin(f*span()*.085)*15.)*smoothstep(0.,.35,steep);
  for(int i=0;i<4;i++){
    vec4 d=gates[i];if(d.y<=0.)continue;
    float y=p.y-d.x,w=exp(-y*y/3600.)*d.y*step(d.z,.5),s=seed<.5?-1.:1.;
    want=mix(want,vec2(s*150.,(s*strand(p.x,0.,d.w)*26.-y)*4.),w*.8);
  }
  vec2 m=p-hand.xy;float r=length(m)+.001;
  want+=(vec2(-m.y,m.x)/r*260.-m/r*60.)*exp(-r*r/16000.)*hand.z;
  vec2 c=p-ring.xy;float q=length(c)+.001,k=q-ring.z*620.;
  want+=c/q*900.*exp(-k*k/1400.)*ring.w;
  v+=(want-v)*(1.-exp(-dt*4.5));
  p+=v*dt;
  // the page moved under the particles
  p.y-=seedT>0.?hand.w:0.;
  p=mod(p+40.,view+80.)-40.;
  va=vec4(p,v);vb=vec2(life,seed);
  gl_Position=vec4(0);
}`;

const NOTHING = `#version 300 es
precision highp float;out vec4 o;void main(){o=vec4(0);}`;

const INK_V = `#version 300 es
precision highp float;
layout(location=0) in vec4 a;layout(location=1) in vec2 b;
uniform vec2 view;uniform float cell;out float s;
void main(){s=smoothstep(0.,1.2,b.x)*smoothstep(100.,2200.,dot(a.zw,a.zw));gl_Position=vec4(a.x/view.x*2.-1.,1.-a.y/view.y*2.,0.,1.);gl_PointSize=3.5;}`;

const INK_F = `#version 300 es
precision highp float;in float s;uniform float gain;out vec4 o;
void main(){vec2 d=gl_PointCoord*2.-1.;o=vec4(s*gain*exp(-dot(d,d)*2.2));}`;

const FADE = `#version 300 es
precision highp float;uniform sampler2D ink;uniform vec2 grid;uniform float keep,shift;out vec4 o;
void main(){vec2 uv=(gl_FragCoord.xy+vec2(0.,-shift))/grid;o=texture(ink,uv)*keep*step(0.,uv.y)*step(uv.y,1.);}`;

const PICTURE = `${PAGE}
uniform sampler2D ink;uniform float cell,on;uniform vec4 ring;out vec4 o;
vec3 INK=vec3(.035,.04,.12),BLUE=vec3(.10,.085,.88),SKY=vec3(.42,.47,.98);
void main(){
  vec2 id=gl_FragCoord.xy-.5,p=(id+.5)*cell;p.y=view.y-p.y;
  float d=texelFetch(ink,ivec2(id),0).r;
  vec2 at=wall(p);
  float a=smoothstep(.06,1.7,d*river(p))*.56;
  a*=1.-smoothstep(.1,mix(.55,.36,smoothstep(500.,1100.,view.x)),at.g);
  vec3 c=mix(SKY,BLUE,smoothstep(.08,.5,a));
  float x=p.x-view.x*.5,X=abs(x)/(view.x*.5);
  for(int i=0;i<4;i++){
    vec4 g=gates[i];float y=p.y-g.x;if(g.y<=0.||abs(y)>74.)continue;
    // a divider opens from the middle as it scrolls into view and thins out towards the sides
    float open=smoothstep(g.y*1.25,g.y*1.25-.4,X),b=0.;vec3 bc=BLUE;
    if(g.z<.5){
      // two entangled strands
      float s=strand(p.x,0.,g.w),z=cos(p.x*.021-t*1.5+g.w),A=30.*open;
      float one=exp(-pow((y-s*A)/(5.5+2.5*z),2.)),two=exp(-pow((y+s*A)/(5.5-2.5*z),2.));
      float rung=step(mod(floor(p.x/cell),5.),.5)*step(abs(y),abs(s)*A)*.3;
      float front=z>0.?one:two,back=z>0.?two:one;
      b=max(front*1.15,max(back*.6,rung));
      bc=front>.35?mix(BLUE,INK,.35*abs(z)):SKY;
    }else if(g.z<1.5){
      // two swells running against each other, each a crest that thins out below
      float lift=mix(26.,0.,open);
      float y1=-24.+lift+13.*sin(p.x*.013+t*.9+g.w)+6.*sin(p.x*.034-t*1.3);
      float y2=2.+lift+15.*sin(p.x*.011-t*1.1+g.w)+6.*sin(p.x*.029+t*1.6);
      float back=smoothstep(-4.,2.,y-y1)*exp(-max(y-y1,0.)/17.)*.5,front=smoothstep(-4.,2.,y-y2)*exp(-max(y-y2,0.)/15.)*1.15;
      b=y>y2-4.?max(front,back*.3):back;
      bc=front>.12?mix(BLUE,INK,.4*smoothstep(.6,1.1,front)):SKY;
    }else{
      // a wave packet running back and forth
      float mid=sin(t*.55+g.w)*.62*view.x*.5,u=(x-mid)/min(view.x*.22,210.);
      float env=exp(-u*u),s=sin(x*.07-t*4.5)*env*44.;
      float line=exp(-pow((y-s)/5.5,2.)),fill=step(0.,y*sign(s))*step(abs(y),abs(s))*.42;
      b=max(line*(.45+.7*env),fill);
      bc=mix(SKY,mix(BLUE,INK,.25),smoothstep(.1,.8,env));
    }
    b*=open;
    a*=1.-.9*open*exp(-y*y/2400.);
    if(b>a){a=b;c=bc;}
  }
  float k=length(p-ring.xy)-ring.z*620.;
  a+=.55*exp(-k*k/500.)*ring.w;
  a*=1.-smoothstep(.08,.5,at.r);
  a*=on;
  o=vec4(c*min(a,1.),min(a,1.));
}`;

const DOTS = `#version 300 es
precision highp float;uniform sampler2D ink;uniform float px;out vec4 o;
void main(){
  vec2 g=gl_FragCoord.xy/px;vec4 c=texelFetch(ink,ivec2(g),0);
  if(c.a<.012){o=vec4(0);return;}
  float r=sqrt(c.a)*.6,q=length(fract(g)-.5),aa=.75/px,m=smoothstep(r+aa,r-aa,q);
  o=vec4(c.rgb/c.a*m,m);
}`;

type Rect = { x: number; y: number; w: number; h: number; kind?: string };
type Gate = { y: number; kind: number };

const TILE = 10;

/** Everything on the page the current has to flow around, and the dividers it runs along. */
function survey() {
  const top = window.scrollY;
  const rects: Rect[] = [];
  const add = (r: DOMRect, pad: number, kind?: string) => {
    if (r.width > 1 && r.height > 1) rects.push({ x: r.left - pad, y: r.top + top - pad, w: r.width + pad * 2, h: r.height + pad * 2, kind });
  };
  const range = document.createRange();
  for (const root of document.querySelectorAll("main, footer")) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const n = walk.currentNode;
      if (!n.nodeValue?.trim() || n.parentElement?.closest("script,style,[data-solid]")) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(r, 9);
    }
    for (const el of root.querySelectorAll("input,textarea,select,button,pre,table,img,svg,.prose-doc,[class*=rounded],[data-solid]")) {
      const kind = (el as HTMLElement).dataset.solid;
      add(el.getBoundingClientRect(), kind ? 0 : 8, kind);
    }
  }
  const gates: Gate[] = [...document.querySelectorAll<HTMLElement>("[data-gate]")].map((el) => {
    const r = el.getBoundingClientRect();
    return { y: r.top + top + r.height / 2, kind: Number(el.dataset.gate) };
  });
  return { rects, gates };
}

function blur(src: Float32Array, w: number, h: number, r: number) {
  const out = new Float32Array(src.length);
  const n = r * 2 + 1;
  const pass = (from: Float32Array, to: Float32Array, len: number, lines: number, step: number, jump: number) => {
    for (let l = 0; l < lines; l++) {
      const o = l * jump;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[o + Math.max(0, Math.min(len - 1, i)) * step];
      for (let i = 0; i < len; i++) {
        to[o + i * step] = sum / n;
        sum += from[o + Math.min(len - 1, i + r + 1) * step] - from[o + Math.max(0, i - r) * step];
      }
    }
  };
  pass(src, out, w, h, 1, w);
  pass(out, src, h, w, w, 1);
  return src;
}

/** Content as a picture, one pixel per tile. */
function paint(rects: Rect[], docW: number, docH: number, maxRows: number) {
  const w = Math.max(2, Math.ceil(docW / TILE));
  const h = Math.max(2, Math.min(maxRows, Math.ceil(docH / TILE)));
  const sx = w / docW;
  const sy = h / docH;
  const m = new Float32Array(w * h);
  for (const r of rects) {
    const x1 = Math.min(w, Math.ceil((r.x + r.w) * sx));
    const y1 = Math.min(h, Math.ceil((r.y + r.h) * sy));
    for (let y = Math.max(0, Math.floor(r.y * sy)); y < y1; y++)
      for (let x = Math.max(0, Math.floor(r.x * sx)); x < x1; x++) {
        const u = ((x + 0.5) / sx - r.x) / r.w - 0.5;
        const v = ((y + 0.5) / sy - r.y) / r.h - 0.5;
        let k = 1;
        if (r.kind === "round") k = u * u + v * v < 0.25 ? 1 : 0;
        // scenes that span the page fade in and out of the current
        if (r.kind === "soft") k = Math.max(0, Math.min(1, ((0.5 - Math.abs(v)) * r.h) / 150 + 0.1 * Math.sin(x * 0.35)));
        m[y * w + x] = Math.max(m[y * w + x], k);
      }
  }
  const near = blur(m, w, h, 1);
  const wide = blur(blur(near.slice(), w, h, 2), w, h, 2);
  const px = new Uint8Array(w * h * 2);
  for (let i = 0; i < near.length; i++) {
    px[i * 2] = near[i] * 255;
    px[i * 2 + 1] = wide[i] * 255;
  }
  return { w, h, px };
}

/** Starts the current on a window-sized canvas. Returns null when the browser cannot run it. */
export function runCurrent(canvas: HTMLCanvasElement, delay: number) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;
  const link = (vert: string, frag: string, out?: string[]) => {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vert],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    if (out) gl.transformFeedbackVaryings(p, out, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    const at = new Map<string, WebGLUniformLocation | null>();
    return {
      p,
      u: (n: string) => {
        if (!at.has(n)) at.set(n, gl.getUniformLocation(p, n));
        return at.get(n)!;
      },
    };
  };
  const move = link(MOVE, NOTHING, ["va", "vb"]);
  const ink = link(INK_V, INK_F);
  const fade = link(VERT, FADE);
  const picture = link(VERT, PICTURE);
  const dots = link(VERT, DOTS);
  const programs = [move, ink, fade, picture, dots];
  const parallel = gl.getExtension("KHR_parallel_shader_compile");

  const small = window.innerWidth < 640;
  const cell = small ? 5 : 6;
  const MAX = 15000;
  const start = new Float32Array(MAX * 6);
  for (let i = 0; i < MAX; i++) {
    start[i * 6 + 4] = -1 + Math.random() * 0.5;
    start[i * 6 + 5] = Math.random();
  }
  const sets = [0, 1].map(() => {
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, start, gl.DYNAMIC_COPY);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
    return { vao, buf };
  });
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  const feedback = gl.createTransformFeedback();
  const target = () => ({ tex: gl.createTexture(), fbo: gl.createFramebuffer() });
  const trail = [target(), target()];
  const page = target();
  const solid = gl.createTexture();
  const maxRows = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));

  let W = 0;
  let H = 0;
  let dpr = 1;
  let cols = 0;
  let rows = 0;
  let count = 0;
  let doc = [1, 1];
  let gates: Gate[] = [];
  let raf = 0;
  let last = 0;
  let born = 0;
  let clock = 0;
  let scroll = window.scrollY;
  let flip = 0;
  let cur = 0;
  let ready = false;
  let dead = false;
  let slow = 0;
  let timer = 0;
  const hand = { x: -999, y: -999, tx: -999, ty: -999, on: 0, want: 0 };
  const ring = { x: 0, y: 0, age: 9 };

  const shape = (tex: WebGLTexture, fbo: WebGLFramebuffer, float: boolean) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, float ? gl.RGBA16F : gl.RGBA8, cols, rows, 0, gl.RGBA, float ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };

  const measure = () => {
    if (dead) return;
    const { rects, gates: found } = survey();
    doc = [W || 1, Math.max(document.documentElement.scrollHeight, H, 1)];
    gates = found;
    const m = paint(rects, doc[0], doc[1], maxRows);
    gl.bindTexture(gl.TEXTURE_2D, solid);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, m.w, m.h, 0, gl.RG, gl.UNSIGNED_BYTE, m.px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const later = (ms = 160) => {
    clearTimeout(timer);
    timer = window.setTimeout(measure, ms);
  };

  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const changed = w !== W || h !== H;
    W = w;
    H = h;
    const want = Math.min(window.devicePixelRatio || 1, slow > 1 ? 1 : 2);
    if (!changed && want === dpr && cols) return;
    dpr = want;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    cols = Math.ceil(W / cell);
    rows = Math.ceil(H / cell);
    count = Math.min(MAX, Math.round((W * H) / (small ? 62 : 95))) >> (slow > 0 ? 1 : 0);
    for (const x of trail) shape(x.tex, x.fbo, true);
    shape(page.tex, page.fbo, false);
    later(0);
  };

  const common = (g: typeof move, dt: number) => {
    gl.useProgram(g.p);
    gl.uniform2f(g.u("view"), W, H);
    gl.uniform2f(g.u("doc"), doc[0], doc[1]);
    gl.uniform1f(g.u("t"), clock);
    gl.uniform1f(g.u("dt"), dt);
    gl.uniform1f(g.u("scroll"), scroll);
    gl.uniform1f(g.u("cell"), cell);
    gl.uniform4f(g.u("ring"), ring.x, ring.y, ring.age, Math.max(0, 1 - ring.age / 1.5));
    const list = new Float32Array(16);
    let n = 0;
    gates.forEach((d, i) => {
      const y = d.y - scroll;
      if (n > 3 || y < -90 || y > H + 90) return;
      const k = Math.max(0, Math.min(1, (H - y) / (window.innerHeight * 0.38)));
      list.set([y, k * k * (3 - 2 * k), d.kind, i * 1.7], n++ * 4);
    });
    gl.uniform4fv(g.u("gates"), list);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, solid);
    gl.uniform1i(g.u("solid"), 1);
    gl.activeTexture(gl.TEXTURE0);
  };

  const step = (dt: number, moved: number) => {
    const f = dt * 60;
    // move
    common(move, dt);
    gl.uniform1f(move.u("seedT"), (clock * 7.3) % 997);
    gl.uniform4f(move.u("hand"), hand.x, hand.y, hand.on, moved);
    gl.bindVertexArray(sets[cur].vao);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, sets[1 - cur].buf);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    cur = 1 - cur;
    // let the old ink dry, moved along with the page
    gl.viewport(0, 0, cols, rows);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, trail[1 - flip].fbo);
    gl.useProgram(fade.p);
    gl.bindTexture(gl.TEXTURE_2D, trail[flip].tex);
    gl.uniform2f(fade.u("grid"), cols, rows);
    gl.uniform1f(fade.u("keep"), Math.pow(0.95, f));
    gl.uniform1f(fade.u("shift"), moved / cell);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    flip = 1 - flip;
    // leave new ink
    gl.useProgram(ink.p);
    gl.uniform2f(ink.u("view"), cols * cell, rows * cell);
    gl.uniform1f(ink.u("gain"), 0.03 * f * (slow > 0 ? 1.8 : 1));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(sets[cur].vao);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  };

  const show = () => {
    gl.viewport(0, 0, cols, rows);
    gl.bindFramebuffer(gl.FRAMEBUFFER, page.fbo);
    common(picture, 0);
    gl.uniform2f(picture.u("view"), W, rows * cell);
    gl.bindTexture(gl.TEXTURE_2D, trail[flip].tex);
    gl.uniform1i(picture.u("ink"), 0);
    gl.uniform1f(picture.u("on"), Math.max(0, Math.min(1, (born - delay) / 1.2)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(dots.p);
    gl.bindTexture(gl.TEXTURE_2D, page.tex);
    gl.uniform1f(dots.u("px"), cell * dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  let late = 0;
  const loop = (now: number) => {
    raf = 0;
    if (dead || document.hidden) return;
    raf = requestAnimationFrame(loop);
    if (!ready) {
      if (parallel && !programs.every((x) => gl.getProgramParameter(x.p, parallel.COMPLETION_STATUS_KHR))) return;
      if (!programs.every((x) => gl.getProgramParameter(x.p, gl.LINK_STATUS))) {
        stop();
        return;
      }
      ready = true;
      last = now;
      resize();
      measure();
      document.documentElement.dataset.current = "1";
      return;
    }
    // sixty frames a second are plenty, also on faster screens
    if (now - last < 13) return;
    const real = now - last;
    last = now;
    const dt = Math.min(real / 1000, 1 / 30);
    born += dt;
    clock += dt;
    // a machine that cannot keep up gets fewer particles, then fewer pixels
    if (born > 3 && slow < 2) {
      late = Math.max(0, late + (real > 25 ? 1 : -1));
      if (late > 45) {
        late = 0;
        slow++;
        count = 0;
        cols = 0;
        resize();
      }
    }
    const y = window.scrollY;
    const moved = y - scroll;
    scroll = y;
    const k = 1 - Math.exp(-dt * 9);
    if (hand.on < 0.02) {
      hand.x = hand.tx;
      hand.y = hand.ty;
    }
    hand.x += (hand.tx - hand.x) * k;
    hand.y += (hand.ty - hand.y) * k;
    hand.on += (hand.want - hand.on) * k;
    ring.age = Math.min(9, ring.age + dt);
    step(dt, moved);
    show();
  };
  const wake = () => {
    if (raf || dead || document.hidden) return;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  };

  const point = (e: PointerEvent) => {
    hand.tx = e.clientX;
    hand.ty = e.clientY;
    hand.want = 1;
  };
  const press = (e: PointerEvent) => {
    point(e);
    ring.x = e.clientX;
    ring.y = e.clientY;
    ring.age = 0;
    later(600);
  };
  const leave = () => void (hand.want = 0);
  const lift = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") leave();
  };
  const own = new ResizeObserver(resize);
  own.observe(canvas);
  const body = new ResizeObserver(() => ready && later());
  body.observe(document.body);
  const on = { passive: true } as const;
  window.addEventListener("pointermove", point, on);
  window.addEventListener("pointerdown", press, on);
  window.addEventListener("pointerup", lift, on);
  window.addEventListener("pointercancel", lift, on);
  document.documentElement.addEventListener("pointerleave", leave, on);
  document.addEventListener("visibilitychange", wake);
  wake();

  function stop() {
    dead = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    own.disconnect();
    body.disconnect();
    window.removeEventListener("pointermove", point);
    window.removeEventListener("pointerdown", press);
    window.removeEventListener("pointerup", lift);
    window.removeEventListener("pointercancel", lift);
    document.documentElement.removeEventListener("pointerleave", leave);
    document.removeEventListener("visibilitychange", wake);
    delete document.documentElement.dataset.current;
    for (const x of programs) gl!.deleteProgram(x.p);
    for (const x of sets) {
      gl!.deleteVertexArray(x.vao);
      gl!.deleteBuffer(x.buf);
    }
    for (const x of [...trail, page]) {
      gl!.deleteTexture(x.tex);
      gl!.deleteFramebuffer(x.fbo);
    }
    gl!.deleteTexture(solid);
    gl!.deleteTransformFeedback(feedback);
  }
  return { stop, measure: later };
}
