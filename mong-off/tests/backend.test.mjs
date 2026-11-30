// Book2 backend integration tests: real SQL migration + real Edge Function handler + real engine.
// Run: TEST_PG_PORT=54329 NODE_PATH=<dir with pg> node mong-off/tests/backend.test.mjs
import assert from 'node:assert/strict';
import {pool,sql,reset,handle,as,ok,fails,rid,chipsOf,walletOf,rpc} from './harness.mjs';
import {applyCommand,expand,ENGINE,freshRack} from '../rules.mjs';
import {standings,resolvedOrder} from '../league.mjs';
import {nextCommand,chooseShot} from './bot.mjs';

const results=[];let current='';
async function test(name,fn){current=name;const t=Date.now();try{await fn();results.push([name,'PASS',Date.now()-t]);console.log('PASS',name,`(${Date.now()-t} ms)`);}catch(e){results.push([name,'FAIL',Date.now()-t,e.message]);console.log('FAIL',name,'\n   ',e.stack.split('\n').slice(0,4).join('\n    '));}}
const chef=as('Chef'),lorcan=as('Lorcan'),tom=as('Tom'),ethan=as('Ethan');
const P=n=>as(n);

// A client session that keeps its own copy of the table, predicts its own shots and replays the opponent's.
class Client{
 constructor(name){this.name=name;this.call=as(name);this.local=new Map();this.bytesIn=0;this.bytesOut=0;}
 async req(action,extra){const body={action,name:this.name,pin:'1234',requestId:rid(),...extra};this.bytesOut+=JSON.stringify(body).length;const r=await handle(body);this.bytesIn+=JSON.stringify(r.json).length;return r;}
 async sync(id){const known=this.local.get(id);const r=await ok(this.req('match',{match:id,since:known?known.seq:0}));
  // replay missing commands from our own pre-shot snapshot and check we land exactly on the server's settled table
  let st=known?known.state:null,seq=known?known.seq:0;
  for(const s of r.shots){if(st&&s.seq===seq+1&&s.kind!=='forfeit'){const idx=s.player===r.p1?0:1;const out=applyCommand(st,{kind:s.kind,...s.input},idx);assert.deepEqual(out.state,s.state,'replay of seq '+s.seq+' diverged');}st=s.state;seq=s.seq;}
  this.local.set(id,{seq:r.seq,state:r.state});return r;}
 async play(id,m){const idx=m.p1===this.name?0:1;const cmd=nextCommand(m.state,idx);const predicted=applyCommand(m.state,cmd,idx);
  const r=await this.req(cmd.kind,{match:id,seq:m.seq,engine:ENGINE,...cmd});if(r.status!==200)throw Error(r.json.error);
  assert.deepEqual(r.json.shot.state,predicted.state,'server result differs from client prediction');
  this.local.set(id,{seq:r.json.match.seq,state:r.json.match.state});return r.json;}
}
async function playOut(id,a,b,maxShots=400){
 const c={[a.name]:a,[b.name]:b};let m=await a.sync(id);await b.sync(id);let shots=0;
 while(m.status==='playing'&&shots<maxShots){const mover=c[m.turn===0?m.p1:m.p2],other=mover===a?b:a;const r=await mover.play(id,m);shots++;m=await other.sync(id);assert.equal(m.seq,r.match.seq);}
 return {m,shots};
}

await reset();

await test('auth: wrong PIN, inactive and suspended players are rejected; rate limit engages',async()=>{
 await fails(handle({action:'view',name:'Chef',pin:'9999'}),/Wrong name or PIN/,401);
 await fails(handle({action:'view',name:'Gav',pin:'1234'}),/Wrong name or PIN/,401);
 await fails(handle({action:'view',name:'Stein',pin:'1234'}),/suspended/,401);
 for(let i=0;i<10;i++)await handle({action:'view',name:'Bish',pin:'0000'});
 await fails(handle({action:'view',name:'Bish',pin:'1234'}),/Too many/,401);
 await sql('delete from book2_auth_failures');
 const v=await ok(chef('view'));assert.equal(v.role,'admin');assert.equal(v.engine,ENGINE);assert.ok(!v.players.includes('Stein')&&!v.players.includes('Gav'));
});

