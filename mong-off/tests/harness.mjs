// Local Postgres harness: a replica of the production surfaces Book2 touches, plus the real v85 migration.
// Requires a disposable Postgres (TEST_PG_PORT, default 54329) and the `pg` package on NODE_PATH.
import pg from 'pg';import {readFileSync} from 'node:fs';
import {createHandler} from '../../supabase/functions/book2/handler.mjs';
const here=p=>new URL(p,import.meta.url);
export const pool=new pg.Pool({host:'127.0.0.1',port:+(process.env.TEST_PG_PORT||54329),user:'postgres',password:process.env.TEST_PG_PASSWORD||'pw',database:'postgres',max:30});
export const sql=async(q,p)=>(await pool.query(q,p)).rows;
export async function rpc(fn,args={}){const keys=Object.keys(args);const c=await pool.connect();try{await c.query('begin');await c.query('set local role service_role');
 const r=await c.query(`select public.${fn}(${keys.map((k,i)=>`${k}=>$${i+1}`).join(',')}) as r`,keys.map(k=>args[k]!==null&&typeof args[k]==='object'?JSON.stringify(args[k]):args[k]));await c.query('commit');return r.rows[0].r;}
 catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();}}
export const NAMES=['Chef','Lorcan','Tom','Ethan','Jack','Josh','Lukas','Rishi','Ewan','Callum','Ross','Bish','Stein','Gav'];
export async function reset(){
 await sql(readFileSync(here('./replica.sql'),'utf8'));
 for(const n of NAMES)await sql("insert into players values ($1, extensions.crypt('1234',extensions.gen_salt('bf',4)), $2, $3)",[n,['Chef','Lorcan'].includes(n)?'admin':'player',n!=='Gav']);
 const chips=Object.fromEntries(NAMES.map(n=>[n,300000]));chips.Tom=0;delete chips.Ross; // Ross exercises the 1,000 default
 const players=NAMES.map(n=>({name:n,role:['Chef','Lorcan'].includes(n)?'admin':'player',active:n!=='Gav',suspended:n==='Stein'}));
 await sql('insert into book values (1,$1,500,now())',[JSON.stringify({players,chips,weeks:[],log:[],other:'untouched'})]);
 await sql(readFileSync(here('../../supabase/migrations/20261130130000_book1_9_8_3_book2_multiplayer_v85.sql'),'utf8'));
}
export const handle=createHandler({rpc});
let n=0;export const rid=()=>'t'+Date.now().toString(36)+'-'+(++n).toString(36).padStart(6,'0');
export const as=(name,pin='1234')=>async(action,extra={})=>{const r=await handle({action,name,pin,requestId:rid(),...extra});return r;};
export async function ok(p){const r=await p;if(r.status!==200)throw Error('Expected 200, got '+r.status+': '+JSON.stringify(r.json));return r.json;}
export async function fails(p,re,status){const r=await p;if(r.status===200)throw Error('Expected failure '+re+' but succeeded');if(re&&!re.test(r.json.error))throw Error('Wrong error: '+r.json.error+' (wanted '+re+')');if(status&&r.status!==status)throw Error('Wrong status '+r.status);return r.json;}
export const chipsOf=async n=>Number((await sql("select coalesce((data->'chips'->>$1)::numeric,1000) c from book where id=1",[n]))[0].c);
export const walletOf=async n=>{const r=await sql('select reserve,committed from book2_wallets where player=$1',[n]);return r[0]?{reserve:+r[0].reserve,committed:+r[0].committed}:{reserve:0,committed:0};};
