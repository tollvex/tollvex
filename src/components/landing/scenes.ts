/**
 * The landing page's scenes, as GLSL for dots.ts. Each writes a premultiplied colour whose alpha is the
 * darkness of the cell: 0 is empty paper, 1 is a full dot.
 */

const LIB = `
#define PI 3.14159265
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
float box(vec3 p,vec3 b){vec3 q=abs(p)-b;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.);}
float cyl(vec3 p,float r,float h){vec2 d=abs(vec2(length(p.xz),p.y))-vec2(r,h);return min(max(d.x,d.y),0.)+length(max(d,0.));}
float cylz(vec3 p,float r,float h){return cyl(p.xzy,r,h);}
float torus(vec3 p,float R,float r){return length(vec2(length(p.xz)-R,p.y))-r;}
// The logo: two quarter rings, open like a gate, around a dot. Extruded along z, outer radius 1.
float gate2(vec2 p,float a){
  p=rot(a)*p;if(p.x+p.y<0.)p=-p;
  float r=length(p),ring=abs(r-.76)-.24;
  return max(ring,max(-p.x,-p.y));
}
float extrude(float d,float z,float h){vec2 w=vec2(d,abs(z)-h);return min(max(w.x,w.y),0.)+length(max(w,0.));}
float mark(vec3 p,float h,float a){return min(extrude(gate2(p.xy,a),p.z,h),length(p)-.32)-.015;}
vec3 INK=vec3(.035,.04,.12),BLUE=vec3(.10,.085,.88),SKY=vec3(.42,.47,.98);
`;

const MARCH = (steps: number, far: number, eps = "0.004") => `
vec2 march(vec3 ro,vec3 rd){float d=.02;for(int i=0;i<${steps};i++){vec2 h=map(ro+rd*d);if(h.x<${eps}*(1.+d*.3))return vec2(d,h.y);d+=h.x;if(d>${far.toFixed(1)})break;}return vec2(-1.);}
vec3 normal(vec3 p){vec2 e=vec2(.004,0);return normalize(vec3(map(p+e.xyy).x-map(p-e.xyy).x,map(p+e.yxy).x-map(p-e.yxy).x,map(p+e.yyx).x-map(p-e.yyx).x));}
`;

const CHANDELIER = `float fridge(vec3 p){
  // the gold chandelier of a quantum computer: plates on rods, narrowing to the chip
  p.xz=rot(t*.22)*p.xz;
  float d=cyl(p-vec3(0,1.35,0),1.02,.06);
  d=min(d,cyl(p-vec3(0,.78,0),.92,.05));
  d=min(d,cyl(p-vec3(0,.24,0),.76,.05));
  d=min(d,cyl(p-vec3(0,-.26,0),.6,.045));
  d=min(d,cyl(p-vec3(0,-.7,0),.44,.045));
  d=min(d,cyl(p-vec3(0,-1.14,0),.2,.3));
  float n=6.,a=atan(p.z,p.x),s=2.*PI/n;a=mod(a+s*.5,s)-s*.5;
  vec3 q=vec3(cos(a)*length(p.xz),p.y,sin(a)*length(p.xz));
  float R=mix(.36,.86,smoothstep(-.8,1.3,p.y));
  d=min(d,max(length(q.xz-vec2(R,0))-.045,max(q.y-1.35,-.7-q.y)));
  d=min(d,max(length(q.xz-vec2(R*.45,0))-.03,max(q.y-1.35,-.9-q.y)));
  return d;
}
`;