await test('security: anon/authenticated cannot execute book2 functions or read book2 tables',async()=>{
 for(const role of ['anon','authenticated']){const c=await pool.connect();try{await c.query('begin');await c.query('set local role '+role);
  await assert.rejects(c.query("select public.book2_commit('Chef','1234',gen_random_uuid(),0,'xxxxxxxx','shot',null,'{}',null,null)"),/permission denied/);await c.query('rollback');
  await c.query('begin');await c.query('set local role '+role);await assert.rejects(c.query('select * from book2_wallets'),/permission denied/);await c.query('rollback');}finally{c.release();}}
 const fnCount=(await sql("select count(*) n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'book2\\_%' and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))"))[0].n;
 assert.equal(+fnCount,0);
 const rls=(await sql("select count(*) n from pg_class where relname like 'book2\\_%' and relkind='r' and not relrowsecurity"))[0].n;assert.equal(+rls,0);
});

await test('flags: online play and chip transactions are off until the regime enables them',async()=>{
 await fails(chef('challenge',{opponent:'Tom',target:1}),/not switched on/);
 await fails(ethan('deposit',{amount:1000}),/not switched on/);
 await fails(tom('flags',{casual:true}),/Not the regime/);
 const f=await ok(chef('flags',{casual:true}));assert.deepEqual(f,{casual:true,gameweek:false});
});

let casualId;
await test('challenges: create, duplicate blocked, decline, recall, accept',async()=>{
 const c1=await ok(chef('challenge',{opponent:'Tom',target:1}));
 await fails(chef('challenge',{opponent:'Tom',target:1}),/already have a live match/);
 await fails(tom('challenge',{opponent:'Chef',target:3}),/already have a live match/);
 await fails(chef('challenge',{opponent:'Chef'}),/someone else/);
 await fails(chef('challenge',{opponent:'Stein'}),/not available/);
 await fails(chef('challenge',{opponent:'Ethan',target:2}),/race to 1, 3 or 5/);
 await fails(chef('accept',{match:c1.id}),/not for you/);
 const d=await ok(tom('decline',{match:c1.id}));assert.equal(d.status,'declined');
 const c2=await ok(chef('challenge',{opponent:'Tom',target:1}));
 await fails(tom('recall',{match:c2.id}),/not your challenge/);
 assert.equal((await ok(chef('recall',{match:c2.id}))).status,'recalled');
 const c3=await ok(chef('challenge',{opponent:'Tom',target:1}));
 const v=await ok(tom('view'));assert.ok(v.matches.some(m=>m.id===c3.id&&m.status==='pending'));
 const a=await ok(tom('accept',{match:c3.id}));assert.equal(a.status,'playing');assert.ok([0,1].includes(a.turn));
 await fails(tom('accept',{match:c3.id}),/no longer open/);
 casualId=c3.id;
 const notes=await sql("select topic,event,payload,private from realtime.messages_log where payload->>'m'=$1",[c3.id]);
 assert.ok(notes.some(n=>n.topic==='book2-p-tom'&&n.event==='challenge'));assert.ok(notes.every(n=>n.private===false&&JSON.stringify(n.payload).length<160));
});

