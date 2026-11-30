// Book2 online client: lobby, challenges, live matches, gameweeks, savings, history, rankings, Regime controls.
// Egress model: compact commands up, settled table states down, Realtime only carries {match, seq} hints.
import {ENGINE,expand,compact,normaliseShot,begin,position,applyCommand} from './rules.mjs';
import {standings,resolvedOrder,PRIZES} from './league.mjs';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('en-GB');
const slug=n=>'book2-p-'+String(n).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
const uuid=()=>crypto.randomUUID?crypto.randomUUID():'r'+Date.now().toString(36)+Math.random().toString(36).slice(2,12);
const SLOT={gold:'Gold',silver:'Silver',bronze:'Bronze',mongoff:'Mong Off'};

function config(){
 let cfg=null;try{cfg=window.parent&&window.parent!==window&&window.parent.BOOK_CONFIG;}catch{}
 cfg=cfg||window.BOOK_CONFIG||null;
 const q=new URLSearchParams(location.search),api=q.get('api');
 const local=api&&/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(api);
 return {url:cfg?.url,key:cfg?.key,fn:local?api+'/book2':cfg?.url?cfg.url+'/functions/v1/book2':null,realtime:!local&&!!cfg?.url};
}
function storedCred(){for(const k of ['book1.cred','book2.cred']){try{const c=JSON.parse(sessionStorage.getItem(k)||'null');if(c&&c.name&&c.pin)return c;}catch{}}return null;}

