// Test bot: picks legal, potting shots by simulating candidates with the real engine.
import {applyCommand,expand,group} from '../rules.mjs';
import {R,W,H,pockets,legalCue} from '../physics.mjs';

const own=(m,p)=>{const g=m.groups[p];const left=m.balls.filter(b=>b.id&&!b.potted&&b.id!==8&&(!g||group(b.id)===g));return left.length?left:m.balls.filter(b=>b.id===8&&!b.potted);};
export function placement(state){
 const m=expand(state);let best=null;
 for(let x=60;x<=W-60;x+=55)for(let y=60;y<=H-60;y+=55){if(!legalCue(m.balls,x,y))continue;const score=-Math.abs(x-250)-Math.abs(y-250)*0.2;if(!best||score>best.score)best={x,y,score};}
 return best?{kind:'place',x:best.x,y:best.y}:{kind:'place',x:250,y:250};
}
export function chooseShot(state,player,{rand=Math.random,spin}={}){
 const m=expand(state);if(m.break)return {kind:'shot',angle:(rand()-.5)*0.02,power:1,pocket:null,spin:{x:0,y:0}};
 const cue=m.balls[0];let best=null;
 for(const b of own(m,player))for(let p=0;p<6;p++){
  const [px,py]=pockets[p],dx=px-b.x,dy=py-b.y,d=Math.sqrt(dx*dx+dy*dy);if(d<1)continue;
  const gx=b.x-dx/d*2*R,gy=b.y-dy/d*2*R,ax=gx-cue.x,ay=gy-cue.y,ad=Math.sqrt(ax*ax+ay*ay);if(ad<1)continue;
  const cut=(ax*dx+ay*dy)/(ad*d);if(cut<0.35)continue;
  for(const power of [.42,.6,.8]){
   const cmd={kind:'shot',angle:Math.atan2(ay,ax),power,pocket:b.id===8?p:null,spin:spin||{x:0,y:0}};
   let out;try{out=applyCommand(state,cmd,player);}catch{continue;}
   const s=out.state;const score=(s.w===player?100:s.w!==null?-100:0)+(s.t===player&&!s.h?10:0)+(s.h?-5:0)+cut;
   if(!best||score>best.score)best={cmd,score};
   if(score>=100)return cmd;
  }
 }
 return best?best.cmd:{kind:'shot',angle:rand()*6.28-3.14,power:.5,pocket:null,spin:{x:0,y:0}};
}
export function nextCommand(state,player,opts){const m=expand(state);return m.hand?placement(state):chooseShot(state,player,opts);}
