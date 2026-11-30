import assert from 'node:assert/strict';
import {rack,strike,step,moving,placeCue,R,W,H} from './physics.mjs';
import {newMatch,begin,tick,finish,position} from './rules.mjs';
const b=rack();assert.equal(new Set(b.map(q=>q.id)).size,16);assert.equal(b.find(q=>q.id===8).x,b[5].x);
for(let i=0;i<b.length;i++)for(let j=i+1;j<b.length;j++)assert.ok(Math.hypot(b[i].x-b[j].x,b[i].y-b[j].y)>=2*R-.001);
assert.equal(strike(b,NaN,1),false);assert.equal(strike(b,0,2),false);assert.equal(strike(b,0,1),true);assert.equal(strike(b,0,1),false);
let events=[];for(let t=0;t<6000&&moving(b);t++)step(b,events);assert.equal(moving(b),false);assert.ok(events.some(e=>e.type==='contact'));assert.ok(b.every(q=>Number.isFinite(q.x)&&Number.isFinite(q.y)));
assert.equal(placeCue(b,-1,0),false);assert.equal(placeCue(b,NaN,100),false);
const a=rack(),c=rack();strike(a,.02,.8);strike(c,.02,.8);for(let i=0;i<3000;i++){step(a);step(c);}assert.deepEqual(a,c);
const m=newMatch();assert.ok(begin(m,0,.05));for(let t=0;t<6000&&m.shot;t++)tick(m);assert.equal(m.hand,true);assert.equal(m.turn,1);assert.ok(position(m,200,200));
function outcome({eligible,called,pocket,first=8}){let m=newMatch();m.break=false;m.groups=['spots','stripes'];m.shot={eligible,called,break:false,events:[{type:'contact',a:0,b:first},{type:'pot',id:8,pocket}]};finish(m);return m.winner;}
assert.equal(outcome({eligible:true,called:2,pocket:2}),0);assert.equal(outcome({eligible:true,called:2,pocket:1}),1);assert.equal(outcome({eligible:false,called:2,pocket:2}),1);
console.log('Physics and rules smoke tests passed');