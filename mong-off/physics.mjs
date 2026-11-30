// Mong Off Simulator — deterministic fixed-step practice physics, v0.2. Spin is a bounded gameplay approximation, not a rigid-body solver.
export const W=1000,H=500,R=12,DT=1/240;
export const pockets=[[0,0],[500,0],[1000,0],[0,500],[500,500],[1000,500]];
export function rack(){
 const balls=[{id:0,x:250,y:250,vx:0,vy:0,potted:false}];
 const ids=[1,9,2,10,8,3,4,11,5,12,7,6,14,13,15];
 let i=0;for(let row=0;row<5;row++)for(let j=0;j<=row;j++)balls.push({id:ids[i++],x:720+row*Math.sqrt(3)*(R+.15),y:250+(2*j-row)*(R+.15),vx:0,vy:0,potted:false});
 return balls;
}
export const moving=b=>b.some(q=>!q.potted&&(q.vx!==0||q.vy!==0));
export function strike(b,angle,power,spin={x:0,y:0}){
 if(moving(b)||!Number.isFinite(angle)||!Number.isFinite(power)||power<=0||power>1||b[0].potted)return false;
 if(!spin||!Number.isFinite(spin.x)||!Number.isFinite(spin.y)||Math.hypot(spin.x,spin.y)>.850001)return false;
 const speed=1125*Math.pow(power,1.45),q=b[0];q.vx=Math.cos(angle)*speed;q.vy=Math.sin(angle)*speed;q.spinX=spin.x*speed;q.spinY=spin.y*speed;return true;
}
export function placeCue(b,x,y){
 if(moving(b)||!Number.isFinite(x)||!Number.isFinite(y)||x<R||x>W-R||y<R||y>H-R||pockets.some(p=>Math.hypot(x-p[0],y-p[1])<35)||b.some(q=>q.id&&!q.potted&&Math.hypot(x-q.x,y-q.y)<2*R+.1))return false;
 Object.assign(b[0],{x,y,vx:0,vy:0,spinX:0,spinY:0,potted:false});return true;
}
export function step(b,events=[]){
 for(const q of b){if(q.potted)continue;q.x+=q.vx*DT;q.y+=q.vy*DT;
 const pocket=pockets.findIndex(p=>Math.hypot(q.x-p[0],q.y-p[1])<27);if(pocket>=0){q.potted=true;q.vx=q.vy=q.spinX=q.spinY=0;events.push({type:'pot',id:q.id,pocket});continue;}
 for(const [axis,v,limit] of [['x','vx',W],['y','vy',H]]){if(q[axis]<R){q[axis]=R;if(q[v]<0){q[v]*=-.76;if(q.id===0){const other=v==='vx'?'vy':'vx';const sign=q[axis]===R?1:-1;q[other]+=(q.spinX||0)*.16*sign*(v==='vx'?1:-1);q.spinX=(q.spinX||0)*.55;q.spinY=(q.spinY||0)*.65;}events.push({type:'rail',id:q.id});}}else if(q[axis]>limit-R){q[axis]=limit-R;if(q[v]>0){q[v]*=-.76;if(q.id===0){const other=v==='vx'?'vy':'vx';const sign=q[axis]===R?1:-1;q[other]+=(q.spinX||0)*.16*sign*(v==='vx'?1:-1);q.spinX=(q.spinX||0)*.55;q.spinY=(q.spinY||0)*.65;}events.push({type:'rail',id:q.id});}}}
 const speed=Math.hypot(q.vx,q.vy),next=Math.max(0,speed-105*DT);if(q.id===0){q.spinX=(q.spinX||0)*Math.exp(-.55*DT);q.spinY=(q.spinY||0)*Math.exp(-.55*DT);}if(next<2){q.vx=q.vy=0;q.spinX=q.spinY=0;}else{q.vx*=next/speed;q.vy*=next/speed;}
 }
 for(let pass=0;pass<3;pass++)for(let i=0;i<b.length;i++)for(let j=i+1;j<b.length;j++){
 const a=b[i],c=b[j];if(a.potted||c.potted)continue;const dx=c.x-a.x,dy=c.y-a.y,d=Math.hypot(dx,dy);if(d>=2*R)continue;
 const nx=d?dx/d:1,ny=d?dy/d:0,overlap=(2*R-d)/2;a.x-=nx*overlap;a.y-=ny*overlap;c.x+=nx*overlap;c.y+=ny*overlap;
 const closing=(a.vx-c.vx)*nx+(a.vy-c.vy)*ny;if(closing>0){const impulse=closing*.98;a.vx-=impulse*nx;a.vy-=impulse*ny;c.vx+=impulse*nx;c.vy+=impulse*ny;if(a.id===0){const follow=Math.max(-closing*.6,Math.min(closing*.6,(a.spinY||0)*.42));a.vx+=nx*follow;a.vy+=ny*follow;a.spinY=0;}else if(c.id===0){const follow=Math.max(-closing*.6,Math.min(closing*.6,(c.spinY||0)*.42));c.vx-=nx*follow;c.vy-=ny*follow;c.spinY=0;}events.push({type:'contact',a:a.id,b:c.id});}
 }
 return events;
}