await test('turn validation: out-of-turn, stale, malformed, spin limits, engine mismatch, duplicate replay',async()=>{
 const m=await ok(chef('match',{match:casualId,since:0}));const mover=m.turn===0?m.p1:m.p2,waiter=mover==='Chef'?'Tom':'Chef';
 const shot={match:casualId,seq:m.seq,engine:ENGINE,angle:0,power:1,pocket:null,spin:{x:0,y:0}};
 await fails(P(waiter)('shot',shot),/not your turn/i);
 await fails(P(mover)('shot',{...shot,seq:m.seq-1}),/moved on/,409);
 await fails(P(mover)('shot',{...shot,power:2}),/Invalid shot/);
 await fails(P(mover)('shot',{...shot,angle:'x'}),/Invalid shot/);
 await fails(P(mover)('shot',{...shot,spin:{x:.9,y:.5}}),/Invalid shot/);
 await fails(P(mover)('shot',{...shot,pocket:7}),/Invalid shot/);
 await fails(P(mover)('shot',{...shot,engine:'mong-off-0.2'}),/out of date/,409);
 await fails(P(mover)('place',{match:casualId,seq:m.seq,engine:ENGINE,x:100,y:100}),/No ball in hand/);
 await fails(P('Ethan')('shot',shot),/not your match/);
 const req=rid();const body={action:'shot',name:mover,pin:'1234',requestId:req,...shot};
 const [r1,r2]=await Promise.all([handle(body),handle(body)]);
 const okOnes=[r1,r2].filter(r=>r.status===200);assert.ok(okOnes.length>=1);
 const again=await handle(body);
 const count=(await sql('select count(*) n from book2_shots where match_id=$1',[casualId]))[0].n;assert.equal(+count,1,'duplicate shot applied twice');
 if(again.status===200)assert.equal(again.json.replayed,true);
});

await test('complete online match: two sessions, prediction == server, replay == server, automatic result',async()=>{
 const a=new Client('Chef'),b=new Client('Tom');
 const {m,shots}=await playOut(casualId,a,b);
 assert.equal(m.status,'done');assert.ok(['Chef','Tom'].includes(m.winner));assert.equal(m.endReason,'won');
 assert.deepEqual(m.result.racks.reduce((x,y)=>x+y,0),1);
 const perShot=(a.bytesIn+b.bytesIn+a.bytesOut+b.bytesOut)/(shots+1);
 console.log(`    ${shots} shots, ~${Math.round(perShot)} bytes of API traffic per shot (both players)`);
 assert.ok(perShot<4000,'egress per shot too high');
 const h=await ok(chef('history',{limit:5}));assert.equal(h[0].id,casualId);assert.ok(!('state' in h[0]),'history must not carry table state');
 const rk=await ok(tom('rankings'));const row=rk.table.find(r=>r.name===m.winner);assert.equal(row.wins,1);
 assert.equal(Object.values(rk.h2h)[0][m.winner],1);
});

await test('fouls and ball-in-hand: opponent must place, legal placement only, then shoots',async()=>{
 const c=await ok(ethan('challenge',{opponent:'Jack',target:3}));await ok(P('Jack')('accept',{match:c.id}));
 let m=await ok(ethan('match',{match:c.id,since:0}));let mover=m.turn===0?m.p1:m.p2,other=mover===m.p1?m.p2:m.p1;
 // a feather-weight break touches nothing: foul, ball in hand to the other player
 let r=await ok(P(mover)('shot',{match:c.id,seq:m.seq,engine:ENGINE,angle:Math.PI,power:.05,pocket:null,spin:{x:0,y:0}}));
 assert.equal(r.match.hand,true);assert.equal(r.match.turn,m.p1===other?0:1);
 m=r.match;
 await fails(P(other)('shot',{match:c.id,seq:m.seq,engine:ENGINE,angle:0,power:.5,pocket:null,spin:{x:0,y:0}}),/Place the cue ball/);
 const blocked=expand(m.state).balls.find(b=>b.id===8);
 await fails(P(other)('place',{match:c.id,seq:m.seq,engine:ENGINE,x:blocked.x,y:blocked.y}),/Illegal placement/);
 await fails(P(other)('place',{match:c.id,seq:m.seq,engine:ENGINE,x:2,y:2}),/Illegal placement/);
 r=await ok(P(other)('place',{match:c.id,seq:m.seq,engine:ENGINE,x:200,y:250}));assert.equal(r.match.hand,false);
 const cue=expand(r.match.state).balls[0];assert.equal(cue.x,200);assert.equal(cue.y,250);
 const shot=chooseShot(r.match.state,r.match.turn);
 r=await ok(P(other)('shot',{match:c.id,seq:r.match.seq,engine:ENGINE,...shot}));assert.ok(r.shot.seq>0);
});