/** u.x: seconds into the flight, u.y: how far the page is scrolled (0..1). */
export const HERO = `${LIB}
float gPort;vec3 gA,gB,gC;
float sea(vec2 p){
  // two sources, one interference pattern
  float a=length(p-vec2(-5.,-9.)),b=length(p-vec2(6.,-8.));
  float w=sin(a*1.9-t*.9)+sin(b*1.9-t*.9);
  return -1.75-1.75*gPort+.17*w+.32*sin(p.x*.33+1.)*cos(p.y*.27);
}
${CHANDELIER}float key(vec3 p){
  p.xz=rot(.55+.25*sin(t*.5))*p.xz;p.xy=rot(.62)*p.xy;
  float d=mark((p-vec3(0,1.05,0))/.9,.17,-.785)*.9;
  d=min(d,box(p-vec3(0,.3,0),vec3(.5,.09,.14))-.02);
  d=min(d,box(p-vec3(0,-.95,0),vec3(.125,1.2,.125))-.02);
  d=min(d,box(p-vec3(.34,-1.92,0),vec3(.26,.13,.11))-.02);
  return min(d,box(p-vec3(.28,-1.46,0),vec3(.2,.11,.11))-.02);
}
float atom(vec3 p){
  p.xy=rot(.5)*p.xy;p.yz=rot(t*.5)*p.yz;
  float d=length(p)-.2;vec3 q=p;
  d=min(d,torus(q,.62,.05));q.xy=rot(1.05)*q.xy;d=min(d,torus(q,.62,.05));q.xy=rot(1.05)*q.xy;
  return min(d,torus(q,.62,.05));
}
float rings(vec3 p){
  // the gates the camera flies through
  if(p.z<6.||p.z>74.)return max(6.-p.z,p.z-74.)+1.;
  float i=floor(p.z/3.4);vec3 q=p;q.z=mod(p.z,3.4)-1.7;
  float a=i*1.1+t*(mod(i,2.)<.5?.9:-.9);
  return extrude(gate2(q.xy/3.4,a)*3.4,q.z,.28)-.04;
}
vec2 map(vec3 p){
  vec2 r=vec2((p.y-sea(p.xz))*.72,0.);float d;
  d=fridge(p-gA);if(d<r.x)r=vec2(d,1.);
  d=key(p-gB);if(d<r.x)r=vec2(d*.9,2.);
  d=atom(p-gC);if(d<r.x)r=vec2(d,3.);
  if(u.x<3.3){d=rings(p)*.8;if(d<r.x)r=vec2(d,4.);}
  return r;
}
${MARCH(96, 46)}
float shadow(vec3 ro,vec3 rd){float s=1.,d=.12;for(int i=0;i<18;i++){float h=min(min(fridge(ro+rd*d-gA),key(ro+rd*d-gB)),atom(ro+rd*d-gC));s=min(s,7.*h/d);d+=clamp(h,.08,.5);if(s<.01||d>7.)break;}return clamp(s,0.,1.);}
void main(){
  vec2 p=(gl_FragCoord.xy*2.-res)/res.y;float asp=res.x/res.y;
  gPort=smoothstep(1.5,.75,asp);
  float bob=.1*sin(t*.9);
  gA=mix(vec3(-min(asp,2.4)*2.02-.1,.55,-7.6),vec3(-3.,4.35,-24.),gPort)+vec3(0,bob,0);
  gB=mix(vec3(min(asp,2.4)*2.14,-.55,-7.4),vec3(3.3,5.1,-28.),gPort)+vec3(0,-bob*.7,0);
  gC=mix(vec3(min(asp,2.4)*3.3,3.0,-11.),vec3(0.,-30.,-9.),gPort)+vec3(0,bob*1.4,0);
  float k=clamp(u.x/3.,0.,1.),e=1.-pow(1.-k,2.7);
  vec3 ro=vec3(0,0,mix(62.,0.,e));ro.y+=u.y*1.2;ro.z-=u.y*1.6;
  vec3 rd=normalize(vec3(p,-mix(1.15,2.15,smoothstep(.35,1.,k))));
  rd.xy=rot((1.-e)*2.6)*rd.xy;
  rd.yz=rot(.05+.02*sin(t*.4))*rd.yz;
  rd.xz=rot(-mouse.x*.035*step(-1.5,mouse.x))*rd.xz;
  vec2 h=march(ro,rd);
  vec4 c=vec4(0);
  if(h.x>0.){
    vec3 q=ro+rd*h.x,n=normal(q),l=normalize(vec3(-.45,.8,.5));
    float dif=clamp(dot(n,l),0.,1.),fog=smoothstep(44.,9.,h.x),rim=pow(1.-max(dot(n,-rd),0.),3.);
    float sp=pow(max(dot(reflect(rd,n),l),0.),18.);
    if(h.y<.5){
      float sh=shadow(q+n*.02,l);
      float a=(1.-dif)*.62+(1.-sh)*.62;
      c=vec4(mix(SKY,BLUE,clamp((1.-sh)*1.1+a*.4,0.,1.)),a*1.2*smoothstep(28.,8.,h.x)*smoothstep(.25,.6,k));
    }else if(h.y<1.5)c=vec4(mix(SKY*.8+BLUE*.2,mix(INK,BLUE,.25),clamp(1.35-dif*1.35,0.,1.)),.3+.8*(1.-dif)-.5*sp);
    else if(h.y<2.5)c=vec4(mix(SKY,BLUE,clamp(1.35-dif,0.,1.)),.42+.7*(1.-dif)-.5*sp);
    else if(h.y<3.5)c=vec4(mix(BLUE,INK,.4),.3+.6*(1.-dif));
    else c=vec4(mix(SKY,mix(BLUE,INK,.35),clamp(1.15-dif,0.,1.)),(.25+.8*(1.-dif))*fog);
    c.a=clamp(c.a,h.y<.5?0.:.03,1.);
  }
  c.a*=smoothstep(0.,.5,u.x);
  // keep the paper clean behind the headline once the camera lands
  float quiet=smoothstep(1.,.6,length(p/mix(vec2(1.02,.74),vec2(.62,.56),gPort)-vec2(0.,mix(-.05,.02,gPort))))*smoothstep(.5,.95,k);
  c.a*=1.-.97*quiet;
  // the sea runs out in tongues instead of stopping at a line
  float shore=.86+.1*sin(p.x*3.1+t*.7)+.07*sin(p.x*7.3-t*1.1);
  c.a*=1.-smoothstep(shore-.22,min(shore+.08,.99),-p.y);
  o=vec4(c.rgb*c.a,c.a);
}`;

