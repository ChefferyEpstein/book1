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
