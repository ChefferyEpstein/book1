// Mong Off Simulator — deterministic fixed-step physics, v0.3.
// Spin is a bounded gameplay approximation, not a rigid-body solver.
// Determinism: the step loop uses only + - * / and Math.sqrt (IEEE-754 correctly rounded, so
// bit-identical in every browser and in Deno). The only transcendental functions run once per
// shot in strike(), and their results are quantised so last-bit differences between engines vanish.
// Bump ENGINE whenever any constant or step behaviour changes: server and clients must match.
export const ENGINE='mong-off-0.3';
export const W=1000,H=500,R=12,DT=1/240;
export const pockets=[[0,0],[500,0],[1000,0],[0,500],[500,500],[1000,500]];
const SPIN_DECAY=0.99771095719666614; // Math.exp(-.55*DT), fixed literal so it never varies by engine
const RACK_DY=R+.15,RACK_DX=1.7320508075688772*(R+.15); // sqrt(3) literal
const hyp=(x,y)=>Math.sqrt(x*x+y*y);
export const q6=v=>Math.round(v*1e6)/1e6;
export function rack(){
 const balls=[{id:0,x:250,y:250,vx:0,vy:0,potted:false}];
 const ids=[1,9,2,10,8,3,4,11,5,12,7,6,14,13,15];
 let i=0;for(let row=0;row<5;row++)for(let j=0;j<=row;j++)balls.push({id:ids[i++],x:720+row*RACK_DX,y:250+(2*j-row)*RACK_DY,vx:0,vy:0,potted:false});
 return balls;
}
export const moving=b=>b.some(q=>!q.potted&&(q.vx!==0||q.vy!==0));
export function strike(b,angle,power,spin={x:0,y:0}){
 if(moving(b)||!Number.isFinite(angle)||!Number.isFinite(power)||power<=0||power>1||b[0].potted)return false;
 if(!spin||!Number.isFinite(spin.x)||!Number.isFinite(spin.y)||hyp(spin.x,spin.y)>.850001)return false;
 const speed=q6(1125*Math.pow(power,1.45)),q=b[0];q.vx=q6(Math.cos(angle)*speed);q.vy=q6(Math.sin(angle)*speed);q.spinX=q6(spin.x*speed);q.spinY=q6(spin.y*speed);return true;
}
export function legalCue(b,x,y){
 return Number.isFinite(x)&&Number.isFinite(y)&&x>=R&&x<=W-R&&y>=R&&y<=H-R&&!pockets.some(p=>hyp(x-p[0],y-p[1])<35)&&!b.some(q=>q.id&&!q.potted&&hyp(x-q.x,y-q.y)<2*R+.1);
}
export function placeCue(b,x,y){
 if(moving(b)||!legalCue(b,x,y))return false;
 Object.assign(b[0],{x,y,vx:0,vy:0,spinX:0,spinY:0,potted:false});return true;
}
function cushion(q,v){const other=v==='vx'?'vy':'vx';const axis=v==='vx'?'x':'y';const sign=q[axis]===R?1:-1;q[other]+=(q.spinX||0)*.16*sign*(v==='vx'?1:-1);q.spinX=(q.spinX||0)*.55;q.spinY=(q.spinY||0)*.65;}
export function step(b,events=[]){
 for(const q of b){if(q.potted)continue;q.x+=q.vx*DT;q.y+=q.vy*DT;
 const pocket=pockets.findIndex(p=>hyp(q.x-p[0],q.y-p[1])<27);if(pocket>=0){q.potted=true;q.vx=q.vy=q.spinX=q.spinY=0;events.push({type:'pot',id:q.id,pocket});continue;}
 for(const [axis,v,limit] of [['x','vx',W],['y','vy',H]]){if(q[axis]<R){q[axis]=R;if(q[v]<0){q[v]*=-.76;if(q.id===0)cushion(q,v);events.push({type:'rail',id:q.id});}}else if(q[axis]>limit-R){q[axis]=limit-R;if(q[v]>0){q[v]*=-.76;if(q.id===0)cushion(q,v);events.push({type:'rail',id:q.id});}}}
 const speed=hyp(q.vx,q.vy),next=Math.max(0,speed-105*DT);if(q.id===0){q.spinX=(q.spinX||0)*SPIN_DECAY;q.spinY=(q.spinY||0)*SPIN_DECAY;}if(next<2){q.vx=q.vy=0;q.spinX=q.spinY=0;}else{q.vx*=next/speed;q.vy*=next/speed;}
 }
 for(let pass=0;pass<3;pass++)for(let i=0;i<b.length;i++)for(let j=i+1;j<b.length;j++){
 const a=b[i],c=b[j];if(a.potted||c.potted)continue;const dx=c.x-a.x,dy=c.y-a.y,d=hyp(dx,dy);if(d>=2*R)continue;
 const nx=d?dx/d:1,ny=d?dy/d:0,overlap=(2*R-d)/2;a.x-=nx*overlap;a.y-=ny*overlap;c.x+=nx*overlap;c.y+=ny*overlap;
 const closing=(a.vx-c.vx)*nx+(a.vy-c.vy)*ny;if(closing>0){const impulse=closing*.98;a.vx-=impulse*nx;a.vy-=impulse*ny;c.vx+=impulse*nx;c.vy+=impulse*ny;if(a.id===0){const follow=Math.max(-closing*.6,Math.min(closing*.6,(a.spinY||0)*.42));a.vx+=nx*follow;a.vy+=ny*follow;a.spinY=0;}else if(c.id===0){const follow=Math.max(-closing*.6,Math.min(closing*.6,(c.spinY||0)*.42));c.vx-=nx*follow;c.vy-=ny*follow;c.spinY=0;}events.push({type:'contact',a:a.id,b:c.id});}
 }
 return events;
}