/** The logo as an object; the dot runs through the open gate. */
export const EMBLEM = `${LIB}
vec2 map(vec3 p){
  p.xz=rot(.75*sin(t*.45)+mouse.x*.25*step(-1.5,mouse.x))*p.xz;p.yz=rot(.35+.18*sin(t*.37))*p.yz;
  vec2 r=vec2(1e3,0);
  for(int i=0;i<3;i++){float f=float(i);vec3 q=p-vec3(0,0,(f-1.)*.62);
    float d=extrude(gate2(q.xy/1.28,t*(.5-.28*f)+f*.8)*1.28,q.z,.14)-.02;if(d<r.x)r=vec2(d,f);}
  vec3 b=p;float z=mod(t*.8,3.8)-1.9;b.z-=z;float d=length(b)-.36*smoothstep(1.9,1.5,abs(z));if(d<r.x)r=vec2(d,3.);
  return vec2(r.x*.85,r.y);
}
${MARCH(80, 12)}
void main(){
  vec2 p=(gl_FragCoord.xy*2.-res)/min(res.x,res.y);
  vec3 ro=vec3(0,0,5.2),rd=normalize(vec3(p,-2.55));vec2 h=march(ro,rd);vec4 c=vec4(0);
  if(h.x>0.){vec3 q=ro+rd*h.x,n=normal(q),l=normalize(vec3(-.5,.75,.6));float dif=clamp(dot(n,l),0.,1.),sp=pow(max(dot(reflect(rd,n),l),0.),16.);
    c=h.y>2.5?vec4(BLUE,.55+.6*(1.-dif)):vec4(mix(BLUE,INK,clamp(1.2-dif*.9,0.,1.)),.3+.85*(1.-dif)-.5*sp);c.a=clamp(c.a,.06,1.);}
  o=vec4(c.rgb*c.a,c.a);
}`;

