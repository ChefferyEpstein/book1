// Book2 authoritative backend. Runtime-agnostic: index.ts wires it to Deno + PostgREST in production,
// the test suite wires it to a local Postgres replica. The engine files beside this one are byte-identical
// copies of /mong-off/*.mjs (enforced by tests), so browsers and server run the same physics version.
import {ENGINE,applyCommand,freshRack,expand,rackScore} from './rules.mjs';
import * as L from './league.mjs';

export const API_VERSION=1;
class HttpError extends Error{constructor(status,msg,extra){super(msg);this.status=status;this.extra=extra;}}
const bad=(msg,status=400,extra)=>{throw new HttpError(status,msg,extra);};
const isUuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isReq=v=>typeof v==='string'&&/^[A-Za-z0-9-]{8,64}$/.test(v);
const int=v=>Number.isSafeInteger(v)?v:bad('Expected a whole number');

function randomIndex(n){const a=new Uint32Array(1);crypto.getRandomValues(a);return a[0]%n;}
export function shuffle(list){const a=[...list];for(let i=a.length-1;i>0;i--){const j=randomIndex(i+1);[a[i],a[j]]=[a[j],a[i]];}return a;}

// Aggregate lifetime Book2 records from the compact rankings payload.
export function aggregate(r){
 const rows=new Map(),h2h={};const row=n=>{if(!rows.has(n))rows.set(n,{name:n,played:0,wins:0,losses:0,racksFor:0,racksAgainst:0,form:[],fixtures:0,weeks:0,titles:0,medals:0,prizeChips:0});return rows.get(n);};
 for(const m of r.matches||[]){for(const [me,them,i] of [[m.p1,m.p2,0],[m.p2,m.p1,1]]){const x=row(me),win=m.w===me;x.played++;x[win?'wins':'losses']++;x.racksFor+=m.r[i];x.racksAgainst+=m.r[1-i];if(m.k==='fixture')x.fixtures++;x.form.push(win?'W':'L');if(x.form.length>5)x.form.shift();
  const key=[me,them].sort().join('|');h2h[key]=h2h[key]||{[m.p1]:0,[m.p2]:0};if(win)h2h[key][me]=(h2h[key][me]||0)+1;}}
 for(const w of r.weeks||[]){for(const p of Object.keys(w.entries||{}))row(p).weeks++;for(const f of w.playoffs||[])if(f.phase==='final'&&f.result){const x=row(f.result.winner);if(f.slot==='gold')x.titles++;else if(f.slot!=='mongoff')x.medals++;}for(const p of w.prizes||[])row(p.player).prizeChips+=p.amount;}
 const table=[...rows.values()].sort((a,b)=>b.wins-a.wins||(b.racksFor-b.racksAgainst)-(a.racksFor-a.racksAgainst)||a.losses-b.losses||a.name.localeCompare(b.name));
 return {table,h2h,gameweeks:(r.weeks||[]).map(w=>({n:w.n,size:w.size,prizes:w.prizes||[]}))};
}

