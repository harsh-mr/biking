const assert=require('node:assert/strict')
const code=require('fs').readFileSync('game.js','utf8'),part=(a,b)=>code.slice(code.indexOf(a),code.indexOf(b,code.indexOf(a)))
eval(part('const $=','const scene=')+part('const end=','function geo')+part('let mode=','try{record=')+part('function fresh','function start')+part('function jump(','function status(')+`
let winner;function finish(i){winner=i}function tone(){}
for(let test of [0,1,2,3,4]){
duo=test>2;winner=-1;pack=(duo?[-2,2]:[-1.8,1.8,-5.2,5.2]).map(fresh);count=elapsed=0
while(elapsed<130&&winner<0){
 keys={w:test===1||test===3,arrowup:test===4}
 if(test===2){let [dir]=control(pack[0],2,.00833);keys={w:true,d:dir>.25,a:dir<-.25}}
 tick(1/120)
}
assert(winner>=0 && elapsed<130)
assert(pack.every(p=>Number.isFinite(p.s)&&Math.abs(p.x)<=width(p.s)-1.19))
if(test===0)assert(elapsed>50)
if(test===2||test===3)assert.equal(winner,0)
if(test===4)assert.equal(winner,1)
console.log('Race',test,'winner',winner,'seconds',elapsed.toFixed(2))
}
`)