/** Two coins that always land the same way up. u.x: spin angle, u.y: the bit, u.z: 0 spinning .. 1 settled. */
export const COINS = `${LIB}
float coin(vec3 p){
  p.xz=rot(u.x)*p.xz;
  float d=cylz(p,1.,.13)-.03,s=sign(p.z);vec2 q=vec2(p.x*s,p.y);
  float rim=abs(length(q)-.86)-.05;
  float zero=abs(length(q*vec2(1.5,1.))-.46)-.12;
  float one=min(box(vec3(q,0),vec3(.11,.52,1.)),box(vec3(q-vec2(-.15,.36),0),vec3(.13,.1,1.)));
  float g=min(u.y<.5?zero:one,rim);
  return max(d,-max(g,.11-abs(p.z)));
}
vec3 pose(vec3 p){p.y-=.06*sin(t*1.4)*(1.-u.z);p.yz=rot(.12)*p.yz;return p;}
vec2 map(vec3 p){p=pose(p);return vec2(min(coin(p-vec3(-1.3,0,0)),coin(p-vec3(1.3,0,0)))*.8,1.);}
${MARCH(80, 14)}
void main(){
  vec2 p=(gl_FragCoord.xy*2.-res)/min(res.x*.52,res.y);
  vec3 ro=vec3(0,0,6.5),rd=normalize(vec3(p,-3.9));vec2 h=march(ro,rd);vec4 c=vec4(0);
  if(h.x>0.){vec3 q=ro+rd*h.x,n=normal(q),l=normalize(vec3(-.4,.6,.8));float dif=clamp(dot(n,l),0.,1.);
    vec3 w=pose(q);w.x-=sign(w.x)*1.3;w.xz=rot(u.x)*w.xz;
    float deep=length(w.xy)<.95&&abs(w.z)<.145?1.:0.;
    float a=mix(.2+.8*(1.-dif),1.05,deep);
    c=vec4(mix(mix(INK,BLUE,.35),BLUE,u.z),clamp(a,.1,1.));}
  // what links the pair
  float w=exp(-abs(p.y-.16*sin(p.x*9.-t*5.))*26.)*smoothstep(.62,.2,abs(p.x))*(1.-u.z);
  if(h.x<0.)c=vec4(BLUE,w*.8);
  o=vec4(c.rgb*c.a,c.a);
}`;

const STEP = (body: string) => `${LIB}
${body}
${MARCH(80, 14)}
void main(){
  vec2 p=(gl_FragCoord.xy*2.-res)/min(res.x,res.y);
  vec3 ro=vec3(0,0,6.),rd=normalize(vec3(p,-3.));vec2 h=march(ro,rd);vec4 c=vec4(0);
  if(h.x>0.){vec3 q=ro+rd*h.x,n=normal(q),l=normalize(vec3(-.45,.7,.65));float dif=clamp(dot(n,l),0.,1.),sp=pow(max(dot(reflect(rd,n),l),0.),16.);
    vec3 on=mix(SKY,BLUE,clamp(1.3-dif,0.,1.));
    c=vec4(mix(INK,on,u.x),clamp(.34+.8*(1.-dif)-.45*sp,.08,1.));}
  o=vec4(c.rgb*c.a,c.a);
}`;

/** Steps: u.x tints the object blue while its step is active. */
export const STEP_KEY = STEP(`
vec2 map(vec3 p){
  p.xz=rot(.95*sin(t*.7))*p.xz;p.xy=rot(.5)*p.xy;
  float d=mark((p-vec3(0,.85,0))/.86,.2,-.785)*.86;
  d=min(d,box(p-vec3(0,.13,0),vec3(.48,.09,.15))-.02);
  d=min(d,box(p-vec3(0,-.85,0),vec3(.13,.92,.13))-.02);
  d=min(d,box(p-vec3(.34,-1.6,0),vec3(.26,.13,.12))-.02);
  return vec2(min(d,box(p-vec3(.28,-1.16,0),vec3(.2,.11,.12))-.02)*.85,1.);
}`);

export const STEP_PLUG = STEP(`
vec2 map(vec3 p){
  p.xy=rot(.62)*p.xy;p.yz=rot(.5+.15*sin(t*.6))*p.yz;p.xz=rot(.5*sin(t*.4))*p.xz;
  float g=.28+.26*cos(t*1.5);g*=g*2.6;
  vec3 a=p-vec3(0,.72+g,0),b=p+vec3(0,.72+g,0);
  float d=cyl(a,.56,.46)-.05;d=min(d,cyl(a-vec3(0,1.1,0),.14,.7));
  d=min(d,min(box(a-vec3(-.24,-.78,0),vec3(.075,.34,.12)),box(a-vec3(.24,-.78,0),vec3(.075,.34,.12))));
  float s=cyl(b,.56,.46)-.05;
  s=max(s,-min(box(b-vec3(-.24,.4,0),vec3(.11,.4,.16)),box(b-vec3(.24,.4,0),vec3(.11,.4,.16))));
  s=min(s,cyl(b+vec3(0,1.1,0),.14,.7));
  return vec2(min(d,s)*.8,1.);
}`);