await test('spin: top, back and side spin replay identically and change the outcome',async()=>{
 const st={...freshRack(0),k:false};const outs=[];
 for(const spin of [{x:0,y:0},{x:0,y:.8},{x:0,y:-.8},{x:.7,y:0},{x:-.6,y:.3}]){
  const a=applyCommand(st,{kind:'shot',angle:0,power:.55,spin},0).state,b=applyCommand(JSON.parse(JSON.stringify(st)),{kind:'shot',angle:0,power:.55,spin},0).state;
  assert.deepEqual(a,b);outs.push(JSON.stringify(a.b[0]));}
 assert.ok(new Set(outs).size>=4,'spin should alter the cue ball path');
 // online: a spin shot accepted by the server equals the client prediction
 const c=await ok(P('Josh')('challenge',{opponent:'Lukas',target:1}));const acc=await ok(P('Lukas')('accept',{match:c.id}));
 const mover=acc.turn===0?acc.p1:acc.p2,idx=acc.turn;
 const cmd={kind:'shot',angle:0.003,power:.95,pocket:null,spin:{x:.4,y:-.5}};const pred=applyCommand(acc.state,cmd,idx);
 const r=await ok(P(mover)('shot',{match:c.id,seq:acc.seq,engine:ENGINE,...cmd}));assert.deepEqual(r.shot.state,pred.state);
 assert.deepEqual(r.shot.input.spin,{x:.4,y:-.5});
});

await test('reconnection: a client that misses several shots recovers from snapshot + missing commands',async()=>{
 const c=await ok(P('Rishi')('challenge',{opponent:'Ewan',target:3}));const acc=await ok(P('Ewan')('accept',{match:c.id}));
 const a=new Client('Rishi'),b=new Client('Ewan');let m=await a.sync(c.id);await b.sync(c.id);
 const behind=b.local.get(c.id);
 const cl={Rishi:a,Ewan:b};let n=0;
 while(m.status==='playing'&&n<6){const mv=cl[m.turn===0?m.p1:m.p2];await mv.play(c.id,m);n++;m=await (mv===a?a:b).sync(c.id);}
 // Ewan was offline: put his stale view back, then reconnect
 b.local.set(c.id,behind);const rec=await b.sync(c.id);assert.equal(rec.seq,m.seq);assert.deepEqual(b.local.get(c.id).state,m.state);
 // deduplication: syncing again with nothing new returns no shots and changes nothing
 const again=await ok(b.req('match',{match:c.id,since:m.seq}));assert.equal(again.shots.length,0);
 // forfeit ends the match for the forfeiting player's opponent
 const f=await ok(P('Rishi')('forfeit',{match:c.id,seq:m.seq}));assert.equal(f.match.status,'done');assert.equal(f.match.winner,'Ewan');assert.equal(f.match.endReason,'forfeit');
 await fails(P('Rishi')('forfeit',{match:c.id,seq:f.match.seq}),/not in progress/);
});

// ---------------- chips ----------------
await test('savings: one-way deposits, cap 100,000 including committed, insufficient funds',async()=>{
 await ok(chef('flags',{gameweek:true}));
 await fails(tom('deposit',{amount:1000}),/only have 0/);
 await fails(ethan('deposit',{amount:-5}),/above zero/);
 await fails(ethan('deposit',{amount:1.5}),/whole number/);
 const before=await chipsOf('Ethan');
 const w=await ok(ethan('deposit',{amount:60000}));assert.deepEqual([w.main,w.reserve,w.committed],[before-60000,60000,0]);
 await fails(ethan('deposit',{amount:40001}),/capped at 100,000.*40000/);
 await ok(ethan('deposit',{amount:40000}));
 await fails(ethan('deposit',{amount:1}),/capped/);
 assert.equal(await chipsOf('Ethan'),before-100000);
 const r=await ok(as('Ross')('deposit',{amount:1000}));assert.equal(r.main,0);assert.equal(r.reserve,1000);
 // there is no withdrawal action at all
 await fails(ethan('withdraw',{amount:1}),/Unknown action/,404);
 const book=(await sql("select data->>'other' o from book where id=1"))[0].o;assert.equal(book,'untouched');
});

