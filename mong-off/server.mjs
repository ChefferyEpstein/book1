// Isolated development backend: single process, durable atomic file snapshots.
// No production credentials, no real Book1 chips. Node 22+.
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {randomUUID,randomBytes,timingSafeEqual,scryptSync} from 'node:crypto';
import {newMatch,begin,tick,position} from './rules.mjs';
import * as L from './league.mjs';
const file=process.env.BOOK2_STATE||'book2-test-state.json';
const initial=()=>({users:{},wallets:{},weeks:{},matches:{},requests:{}});
let db=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):initial();
const sessions=new Map(),listeners=new Map();
const assert=(v,msg)=>{if(!v)throw Error(msg)};
function save(next){writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600});renameSync(file+'.tmp',file);db=next;}
function hash(pin,salt){return scryptSync(pin,salt,32).toString('hex');}
function auth(req){const u=sessions.get(req.headers.authorization?.replace(/^Bearer /,''));assert(u,'Login required');return u;}
function send(res,status,value){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
function summary(m){return {id:m.id,players:m.players,status:m.status,seq:m.seq,state:m.state,fixture:m.fixture,scores:m.scores,target:m.target,last:m.last};}
function view(u){return {me:u,admin:db.users[u].admin,wallet:db.wallets[u],players:Object.keys(db.users),weeks:Object.values(db.weeks).map(w=>({...w,standings:L.standings(w)})),matches:Object.values(db.matches).filter(m=>m.players.includes(u)).map(m=>({id:m.id,players:m.players,status:m.status,seq:m.seq,scores:m.scores,fixture:m.fixture})),rankings:Object.keys(db.users).map(name=>{const ms=Object.values(db.matches).filter(m=>m.status==='done'&&m.players.includes(name));return {name,played:ms.length,wins:ms.filter(m=>m.winner===name).length,losses:ms.filter(m=>m.winner!==name).length};}).sort((a,b)=>b.wins-a.wins||a.losses-b.losses)};}
function notify(id){for(const res of listeners.get(id)||[])res.write('data: '+JSON.stringify({id,seq:db.matches[id].seq})+'\n\n');}
function match(d,u,a){const m=d.matches[a.id];assert(m&&m.players.includes(u),'Match unavailable');return m;}
function makeMatch(d,u,v,fixture=null){assert(u!==v&&d.users[v],'Invalid opponent');const id=randomUUID();const m={id,players:[u,v],status:'pending',seq:0,state:newMatch(),fixture,scores:[0,0],target:fixture?3:1,last:null,shots:[]};d.matches[id]=m;return m;}
function finish(d,m,winner){m.status='done';m.winner=m.players[winner];if(m.fixture){const w=d.weeks[m.fixture.week];L.record(w,m.fixture.id,{matchId:m.id,winner:m.winner,s1:m.scores[0],s2:m.scores[1]});}}
function action(d,u,a){const admin=()=>assert(d.users[u].admin,'Admin required');const week=()=>{const w=d.weeks[a.week];assert(w,'Unknown week');return w;};
 switch(a.type){
 case 'deposit':L.transfer(d.wallets[u],'main','reserve',a.amount);break;
 case 'newWeek':admin();assert(!Object.values(d.weeks).some(w=>!['closed','cancelled'].includes(w.status)),'Active week exists');{const id=randomUUID();d.weeks[id]=L.newWeek(id,a.size);}break;
 case 'enter':L.enter(week(),u,d.wallets[u],a.source);break;
 case 'leave':L.withdraw(week(),u,d.wallets[u]);break;
 case 'open':admin();{const w=week();const order=Object.keys(w.entries);for(let i=order.length-1;i>0;i--){const j=randomBytes(4).readUInt32LE()% (i+1);[order[i],order[j]]=[order[j],order[i]];}L.open(w,order);}break;
 case 'playoffs':admin();L.drawPlayoffs(week());break;
 case 'decider':admin();{const w=week(),rows=L.standings(w),p=rows.find(r=>r.name===a.p1),q=rows.find(r=>r.name===a.p2);assert(w.status==='league'&&w.fixtures.every(f=>f.result)&&p&&q&&p!==q&&p.w===q.w&&p.d===q.d,'Not tied');assert(![...w.fixtures,...w.deciders].some(f=>[f.p1,f.p2].includes(p.name)&&[f.p1,f.p2].includes(q.name)),'Already paired');w.deciders.push({id:randomUUID(),p1:p.name,p2:q.name,result:null});}break;
 case 'settle':admin();L.settle(week(),d.wallets);break;
 case 'cancel':admin();{const w=week();L.cancel(w,d.wallets);for(const m of Object.values(d.matches))if(m.fixture?.week===w.id&&['pending','playing'].includes(m.status)){m.status='cancelled';m.seq++;}}break;
 case 'challenge':return makeMatch(d,u,a.opponent).id;
 case 'fixture':{const w=week();assert(['league','playoffs'].includes(w.status),'Week inactive');const f=[...w.fixtures,...w.playoffs,...w.deciders].find(f=>f.id===a.fixture);assert(f&&f.p1&&f.p2&&!f.result&&[f.p1,f.p2].includes(u),'Fixture unavailable');const old=Object.values(d.matches).find(m=>m.fixture?.week===w.id&&m.fixture.id===f.id&&['pending','playing'].includes(m.status));if(old)return old.id;const m=makeMatch(d,f.p1,f.p2,{week:w.id,id:f.id});m.status='playing';return m.id;}
 case 'accept':case 'decline':case 'recall':{const m=match(d,u,a);assert(m.status==='pending'&&m.players[a.type==='recall'?0:1]===u,'Invalid challenge action');m.status=a.type==='accept'?'playing':'cancelled';m.seq++;return m.id;}
 case 'shot':case 'place':case 'forfeit':{const m=match(d,u,a);assert(m.status==='playing'&&a.seq===m.seq,'Stale or inactive match');const p=m.players.indexOf(u);if(a.type==='forfeit'){m.scores[1-p]=m.target;finish(d,m,1-p);m.last=null;}else{assert(m.state.turn===p,'Not your turn');if(a.type==='place'){assert(position(m.state,a.x,a.y),'Illegal placement');m.last=null;}else{assert(a.pocket===null||(Number.isInteger(a.pocket)&&a.pocket>=0&&a.pocket<6),'Invalid pocket');const before=structuredClone(m.state);assert(begin(m.state,a.angle,a.power,a.pocket),'Invalid shot');let n=0;while(m.state.shot&&n++<8000)tick(m.state);assert(!m.state.shot,'Simulation exceeded limit');m.last={seq:m.seq+1,before,angle:a.angle,power:a.power,pocket:a.pocket};m.shots.push({seq:m.seq+1,angle:a.angle,power:a.power,pocket:a.pocket,final:structuredClone(m.state)});if(m.state.winner!==null){const win=m.state.winner;m.scores[win]++;if(m.scores[win]>=m.target)finish(d,m,win);else{m.state=newMatch();m.state.turn=(m.scores[0]+m.scores[1])%2;m.state.message='Next rack';}}}}m.seq++;return m.id;}
 default:throw Error('Unknown action');
 }return null;
}
const mime={'.html':'text/html','.mjs':'text/javascript'};
const staticFiles={'/':'index.html','/index.html':'index.html','/physics.mjs':'physics.mjs','/rules.mjs':'rules.mjs','/league.mjs':'league.mjs','/online.mjs':'online.mjs','/book2.html':'book2.html'};
const server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost'),p=url.pathname;
 if(req.method==='GET'&&staticFiles[p]){const f=staticFiles[p];res.writeHead(200,{'Content-Type':mime[f.slice(f.lastIndexOf('.'))]});res.end(readFileSync(new URL(f,import.meta.url)));return;}
 if(req.method==='POST'){let raw='';for await(const chunk of req){raw+=chunk;assert(raw.length<16000,'Request too large');}const a=JSON.parse(raw);
 if(p==='/api/login'){const name=a.name,pin=a.pin;assert(typeof name==='string'&&/^[A-Za-z0-9 _-]{1,30}$/.test(name)&&!['__proto__','constructor','prototype'].includes(name)&&typeof pin==='string'&&pin.length>=6&&pin.length<=100,'Invalid test account');let user=db.users[name];if(!user){assert(process.env.BOOK2_TEST_SIGNUP==='1','Test signup disabled');const next=structuredClone(db),salt=randomBytes(16).toString('hex');next.users[name]={salt,hash:hash(pin,salt),admin:Object.keys(next.users).length===0};next.wallets[name]={main:250000,reserve:0,reserveCommitted:0};save(next);user=db.users[name];}assert(timingSafeEqual(Buffer.from(user.hash,'hex'),Buffer.from(hash(pin,user.salt),'hex')),'Invalid login');const token=randomBytes(32).toString('hex');sessions.set(token,name);send(res,200,{token,name});return;}
 const u=auth(req);assert(p==='/api/action','Unknown endpoint');assert(typeof a.requestId==='string'&&/^[a-f0-9-]{36}$/.test(a.requestId),'Request ID required');const key=u+':'+a.requestId;if(Object.hasOwn(db.requests,key)){send(res,200,db.requests[key]);return;}const next=structuredClone(db),id=action(next,u,a),result={id};next.requests[key]=result;const changed=Object.keys(next.matches).filter(k=>next.matches[k].seq!==db.matches[k]?.seq);save(next);for(const k of changed)notify(k);send(res,200,result);return;}
 const u=auth(req);if(p==='/api/view'){send(res,200,view(u));return;}if(p==='/api/match'){send(res,200,summary(match(db,u,{id:url.searchParams.get('id')})));return;}if(p==='/api/events'){const m=match(db,u,{id:url.searchParams.get('id')});res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});res.write('data: '+JSON.stringify({id:m.id,seq:m.seq})+'\n\n');if(!listeners.has(m.id))listeners.set(m.id,new Set());listeners.get(m.id).add(res);const timer=setInterval(()=>res.write(': heartbeat\n\n'),20000);res.on('close',()=>{clearInterval(timer);listeners.get(m.id)?.delete(res);});return;}send(res,404,{error:'Unknown endpoint'});
 }catch(e){if(!res.headersSent)send(res,400,{error:e.message});else res.end();}});
server.listen(Number(process.env.PORT||8787),'127.0.0.1',()=>console.log('Book2 isolated test server running'));
