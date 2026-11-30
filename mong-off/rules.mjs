import {rack, moving, strike, placeCue, step, DT} from './physics.mjs';
export const group=id=>id===8||id===0?null:id<8?'spots':'stripes';
export function newMatch(){return {balls:rack(),turn:0,groups:[null,null],break:true,hand:false,winner:null,called:null,shot:null,message:'Player 1 to break'};}
export function begin(m,angle,power,pocket=null,spin={x:0,y:0}){
 if(m.winner!==null||m.shot||m.hand||!strike(m.balls,angle,power,spin))return false;
 m.shot={events:[],called:pocket,eligible:!!m.groups[m.turn]&&!m.balls.some(b=>!b.potted&&group(b.id)===m.groups[m.turn]),break:m.break};return true;
}
export function position(m,x,y){if(!m.hand||m.shot||!placeCue(m.balls,x,y))return false;m.hand=false;return true;}
export function tick(m){if(!m.shot)return false;step(m.balls,m.shot.events);if(!moving(m.balls)){finish(m);return true;}return false;}
export function finish(m){
 const s=m.shot;if(!s)return;const e=s.events,p=m.turn,g=m.groups[p],pots=e.filter(x=>x.type==='pot'),ids=pots.map(x=>x.id),i=e.findIndex(x=>x.type==='contact'&&(x.a===0||x.b===0)),first=i<0?null:e[i].a===0?e[i].b:e[i].a;
 const scratch=ids.includes(0),rail=e.slice(i+1).some(x=>x.type==='rail'),objectPot=ids.some(n=>n!==0);
 let foul=scratch||first===null||(!objectPot&&!rail)||(!s.break&&(g?(s.eligible?first!==8:group(first)!==g):first===8));
 if(s.break&&!objectPot&&new Set(e.filter(x=>x.type==='rail'&&x.id!==0).map(x=>x.id)).size<4)foul=true;
 m.shot=null;m.break=false;
 if(ids.includes(8)){
 if(s.break){m.balls=rack();m.break=true;m.turn=foul?1-p:p;m.message='Black on break — re-rack';return;}
 m.winner=!foul&&s.eligible&&s.called!==null&&pots.some(x=>x.id===8&&x.pocket===s.called)?p:1-p;m.message='Player '+(m.winner+1)+' wins';return;
 }
 if(!foul&&!s.break&&!g){const assigned=ids.map(group).find(Boolean);if(assigned){m.groups[p]=assigned;m.groups[1-p]=assigned==='spots'?'stripes':'spots';}}
 const keep=!foul&&ids.some(n=>n!==0&&(s.break||!m.groups[p]||group(n)===m.groups[p]));
 if(!keep)m.turn=1-p;
 if(foul)m.hand=true;
 m.message=foul?'Foul — Player '+(m.turn+1)+' has ball in hand':keep?'Player '+(p+1)+' continues':'Player '+(m.turn+1)+' to shoot';
}
export {DT};

// ---- Online protocol helpers (shared verbatim by the browser and the Book2 Edge Function) ----
import {ENGINE,legalCue,q6} from './physics.mjs';
export {ENGINE,legalCue};
const q3=v=>Math.round(v*1000)/1000;
// Canonical shot input. Both server and clients run exactly this before simulating.
export function normaliseShot(s){
 if(!s||typeof s!=='object')return null;
 let angle=+s.angle,power=+s.power;const pocket=s.pocket===null||s.pocket===undefined||s.pocket===''?null:+s.pocket;
 const sx=+(s.spin?.x??0),sy=+(s.spin?.y??0);
 if(![angle,power,sx,sy].every(Number.isFinite))return null;
 if(pocket!==null&&!(Number.isInteger(pocket)&&pocket>=0&&pocket<6))return null;
 const TAU=6.283185307179586;angle=angle%TAU;if(angle>3.141592653589793)angle-=TAU;if(angle<=-3.141592653589793)angle+=TAU;angle=q6(angle);power=Math.round(power*1e4)/1e4;
 if(!(power>0&&power<=1))return null;
 const spin={x:Math.round(sx*1000)/1000,y:Math.round(sy*1000)/1000};if(Math.sqrt(spin.x*spin.x+spin.y*spin.y)>.85)return null;
 return {angle,power,pocket,spin};
}
// Run the current shot to rest, then quantise so every engine continues from identical positions.
export function settle(m,limit=20000){let n=0;while(m.shot&&n++<limit)tick(m);if(m.shot)throw Error('Simulation exceeded limit');quantise(m);return n;}
export function quantise(m){for(const b of m.balls){b.x=q3(b.x);b.y=q3(b.y);b.vx=0;b.vy=0;b.spinX=0;b.spinY=0;}return m;}
export function compact(m){return {e:ENGINE,b:m.balls.map(b=>b.potted?[b.id]:[b.id,b.x,b.y]),t:m.turn,g:m.groups,k:m.break,h:m.hand,w:m.winner,c:m.called??null,msg:m.message};}
export function expand(c){return {balls:c.b.map(([id,x,y])=>x===undefined?{id,x:0,y:0,vx:0,vy:0,potted:true}:{id,x,y,vx:0,vy:0,potted:false}),turn:c.t,groups:c.g,break:c.k,hand:c.h,winner:c.w,called:c.c??null,shot:null,message:c.msg};}
// Balls cleared from a player's own group; the rack winner scores 8, mirroring the Book1 league sheet.
export function rackScore(m,p){if(m.winner===p)return 8;const g=m.groups[p];return g?m.balls.filter(b=>b.potted&&group(b.id)===g).length:0;}
// Apply one authoritative command to a compact state. Returns {state, rack} or throws.
export function applyCommand(c,cmd,player){
 const m=expand(c);if(c.e!==ENGINE)throw Error('ENGINE');if(m.winner!==null)throw Error('Rack finished');if(m.turn!==player)throw Error('Not your turn');
 if(cmd.kind==='place'){if(!m.hand)throw Error('No ball in hand');if(!position(m,q3(+cmd.x),q3(+cmd.y)))throw Error('Illegal placement');quantise(m);return {state:compact(m),rack:null,steps:0};}
 if(cmd.kind!=='shot')throw Error('Unknown command');const s=normaliseShot(cmd);if(!s)throw Error('Invalid shot');
 if(m.hand)throw Error('Place the cue ball first');if(!begin(m,s.angle,s.power,s.pocket,s.spin))throw Error('Invalid shot');
 const steps=settle(m);const rack=m.winner===null?null:{winner:m.winner,s:[rackScore(m,0),rackScore(m,1)]};
 return {state:compact(m),rack,steps,input:s};
}
export function freshRack(breaker){const m=newMatch();m.turn=breaker;m.message='Player '+(breaker+1)+' to break';return compact(m);}