await test('savings: 12 concurrent deposits cannot breach the cap or double-spend',async()=>{
 const before=await chipsOf('Jack');
 const rs=await Promise.all(Array.from({length:12},()=>P('Jack')('deposit',{amount:20000})));
 const good=rs.filter(r=>r.status===200).length;assert.equal(good,5);
 assert.equal(await chipsOf('Jack'),before-100000);assert.deepEqual(await walletOf('Jack'),{reserve:100000,committed:0});
 const led=await sql("select sum(amount) s,count(*) n from book2_ledger where player='Jack' and kind='deposit'");assert.equal(+led[0].s,100000);
 // the same request retried concurrently is applied once
 const req=rid();const body={action:'deposit',name:'Josh',pin:'1234',requestId:req,amount:7000};const j0=await chipsOf('Josh');
 await Promise.all(Array.from({length:6},()=>handle(body)));assert.equal(await chipsOf('Josh'),j0-7000);
});

// ---------------- gameweeks ----------------
async function fund(names){for(const n of names){await sql("update book set data=jsonb_set(data,array['chips',$1],'300000') where id=1",[n]);}}
async function playFixturesByForfeit(week,winnerRank,{botFirst=0}={}){
 let wk=await ok(chef('week',{week}));const fx=[...wk.state.fixtures,...wk.state.deciders].filter(f=>!f.result);let botted=0,last=null;
 for(const f of fx){const m=await ok(P(f.p1)('fixtureStart',{week,fixture:f.id}));
  if(botted<botFirst){botted++;const a=new Client(f.p1),b=new Client(f.p2);const {m:end}=await playOut(m.id,a,b);assert.equal(end.status,'done');continue;}
  const loser=winnerRank(f.p1)<winnerRank(f.p2)?f.p2:f.p1;last=await ok(P(loser)('forfeit',{match:m.id,seq:m.seq}));}
 return last;
}
async function playPlayoffs(week,winnerRank){
 for(let round=0;round<3;round++){const wk=await ok(chef('week',{week}));if(wk.status!=='playoffs')return wk;
  for(const f of wk.state.playoffs.filter(f=>f.p1&&f.p2&&!f.result)){const m=await ok(P(f.p2)('fixtureStart',{week,fixture:f.id}));const loser=winnerRank(f.p1)<winnerRank(f.p2)?f.p2:f.p1;await ok(P(loser)('forfeit',{match:m.id,seq:m.seq}));}}
 return ok(chef('week',{week}));
}
async function resolveTies(week){
 for(let i=0;i<20;i++){let wk=await ok(chef('week',{week}));if(wk.status!=='league')return wk;const g=wk.state;
  try{resolvedOrder(g);}catch(e){
   if(/decider/.test(e.message)){const rows=standings(g);const groups={};for(const r of rows)(groups[r.w+':'+r.d]=groups[r.w+':'+r.d]||[]).push(r.name);
    for(const grp of Object.values(groups))for(let a=0;a<grp.length;a++)for(let b=a+1;b<grp.length;b++){const met=[...g.fixtures,...g.deciders].some(f=>[f.p1,f.p2].includes(grp[a])&&[f.p1,f.p2].includes(grp[b]));if(!met)await ok(chef('weekDecider',{week,p1:grp[a],p2:grp[b]}));}
    await playFixturesByForfeit(week,n=>n.length);continue;}
   if(/Multiway/.test(e.message)){await ok(chef('weekTiebreak',{week,order:Object.keys(g.entries).sort()}));}
  }
  wk=await ok(chef('week',{week}));if(wk.status==='league')await ok(chef('weekPlayoffs',{week}));}
 return ok(chef('week',{week}));
}
const TEN=['Chef','Lorcan','Tom','Ethan','Jack','Josh','Lukas','Rishi','Ewan','Callum'];
const TWELVE=[...TEN,'Ross','Bish'];