export function createHandler({rpc,log=()=>{}}){
 const call=async(fn,args)=>{try{return await rpc(fn,args);}catch(e){const msg=String(e.message||e).replace(/^ERROR:\s*/,'');if(/^STALE/.test(msg))bad(msg,409,{code:'STALE'});if(msg==='ENGINE')bad('Your table engine is out of date. Reload Book2.',409,{code:'ENGINE',engine:ENGINE});bad(msg);}};
 const A=b=>({p_name:b.name,p_pin:b.pin});

 async function progress(b,weekId){
  // After an authoritative fixture result: auto-draw playoffs when the league is complete, auto-settle when finals are.
  try{
   const wk=await call('book2_week_get',{...A(b),p_week:weekId});if(!wk)return null;const g=wk.state;
   if(wk.status==='league'&&g.fixtures.length&&g.fixtures.every(f=>f.result)){
    try{L.drawPlayoffs(g);}catch(e){return {waiting:e.message};}
    await call('book2_week_save',{...A(b),p_req:'auto-po-'+wk.id.slice(0,8)+'-'+wk.version,p_week:wk.id,p_version:wk.version,p_state:g,p_auto:true});return {playoffs:true};
   }
   if(wk.status==='playoffs'&&g.playoffs.length&&g.playoffs.every(f=>f.result)){
    const res=await call('book2_week_settle',{...A(b),p_req:'auto-settle-'+wk.id.slice(0,8),p_week:wk.id,p_auto:true});return {settled:res.payouts};
   }
  }catch(e){log('progress',e.message);return {error:e.message};}
  return null;
 }

 async function command(b,kind){
  if(!isUuid(b.match))bad('Unknown match');if(!isReq(b.requestId))bad('Request ID required');
  if(kind!=='forfeit'&&b.engine!==ENGINE)bad('Your table engine is out of date. Reload Book2.',409,{code:'ENGINE',engine:ENGINE});
  const m=await call('book2_match_get',{...A(b),p_match:b.match,p_since:null});
  if(m.status!=='playing')bad('That match is not in progress.',409,{code:'STALE',match:m});
  if(b.seq!==m.seq)bad('The table has moved on, reloading.',409,{code:'STALE',match:m});
  const idx=m.p1===b.name?0:m.p2===b.name?1:bad('That is not your match.',403);
  let out,rack=null,next=null,input=null;
  if(kind==='forfeit'){const st=expand(m.state);out={state:m.state};rack={winner:1-idx,s:[0,0]};rack.s[1-idx]=8;rack.s[idx]=Math.min(7,rackScore(st,idx));}
  else{
   try{out=applyCommand(m.state,kind==='place'?{kind,x:b.x,y:b.y}:{kind,angle:b.angle,power:b.power,pocket:b.pocket,spin:b.spin},idx);}
   catch(e){if(e.message==='ENGINE')bad('Your table engine is out of date. Reload Book2.',409,{code:'ENGINE',engine:ENGINE});bad(e.message);}
   rack=out.rack;input=kind==='place'?{x:Math.round(b.x*1000)/1000,y:Math.round(b.y*1000)/1000}:out.input;
  }
  if(rack&&kind!=='forfeit'){const won=m.racks[rack.winner]+1;if(won<m.target)next=freshRack((m.breaker+m.rackNo)%2);}
  const res=await call('book2_commit',{...A(b),p_match:b.match,p_seq:b.seq,p_req:b.requestId,p_kind:kind,p_input:input,p_state:out.state,p_rack:rack,p_next:next});
  const reply={match:res,shot:{seq:res.acceptedSeq,kind,input,state:out.state,rack},replayed:!!res.replayed,steps:out.steps||0};
  if(res.status==='done'&&res.kind==='fixture'&&!res.replayed)reply.progress=await progress(b,res.week);
  return reply;
 }

 async function adminWeek(b,mutate){
  if(!isUuid(b.week))bad('Unknown gameweek');if(!isReq(b.requestId))bad('Request ID required');
  const wk=await call('book2_week_get',{...A(b),p_week:b.week});if(!wk)bad('Unknown gameweek');
  const g=wk.state;try{mutate(g,wk);}catch(e){if(e instanceof HttpError)throw e;bad(e.message);}
  return call('book2_week_save',{...A(b),p_req:b.requestId,p_week:wk.id,p_version:wk.version,p_state:g,p_auto:false});
 }

 const actions={
  login:async(b)=>({role:b.role,engine:ENGINE,api:API_VERSION}),
  view:async(b)=>({...(await call('book2_view',A(b))),engine:ENGINE,api:API_VERSION}),
  challenge:async(b)=>{if(typeof b.opponent!=='string')bad('Pick an opponent');return call('book2_challenge',{...A(b),p_req:b.requestId,p_opponent:b.opponent,p_target:int(b.target??1),p_state:freshRack(0),p_engine:ENGINE});},
  accept:async(b)=>{if(!isUuid(b.match))bad('Unknown match');return call('book2_respond',{...A(b),p_req:b.requestId,p_match:b.match,p_kind:'accept'});},
  decline:async(b)=>{if(!isUuid(b.match))bad('Unknown match');return call('book2_respond',{...A(b),p_req:b.requestId,p_match:b.match,p_kind:'decline'});},
  recall:async(b)=>{if(!isUuid(b.match))bad('Unknown match');return call('book2_respond',{...A(b),p_req:b.requestId,p_match:b.match,p_kind:'recall'});},
  match:async(b)=>{if(!isUuid(b.match))bad('Unknown match');const since=b.since==null?null:int(b.since);return call('book2_match_get',{...A(b),p_match:b.match,p_since:since});},
  shot:b=>command(b,'shot'),place:b=>command(b,'place'),forfeit:b=>command(b,'forfeit'),
  history:async(b)=>call('book2_history',{...A(b),p_player:typeof b.player==='string'?b.player:null,p_before:typeof b.before==='string'?b.before:null,p_limit:Number.isSafeInteger(b.limit)?b.limit:20}),
  rankings:async(b)=>aggregate(await call('book2_rankings',A(b))),
  week:async(b)=>{if(!isUuid(b.week))bad('Unknown gameweek');return call('book2_week_get',{...A(b),p_week:b.week});},
  deposit:async(b)=>call('book2_deposit',{...A(b),p_req:b.requestId,p_amount:int(b.amount)}),
  weekEnter:async(b)=>{if(!isUuid(b.week))bad('Unknown gameweek');return call('book2_week_enter',{...A(b),p_req:b.requestId,p_week:b.week,p_source:b.source==='main'?'main':'reserve'});},
  weekLeave:async(b)=>{if(!isUuid(b.week))bad('Unknown gameweek');return call('book2_week_leave',{...A(b),p_req:b.requestId,p_week:b.week});},
  fixtureStart:async(b)=>{if(!isUuid(b.week)||typeof b.fixture!=='string')bad('Unknown fixture');return call('book2_fixture_start',{...A(b),p_req:b.requestId,p_week:b.week,p_fixture:b.fixture,p_state:freshRack(0),p_engine:ENGINE});},
  // ---- Regime (admin) ----
  weekCreate:async(b)=>{const size=int(b.size);if(![10,12].includes(size))bad('Gameweeks are 10 or 12 players.');return call('book2_week_create',{...A(b),p_req:b.requestId,p_size:size,p_state:JSON.parse(JSON.stringify(L.newWeek(null,size)))});},
  weekDraw:b=>adminWeek(b,g=>L.open(g,shuffle(Object.keys(g.entries)))),
  weekPlayoffs:b=>adminWeek(b,g=>L.drawPlayoffs(g)),
  weekDecider:b=>adminWeek(b,g=>{const rows=L.standings(g),p=rows.find(r=>r.name===b.p1),q=rows.find(r=>r.name===b.p2);
   if(!(g.status==='league'&&g.fixtures.every(f=>f.result)&&p&&q&&p!==q&&p.w===q.w&&p.d===q.d))bad('Those players are not tied on wins and ball difference.');
   if([...g.fixtures,...g.deciders].some(f=>[f.p1,f.p2].includes(p.name)&&[f.p1,f.p2].includes(q.name)))bad('They have already played each other; head-to-head decides it.');
   g.deciders.push({id:'d'+(g.deciders.length+1),p1:p.name,p2:q.name,result:null});}),
  weekTiebreak:b=>adminWeek(b,g=>{if(!Array.isArray(b.order)||!b.order.every(n=>Object.hasOwn(g.entries,n))||new Set(b.order).size!==b.order.length)bad('Give an order of entrants.');if(g.status!=='league')bad('Tie order is set before the playoff draw.');g.tiebreak=b.order;}),
  weekSettle:async(b)=>{if(!isUuid(b.week))bad('Unknown gameweek');return call('book2_week_settle',{...A(b),p_req:b.requestId,p_week:b.week,p_auto:false});},
  weekCancel:async(b)=>{if(!isUuid(b.week))bad('Unknown gameweek');return call('book2_week_cancel',{...A(b),p_req:b.requestId,p_week:b.week});},
  flags:async(b)=>call('book2_admin',{...A(b),p_req:b.requestId,p_action:{t:'flags',casual:typeof b.casual==='boolean'?b.casual:null,gameweek:typeof b.gameweek==='boolean'?b.gameweek:null}}),
  void:async(b)=>{if(!isUuid(b.match))bad('Unknown match');return call('book2_admin',{...A(b),p_req:b.requestId,p_action:{t:'void',match:b.match}});},
 };
 const mutating=new Set(['challenge','accept','decline','recall','deposit','weekEnter','weekLeave','fixtureStart','weekCreate','weekSettle','weekCancel','flags','void']);

 return async function handle(body){
  try{
   if(!body||typeof body!=='object'||Array.isArray(body))bad('Bad request');
   const fn=actions[body.action];if(!fn||!Object.hasOwn(actions,body.action))bad('Unknown action',404);
   if(typeof body.name!=='string'||typeof body.pin!=='string'||body.name.length>40||body.pin.length>40)bad('Log in to Book1 first.',401);
   if(mutating.has(body.action)&&!isReq(body.requestId))bad('Request ID required');
   const auth=await call('book2_auth',A(body));if(!auth.ok)bad(auth.error||'Wrong name or PIN',401);
   const data=await fn({...body,role:auth.role});
   return {status:200,json:data??{}};
  }catch(e){
   if(e instanceof HttpError)return {status:e.status,json:{error:e.message,...(e.extra||{})}};
   log('unhandled',e&&e.stack||e);return {status:500,json:{error:'Book2 server error'}};
  }
 };
}
