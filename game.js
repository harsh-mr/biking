import * as T from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
const $=id=>document.getElementById(id), {sin,cos,abs,min,max,PI,exp,pow,sqrt,floor}=Math,TAU=PI*2;
const clamp=(a,l,h)=>max(l,min(h,a)),mix=(a,b,t)=>a+(b-a)*t,sm=t=>(t=clamp(t,0,1),t*t*(3-2*t)),V=(...a)=>new T.Vector3(...a),C=a=>new T.Color(a)
let seed=710;function rand(){seed=Math.imul(seed,1664525)+1013904223|0;return (seed>>>0)/4294967296}
const scene=new T.Scene(),cam=new T.PerspectiveCamera(65,1,.036,2600);
const renderer=new T.WebGLRenderer({canvas:$('world'),antialias:true,alpha:false,powerPreference:'high-performance'});
renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap
const sun=new T.DirectionalLight(0xffedd0,2.25);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);Object.assign(sun.shadow.camera,{left:-14,right:14,top:14,bottom:-14,near:1,far:90});sun.shadow.normalBias=.015;sun.shadow.bias=-.00013;
const ambient=new T.HemisphereLight(0xe3f3ff,0x9b876b,1.68);scene.add(ambient,sun,sun.target);scene.fog=new T.FogExp2(0x9ebfd4,.00255)
const tex=new T.TextureLoader().load(skyline,()=>{$('loader').hidden=true});tex.colorSpace=T.SRGBColorSpace;tex.wrapS=T.MirroredRepeatWrapping;
const buffer=new T.WebGLRenderTarget(1,1,{samples:2})
const fx={frame:{value:buffer.texture},rush:{value:0},slide:{value:0},bars:{value:0}}
const sky=new T.Mesh(new T.SphereGeometry(2100,48,32),new T.ShaderMaterial({uniforms:{map:{value:tex}},side:T.BackSide,depthWrite:false,
vertexShader:'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
fragmentShader:`uniform sampler2D map;varying vec3 d;void main(){vec3 a=normalize(d);float angle=atan(a.x,-a.z);
float u=.5+.495*tanh(angle*.88);float v=.785+asin(a.y)/1.27;
vec3 c=texture2D(map,vec2(u,clamp(v,.001,.999))).rgb;c=mix(c,vec3(.075,.32,.72),smoothstep(.90,1.01,v));c=mix(c,vec3(.14,.26,.34),1.-smoothstep(-.12,.07,v));
vec3 normalSky=c*.89+vec3(.048,.07,.088);gl_FragColor=vec4(normalSky,1.);
#include <colorspace_fragment>
}`}));sky.renderOrder=-10;scene.add(sky)
const basic=c=>new T.MeshBasicMaterial({color:c}),mat=(c,m=0,r=.77)=>new T.MeshStandardMaterial({color:c,metalness:m,roughness:r})
const group=(parent=scene)=>{let g=new T.Group();parent.add(g);return g}
function mesh(g,geo,m,p=[0,0,0],shadow=true){let o=new T.Mesh(geo,m);o.position.set(...p);o.castShadow=shadow;o.receiveShadow=true;g.add(o);return o}
const cube=new T.BoxGeometry(1,1,1),orb=new T.SphereGeometry(1,16,12)
function box(g,m,p,sz){let o=mesh(g,cube,m,p);o.scale.set(...sz);return o}
function ball(g,m,p,sz){let o=mesh(g,orb,m,p);o.scale.set(...sz);return o}
const cylCache={}
function tube(g,m,a,b,r,r2=r,n=10){let v=V(...b).sub(V(...a)),key=[r,r2,n].join();let o=mesh(g,cylCache[key]??=new T.CylinderGeometry(r2,r,1,n),m,V(...a).addScaledVector(v,.5).toArray());o.scale.y=v.length();o.quaternion.setFromUnitVectors(V(0,1,0),v.normalize());return o}
function wire(g,m,pts,r){return mesh(g,new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p=>V(...p))),18,r,6),m)}
function texture(size,draw){let cv=document.createElement('canvas');cv.width=cv.height=size;draw(cv.getContext('2d'),size);let t=new T.CanvasTexture(cv);t.wrapS=t.wrapT=T.RepeatWrapping;t.anisotropy=min(8,renderer.capabilities.getMaxAnisotropy());return t}
const grit=texture(512,(ctx,n)=>{let pix=ctx.createImageData(n,n);let fields=[4,8,16,32,64,128,256].map(k=>[k,Float32Array.from({length:k*k},()=>rand()-.5)])
for(let i=0;i<n*n;i++){let x=i%n,y=i/n|0;let c=204+91*(rand()-.5);for(let [k,data] of fields){let a=x*k/n,b=y*k/n,u=a|0,v=b|0,f=sm(a-u),l=sm(b-v),s=v*k,t=(v+1)%k*k,j=(u+1)%k;c+=mix(mix(data[s+u],data[s+j],f),mix(data[t+u],data[t+j],f),l)*37}
pix.data.set([c,c,c,255],i*4)}ctx.putImageData(pix,0,0);for(let i=0;i<4400;i++){ctx.fillStyle=rand()<.45?'#34333355':'#ffffff85';ctx.fillRect(rand()*n,rand()*n,1+rand()*3,1+rand()*2)}})
const end=1560
function route(s){return 12*sin(s*.039)+32*sin(s*.014)-.8*sin(s*.088)}
function heading(s){return Math.atan((route(s+1)-route(s-1))*.5)}
function base(s){return -.304*s-5*sin(s*.038)-1.25*sin(s*.084)+2*sin(s*.018)}
const ground=base
function width(s){return 23+3.6*sin(.022*s)+1.7*sin(.044*s+.5)}
// Two grass spines meet, then fan out. Their height and continuity vary along the descent.
function crest(x,s){
 let t=.0175*s+.38*sin(.025*s),m=3.5*sin(.026*s-.7),w=10.6*sin(t+.14)
 let a=(x-m-w)/5.9,b=(x-m+w)/5.8
 let strength=.5+.5*sin(.023*s+.44*cos(.037*s)+.5)
 let left=(.46+.54*strength)*exp(-a*a)
 let right=(1-.54*strength)*exp(-b*b)
 return max(left,right)+.14*min(left,right)*(1-max(left,right))
}
function elev(x,s){
 let drop=max(0,abs(x)-width(s)),b=sm((s+4)/34)
 let z=s+3.2*sin(.17*x+.024*s)+.28*x
 let swell=2.92*sin(z*.067+.47*sin(z*.031))+1.38*sin(z*.112-.14*x)
 let bank=1.65*sin(.027*s+.27)*sin(.135*x)
 let rolls=(.62+.36*sin(.24*x+.044*z))*2.75*pow(.5+.5*sin(.119*z+.17*x),3)
 return base(s)+b*(8.7*crest(x,s)-4.2+swell+bank+rolls)-.003*x*x-.37*drop*drop
}
function gradient(p){
 let k=p.vx/max(p.v,7)
 return (elev(p.x+k,p.s+1)-elev(p.x-k,p.s-1))*.5
}
function launch(p,grade,extra){
 p.y=elev(p.x,p.s)+.012;p.air=.012
 p.vy=grade*p.v+extra
 p.pitch=Math.atan(grade*cos(heading(p.s)))
 p.airtime=p.turn=p.spin=0
}
function levelError(p){
 let a=p.turn+p.pitch-Math.atan(gradient(p)*cos(heading(p.s)))
 return abs(Math.atan2(sin(a),cos(a)))
}
function geo(P,F,K,U){const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(P,3));if(F)g.setIndex(F);if(K)g.setAttribute('color',new T.Float32BufferAttribute(K,3));if(U)g.setAttribute('uv',new T.Float32BufferAttribute(U,2));g.computeVertexNormals();return g}
const soil=new T.MeshStandardMaterial({map:grit,vertexColors:true,roughness:1,bumpMap:grit,bumpScale:.07,side:T.DoubleSide})
soil.transparent=true;soil.forceSinglePass=true;soil.onBeforeCompile=shader=>{
shader.vertexShader='attribute float fade; varying float cliffFade;\n'+shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncliffFade=fade;')
shader.fragmentShader='varying float cliffFade;\n'+shader.fragmentShader.replace('#include <opaque_fragment>', 'diffuseColor.a*=cliffFade*(1.-smoothstep(235.,560.,length(vViewPosition)));\n#include <opaque_fragment>')
}
function ridge(start,len,far=false){
let P=[],F=[],K=[],U=[],opacity=[],xs=[-52,-45,-39,-35,-32,-31,...Array.from({length:121},(_,i)=>i*.5-30),31,32,35,39,45,52];
let N=xs.length,step=far?4:.5
for(let i=0;i<=len/step;i++){let s=start+i*step,w=width(s),gr=.5+.5*sin(s*.51)
for(let j=0;j<N;j++){
let x=xs[j],a=abs(x),X=route(s)+x,Y=elev(x,s),Z=-s;
if(far){let t=s*.0032-1.2;X=360*cos(t)+x*cos(t);Y=-122-s*.18+32*sin(t*6)+12*sin(t*13)+6*sin(t*21)-pow(max(0,a-22),1.68)*.74+rand()*4;Z=-410-330*sin(t)-x*sin(t)}
let c=C(0x355a1b).lerp(C(0xa5be41),clamp(.47+.21*sin(s*.32+x)+.17*cos(.94*x-s*.25)+.21*rand(),0,1))
let ridgeLight=crest(x,s)
c.multiplyScalar(.72+.53*ridgeLight)
let cliff=sm((a-(far?21:w+1)+rand()*2)/3)
c.lerp(C(0x4a5043).lerp(C(0xaba494),.3+.23*sin(Y*.81)+rand()*.45),cliff)
c.multiplyScalar(.85+.18*rand()+.12*sin(s*.18+x*.21))
let drop=max(0,ground(s)-Y);
if(a>w+1&&drop>6){X+=Math.sign(x)*min(4,drop*.11)*(sin(s*.48+.04*Y)*.47+.34*sin(s*1.7)+.16*cos(s*.17+Y*.29));c.multiplyScalar(.76+.20*sin(Y*.55)+.08*cos(Y*1.82)+.13*sin(s*.54))}
P.push(X,Y,Z);K.push(c.r,c.g,c.b);U.push((x+Math.sign(x)*.71*max(0,drop-3))*.23,s*.23)
opacity.push(1-sm((drop-24)/126))
if(i&&j){let l=i*N+j;F.push(l-N-1,l-N,l,l-N-1,l,l-1)}
}}
let gr=geo(P,F,K,U);gr.setAttribute('fade',new T.Float32BufferAttribute(opacity,1))
mesh(scene,gr,soil,[0,0,0],false).renderOrder=0
}
for(let i=-32;i<end+120;i+=64)ridge(i,64)
// Clusters share one blade mesh. Dark roots, translucent-looking tips and gusts.
const breeze={value:0}
const grassMat=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
grassMat.onBeforeCompile=sh=>{
sh.uniforms.breeze=breeze
sh.vertexShader='uniform float breeze;\n'+sh.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
 vec3 root=instanceMatrix[3].xyz;
 float gust=sin(breeze*1.9+root.x*1.3+root.z*.75)+.38*sin(root.z*3.1-breeze*3.);
 transformed.x+=position.y*position.y*.126*gust;
 transformed.y*=1.-smoothstep(35.,62.,distance(cameraPosition,root));`)
sh.fragmentShader=sh.fragmentShader.replace('#include <normal_fragment_begin>','#include <normal_fragment_begin>\nnormal*=faceDirection;')
}
function tuft(flower){
let P=[],K=[],F=[]
for(let i=0;i<15;i++){
let a=rand()*TAU,b=rand()*TAU,q=P.length/3,r=.137*sqrt(rand()),h=.48+.52*rand(),w=.006+.009*rand(),shade=.56+.55*rand()
for(let [t,k] of [[0,-1],[0,1],[.58,-.66],[.58,.66],[1,0]]){
let l=r+.126*t*t
P.push(l*cos(a)+w*k*cos(b),h*t-.105,l*sin(a)+w*k*sin(b))
let f=(.21+1.18*t)*shade
K.push(f*(.73+.44*t),f,f*(.55+.5*t))
}
F.push(q,q+1,q+2,q+1,q+3,q+2,q+2,q+3,q+4)
}
if(flower)for(let n=0;n<3;n++){
let x=rand()*.26-.13,z=rand()*.26-.13,y=.9+rand()*.39,q=P.length/3
P.push(x-.005,0,z,x+.005,0,z,x,y,z);K.push(.4,.5,.4,.4,.5,.4,.9,1,.8);F.push(q,q+1,q+2)
for(let j=0;j<6;j++){
let u=j*TAU/6,m=P.length/3
P.push(x,y,z,x+.035*cos(u),y+.078,z+.035*sin(u),x+.035*cos(u+1),y+.055,z+.035*sin(u+1))
K.push(4,1,0,4,3,14,5,4,13);F.push(m,m+1,m+2)
}}
let g=geo(P,F,K)
for(let i=0;i<P.length/3;i++)g.attributes.normal.setXYZ(i,0,1,0)
return g
}
const tufts=[tuft(false),tuft(true)]
const dummy=new T.Object3D()
let patches=[]
for(let k=-1;k*32<end+80;k++){
let clumps=tufts.map(t=>{let o=new T.InstancedMesh(t,grassMat,t===tufts[0]?10200:1100);o.count=0;o.receiveShadow=true;scene.add(o);patches.push([k*32+16,o]);return o})
for(let i=0;i<10200;i++){
let s=k*32+rand()*32,x=(rand()-.5)*2*(width(s)+.55),a=abs(x),rise=crest(x,s)
let h=(.13+.155*rand())*(.88+.31*sin(x*2+s*.72)+.19*cos(s*2.4))
let lush=.72+.28*rise
let flowers=rand()<.12*lush*(.55+.45*sin(s*.9+x*2)),o=clumps[+flowers]
if(o.count>=o.instanceMatrix.count)continue
dummy.position.set(route(s)+x,elev(x,s),-s)
dummy.rotation.set(0,rand()*TAU,0);dummy.scale.set(1,h,1);dummy.updateMatrix()
o.setMatrixAt(o.count,dummy.matrix)
o.setColorAt(o.count++,C(0x497522).lerp(C(0xc9ce55),clamp(.36+.26*sin(s*.31+x)+.36*rand(),0,1)))
}

}
const black=mat(0x14191d),metal=mat(0x6c7980,.76,.29),rubber=mat(0x19181a),lime=basic(0xd3ff35),white=mat(0xfafaf8),red=mat(0xf42d16),dark=mat(0x292f34);
function sign(txt,bg,fg,sz=140){let t=texture(512,c=>{c.fillStyle=bg;c.fillRect(0,0,512,512);c.font='italic 1000 '+sz+'px Arial';c.fillStyle=fg;c.textAlign='center';c.textBaseline='middle';c.fillText(txt,256,266,484)});t.colorSpace=T.SRGBColorSpace;return new T.MeshBasicMaterial({map:t,side:T.DoubleSide})}
let badge=sign('07','#f3eee3','#161924',354)
// Join rigid parts by finish so the wheels and rider can animate independently.
function batch(g){
let sets=new Map()
for(let m of [...g.children])if(m.isMesh){
m.updateMatrix();let geom=m.geometry.clone().applyMatrix4(m.matrix);if(geom.index)geom=geom.toNonIndexed()
if(!sets.has(m.material))sets.set(m.material,[])
sets.get(m.material).push(geom);g.remove(m)}
for(let [m,geos] of sets)mesh(g,mergeGeometries(geos),m)
}
const gold=mat(0xef9f31,.58,.26),paint=mat(0xf04418,.35,.31),pants=mat(0x222a33),skin=mat(0xae6541),shoe=mat(0x352f2b),sock=mat(0xeeeeea),visor=mat(0x19242e,.55,.22)
function wheel(g,z){
let w=group(g);w.position.set(0,.365,z)
for(let [radius,r,m] of [[.33,.039,rubber],[.293,.017,black],[.095,.008,metal],[.072,.006,metal]]){
let o=mesh(w,new T.TorusGeometry(radius,r,10,52),m,[radius<.1?-.055:0,0,0]);o.rotation.y=PI/2}
tube(w,metal,[-.09,0,0],[.09,0,0],.03)
for(let i=0;i<60;i++){
let a=i*TAU/60
box(w,black,[0,.365*cos(a),.365*sin(a)],[.069,.013,.024]).rotation.x=a
if(i%2===0)tube(w,metal,[i%4?-.03:.03,0,0],[0,.294*cos(a),.294*sin(a)],.002,undefined,4)
if(i%10===0)tube(w,metal,[-.055,0,0],[-.055,.096*cos(a),.096*sin(a)],.007)
if(i%30<5)for(let side of [-1,1])box(w,gold,[side*.018,.294*cos(a),.294*sin(a)],[.004,.015,.03]).rotation.x=a
}batch(w);return w
}
function bars(g){
for(let i of [-1,1]){
tube(g,black,[0,1,-.42],[.21*i,1.04,-.39],.019)
tube(g,black,[.21*i,1.04,-.39],[.434*i,1.045,-.37],.015)
tube(g,rubber,[.278*i,1.04,-.39],[.433*i,1.045,-.37],.022)
tube(g,gold,[.26*i,1.04,-.39],[.28*i,1.04,-.39],.025)
tube(g,metal,[.25*i,1.04,-.39],[.26*i,1.025,-.451],.012)
tube(g,black,[.26*i,1.025,-.451],[.369*i,1.02,-.44],.008)
wire(g,rubber,[[i*.25,1.04,-.41],[i*.19,.97,-.66],[-i*.04,.83,-.69],[-i*.07,.72,-.53]],.005)
}
box(g,black,[0,1,-.39],[.085,.047,.125]);tube(g,metal,[0,1,-.355],[0,1.033,-.355],.024)
}
function rider(color,num){
const jerseyMaterial=color?mat(color):null

const g=group(),wheels=[wheel(g,.595),wheel(g,-.595)],body=group(g)
tube(g,paint,[0,.36,.12],[0,.8,-.4],.046,.055)
tube(g,paint,[0,.76,.24],[0,.85,-.39],.038,.03)
tube(g,black,[0,.36,.12],[0,.93,.29],.032,.019)
tube(g,black,[0,.51,.19],[0,.765,-.12],.029)
tube(g,gold,[0,.51,.19],[0,.66,.016],.032)
tube(g,black,[0,.78,-.424],[0,1,-.34],.052,.033)
ball(g,rubber,[0,.93,.285],[.092,.037,.156])
for(let i of [-1,1]){
tube(g,black,[.079*i,.36,.595],[.037*i,.36,.12],.022)
tube(g,paint,[.079*i,.36,.595],[.028*i,.67,.163],.018)
tube(g,dark,[.085*i,.365,-.595],[.085*i,.68,-.475],.032)
tube(g,gold,[.085*i,.68,-.475],[.085*i,.88,-.38],.022)
tube(g,paint,[.085*i,.402,-.58],[.085*i,.52,-.535],.033)
tube(g,black,[.085*i,.88,-.38],[0,.88,-.38],.026)
tube(g,metal,[.088,.36+.06*i,.595],[.088,.36+.087*i,.12],.006)
}
tube(g,black,[-.056,.36,.12],[.073,.36,.12],.085)
bars(g)
const limbs=[]
for(let i of [-1,1]){
let thigh=tube(g,pants,[0,0,0],[0,1,0],.119,.089),calf=tube(g,black,[0,0,0],[0,1,0],.081,.047),knee=ball(g,rubber,[0,0,0],[.088,.09,.097]),crank=tube(g,metal,[0,0,0],[0,1,0],.019),foot=group(g)
ball(foot,shoe,[0,.032,-.028],[.068,.059,.148]);ball(foot,black,[0,-.003,-.028],[.069,.031,.146]);tube(foot,sock,[0,.05,.016],[0,.177,.033],.052)
box(foot,paint,[0,-.028,0],[.127,.013,.115])
limbs.push({thigh,calf,knee,foot,crank,i})
}
ball(body,pants,[0,1.066,.2],[.199,.154,.173])
let chest=group(body);chest.position.set(0,1.095,.184);chest.rotation.x=-.794
let jersey=tube(chest,red,[0,0,0],[0,.545,0],.194,.248,24);jersey.scale.z=.67
ball(chest,red,[0,.524,0],[.253,.127,.151])
tube(chest,black,[0,0,0],[0,.044,0],.199,.2).scale.z=.69
tube(chest,red,[0,.075,0],[0,.123,0],.209,.201).scale.z=.69
mesh(chest,new T.PlaneGeometry(.248,.239),badge,[0,.342,.158]).rotation.x=.085
tube(chest,black,[0,.58,0],[0,.704,0],.109)
for(let i of [-1,1]){
let sh=[.22*i,1.46,-.19],el=[.389*i,1.27,.01],hand=[.357*i,1.05,-.376]
ball(body,red,sh,[.107,.108,.119]);tube(body,red,sh,el,.111,.075)
tube(body,white,[.318*i,1.35,-.075],[.341*i,1.325,-.05],.095,.094)
ball(body,black,el,[.078,.082,.079]);tube(body,black,el,hand,.075,.047)
ball(body,black,hand,[.077,.054,.062]);tube(body,red,[.363*i,1.1,-.29],[.36*i,1.076,-.33],.056,.056)
}
let head=group(body);head.position.set(0,1.695,-.345);head.rotation.x=-.15
ball(head,visor,[0,0,0],[.163,.186,.199]);ball(head,rubber,[0,-.06,-.092],[.15,.12,.159])
ball(head,red,[0,.105,-.176],[.17,.024,.163])
for(let i of [-1,1]){
wire(head,red,[[i*.095,-.018,.157],[i*.078,.12,.12],[i*.07,.179,0],[i*.089,.134,-.119]],.018)
wire(head,black,[[i*.028,.055,.183],[i*.021,.158,.109],[i*.022,.184,-.035]],.014)
tube(head,dark,[i*.144,-.03,0],[i*.164,-.03,0],.067)
}
box(head,white,[0,-.018,.194],[.089,.021,.009])
batch(head);batch(body);batch(chest)
function link(o,a,b){let v=b.clone().sub(a);o.position.lerpVectors(a,b,.5);o.scale.y=v.length();o.quaternion.setFromUnitVectors(V(0,1,0),v.normalize())}
function animate(dist,phase,bend){
body.position.y=bend;body.rotation.x=-bend*.47
for(let w of wheels)w.rotation.x=-dist/.36
for(let {thigh,calf,knee,foot,crank,i} of limbs){
let hip=V(i*.105,1.06+bend,.207),pedal=V(i*.147,.405+i*.16*sin(phase),.12+i*.16*cos(phase)),v=pedal.clone().sub(hip)
let mid=hip.clone().lerp(pedal,.5).addScaledVector(V(.11*i,-v.z,v.y).normalize(),sqrt(max(.006,.456**2-v.lengthSq()/4)))
link(thigh,hip,mid);link(calf,mid,pedal);knee.position.copy(mid);foot.position.copy(pedal);link(crank,V(i*.1,.36,.12),pedal)
}}
if(color){
 const plate=sign(num,'#f3eee3','#161924',354)
 g.traverse(o=>{if(o.material===red)o.material=jerseyMaterial;if(o.material===badge)o.material=plate})
}
animate(0,.52,0);return {g,animate}
}
const bikes=[rider(),rider(0x167cff,'12'),rider(0xffad04,'31'),rider(0x21deaa,'45')]
const cockpit=group();bars(cockpit);let wheelPOV=wheel(cockpit,-.595)
for(let i of [-1,1]){
tube(cockpit,gold,[i*.084,.85,-.39],[i*.084,.366,-.595],.025)
tube(cockpit,black,[i*.36,1.046,-.38],[i*.55,1.17,.01],.048,.079)
tube(cockpit,paint,[i*.39,1.065,-.32],[i*.402,1.076,-.29],.058)
ball(cockpit,black,[i*.36,1.057,-.38],[.075,.055,.064])
for(let f=0;f<4;f++)ball(cockpit,dark,[i*(.31+.03*f),1.048,-.412],[.016,.037,.033])
}
batch(cockpit)
// Trail-side course markers and trees
const wood=mat(0x513f31),pine=mat(0x294635),pineTop=mat(0x476138)
let scenery=[]
for(let k=-1;k*64<end+80;k++){
let g=group()
for(let i=0;i<12;i++){
let s=k*64+i*5.3,x=(rand()>.5?-1:1)*(width(s)+rand()*2-.6)
if(s<30||rand()<.69)continue;
let a=route(s)+x,y=elev(x,s),h=1.7+rand()*5.4
tube(g,wood,[a,y-1,-s],[a,y+h*.83,-s],.136,.065,6)
for(let j=0;j<8;j++){
let r=h*(.245-.021*j),l=y+h*(.12+.098*j)
let b=mesh(g,new T.ConeGeometry(r,h*.36,9),j<5?pine:pineTop,[a,l+h*.135,-s])
b.rotation.y=rand();b.rotation.z=rand()*.15-.075
}}
batch(g);scenery.push([k*64+32,g])
}
// Edge-weighted camera blur and optical effects. HUD stays in screen space.

const post=new T.Scene(),ortho=new T.OrthographicCamera(-1,1,1,-1,0,2)

const reduced=window.matchMedia('(prefers-reduced-motion: reduce)')
post.add(new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
 uniforms:fx,depthWrite:false,depthTest:false,
 vertexShader:'varying vec2 uv0;void main(){uv0=uv;gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:`varying vec2 uv0;uniform sampler2D frame;uniform float rush,slide,bars;
 void main(){
 vec2 p=uv0-vec2(.5,.51);
 float edge=smoothstep(.145,.62,length(p));
 float strength=rush*edge*(1.-.92*bars*(1.-smoothstep(.075,.255,uv0.y)));
 vec2 flow=(p*vec2(.095,.08)+vec2(.052*slide,0.))*strength;
 vec3 col=texture2D(frame,uv0).rgb;
 if(strength>.008){
 float offset=fract(dot(gl_FragCoord.xy,vec2(.754877,.56984)));
 for(int i=0;i<10;i++)col+=texture2D(frame,uv0+flow*((float(i)+offset)*.1-.5)).rgb;
 col/=11.;
 }
 gl_FragColor=vec4(col,1.);
 #include <colorspace_fragment>
 }`
})))
function drawFrame(pov,menu){
 breeze.value=clock
 fx.rush.value=menu||reduced.matches?0:sm((v-10)/28)*.87+abs(slip)*.48
 fx.slide.value=slip;fx.bars.value=+pov
 if(menu){renderer.render(scene,cam);return}
 renderer.setRenderTarget(buffer);renderer.render(scene,cam);renderer.setRenderTarget(null);renderer.autoClear=false;renderer.render(post,ortho);renderer.autoClear=true
}
let mode='home',keys={},first=false,clock=0,record=0,duo=false,pack=[],count=0,elapsed=0,view=0,s=0,x=0,v=0,air=0,slip=0
try{record=Number(localStorage.skybreakLookout1560)||0}catch{}
const fmt=t=>floor(Math.round(t*100)/6000)+':'+(Math.round(t*100)%6000/100).toFixed(2).padStart(5,'0')
function resize(){cam.aspect=innerWidth/innerHeight/(duo?2:1);renderer.setPixelRatio(min(1.6,devicePixelRatio,Math.sqrt(1650000/(innerWidth*innerHeight))));renderer.setSize(innerWidth,innerHeight);buffer.setSize(Math.floor(renderer.domElement.width/(duo?2:1)),renderer.domElement.height);cam.updateProjectionMatrix()}
resize();window.onresize=resize
const slope=d=>Math.atan((base(d+1)-base(d-1))*.5*cos(heading(d)))
function render(index){
view=index
let menu=mode==='home'||mode==='help',narrow=cam.aspect<.8,r=pack[index]||fresh(0)
s=r.s;x=r.x;v=r.v;slip=r.slip;air=r.air
let {vx,vy,impact}=r,pov=!menu&&first&&!r.flipping&&r.trickCam<=0
bikes.forEach((o,i)=>{
let p=menu?(i===0?r:null):pack[i]
o.g.visible=!!p&&!(pov&&index===i)&&abs(p.s-s)<180
if(!o.g.visible)return
let d=p.s,l=p.x,steer=p.vx*.039,ang=heading(d)
let pitch=p.air>0?p.pitch:Math.atan((elev(l,d+.62)-elev(l,d-.62))*.806*cos(ang))
o.g.position.set(route(d)+l,elev(l,d)+p.air+.045,-d)
o.g.rotation.set(pitch,-ang-steer,-steer*1.25+.17*p.bank+.022*sin(3*clock),'YXZ')
o.g.rotateY(-p.slip*.39);o.g.rotateZ(-p.slip*.18)
if(p.flipping){
 let center=V(0,.92,0).applyQuaternion(o.g.quaternion)
 o.g.rotateX(p.turn)
 o.g.position.add(center).sub(V(0,.92,0).applyQuaternion(o.g.quaternion))
}
o.animate(d,p.phase,menu?.006*sin(clock*2):-.1*p.impact-.075*sm(p.air*.5)+.019*sin(p.phase*2))
})
cockpit.visible=pov
if(menu){
cam.fov=narrow?67:58;cam.position.set(-1.5+.13*sin(clock*.27),3.35,3.65)
cam.rotation.set(narrow?-.337:-.403,narrow?-.36:-.068+.016*sin(clock*.27),0,'YXZ')
}else{
let angle=heading(s+5),grade=r.camPitch,yy=elev(x,s)+air,px=route(s)+x,roll=-vx*.013-slip*.088+.062*r.bank
let lift=clamp(air*.04,0,.36)
if(pov){
cam.fov=70+v*.32
cam.position.set(px,yy+1.58+.015*sin(s*2)-impact*.075,-s)
cam.rotation.set(grade-.09-lift*.32,-angle-vx*.01,roll,'YXZ')
cockpit.position.copy(cam.position)
cockpit.rotation.set(grade+.05+clamp((vy+v*.3)*.008,-.10,.15),-angle-vx*.017-slip*.21,roll*1.75,'YXZ')
cockpit.position.add(V(0,-1.54,-.365).applyQuaternion(cockpit.quaternion));wheelPOV.rotation.x=-s/.36
}else{
cam.fov=(duo?67:61)+v*.235
// Frame the rider below centre, leaving space to read the next fork.
let dist=6.45+1.0*sm((v-18)/22)+.72*sm(air*.24)
let b=dist*cos(heading(s-3)),rearX=route(s-b)+x
let cy=max(yy+4.1-dist*Math.tan(grade)*.66,elev(x,s-b)+1.75)
for(let f of [.35,.6,.83]){
 let lateral=mix(px,rearX,f)-route(s-b*f)
 let rim=elev(lateral,s-b*f)+.68
 cy=max(cy,yy+1+(rim-yy-1)/f)
}
cam.position.set(rearX,cy,-s+b)
let target=Math.atan2(yy+1.0-cy,Math.hypot(b,px-rearX))
let look=16+v*.51
let yaw=Math.atan2(route(s+look)-rearX+x,look+b)
cam.rotation.set(target+.181-lift*.15,-mix(heading(s-2),yaw,.41)-vx*.006,roll*.49,'YXZ')
}
}
cam.updateProjectionMatrix();sky.position.copy(cam.position);sky.rotation.y=-.105+.00017*s
sun.target.position.set(route(s),base(s)+air,-s);sun.position.copy(sun.target.position).add(V(-26,24,-12))
for(let [loc,m] of patches)m.visible=loc>s-32&&loc<s+78
for(let [loc,m] of scenery)m.visible=loc>s-48&&loc<s+370
renderer.setViewport(view*innerWidth/2,0,innerWidth/(duo?2:1),innerHeight);drawFrame(pov,menu)
}
let ac,wind,vol,sound=true
function enable(){if(!sound)return;if(ac){ac.resume();return}if(!window.AudioContext)return
ac=new AudioContext();let b=ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate),data=b.getChannelData(0)
for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1
let src=ac.createBufferSource();src.buffer=b;src.loop=true;wind=ac.createBiquadFilter();vol=ac.createGain();vol.gain.value=0;src.connect(wind).connect(vol).connect(ac.destination);src.start()}
function tone(a,b,t=.17){if(!ac||!sound)return;let osc=ac.createOscillator(),g=ac.createGain();osc.frequency.value=a;osc.frequency.exponentialRampToValueAtTime(b,ac.currentTime+t);g.gain.value=.105;g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+t);osc.connect(g).connect(ac.destination);osc.start();osc.stop(ac.currentTime+t)}
function show(m){
mode=m;keys={};if(m==='home'||m==='help'){duo=false;pack=[];resize()}document.body.classList.toggle('split',duo&&m==='ride');$('cover').hidden=m!=='home';$('hud').hidden=$('camera').hidden=$('pause').hidden=m!=='ride';$('panel').hidden=m==='home'||m==='ride';$('record').textContent=record?'BEST   '+fmt(record):''
}
function panel(m,label,title,body,action,fn){
show(m);$('sub').textContent=label;$('title').textContent=title;$('info').innerHTML=body;$('go').textContent=action;$('go').onclick=fn;$('back').textContent='Main menu';$('back').onclick=()=>{s=x=air=0;show('home')}
}
function fresh(x){return {s:0,x,y:0,spin:0,pitch:0,settle:0,bank:0,camPitch:-.43,lastDir:0,turnTime:0,flow:0,v:15,vx:0,air:0,vy:0,phase:.5,impact:0,slip:0,turn:0,flipping:false,airtime:0,flips:0,trickCam:0,boost:0,drifting:false,flash:0,msg:'',target:x,think:0}}
function start(two=false){
duo=two;pack=duo?[fresh(-2),fresh(2)]:[-1.8,1.8,-5.2,5.2].map(fresh)
count=3;elapsed=0;resize();enable();show('ride');tone(450,620)
}
function pause(){if(mode==='ride')panel('pause','Ridge race','Paused',instructions(),'Resume',()=>show('ride'));else if(mode==='pause')show('ride')}
function finish(i){
let t=elapsed,win=i===0,best=!duo&&win&&(!record||t<record)
if(best){record=t;try{localStorage.skybreakLookout1560=t}catch{}}
let rank=1+pack.filter(p=>p.s>pack[0].s).length
let result=duo?'Player '+(i+1)+' wins':win?'You win':['','First','Second','Third','Fourth'][rank]+' place'
let gap=end-pack[duo?1-i:0].s
let detail=duo?Math.ceil(gap)+' m lead':win?Math.ceil(end-max(...pack.slice(1).map(p=>p.s)))+' m lead':Math.ceil(gap)+' m behind the winner'
tone(410,win||duo?1230:270,.52)
panel('finish',best?'New personal best':'Race complete',result,fmt(t)+' &nbsp; • &nbsp; '+detail+'<br>'+pack[i].flips+' backflips by the winner','Race again',()=>start(duo))
}
function jump(p){
 if(!p||count>0||p.air>0)return
 if(gradient(p)*p.v>12){p.boost=.35;return}launch(p,gradient(p),9.6);tone(140,290)
}
function say(p,text){p.flash=.85;p.msg=text}
function control(p,i,dt){
 if(i&&!duo){
  p.think-=dt
  if(p.think<0){
   p.think=.42+i*.07
   let best=Infinity
   for(let line=-17;line<=17;line+=2){
    let cost=.028*abs(line-p.x)+.012*abs(line-[0,-3,2,5][i])+.13*sin(i*7+p.s*.097+line*.45)
    for(let j of [6,14,26]){
     let d=p.s+j
     cost+=-crest(line,d)+max(0,abs(line)-width(d)+2)*2
    }
    if(cost<best){best=cost;p.target=line}
   }
  }
  return [clamp((p.target-p.x-.19*p.vx)*.65,-1,1),[0,.25,.34,.18][i],false,false]
 }
 let second=i===1
 const down=(a,b)=>!!(second?keys[b]:keys[a]||(!duo&&keys[b]))
 return [+down('d','arrowright')-down('a','arrowleft'),+down('w','arrowup'),down('s','arrowdown'),!!keys[second?'/':' ']]
}
function advance(p,i,dt){
 p.flash-=dt;p.settle-=dt;p.trickCam-=dt;p.impact=max(0,p.impact-dt*3.4)
 
 let [steer,pedal,brake,hold]=control(p,i,dt),d=p.s,l=p.x
 p.drifting=!!(steer&&brake&&!p.air&&p.v>9)
 p.slip=mix(p.slip,p.drifting?steer:0,1-exp(-dt*(p.drifting?10:5)))
 let slopeX=(elev(l+.42,d)-elev(l-.42,d))/.84
 let downhill=(elev(l,d-1)-elev(l,d+1))*.5
 let gravity=clamp(downhill*9.4,-8,9)
 let edge=sm((abs(l)-width(d)+5)/4)
 // Firm, short turf on the crowns carries momentum. Link crests to keep the speed.
 let crown=sm((crest(l,d)-.24)/.67)
 if(!p.air)p.flow=mix(p.flow,crown,1-exp(-dt*3.6))
 let drag=.0138-.0066*p.flow+.00075*abs(steer)+.012*edge
 let drive=4.4+gravity+pedal*3.9+3.4*p.flow
 if(!p.air)p.v=clamp(p.v+dt*(drive-(p.drifting?11:brake?19:0)-drag*p.v*p.v),10,43)
 else p.v=clamp(p.v+dt*(.45+pedal*.42-.0011*p.v*p.v),10,43)
 // Solo rivals ease off at different cruising speeds. Humans retain full pace.
 if(i&&!duo){
  let limit=[0,28.7,30,27.5][i]+1.1*sin(d*.025+i)
  p.v=min(p.v,limit)
 }
 // Ramp up deliberate turns. When the rider releases, return to parallel travel.
 if(!steer||Math.sign(steer)!==p.lastDir)p.turnTime=0
 p.lastDir=Math.sign(steer)
 if(steer)p.turnTime+=dt
 let response=.39+.61*sm(p.turnTime/.38)
 let side=steer*min(11.9,p.v*.51)*response+p.slip*3
 if(steer)side+=clamp(-slopeX*.46,-.38,.38)*abs(steer)
 if(l*side>0)side*=1-.86*edge
 let grip=p.drifting?5:p.air?8:steer?12:19
 p.vx=mix(p.vx,side,1-exp(-grip*dt))
 // Wheels unload where the ground curves away faster than gravity.
 if(p.boost>0&&!p.air&&gradient(p)*p.v<=12){p.boost=0;launch(p,gradient(p),9.6)}
 if(!p.air&&p.settle<=0&&p.v>9){
  let k=p.vx/p.v,y=elev(l,d),back=elev(l-k*2,d-2),front=elev(l+k*2,d+2)
  let unload=(2*y-front-back)*p.v*p.v/4
  if(unload>30){
   // A steep face must reach its lip before leaving the ground.
   let up=gradient(p)*p.v
   let t=.16,ds=p.v*t,groundAhead=elev(l+k*ds,d+ds)
   let pop=clamp((unload-22)*.016,.58,1.25)
   let clearance=y+(up+pop)*t-9.2*t*t-groundAhead
   if(up<11.5&&clearance>.165)launch(p,up/p.v,pop)
  }
 }
 p.x+=p.vx*dt
 p.s+=p.v*dt;stayOnRidge(p);p.phase+=dt*(p.air||brake?0:pedal?10:3)
 if(p.air){
  p.airtime+=dt
  p.y+=p.vy*dt-9.2*dt*dt;p.vy-=18.4*dt
  p.air=p.y-elev(p.x,p.s)
  let flight=Math.atan2(p.vy*cos(heading(p.s)),p.v)
  p.pitch=mix(p.pitch,flight,1-exp(-dt*6))
  if(hold&&p.airtime>.08){p.flipping=true;p.spin=mix(p.spin,6.85,1-exp(-dt*14))}
  else p.spin*=exp(-dt*11)
  p.turn+=p.spin*dt
  if(p.air<=0){
   let error=levelError(p),rotations=Math.round(p.turn/TAU)
   let hit=max(0,p.v*gradient(p)-p.vy)
   if(p.flipping&&error>.99&&p.turn>.66){
    p.v=max(10,p.v*.59);say(p,'Hard landing')
   }else if(rotations&&error<=.99){
    p.flips+=rotations;p.v=min(43,p.v+2.7*rotations)
    say(p,rotations>1?rotations+'× backflip boost':'Backflip boost')
   }else if(p.airtime>1.15)say(p,p.airtime.toFixed(1)+' s airtime')
   if(p.flipping)p.trickCam=.38
   p.impact=min(1,hit*.061);p.settle=.09
   p.turn=p.air=p.airtime=p.vy=p.spin=0;p.flipping=false
   if((!i||duo)&&hit>3)tone(94,33,.16)
  }
 }
 let look=11+p.v*.19, ahead=(elev(p.x,p.s+look)-elev(p.x,p.s)-p.air*.46)/look
 let aim=clamp(Math.atan(ahead*cos(heading(p.s))),-.77,.27)
 p.camPitch=mix(p.camPitch,aim,1-exp(-dt*5.6))
 p.bank=mix(p.bank,clamp(slopeX,-1,1),1-exp(-dt*6))
}
function stayOnRidge(p){
 // Follow a narrowing shoulder smoothly without cancelling momentum or jumps.
 let limit=width(p.s)-1.2
 if(abs(p.x)>limit){
  p.x=Math.sign(p.x)*limit
  if(p.x*p.vx>0)p.vx=0
 }
}
function tick(dt){
 if(count>0){let prev=Math.ceil(count);count=max(0,count-dt);if(Math.ceil(count)!==prev)tone(480,count?500:950);return}
 elapsed+=dt
 let winner=-1,earliest=2
 pack.forEach((p,i)=>{
  let prev=p.s;advance(p,i,dt)
  if(p.s>=end){let f=(end-prev)/(p.s-prev);if(f<earliest){winner=i;earliest=f}}
 })
 for(let i=0;i<pack.length;i++)for(let j=i+1;j<pack.length;j++){
 let a=pack[i],b=pack[j],dz=abs(a.s-b.s)
 if(dz>1.55||abs(a.air-b.air)>.85)continue
 let offset=a.x-b.x,overlap=.91*sqrt(1-(dz/1.55)**2)-abs(offset)
 if(overlap>0){let nudge=(offset<0?-1:1)*overlap*.5;a.x+=nudge;b.x-=nudge}
}
if(winner>=0){elapsed-=(1-earliest)*dt;finish(winner)}
}
function status(p){return p.flash>0?p.msg:p.flipping?(p.turn>4.6&&levelError(p)<.92?'Release to land':'Backflip'):p.drifting?'Drift':p.airtime>.45?p.airtime.toFixed(1)+' s airborne':p.flow>.78?'Ridge speed':''}
function hud(){
 let p=pack[0],q=pack[1]
 $('timer').textContent=fmt(elapsed);$('speed').textContent=Math.round(p.v*3.6)
 $('gates').textContent=(1+pack.filter(r=>r.s>p.s).length)+' / '+pack.length
 $('dist').style.width=$('dot').style.left=p.s/end*100+'%';$('meters').textContent=max(0,Math.ceil(end-p.s))+' M TO GO'
 $('notice').textContent=count>0?Math.ceil(count):elapsed<.65?'GO':''
 $('tip').textContent=status(p)
 if(duo)for(let i=0;i<2;i++){
  let a=pack[i],gap=a.s-pack[1-i].s
  $('player'+i).textContent='P'+(i+1)+'   '+Math.round(a.v*3.6)+' KM/H   ·   '+(abs(gap)<.5?'EVEN':Math.round(abs(gap))+' M '+(gap>0?'AHEAD':'BACK'))
  $('status'+i).textContent=status(a)||Math.max(0,Math.ceil(end-a.s))+' M TO GO'
 }
}
function instructions(){return 'First down the ridge wins. Follow the high grassy crests for speed. When ridges meet, pick the one that stays high ahead. Hollows and shoulders slow you down. Release steering to hold your line.<br><br>Player 1 uses WASD and Space. Player 2 uses the arrow keys and / on the same keyboard.<br><br>Brake while steering to drift. Crest hills at speed to launch. Tap jump to hop or hold to rotate. Release just before the wheels line up with the slope. C switches both cameras. Esc pauses.'}
$('start').onclick=()=>start(false)
$('duo').onclick=()=>panel('help','Local split screen','Two riders',instructions(),'Start race',()=>start(true))
$('pause').onclick=pause;$('camera').onclick=()=>{first=!first}
$('how').onclick=()=>panel('help','Open ridge','How to race',instructions(),'Solo race',()=>start(false))
$('audio').onclick=()=>{sound=!sound;enable();tone(600,770);$('audio').querySelector('use').setAttribute('href',sound?'#sound':'#mute')}
$('fullscreen').hidden=!document.fullscreenEnabled
$('fullscreen').onclick=()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()
window.onkeydown=e=>{let k=e.key.toLowerCase();if(k===' '||k.startsWith('arrow')||(k==='/'&&duo))e.preventDefault();if(e.repeat)return
if(k==='enter'){if(mode==='home')start();else if(mode!=='ride')$('go').click();e.preventDefault();return}
if(k==='escape'||k==='p')pause()
if(k==='m')$('audio').click();if(k==='f')$('fullscreen').click()
if(k==='r'&&['pause','ride','finish'].includes(mode))start(duo)
if(mode==='ride'){keys[k]=true;if(k===' ')jump(pack[0]);if(k==='/'&&duo)jump(pack[1]);if(k==='c')first=!first}}
window.onkeyup=e=>keys[e.key.toLowerCase()]=false
window.onblur=()=>{if(mode==='ride')pause()}
for(let b of document.querySelectorAll('[data-key]')){let k=b.dataset.key;b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);keys[k]=true;if(k===' ')jump(pack[0])};b.onpointerup=b.onpointercancel=b.onlostpointercapture=()=>keys[k]=false}
let last=performance.now();show('home')
function loop(now){
let dt=min(.1,(now-last)*.001);clock+=dt;last=now
if(mode==='ride'){while(dt>0&&mode==='ride'){let n=min(dt,1/120);tick(n);dt-=n}hud()}
if(vol){vol.gain.setTargetAtTime(mode==='ride'&&sound?.026+v*.0026:0,ac.currentTime,.09);wind.frequency.value=340+abs(slip)*1600+v*24+air*28}
render(0);if(duo)render(1);requestAnimationFrame(loop)}
requestAnimationFrame(loop)