let wk10;
await test('gameweek (10): registration, cap with committed funds, full/duplicate/non-admin guards',async()=>{
 await sql("update book2_wallets set reserve=0,committed=0");await fund(TWELVE);
 await fails(tom('weekCreate',{size:10}),/Not the regime/);await fails(chef('weekCreate',{size:11}),/10 or 12/);
 wk10=(await ok(chef('weekCreate',{size:10}))).id;
 await fails(chef('weekCreate',{size:12}),/Finish or cancel/);
 await ok(P('Chef')('deposit',{amount:100000}));
 const e=await ok(P('Chef')('weekEnter',{week:wk10,source:'reserve'}));assert.deepEqual([e.wallet.reserve,e.wallet.committed],[50000,50000]);
 await fails(P('Chef')('deposit',{amount:1}),/capped/,400); // committed counts towards the cap
 await fails(P('Chef')('weekEnter',{week:wk10,source:'reserve'}),/already in/);
 // leave and rejoin: committed returns to reserve, then is committed again
 const l=await ok(P('Chef')('weekLeave',{week:wk10}));assert.deepEqual([l.wallet.reserve,l.wallet.committed],[100000,0]);
 await ok(P('Chef')('weekEnter',{week:wk10,source:'reserve'}));
 for(const n of TEN.slice(1)){if(['Lorcan','Tom'].includes(n)){await ok(P(n)('deposit',{amount:50000}));await ok(P(n)('weekEnter',{week:wk10,source:'reserve'}));}else await ok(P(n)('weekEnter',{week:wk10,source:'main'}));}
 await fails(P('Ross')('weekEnter',{week:wk10,source:'main'}),/full/);
 await fails(P('Stein')('weekEnter',{week:wk10,source:'main'}),/suspended/);
 const w=await ok(chef('week',{week:wk10}));assert.equal(w.escrow,500000);assert.equal(Object.keys(w.state.entries).length,10);
});

await test('gameweek (10): fixture generation, automatic results, deciders, playoffs, prizes, no duplicate payout',async()=>{
 await fails(tom('weekDraw',{week:wk10}),/Not the regime/);
 const d=await ok(chef('weekDraw',{week:wk10}));assert.equal(d.status,'league');const g=d.state;assert.equal(g.fixtures.length,30);
 for(const p of TEN){const mine=g.fixtures.filter(f=>f.p1===p||f.p2===p);assert.equal(mine.length,6);assert.equal(new Set(mine.map(f=>f.p1===p?f.p2:f.p1)).size,6,'duplicate opponent for '+p);}
 await fails(P('Ross')('fixtureStart',{week:wk10,fixture:g.fixtures[0].id}),/not your fixture/);
 const f0=g.fixtures[0];const s1=await ok(P(f0.p1)('fixtureStart',{week:wk10,fixture:f0.id}));const s2=await ok(P(f0.p2)('fixtureStart',{week:wk10,fixture:f0.id}));assert.equal(s1.id,s2.id);
 await fails(P(f0.p1)('weekLeave',{week:wk10}),/locked/);
 // casual matches never count towards the gameweek
 const before=JSON.stringify((await ok(chef('week',{week:wk10}))).state.fixtures.map(f=>f.result));
 const cas=await ok(P('Josh')('challenge',{opponent:'Callum',target:1}));await ok(P('Callum')('accept',{match:cas.id}));const cm=await ok(P('Josh')('match',{match:cas.id}));await ok(P('Josh')('forfeit',{match:cas.id,seq:cm.seq}));
 assert.equal(JSON.stringify((await ok(chef('week',{week:wk10}))).state.fixtures.map(f=>f.result)),before);
 const rank=n=>TEN.indexOf(n);
 const chips0=Object.fromEntries(await Promise.all(TEN.map(async n=>[n,await chipsOf(n)])));
 await playFixturesByForfeit(wk10,rank,{botFirst:2}); // two fixtures are full bot-played racks, the rest are forfeits
 let w=await ok(chef('week',{week:wk10}));assert.ok(w.state.fixtures.every(f=>f.result&&f.result.matchId));
 for(const f of w.state.fixtures)assert.ok([f.result.s1,f.result.s2].includes(8)&&f.result.s1!==f.result.s2);
 w=await resolveTies(wk10);
 if(w.status==='league')throw Error('playoffs not drawn: '+JSON.stringify(standings(w.state).map(r=>[r.name,r.w,r.d])));
 assert.equal(w.state.playoffs.length,6);
 const order=resolvedOrder(w.state);const gold=w.state.playoffs.find(f=>f.slot==='gold'&&f.phase==='final');assert.equal(gold.p1,order[0]);
 const semi=w.state.playoffs.find(f=>f.slot==='gold'&&f.phase==='semi');assert.deepEqual([semi.p1,semi.p2],[order[1],order[2]]);
 await fails(chef('weekSettle',{week:wk10}),/Finals are not complete/);
 w=await playPlayoffs(wk10,rank);
 assert.equal(w.status,'closed','auto-settlement should close the week');
 const pr=w.state.prizes;assert.equal(pr.reduce((s,p)=>s+p.amount,0),500000);
 const expect={gold:[200000,75000],silver:[100000,50000],bronze:[50000,25000]};
 for(const p of pr)assert.equal(p.amount,expect[p.slot][p.place-1]);
 for(const n of TEN){const won=pr.filter(p=>p.player===n).reduce((s,p)=>s+p.amount,0);assert.equal(await chipsOf(n),chips0[n]+won,'prize credited to main balance for '+n);}
 for(const n of ['Chef','Lorcan','Tom'])assert.equal((await walletOf(n)).committed,0);
 await fails(chef('weekSettle',{week:wk10}),/already been paid/);
 const second=await handle({action:'weekSettle',name:'Lorcan',pin:'1234',requestId:rid(),week:wk10});assert.notEqual(second.status,200);
 const led=await sql("select kind,sum(amount) s from book2_ledger where week_id=$1 group by kind",[wk10]);const by=Object.fromEntries(led.map(r=>[r.kind,+r.s]));
 assert.equal(by.entry-(by.refund||0),500000);assert.equal(by.prize,500000);
});