export const STEP_GLOBE = STEP(`
vec2 map(vec3 p){
  p.xy=rot(.4)*p.xy;vec3 q=p;q.xz=rot(t*.5)*q.xz;
  float r=length(q),la=asin(clamp(q.y/max(r,.001),-1.,1.)),lo=atan(q.z,q.x);
  float grid=min(abs(mod(la+.26,.524)-.262)-0.,abs(mod(lo,.628)-.314)*cos(la));
  float d=abs(r-1.12)-.06;d=max(d,(grid-.085)*.9);d=min(d,r-.5);
  vec3 s=p;s.yz=rot(.35)*s.yz;d=min(d,torus(s,1.62,.06));
  float a=t*1.3;d=min(d,length(s-vec3(cos(a)*1.62,0,sin(a)*1.62))-.2);
  return vec2(d*.6,1.);
}`);

/** The quantum page: the chandelier on its own. */
export const FRIDGE = STEP(`
${CHANDELIER}
vec2 map(vec3 p){p.yz=rot(.16)*p.yz;return vec2(fridge(p-vec3(0,.02,0))*.85,1.);}`);

/** The footer: the gate standing in the sea of interference. */
export const HORIZON = `${LIB}
float sea(vec2 p){
  float a=length(p-vec2(0.,-9.)),b=length(p-vec2(9.,-16.));
  return .2*sin(a*1.35-t*.8)*smoothstep(0.,3.,a)+.16*sin(b*1.1-t*.6)+.5*sin(p.x*.21+.6)*sin(p.y*.17+t*.05);
}
float gate(vec3 p){p-=vec3(0,1.35+.08*sin(t*.5),-9.);p.xz=rot(.35*sin(t*.2))*p.xz;float d=extrude(gate2(p.xy/3.3,.0+.12*sin(t*.31))*3.3,p.z,.45)-.05;return min(d,length(p)-1.05);}
vec2 map(vec3 p){vec2 r=vec2((p.y-sea(p.xz))*.62,0);float d=gate(p)*.9;return d<r.x?vec2(d,1.):r;}
${MARCH(110, 60)}
float shadow(vec3 ro,vec3 rd){float s=1.,d=.15;for(int i=0;i<20;i++){float h=gate(ro+rd*d);s=min(s,5.*h/d);d+=clamp(h,.12,.8);if(s<.01||d>14.)break;}return clamp(s,0.,1.);}
void main(){
  vec2 p=(gl_FragCoord.xy*2.-res)/res.y;float wide=clamp(res.x/res.y,.8,2.6);
  vec3 ro=vec3(0,2.1,mix(9.5,3.4,smoothstep(.8,2.,wide))),rd=normalize(vec3(p.x,p.y-.06,-1.75));
  vec2 h=march(ro,rd);vec4 c=vec4(0);
  if(h.x>0.){
    vec3 q=ro+rd*h.x,n=normal(q),l=normalize(vec3(-.65,.55,-.35));float dif=clamp(dot(n,l),0.,1.);
    if(h.y<.5){float sh=shadow(q+n*.03,l);float a=pow(1.-dif,1.5)*1.25+(1.-sh)*.35;c=vec4(mix(SKY,BLUE,clamp(a*1.2,0.,1.)),a*smoothstep(48.,16.,h.x));}
    else{vec3 m=normalize(vec3(-.5,.6,.7));float d2=clamp(dot(n,m),0.,1.);c=vec4(mix(BLUE,INK,.15+.5*(1.-d2)),.5+.6*(1.-d2));}
    c.a=clamp(c.a,.02,1.);
  }
  c.a*=smoothstep(1.,.7,p.y);
  o=vec4(c.rgb*c.a,c.a);
}`;