export class Online{
 constructor(host,root){
  this.host=host;this.root=root;this.cfg=config();this.cred=storedCred();this.view=null;this.tab='lobby';this.match=null;this.queue=[];this.anim=null;this.pending=null;
  this.notice='';this.err='';this.history=null;this.rankings=null;this.channels=[];this.rt=false;this.timer=null;this.regimeOnly=new URLSearchParams(location.search).get('view')==='regime';
  root.addEventListener('click',e=>{
   // Submit buttons are handled here too, so forms work even where an iframe sandbox blocks form submission.
   const sub=e.target.closest('button');const f=sub&&!sub.dataset.act&&sub.type!=='button'&&sub.closest('form[data-act]');
   if(f){e.preventDefault();if(f.reportValidity&&!f.reportValidity())return;this.act(f.dataset.act,Object.fromEntries(new FormData(f)));return;}
   const b=e.target.closest('[data-act]');if(b&&b.tagName!=='FORM'){e.preventDefault();this.act(b.dataset.act,b.dataset);}});
  root.addEventListener('submit',e=>{e.preventDefault();const f=e.target;this.act(f.dataset.act,Object.fromEntries(new FormData(f)));});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&this.active)this.resync();});
 }
 get active(){return !!this.match&&this.match.status==='playing';}
 get me(){return this.cred?.name;}
 myIdx(m=this.match){return m?(m.p1===this.me?0:m.p2===this.me?1:-1):-1;}
 // ---------- network ----------
 async call(action,extra={}){
  if(!this.cfg.fn)throw Error('Book2 online needs the Book1 cloud connection.');
  const body={action,name:this.cred?.name,pin:this.cred?.pin,requestId:uuid(),...extra};
  const headers={'Content-Type':'application/json'};if(this.cfg.key){headers.Authorization='Bearer '+this.cfg.key;headers.apikey=this.cfg.key;}
  let res;try{res=await fetch(this.cfg.fn,{method:'POST',headers,body:JSON.stringify(body)});}catch{throw Object.assign(Error('Connection lost. Retrying when you are back online.'),{offline:true});}
  const json=await res.json().catch(()=>({error:'Book2 server error'}));
  if(!res.ok)throw Object.assign(Error(json.error||'Request failed'),{status:res.status,code:json.code,data:json});
  return json;
 }
 async start(){
  if(!this.cred){this.render();return;}
  try{await this.refresh();this.subscribe();this.loop();}catch(e){if(e.status===401){this.cred=null;try{sessionStorage.removeItem('book2.cred');}catch{}}this.err=e.message;this.render();}
 }
 async refresh(){this.view=await this.call('view');if(this.view.engine!==ENGINE)this.err='Book2 has been updated. Reload this page to get the new table engine.';
  if(this.match){const live=this.view.matches.find(x=>x.id===this.match.id);if(!live&&this.match.status==='playing')await this.sync(true);}
  this.render();}
 loop(){clearInterval(this.timer);this.timer=setInterval(()=>{if(document.hidden)return;
  // safety-net polling: fast only while waiting on an opponent without a live Realtime channel
  const waiting=this.active&&this.match.turn!==this.myIdx()&&!this.anim;this.tick=(this.tick||0)+1;
  if(waiting&&(!this.rt||this.tick%10===0))this.sync();else if(this.active&&!this.anim&&!this.pending&&this.tick%(this.rt?15:3)===0)this.sync();else if(!this.match&&!this.rt&&this.tick%3===0)this.refresh().catch(()=>{});
 },4000);}
 subscribe(){
  if(!this.cfg.realtime)return;let lib=null;try{lib=window.parent!==window&&window.parent.supabase;}catch{}lib=lib||window.supabase;
  const go=L=>{try{this.sb=this.sb||L.createClient(this.cfg.url,this.cfg.key);const ch=this.sb.channel(slug(this.me)).on('broadcast',{event:'m'},p=>this.hint(p.payload)).on('broadcast',{event:'challenge'},()=>this.refresh().catch(()=>{}))
   .subscribe(s=>{this.rt=s==='SUBSCRIBED';if(this.rt)this.resync();});const lobby=this.sb.channel('book2-lobby').on('broadcast',{event:'w'},()=>this.refreshWeek()).subscribe();this.channels.push(ch,lobby);}catch{this.rt=false;}};
  if(lib?.createClient)go(lib);else{const s=document.createElement('script');s.src='./vendor/supabase.js';s.onload=()=>window.supabase&&go(window.supabase);document.head.appendChild(s);}
 }
 watch(id){if(!this.sb)return;if(this.matchCh)this.sb.removeChannel(this.matchCh);this.matchCh=this.sb.channel('book2-m-'+id).on('broadcast',{event:'m'},p=>this.hint(p.payload)).subscribe();}
 hint(p){if(!p||!p.m)return;if(this.match&&p.m===this.match.id){if(p.s===-1||p.s>this.match.seq)this.sync();}else this.refresh().catch(()=>{});}
 async refreshWeek(){if(!this.view)return;try{const w=this.view.week?.id?await this.call('week',{week:this.view.week.id}):null;if(w&&w.status!==this.view.week?.status||!w)return this.refresh();this.view.week=w;this.render();}catch{}}
 resync(){if(this.match)this.sync();else this.refresh().catch(()=>{});}
 // ---------- matches ----------
 async open(id){
  this.queue=[];this.anim=null;this.pending=null;
  const m=await this.call('match',{match:id});this.match=m;this.known={seq:m.seq,state:m.state};this.host.setTable(expand(m.state));this.watch(id);this.render();this.host.refresh();
 }
 close(){this.match=null;this.queue=[];this.anim=null;this.pending=null;if(this.matchCh&&this.sb)this.sb.removeChannel(this.matchCh);this.matchCh=null;this.host.leaveOnline();this.refresh().catch(()=>{});}
 // Fetch the snapshot plus any commands we missed, replay them locally, then reconcile to the authoritative table.
 async sync(force){
  if(!this.match||this.syncing)return;this.syncing=true;
  try{
   const since=this.known?.seq??this.match.seq;const r=await this.call('match',{match:this.match.id,since});
   let st=this.known?.state,seq=since;
   for(const s of r.shots){if(s.seq<=seq)continue;if(s.seq!==seq+1||!st){st=null;break;}
    if(s.player!==this.me||!this.pending){const idx=s.player===r.p1?0:1;if(s.kind!=='forfeit')this.queue.push({from:st,cmd:{kind:s.kind,...s.input},idx,to:s.state});}
    st=s.state;seq=s.seq;}
   const more=r.shots.length===40&&seq<r.seq;
   this.match=r;this.known={seq:r.seq,state:r.state};if(!st&&!more){this.queue=[];this.snap();}
   if(more){this.syncing=false;return this.sync();}
   this.pump();this.render();this.host.refresh();
  }catch(e){if(!e.offline)this.err=e.message;this.render();}finally{this.syncing=false;}
 }
 snap(){if(this.match)this.host.setTable(expand(this.match.state));}
 pump(){
  if(this.anim||this.host.animating())return;
  const next=this.queue.shift();if(!next){if(!this.pending)this.snap();this.render();this.host.refresh();return;}
  const m=expand(next.from);this.anim=next;
  if(next.cmd.kind==='place'){position(m,next.cmd.x,next.cmd.y);this.host.setTable(m);this.settled();return;}
  const s=normaliseShot(next.cmd);if(!s||!begin(m,s.angle,s.power,s.pocket,s.spin)){this.anim=null;this.snap();return;}
  this.host.setTable(m);this.host.refresh();
 }
 settled(){
  const a=this.anim;if(!a)return;
  if(a.to){this.anim=null;this.host.setTable(expand(a.to));this.pump();}
  else this.render(); // our own shot: waiting for the server's confirmation
 }
 canShoot(){return this.active&&!this.pending&&!this.anim&&!this.queue.length&&this.match.turn===this.myIdx()&&this.match.engine===ENGINE&&!this.syncing;}
 async shoot(shot){
  if(!this.canShoot())return false;const cmd={kind:'shot',...shot},idx=this.myIdx();
  let predicted;try{predicted=applyCommand(this.match.state,cmd,idx);}catch(e){this.err=e.message;this.render();return false;}
  const item={from:this.match.state,cmd,idx,to:null};this.queue=[];this.pending=item;this.anim=null;this.queue.push(item);this.pump();this.render();
  const s=normaliseShot(cmd);
  try{const r=await this.call('shot',{match:this.match.id,seq:this.match.seq,engine:ENGINE,angle:s.angle,power:s.power,pocket:s.pocket,spin:s.spin});
   item.to=r.shot.state;if(JSON.stringify(r.shot.state)!==JSON.stringify(predicted.state))console.warn('[book2] reconciled prediction to server result');
   this.match=r.match;this.known={seq:r.match.seq,state:r.match.state};this.pending=null;if(r.progress?.settled)this.notice='Gameweek settled. Prizes have been paid into main balances.';
   if(this.anim===item&&!this.host.animating())this.settled();
  }catch(e){this.pending=null;this.queue=[];this.anim=null;this.err=e.message;await this.sync(true);this.snap();}
  this.render();this.host.refresh();return true;
 }
 async place(x,y){
  if(!this.canShoot()||!this.match.hand)return false;
  try{applyCommand(this.match.state,{kind:'place',x,y},this.myIdx());}catch(e){this.err=e.message;this.render();return false;}
  this.pending={};this.render();
  try{const r=await this.call('place',{match:this.match.id,seq:this.match.seq,engine:ENGINE,x,y});this.match=r.match;this.known={seq:r.match.seq,state:r.match.state};this.pending=null;this.snap();}
  catch(e){this.pending=null;this.err=e.message;await this.sync(true);}
  this.render();this.host.refresh();return true;
 }
 // ---------- actions ----------
 async act(a,d){
  this.err='';this.notice='';
  try{switch(a){
   case 'login':{this.cred={name:String(d.name||'').trim(),pin:String(d.pin||'')};const r=await this.call('login');try{sessionStorage.setItem('book2.cred',JSON.stringify(this.cred));}catch{}this.notice='Signed in'+(r.role==='admin'?' (regime)':'');await this.start();return;}
   case 'tab':this.tab=d.tab;if(d.tab==='gameweek'||d.tab==='lobby'||d.tab==='savings'){this.render();await this.refresh();return;}if(d.tab==='history'&&!this.history)await this.loadHistory();if(d.tab==='rankings'&&!this.rankings)this.rankings=await this.call('rankings');break;
   case 'challenge':await this.call('challenge',{opponent:d.opponent,target:+d.target||1});this.notice='Challenge sent to '+d.opponent+'.';await this.refresh();return;
   case 'accept':{const m=await this.call('accept',{match:d.id});await this.open(m.id);return;}
   case 'decline':case 'recall':await this.call(a,{match:d.id});await this.refresh();return;
   case 'open':await this.open(d.id);return;
   case 'back':this.close();return;
   case 'forfeit':if(!confirm('Forfeit this match? Your opponent wins.'))return;await this.call('forfeit',{match:this.match.id,seq:this.match.seq});await this.sync(true);break;
   case 'deposit':{const n=Math.floor(+d.amount);const w=await this.call('deposit',{amount:n});this.view.wallet=w;this.notice=fmt(n)+' chips moved into Book2 savings. This cannot be reversed.';break;}
   case 'enter':{const r=await this.call('weekEnter',{week:d.week,source:d.source});this.view.week=r.week;this.view.wallet=r.wallet;this.notice='You are in Book2 gameweek '+r.week.n+'.';break;}
   case 'leave':{const r=await this.call('weekLeave',{week:d.week});this.view.week=r.week;this.view.wallet=r.wallet;this.notice='Entry returned to '+(d.source==='main'?'your main balance':'Book2 savings')+'.';break;}
   case 'fixture':{const m=await this.call('fixtureStart',{week:d.week,fixture:d.fixture});await this.open(m.id);return;}
   case 'more':await this.loadHistory(true);break;
   case 'h2h':this.h2h=[d.a,d.b];break;
   case 'flags':await this.call('flags',{[d.flag]:d.value==='on'});await this.refresh();return;
   case 'weekCreate':await this.call('weekCreate',{size:+d.size});await this.refresh();return;
   case 'weekDraw':case 'weekPlayoffs':case 'weekSettle':case 'weekCancel':
    if(a==='weekCancel'&&!confirm('Cancel this gameweek and refund every entry to where it came from?'))return;
    if(a==='weekSettle'&&!confirm('Pay out this gameweek now?'))return;
    await this.call(a,{week:d.week});await this.refresh();return;
   case 'weekDecider':await this.call('weekDecider',{week:d.week,p1:d.p1,p2:d.p2});await this.refresh();return;
   case 'weekTiebreak':await this.call('weekTiebreak',{week:d.week,order:String(d.order).split(',').map(s=>s.trim()).filter(Boolean)});await this.refresh();return;
   case 'void':if(!confirm('Void this match?'))return;await this.call('void',{match:d.id||this.match?.id});if(this.match)this.close();else await this.refresh();return;
   case 'logout':try{sessionStorage.removeItem('book2.cred');}catch{}this.cred=null;this.view=null;this.close();break;
  }}catch(e){this.err=e.message;if(e.code==='STALE')await this.refresh().catch(()=>{});}
  this.render();
 }
 async loadHistory(more){const before=more&&this.history?.length?this.history[this.history.length-1].finishedAt:null;const rows=await this.call('history',{limit:15,before});this.history=more?[...(this.history||[]),...rows]:rows;this.historyDone=rows.length<15;}
 // ---------- rendering ----------
 names(m=this.match){return m?[m.p1,m.p2]:['Player 1','Player 2'];}
 say(msg,m=this.match){const n=this.names(m);return String(msg||'').replace(/Player ([12])/g,(_,i)=>n[i-1]);}
 status(){
  if(!this.match)return '';const m=this.match,me=this.myIdx(),n=this.names();
  if(m.status==='done')return (m.winner===this.me?'You won':m.winner+' won')+(m.endReason==='forfeit'?' (forfeit)':'')+'.';
  if(m.status!=='playing')return 'Match '+m.status+'.';
  if(this.pending&&this.anim)return 'Shot in play…';if(this.pending)return 'Confirming with the Book…';if(this.anim||this.queue.length)return n[1-me]+'’s shot…';
  if(m.turn===me)return (m.hand?'Ball in hand: place the white, then shoot.':'Your shot. '+this.say(m.state.msg));
  return 'Waiting for '+n[m.turn]+(this.rt?'':' (checking every few seconds)')+'.';
 }
 render(){
  const v=this.view,r=this.root;
  if(!this.cfg.fn){r.innerHTML='<p class="hint">Online play needs the Book1 cloud connection. Open Book2 from inside Book1.</p>';return;}
  if(!this.cred){r.innerHTML=`<form class="card" data-act="login"><h3>Book2 online</h3><p class="hint">Use your Book1 name and PIN.</p><div class="row"><input name="name" placeholder="Name" autocomplete="username" required><input name="pin" type="password" placeholder="PIN" autocomplete="current-password" required><button>Sign in</button></div>${this.err?`<p class="err">${esc(this.err)}</p>`:''}</form>`;return;}
  if(!v){r.innerHTML=`<p class="hint">${this.err?'<span class="err">'+esc(this.err)+'</span>':'Connecting to Book2…'}</p>`;return;}
  const msg=(this.err?`<p class="err" role="alert">${esc(this.err)}</p>`:'')+(this.notice?`<p class="ok" role="status">${esc(this.notice)}</p>`:'');
  if(this.match){r.innerHTML=this.renderMatch()+msg;return;}
  const tabs=this.regimeOnly?[['regime','Regime']]:[['lobby','Lobby'+this.badge()],['gameweek','Gameweek'],['savings','Savings'],['history','History'],['rankings','Rankings'],...(v.role==='admin'?[['regime','Regime']]:[])];
  if(this.regimeOnly)this.tab='regime';
  const body={lobby:()=>this.renderLobby(),gameweek:()=>this.renderWeek(),savings:()=>this.renderSavings(),history:()=>this.renderHistory(),rankings:()=>this.renderRankings(),regime:()=>this.renderRegime()}[this.tab]||(()=>'');
  r.innerHTML=`<div class="who"><span>Signed in as <b>${esc(v.me)}</b>${v.role==='admin'?' · regime':''}</span><span class="small">${this.rt?'● live':'○ polling'} · main ${fmt(v.wallet.main)} · savings ${fmt(v.wallet.reserve)}</span></div>
  <nav class="tabs" role="tablist">${tabs.map(([k,l])=>`<button role="tab" aria-selected="${this.tab===k}" class="${this.tab===k?'on':''}" data-act="tab" data-tab="${k}">${l}</button>`).join('')}</nav>${msg}${body()}`;
 }
 badge(){const v=this.view;const n=v.matches.filter(m=>(m.status==='pending'&&m.p2===v.me)||(m.status==='playing'&&m.turn===this.myIdx(m))).length;return n?` <span class="pill">${n}</span>`:'';}
 renderMatch(){
  const m=this.match,me=this.myIdx(),n=this.names(),racks=m.target>1?` · racks ${m.racks[0]}–${m.racks[1]} (first to ${m.target})`:'';
  const fx=m.kind==='fixture'?` · Gameweek fixture`:'';
  return `<div class="matchbar"><button data-act="back">← Lobby</button><span><b>${esc(n[0])}</b> v <b>${esc(n[1])}</b>${racks}${fx}</span>
  ${m.status==='playing'&&me>=0?'<button data-act="forfeit" class="ghost">Forfeit</button>':''}${this.view.role==='admin'&&m.status==='playing'?' <button data-act="void" class="ghost">Void</button>':''}</div>
  <p class="turn ${m.status==='playing'&&m.turn===me?'mine':''}" role="status">${esc(this.status())}</p>`;
 }
 renderLobby(){
  const v=this.view,me=v.me,mine=v.matches;
  const inc=mine.filter(m=>m.status==='pending'&&m.p2===me),out=mine.filter(m=>m.status==='pending'&&m.p1===me),live=mine.filter(m=>m.status==='playing');
  const opp=v.players.filter(p=>p!==me);
  const row=(m,btns)=>`<li><span>${esc(m.p1===me?m.p2:m.p1)}${m.kind==='fixture'?' <span class="tag">fixture</span>':m.target>1?' <span class="tag">first to '+m.target+'</span>':''}</span><span>${btns}</span></li>`;
  return `${v.flags.casual?'':'<p class="hint">Online casual matches are not switched on yet.</p>'}
  <section><h3>Your turn and active matches</h3>${live.length?'<ul class="list">'+live.map(m=>row(m,`<b class="${m.turn===this.myIdx(m)?'go':''}">${m.turn===this.myIdx(m)?'Your turn':'Their turn'}</b> <button data-act="open" data-id="${m.id}">Open</button>`)).join('')+'</ul>':'<p class="hint">No live matches.</p>'}</section>
  <section><h3>Incoming challenges</h3>${inc.length?'<ul class="list">'+inc.map(m=>row(m,`<button data-act="accept" data-id="${m.id}">Accept</button> <button class="ghost" data-act="decline" data-id="${m.id}">Decline</button>`)).join('')+'</ul>':'<p class="hint">None.</p>'}</section>
  <section><h3>Outgoing challenges</h3>${out.length?'<ul class="list">'+out.map(m=>row(m,`<span class="small">waiting</span> <button class="ghost" data-act="recall" data-id="${m.id}">Recall</button>`)).join('')+'</ul>':'<p class="hint">None.</p>'}</section>
  <form data-act="challenge" class="row"><label>Challenge <select name="opponent" required>${opp.map(p=>`<option>${esc(p)}</option>`).join('')}</select></label><label>Race to <select name="target"><option value="1">1 rack</option><option value="3">3 racks</option><option value="5">5 racks</option></select></label><button ${v.flags.casual?'':'disabled'}>Send challenge</button></form>`;
 }
 renderSavings(){
  const w=this.view.wallet,room=Math.max(0,w.cap-w.reserve-w.committed);
  return `<section><h3>Book2 savings</h3><div class="stats"><div><small>Main balance</small><b>${fmt(w.main)}</b></div><div><small>Book2 savings</small><b>${fmt(w.reserve)}</b></div><div><small>In play (entries)</small><b>${fmt(w.committed)}</b></div><div><small>Room under cap</small><b>${fmt(room)}</b></div></div>
  <p class="hint">Savings hold up to 100,000 chips (two gameweek entries), counting entries already in play. Transfers are one way: chips cannot come back to your main balance, and the casino cannot touch them. Prize winnings go to your main balance. Cancelled entries go back where they came from.</p>
  ${this.view.flags.gameweek?`<form data-act="deposit" class="row"><input name="amount" type="number" min="1" step="1" max="${Math.min(room,w.main)}" placeholder="Chips" required><button ${room&&w.main?'':'disabled'}>Move into savings</button></form>`:'<p class="hint">Chip savings are not switched on yet.</p>'}</section>`;
 }
 renderWeek(){
  const v=this.view,wk=v.week,me=v.me;if(!wk)return '<p class="hint">No Book2 gameweek has been run yet.</p>';
  const g=wk.state,inn=Object.hasOwn(g.entries,me),n=Object.keys(g.entries).length,P=PRIZES[wk.size];
  const prizeList=Object.entries(P).map(([k,[a,b]])=>`<li>${SLOT[k]}: ${fmt(a)}${b?' / '+fmt(b):''}</li>`).join('');
  let h=`<section><h3>Book2 gameweek ${wk.n} <span class="tag">${wk.size}-player</span> <span class="tag">${esc(wk.status)}</span></h3><p class="small">Entry 50,000 chips · pot ${fmt(wk.size*50000)} · ${n}/${wk.size} in</p><ul class="prizes">${prizeList}</ul>`;
  if(wk.status==='signup'){
   if(inn)h+=`<p>You are in (paid from ${g.entries[me]==='main'?'main balance':'savings'}).</p><button class="ghost" data-act="leave" data-week="${wk.id}" data-source="${g.entries[me]}">Withdraw entry</button>`;
   else if(v.flags.gameweek)h+=`<div class="row"><button data-act="enter" data-week="${wk.id}" data-source="reserve" ${v.wallet.reserve>=50000?'':'disabled'}>Enter from savings</button><button data-act="enter" data-week="${wk.id}" data-source="main" ${v.wallet.main>=50000?'':'disabled'}>Enter from main balance</button></div>`;
   h+=`<p class="small">Entrants: ${Object.keys(g.entries).map(esc).join(', ')||'none yet'}</p>`;
  }
  if(g.fixtures.length){
   const mineF=[...g.fixtures,...g.deciders,...g.playoffs].filter(f=>f.p1===me||f.p2===me);
   const play=f=>f.result?`<b>${f.result.s1}–${f.result.s2}</b>`:(f.p1&&f.p2&&['league','playoffs'].includes(wk.status)?`<button data-act="fixture" data-week="${wk.id}" data-fixture="${esc(f.id)}">Play</button>`:'<span class="small">TBC</span>');
   const label=f=>f.phase?SLOT[f.slot]+' '+(f.phase==='semi'?'semi':'final'):f.round?'Round '+f.round:'Decider';
   if(mineF.length)h+=`<h4>Your fixtures</h4><ul class="list">${mineF.map(f=>`<li><span>${label(f)} · ${esc(f.p1===me?f.p2||'TBC':f.p1)}</span><span>${play(f)}</span></li>`).join('')}</ul>`;
   const st=standings(g);let order=null;try{if(g.fixtures.every(f=>f.result))order=resolvedOrder(g);}catch{}
   const rows=order?order.map(nm=>st.find(r=>r.name===nm)):st;
   h+=`<h4>Standings</h4><div class="scroll"><table><thead><tr><th>#</th><th>Player</th><th>P</th><th>W</th><th>L</th><th>+/-</th><th>Form</th></tr></thead><tbody>${rows.map((r,i)=>`<tr class="${r.name===me?'me':''}"><td>${i+1}</td><td>${esc(r.name)}</td><td>${r.played}</td><td>${r.w}</td><td>${r.l}</td><td>${r.d>0?'+':''}${r.d}</td><td>${r.form.join('')}</td></tr>`).join('')}</tbody></table></div>`;
   if(g.deciders.length)h+=`<h4>Deciders</h4><ul class="list">${g.deciders.map(f=>`<li><span>${esc(f.p1)} v ${esc(f.p2)}</span><span>${f.result?esc(f.result.winner)+' won':'to play'}</span></li>`).join('')}</ul>`;
   if(g.playoffs.length)h+=`<h4>Playoffs</h4><ul class="list">${g.playoffs.map(f=>`<li><span>${label(f)}: ${esc(f.p1||'TBC')} v ${esc(f.p2||'TBC')}</span><span>${f.result?esc(f.result.winner)+' '+f.result.s1+'–'+f.result.s2:'to play'}</span></li>`).join('')}</ul>`;
   if(wk.status==='league'&&g.fixtures.every(f=>f.result)&&!g.playoffs.length)h+='<p class="hint">League complete. The regime is resolving a tie before the playoff draw.</p>';
  }
  if(wk.status==='closed')h+=`<h4>Prizes paid</h4><ul class="list">${g.prizes.map(p=>`<li><span>${SLOT[p.slot]} ${p.place===1?'winner':'runner-up'}: ${esc(p.player)}</span><b>${fmt(p.amount)}</b></li>`).join('')}</ul>`;
  if(wk.status==='cancelled')h+='<p class="hint">This gameweek was cancelled and every entry was refunded.</p>';
  return h+'</section>';
 }
 renderHistory(){
  if(!this.history)return '<p class="hint">Loading…</p>';const me=this.view.me;
  return `<section><h3>Match history</h3>${this.history.length?'<ul class="list">'+this.history.map(m=>`<li><span>${esc(m.p1)} v ${esc(m.p2)} ${m.kind==='fixture'?'<span class="tag">fixture</span>':''}</span><span>${m.winner===me?'<b class="go">W</b>':m.p1===me||m.p2===me?'L':''} ${esc(m.winner)} ${m.target>1?m.racks.join('–'):m.result?.balls?m.result.balls.join('–'):''}${m.endReason==='forfeit'?' (ff)':''} <span class="small">${new Date(m.finishedAt).toLocaleDateString('en-GB')}</span></span></li>`).join('')+'</ul>':'<p class="hint">No completed matches yet.</p>'}
  ${this.historyDone?'':'<button class="ghost" data-act="more">Load more</button>'}</section>`;
 }
 renderRankings(){
  const r=this.rankings;if(!r)return '<p class="hint">Loading…</p>';const me=this.view.me;const ps=r.table.map(x=>x.name);
  const [a,b]=this.h2h||[me,ps.find(p=>p!==me)];const key=[a,b].sort().join('|'),rec=r.h2h[key]||{};
  return `<section><h3>Book2 rankings</h3><div class="scroll"><table><thead><tr><th>#</th><th>Player</th><th>P</th><th>W</th><th>L</th><th>Racks +/-</th><th>Form</th><th>GWs</th><th>Titles</th><th>Prize chips</th></tr></thead><tbody>
  ${r.table.map((x,i)=>`<tr class="${x.name===me?'me':''}"><td>${i+1}</td><td>${esc(x.name)}</td><td>${x.played}</td><td>${x.wins}</td><td>${x.losses}</td><td>${x.racksFor-x.racksAgainst}</td><td>${x.form.join('')}</td><td>${x.weeks}</td><td>${x.titles}</td><td>${fmt(x.prizeChips)}</td></tr>`).join('')||'<tr><td colspan="10">No results yet.</td></tr>'}</tbody></table></div>
  <h4>Head to head</h4><form data-act="h2h" class="row"><select name="a">${ps.map(p=>`<option ${p===a?'selected':''}>${esc(p)}</option>`).join('')}</select> v <select name="b">${ps.map(p=>`<option ${p===b?'selected':''}>${esc(p)}</option>`).join('')}</select><button class="ghost">Compare</button></form>
  ${a&&b&&a!==b?`<p><b>${esc(a)}</b> ${rec[a]||0} – ${rec[b]||0} <b>${esc(b)}</b></p>`:''}</section>`;
 }
 renderRegime(){
  const v=this.view;if(v.role!=='admin')return '<p class="hint">Regime only.</p>';const wk=v.week,open=wk&&['signup','league','playoffs'].includes(wk.status);
  const f=(flag,on,label)=>`<button data-act="flags" data-flag="${flag}" data-value="${on?'off':'on'}" class="${on?'':'ghost'}">${label}: ${on?'ON':'off'}</button>`;
  let h=`<section><h3>Book2 controls</h3><div class="row">${f('casual',v.flags.casual,'Online casual matches')}${f('gameweek',v.flags.gameweek,'Gameweek chip transactions')}</div>`;
  if(!open)h+=`<div class="row"><button data-act="weekCreate" data-size="12">New 12-player gameweek</button><button data-act="weekCreate" data-size="10">New 10-player gameweek</button></div>`;
  if(wk){h+=`<p>Gameweek ${wk.n}: <b>${esc(wk.status)}</b> · ${Object.keys(wk.state.entries).length}/${wk.size} entries · escrow ${fmt(wk.escrow)}</p>`;
   if(open){const ents=Object.keys(wk.state.entries).sort();const opts=ents.map(p=>`<option>${esc(p)}</option>`).join('');
    h+=`<div class="row">${wk.status==='signup'?`<button data-act="weekDraw" data-week="${wk.id}">Make the draw</button>`:''}${wk.status==='league'?`<button data-act="weekPlayoffs" data-week="${wk.id}">Draw playoffs</button>`:''}${wk.status==='playoffs'?`<button data-act="weekSettle" data-week="${wk.id}">Settle prizes</button>`:''}<button class="ghost" data-act="weekCancel" data-week="${wk.id}">Cancel and refund</button></div>`;
    if(wk.status==='league')h+=`<form data-act="weekDecider" class="row"><input type="hidden" name="week" value="${wk.id}">Decider <select name="p1">${opts}</select> v <select name="p2">${opts}</select><button class="ghost">Add decider</button></form>
     <form data-act="weekTiebreak" class="row"><input type="hidden" name="week" value="${wk.id}"><input name="order" placeholder="Multiway tie order, comma separated" size="40"><button class="ghost">Set tie order</button></form>`;}}
  return h+'<p class="hint">Results are recorded automatically from authoritative matches. Playoffs draw and prizes settle automatically when every match is in; these buttons are for ties and recovery.</p></section>';
 }
}