await test('gameweek (12): standard format incl. mong off prize, fully authoritative results',async()=>{
 await fund(TWELVE);const w12=(await ok(chef('weekCreate',{size:12}))).id;
 const preEntry=(await Promise.all(TWELVE.map(chipsOf))).reduce((a,b)=>a+b,0);
 for(const n of TWELVE)await ok(P(n)('weekEnter',{week:w12,source:'main'}));
 const d=await ok(lorcan('weekDraw',{week:w12}));assert.equal(d.state.fixtures.length,36);
 for(const p of TWELVE){const mine=d.state.fixtures.filter(f=>f.p1===p||f.p2===p);assert.equal(new Set(mine.map(f=>f.p1===p?f.p2:f.p1)).size,6);}
 const rank=n=>TWELVE.indexOf(n);const chips0=Object.fromEntries(await Promise.all(TWELVE.map(async n=>[n,await chipsOf(n)])));
 await playFixturesByForfeit(w12,rank);let w=await resolveTies(w12);assert.equal(w.state.playoffs.length,7);
 const order=resolvedOrder(w.state);const mo=w.state.playoffs.find(f=>f.slot==='mongoff');assert.deepEqual([mo.p1,mo.p2],[order[9],order[10]]);
 w=await playPlayoffs(w12,rank);assert.equal(w.status,'closed');
 const expect={gold:[225000,75000],silver:[125000,50000],bronze:[75000,25000],mongoff:[25000]};
 assert.equal(w.state.prizes.reduce((s,p)=>s+p.amount,0),600000);for(const p of w.state.prizes)assert.equal(p.amount,expect[p.slot][p.place-1]);
 assert.equal(w.state.prizes.filter(p=>p.slot==='mongoff').length,1);
 const total1=(await Promise.all(TWELVE.map(chipsOf))).reduce((a,b)=>a+b,0);assert.equal(total1,preEntry,'chips must be conserved: prizes come only from entries');
 for(const n of TWELVE){const won=w.state.prizes.filter(p=>p.player===n).reduce((s,p)=>s+p.amount,0);assert.equal(await chipsOf(n),chips0[n]+won);}
});

await test('gameweek: cancellation refunds each entry to its origin, cancels live fixtures, cannot repeat',async()=>{
 await fund(TEN);await sql("update book2_wallets set reserve=0,committed=0");
 const wc=(await ok(chef('weekCreate',{size:10}))).id;
 for(const n of TEN){if(n==='Ethan'||n==='Josh'){await ok(P(n)('deposit',{amount:50000}));await ok(P(n)('weekEnter',{week:wc,source:'reserve'}));}else await ok(P(n)('weekEnter',{week:wc,source:'main'}));}
 const before=Object.fromEntries(await Promise.all(TEN.map(async n=>[n,await chipsOf(n)])));
 const d=await ok(chef('weekDraw',{week:wc}));const f=d.state.fixtures[0];const m=await ok(P(f.p1)('fixtureStart',{week:wc,fixture:f.id}));
 const g=d.state.fixtures[1];const m2=await ok(P(g.p1)('fixtureStart',{week:wc,fixture:g.id}));await ok(P(g.p1)('forfeit',{match:m2.id,seq:m2.seq}));
 await fails(tom('weekCancel',{week:wc}),/Not the regime/);
 const c=await ok(chef('weekCancel',{week:wc}));assert.equal(c.status,'cancelled');assert.equal(c.escrow,0);
 for(const n of TEN){const src=d.state.entries[n];assert.equal(await chipsOf(n),before[n]+(src==='main'?50000:0),'main refund '+n);if(src==='reserve')assert.deepEqual(await walletOf(n),{reserve:50000,committed:0});}
 const mm=await ok(P(f.p1)('match',{match:m.id}));assert.equal(mm.status,'cancelled');
 await fails(P(f.p1)('shot',{match:m.id,seq:mm.seq,engine:ENGINE,angle:0,power:1}),/not in progress/);
 await fails(chef('weekCancel',{week:wc}),/already finished/);
 const led=await sql("select sum(case when kind='entry' then amount else 0 end) e, sum(case when kind='refund' then amount else 0 end) r from book2_ledger where week_id=$1",[wc]);assert.equal(+led[0].e,+led[0].r);
});

await test('fraud: results cannot be injected through the week save path; client winners ignored',async()=>{
 const wk=(await ok(chef('weekCreate',{size:10}))).id;for(const n of TEN)await ok(P(n)('weekEnter',{week:wk,source:'main'}));const d=await ok(chef('weekDraw',{week:wk}));
 const st=JSON.parse(JSON.stringify(d.state));st.fixtures[0].result={matchId:'fake',winner:st.fixtures[0].p1,s1:8,s2:0};
 await assert.rejects(rpc('book2_week_save',{p_name:'Chef',p_pin:'1234',p_req:rid(),p_week:wk,p_version:d.version,p_state:st,p_auto:false}),/Results can only come/);
 const st2=JSON.parse(JSON.stringify(d.state));st2.entries.Ross='main';
 await assert.rejects(rpc('book2_week_save',{p_name:'Chef',p_pin:'1234',p_req:rid(),p_week:wk,p_version:d.version,p_state:st2,p_auto:false}),/cannot be changed/);
 // a client-supplied winner/score in a shot request is simply not part of the protocol
 const f=d.state.fixtures[0];const m=await ok(P(f.p1)('fixtureStart',{week:wk,fixture:f.id}));const mover=m.turn===0?m.p1:m.p2;
 const r=await ok(P(mover)('shot',{match:m.id,seq:m.seq,engine:ENGINE,angle:0,power:1,winner:mover,state:{w:0},racks:[9,9]}));assert.notEqual(r.match.status,'done');
 await ok(chef('weekCancel',{week:wk}));
});

await test('engine: server copy is byte-identical to the browser copy',async()=>{
 const {readFileSync}=await import('node:fs');for(const f of ['physics.mjs','rules.mjs','league.mjs'])assert.equal(readFileSync(new URL('../'+f,import.meta.url),'utf8'),readFileSync(new URL('../../supabase/functions/book2/'+f,import.meta.url),'utf8'),f+' drifted; run supabase/functions/book2/sync-engine.mjs');
});

await pool.end();
const failed=results.filter(r=>r[1]==='FAIL');
console.log(`\n${results.length-failed.length}/${results.length} backend tests passed`);
process.exit(failed.length?1:0);
