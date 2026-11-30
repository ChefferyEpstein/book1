-- Book1.9.8.3 / SQL v85 — Book2 online multiplayer, chip savings and gameweeks.
-- All Book2 objects are new and prefixed book2_. Nothing existing is altered except book_version().
-- Every book2_ function is SECURITY DEFINER and executable ONLY by service_role (the book2 Edge Function).
-- Browsers never call these directly; they call the Edge Function, which authenticates with the
-- existing Book1 name + PIN and runs the authoritative physics before committing.
-- Lock order everywhere: book(id=1) -> book2_weeks -> book2_matches -> book2_wallets.

-- ---------- tables ----------
create table if not exists public.book2_config(
  id int primary key default 1 check (id=1),
  casual_enabled boolean not null default false,
  gameweek_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.book2_config(id) values (1) on conflict do nothing;

create table if not exists public.book2_wallets(
  player text primary key references public.players(name) on update cascade,
  reserve bigint not null default 0 check (reserve>=0),
  committed bigint not null default 0 check (committed>=0),
  updated_at timestamptz not null default now(),
  constraint book2_wallet_cap check (reserve+committed<=100000)
);

create table if not exists public.book2_weeks(
  id uuid primary key default gen_random_uuid(),
  n int not null unique,
  size int not null check (size in (10,12)),
  status text not null default 'signup' check (status in ('signup','league','playoffs','closed','cancelled')),
  version int not null default 0,
  escrow bigint not null default 0 check (escrow>=0),
  state jsonb not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  settled_at timestamptz
);
create unique index if not exists book2_one_open_week on public.book2_weeks((true)) where status in ('signup','league','playoffs');

create table if not exists public.book2_matches(
  id uuid primary key default gen_random_uuid(),
  p1 text not null,
  p2 text not null,
  kind text not null check (kind in ('casual','fixture')),
  status text not null check (status in ('pending','playing','done','declined','recalled','cancelled','void')),
  target int not null default 1 check (target between 1 and 9),
  racks int[] not null default '{0,0}',
  rack_no int not null default 1,
  breaker int not null default 0 check (breaker in (0,1)),
  seq int not null default 0,
  state jsonb not null,
  engine text not null,
  week_id uuid references public.book2_weeks(id),
  fixture_id text,
  winner text,
  result jsonb,
  end_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check (p1<>p2)
);
create unique index if not exists book2_one_fixture_match on public.book2_matches(week_id,fixture_id) where kind='fixture' and status in ('pending','playing','done');
create unique index if not exists book2_one_casual_pair on public.book2_matches(least(p1,p2),greatest(p1,p2)) where kind='casual' and status in ('pending','playing');
create index if not exists book2_matches_p1 on public.book2_matches(p1,status);
create index if not exists book2_matches_p2 on public.book2_matches(p2,status);
create index if not exists book2_matches_done on public.book2_matches(finished_at desc) where status='done';
create index if not exists book2_matches_week on public.book2_matches(week_id);

create table if not exists public.book2_shots(
  match_id uuid not null references public.book2_matches(id) on delete cascade,
  seq int not null,
  player text not null,
  kind text not null check (kind in ('shot','place','forfeit')),
  input jsonb,
  state jsonb not null,
  request_id text not null,
  created_at timestamptz not null default now(),
  primary key (match_id,seq),
  unique (match_id,request_id)
);

create table if not exists public.book2_ledger(
  id bigserial primary key,
  idem text not null unique,
  player text not null,
  kind text not null check (kind in ('deposit','entry','refund','prize','release')),
  from_acct text not null check (from_acct in ('main','reserve','escrow','committed')),
  to_acct text not null check (to_acct in ('main','reserve','escrow','spent')),
  amount bigint not null check (amount>0),
  week_id uuid references public.book2_weeks(id),
  created_at timestamptz not null default now(),
  meta jsonb not null default '{}'::jsonb
);
create index if not exists book2_ledger_player on public.book2_ledger(player,created_at desc);
create index if not exists book2_ledger_week on public.book2_ledger(week_id);

create table if not exists public.book2_requests(
  player text not null,
  request_id text not null,
  action text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (player,request_id)
);

create table if not exists public.book2_auth_failures(
  id bigserial primary key,
  name text not null,
  at timestamptz not null default now()
);
create index if not exists book2_auth_failures_name on public.book2_auth_failures(name,at);

alter table public.book2_config enable row level security;
alter table public.book2_wallets enable row level security;
alter table public.book2_weeks enable row level security;
alter table public.book2_matches enable row level security;
alter table public.book2_shots enable row level security;
alter table public.book2_ledger enable row level security;
alter table public.book2_requests enable row level security;
alter table public.book2_auth_failures enable row level security;
revoke all on public.book2_config, public.book2_wallets, public.book2_weeks, public.book2_matches,
  public.book2_shots, public.book2_ledger, public.book2_requests, public.book2_auth_failures from anon, authenticated;
revoke all on sequence public.book2_ledger_id_seq, public.book2_auth_failures_id_seq from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.book2_topic(p_name text) returns text
language sql immutable set search_path=public as $$
  select 'book2-p-'||trim(both '-' from regexp_replace(lower(p_name),'[^a-z0-9]+','-','g'))
$$;

create or replace function public.book2_notify(p_topic text, p_event text, p_payload jsonb) returns void
language plpgsql security definer set search_path=public as $$
begin
  perform realtime.send(p_payload, p_event, p_topic, false);
exception when others then
  null; -- notifications are hints only; never fail a transaction over one
end $$;

create or replace function public.book2_actor(p_name text, p_pin text) returns text
language plpgsql stable security definer set search_path=public, extensions as $$
declare r text; susp text;
begin
  if p_name is null or p_pin is null then raise exception 'Wrong name or PIN' using errcode='28000'; end if;
  select role into r from public.players where name=p_name and active and pin_hash=extensions.crypt(p_pin,pin_hash);
  if r is null then raise exception 'Wrong name or PIN' using errcode='28000'; end if;
  select x->>'suspended' into susp from public.book b, jsonb_array_elements(coalesce(b.data->'players','[]'::jsonb)) x
    where b.id=1 and x->>'name'=p_name limit 1;
  if coalesce(susp,'false') not in ('false','0','') then raise exception 'Access suspended' using errcode='28000'; end if;
  return r;
end $$;

-- Rate-limited login check (own transaction, so failures are recorded).
create or replace function public.book2_auth(p_name text, p_pin text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare fails int; r text;
begin
  select count(*) into fails from public.book2_auth_failures where name=left(coalesce(p_name,''),60) and at>now()-interval '15 minutes';
  if fails>=10 then return jsonb_build_object('ok',false,'error','Too many wrong PINs. Try again in 15 minutes.'); end if;
  begin
    r:=public.book2_actor(p_name,p_pin);
  exception when others then
    insert into public.book2_auth_failures(name) values (left(coalesce(p_name,''),60));
    return jsonb_build_object('ok',false,'error',sqlerrm);
  end;
  delete from public.book2_auth_failures where at<now()-interval '1 day';
  return jsonb_build_object('ok',true,'role',r);
end $$;

-- Idempotency: serialise identical requests, then return the stored result if present.
create or replace function public.book2_req_begin(p_player text, p_req text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare res jsonb;
begin
  if p_req is null or length(p_req)<8 or length(p_req)>64 then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('book2:'||p_player||':'||p_req,0));
  select result into res from public.book2_requests where player=p_player and request_id=p_req;
  return res;
end $$;

create or replace function public.book2_req_end(p_player text, p_req text, p_action text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  insert into public.book2_requests(player,request_id,action,result) values (p_player,p_req,p_action,p_result) on conflict do nothing;
  return p_result;
end $$;

create or replace function public.book2_main_chips(d jsonb, p_name text) returns bigint
language sql immutable set search_path=public as $$ select coalesce((d->'chips'->>p_name)::numeric,1000)::bigint $$;

create or replace function public.book2_wallet_json(p_name text) returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'main',(select public.book2_main_chips(b.data,p_name) from public.book b where b.id=1),
    'reserve',coalesce(w.reserve,0),'committed',coalesce(w.committed,0),'cap',100000)
  from (select 1) one left join public.book2_wallets w on w.player=p_name
$$;

create or replace function public.book2_player_ok(p_name text) returns boolean
language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.players p where p.name=p_name and p.active)
     and not exists(select 1 from public.book b, jsonb_array_elements(coalesce(b.data->'players','[]'::jsonb)) x
                    where b.id=1 and x->>'name'=p_name and coalesce(x->>'suspended','false') not in ('false','0',''))
$$;

create or replace function public.book2_match_json(m public.book2_matches, p_with_state boolean default true) returns jsonb
language sql stable set search_path=public as $$
  select jsonb_build_object('id',m.id,'p1',m.p1,'p2',m.p2,'kind',m.kind,'status',m.status,'target',m.target,
    'racks',to_jsonb(m.racks),'rackNo',m.rack_no,'seq',m.seq,'turn',(m.state->>'t')::int,'hand',(m.state->>'h')::boolean,
    'week',m.week_id,'fixture',m.fixture_id,'winner',m.winner,'result',m.result,'endReason',m.end_reason,
    'engine',m.engine,'breaker',m.breaker,'updatedAt',m.updated_at,'finishedAt',m.finished_at)
  || case when p_with_state then jsonb_build_object('state',m.state) else '{}'::jsonb end
$$;

create or replace function public.book2_week_json(w public.book2_weeks) returns jsonb
language sql stable set search_path=public as $$
  select case when w.id is null then null else jsonb_build_object('id',w.id,'n',w.n,'size',w.size,'status',w.status,'version',w.version,
    'escrow',w.escrow,'state',w.state,'createdAt',w.created_at,'settledAt',w.settled_at) end
$$;

-- ---------- bootstrap view ----------
create or replace function public.book2_view(p_name text, p_pin text) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare role text; cfg public.book2_config; wk public.book2_weeks;
begin
  role:=public.book2_actor(p_name,p_pin);
  select * into cfg from public.book2_config where id=1;
  select * into wk from public.book2_weeks where status in ('signup','league','playoffs') limit 1;
  if wk.id is null then select * into wk from public.book2_weeks order by n desc limit 1; end if;
  return jsonb_build_object(
    'me',p_name,'role',role,
    'flags',jsonb_build_object('casual',cfg.casual_enabled,'gameweek',cfg.gameweek_enabled),
    'wallet',public.book2_wallet_json(p_name),
    'players',(with sus as (select x->>'name' n from public.book b, jsonb_array_elements(coalesce(b.data->'players','[]'::jsonb)) x
                            where b.id=1 and coalesce(x->>'suspended','false') not in ('false','0',''))
               select coalesce(jsonb_agg(p.name order by p.name),'[]'::jsonb) from public.players p where p.active and p.name not in (select n from sus where n is not null)),
    'matches',(select coalesce(jsonb_agg(public.book2_match_json(m,true) order by m.updated_at desc),'[]'::jsonb)
               from public.book2_matches m where (m.p1=p_name or m.p2=p_name) and m.status in ('pending','playing')),
    'week',public.book2_week_json(wk));
end $$;

-- ---------- casual challenges ----------
create or replace function public.book2_challenge(p_name text, p_pin text, p_req text, p_opponent text, p_target int, p_state jsonb, p_engine text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; mid uuid;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  if not (select casual_enabled from public.book2_config where id=1) then raise exception 'Online matches are not switched on yet.'; end if;
  if p_opponent is null or p_opponent=p_name then raise exception 'Pick someone else to challenge.'; end if;
  if not public.book2_player_ok(p_opponent) then raise exception 'That player is not available.'; end if;
  if p_target not in (1,3,5) then raise exception 'Choose race to 1, 3 or 5 racks.'; end if;
  begin
    insert into public.book2_matches(p1,p2,kind,status,target,state,engine)
      values (p_name,p_opponent,'casual','pending',p_target,p_state,p_engine) returning book2_matches.id into mid;
  exception when unique_violation then
    raise exception 'You already have a live match with %.', p_opponent;
  end;
  perform public.book2_notify(public.book2_topic(p_opponent),'challenge',jsonb_build_object('m',mid,'from',p_name,'to',p_opponent));
  perform public.book2_notify(public.book2_topic(p_name),'challenge',jsonb_build_object('m',mid,'from',p_name,'to',p_opponent));
  return public.book2_req_end(p_name,p_req,'challenge',jsonb_build_object('id',mid));
end $$;

create or replace function public.book2_respond(p_name text, p_pin text, p_req text, p_match uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; m public.book2_matches; b int;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select * into m from public.book2_matches where id=p_match for update;
  if m.id is null then raise exception 'That match is gone.'; end if;
  if m.kind<>'casual' or m.status<>'pending' then raise exception 'That challenge is no longer open.'; end if;
  if p_kind='accept' then
    if m.p2<>p_name then raise exception 'That challenge is not for you.'; end if;
    if not (select casual_enabled from public.book2_config where id=1) then raise exception 'Online matches are not switched on yet.'; end if;
    b:=case when random()<.5 then 0 else 1 end;
    update public.book2_matches set status='playing',breaker=b,seq=seq+1,
      state=jsonb_set(jsonb_set(state,'{t}',to_jsonb(b)),'{msg}',to_jsonb('Player '||(b+1)||' to break')),updated_at=now()
      where id=p_match returning * into m;
  elsif p_kind='decline' then
    if m.p2<>p_name then raise exception 'That challenge is not for you.'; end if;
    update public.book2_matches set status='declined',seq=seq+1,updated_at=now(),finished_at=now() where id=p_match returning * into m;
  elsif p_kind='recall' then
    if m.p1<>p_name then raise exception 'That is not your challenge.'; end if;
    update public.book2_matches set status='recalled',seq=seq+1,updated_at=now(),finished_at=now() where id=p_match returning * into m;
  else raise exception 'Unknown response.'; end if;
  perform public.book2_notify('book2-m-'||m.id,'m',jsonb_build_object('m',m.id,'s',m.seq));
  perform public.book2_notify(public.book2_topic(m.p1),'m',jsonb_build_object('m',m.id,'s',m.seq,'status',m.status));
  perform public.book2_notify(public.book2_topic(m.p2),'m',jsonb_build_object('m',m.id,'s',m.seq,'status',m.status));
  return public.book2_req_end(p_name,p_req,p_kind,public.book2_match_json(m,true));
end $$;

-- ---------- match read (reconnection: snapshot + missing commands) ----------
create or replace function public.book2_match_get(p_name text, p_pin text, p_match uuid, p_since int)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare m public.book2_matches;
begin
  perform public.book2_actor(p_name,p_pin);
  select * into m from public.book2_matches where id=p_match;
  if m.id is null then raise exception 'That match is gone.'; end if;
  return public.book2_match_json(m,true) || jsonb_build_object('shots',
    (select coalesce(jsonb_agg(jsonb_build_object('seq',s.seq,'player',s.player,'kind',s.kind,'input',s.input,'state',s.state) order by s.seq),'[]'::jsonb)
     from (select * from public.book2_shots where match_id=p_match and p_since is not null and seq>p_since order by seq limit 40) s));
end $$;

-- ---------- fixture result recording (plpgsql mirror of league.mjs record()) ----------
create or replace function public.book2_record_fixture(p_week uuid, p_fixture text, p_match uuid, p_winner text, p_s1 int, p_s2 int)
returns void language plpgsql security definer set search_path=public as $$
declare wk public.book2_weeks; arr text; i int; f jsonb; st jsonb; j int;
begin
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.status not in ('league','playoffs') then raise exception 'Gameweek not active'; end if;
  st:=wk.state;
  if exists(select 1 from jsonb_array_elements(coalesce(st->'fixtures','[]')||coalesce(st->'playoffs','[]')||coalesce(st->'deciders','[]')) x
            where x->'result'->>'matchId'=p_match::text) then raise exception 'Duplicate match'; end if;
  foreach arr in array array['fixtures','playoffs','deciders'] loop
    for i in 0..coalesce(jsonb_array_length(st->arr),0)-1 loop
      f:=st->arr->i;
      if f->>'id'=p_fixture then
        if f->>'p1' is null or f->>'p2' is null or (f->'result' is not null and f->'result'<>'null'::jsonb) then raise exception 'Fixture unavailable'; end if;
        if p_s1<0 or p_s2<0 or p_s1=p_s2 or p_winner is distinct from (case when p_s1>p_s2 then f->>'p1' else f->>'p2' end) then raise exception 'Invalid result'; end if;
        st:=jsonb_set(st,array[arr,i::text,'result'],jsonb_build_object('matchId',p_match::text,'winner',p_winner,'s1',p_s1,'s2',p_s2));
        if f->>'phase'='semi' then
          for j in 0..jsonb_array_length(st->'playoffs')-1 loop
            if st->'playoffs'->j->>'slot'=f->>'slot' and st->'playoffs'->j->>'phase'='final' then
              st:=jsonb_set(st,array['playoffs',j::text,'p2'],to_jsonb(p_winner));
            end if;
          end loop;
        end if;
        update public.book2_weeks set state=st,version=version+1,updated_at=now() where id=p_week;
        perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',p_week,'v',wk.version+1));
        return;
      end if;
    end loop;
  end loop;
  raise exception 'Fixture unavailable';
end $$;

-- ---------- the authoritative commit for shots, placements and forfeits ----------
-- p_state is the settled compact state the Edge Function computed with the pinned engine.
-- p_rack is {winner:0|1, s:[balls0,balls1]} when the command ended a rack, else null.
-- p_next is the fresh rack to continue with when the match is not yet decided.
create or replace function public.book2_commit(p_name text, p_pin text, p_match uuid, p_seq int, p_req text, p_kind text,
  p_input jsonb, p_state jsonb, p_rack jsonb, p_next jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare m public.book2_matches; wk_id uuid; idx int; w int; v_racks int[]; done boolean:=false; reason text; next_state jsonb; res jsonb; ex public.book2_shots;
begin
  perform public.book2_actor(p_name,p_pin);
  -- replay of an already accepted command: return the current authoritative state, never apply twice
  select * into ex from public.book2_shots where match_id=p_match and request_id=p_req;
  if ex.match_id is not null then
    select * into m from public.book2_matches where id=p_match;
    return public.book2_match_json(m,true)||jsonb_build_object('replayed',true,'acceptedSeq',ex.seq);
  end if;
  select week_id into wk_id from public.book2_matches where id=p_match;
  if wk_id is not null then perform 1 from public.book2_weeks where id=wk_id for update; end if;
  select * into m from public.book2_matches where id=p_match for update;
  if m.id is null then raise exception 'That match is gone.'; end if;
  if p_name not in (m.p1,m.p2) then raise exception 'That is not your match.'; end if;
  if m.status<>'playing' then raise exception 'That match is not in progress.'; end if;
  if p_seq is distinct from m.seq then raise exception 'STALE: the table has moved on, reloading.' using errcode='40001'; end if;
  if p_kind not in ('shot','place','forfeit') then raise exception 'Unknown command'; end if;
  idx:=case when p_name=m.p1 then 0 else 1 end;
  if p_kind in ('shot','place') and (m.state->>'t')::int<>idx then raise exception 'It is not your turn.'; end if;
  if p_kind in ('shot','place') and (p_state->>'e') is distinct from m.engine then raise exception 'ENGINE'; end if;
  insert into public.book2_shots(match_id,seq,player,kind,input,state,request_id)
    values (p_match,m.seq+1,p_name,p_kind,p_input,p_state,p_req);
  v_racks:=m.racks; next_state:=p_state;
  if p_kind='forfeit' then
    w:=1-idx; done:=true; reason:='forfeit';
  elsif p_rack is not null then
    w:=(p_rack->>'winner')::int;
    if w not in (0,1) then raise exception 'Invalid rack result'; end if;
    v_racks[w+1]:=v_racks[w+1]+1;
    if v_racks[w+1]>=m.target then done:=true; reason:='won';
    else
      if p_next is null then raise exception 'Next rack missing'; end if;
      next_state:=p_next;
    end if;
  end if;
  if done then
    if p_kind='forfeit' then v_racks[w+1]:=m.target; end if;
    res:=jsonb_build_object('racks',to_jsonb(v_racks),'balls',coalesce(p_rack->'s',
      case when w=0 then '[8,0]'::jsonb else '[0,8]'::jsonb end));
    update public.book2_matches set state=next_state,seq=seq+1,racks=v_racks,status='done',winner=case when w=0 then m.p1 else m.p2 end,
      result=res,end_reason=reason,updated_at=now(),finished_at=now() where id=p_match returning * into m;
    if m.kind='fixture' then
      perform public.book2_record_fixture(m.week_id,m.fixture_id,m.id,m.winner,(res->'balls'->>0)::int,(res->'balls'->>1)::int);
    end if;
  else
    update public.book2_matches set state=next_state,seq=seq+1,racks=v_racks,
      rack_no=rack_no+case when p_rack is not null then 1 else 0 end,updated_at=now() where id=p_match returning * into m;
  end if;
  perform public.book2_notify('book2-m-'||m.id,'m',jsonb_build_object('m',m.id,'s',m.seq));
  perform public.book2_notify(public.book2_topic(m.p1),'m',jsonb_build_object('m',m.id,'s',m.seq,'status',m.status,'turn',(m.state->>'t')::int));
  perform public.book2_notify(public.book2_topic(m.p2),'m',jsonb_build_object('m',m.id,'s',m.seq,'status',m.status,'turn',(m.state->>'t')::int));
  return public.book2_match_json(m,true)||jsonb_build_object('acceptedSeq',m.seq);
end $$;

-- ---------- history and rankings (loaded only when asked) ----------
create or replace function public.book2_history(p_name text, p_pin text, p_player text, p_before timestamptz, p_limit int)
returns jsonb language plpgsql stable security definer set search_path=public as $$
begin
  perform public.book2_actor(p_name,p_pin);
  return (select coalesce(jsonb_agg(public.book2_match_json(m,false) order by m.finished_at desc),'[]'::jsonb) from (
    select * from public.book2_matches m where m.status='done'
      and (p_player is null or m.p1=p_player or m.p2=p_player)
      and (p_before is null or m.finished_at<p_before)
    order by m.finished_at desc limit least(greatest(coalesce(p_limit,20),1),50)) m);
end $$;

create or replace function public.book2_rankings(p_name text, p_pin text) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
  perform public.book2_actor(p_name,p_pin);
  return jsonb_build_object(
    'matches',(select coalesce(jsonb_agg(jsonb_build_object('p1',m.p1,'p2',m.p2,'w',m.winner,'r',to_jsonb(m.racks),'k',m.kind,'at',m.finished_at) order by m.finished_at),'[]'::jsonb)
               from public.book2_matches m where m.status='done'),
    'weeks',(select coalesce(jsonb_agg(jsonb_build_object('n',w.n,'size',w.size,'entries',w.state->'entries','playoffs',w.state->'playoffs','prizes',w.state->'prizes') order by w.n),'[]'::jsonb)
             from public.book2_weeks w where w.status='closed'));
end $$;

-- ---------- chip savings ----------
create or replace function public.book2_deposit(p_name text, p_pin text, p_req text, p_amount bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; d jsonb; main bigint; wl public.book2_wallets;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  if not (select gameweek_enabled from public.book2_config where id=1) then raise exception 'Book2 chip savings are not switched on yet.'; end if;
  if p_amount is null or p_amount<=0 then raise exception 'Enter a whole number of chips above zero.'; end if;
  select data into d from public.book where id=1 for update;
  insert into public.book2_wallets(player) values (p_name) on conflict do nothing;
  select * into wl from public.book2_wallets where player=p_name for update;
  if wl.reserve+wl.committed+p_amount>100000 then
    raise exception 'Book2 savings are capped at 100,000 chips including entries in play. You can add up to % more.', greatest(0,100000-wl.reserve-wl.committed);
  end if;
  main:=public.book2_main_chips(d,p_name);
  if main<p_amount then raise exception 'You only have % chips.', main; end if;
  d:=jsonb_set(d,array['chips',p_name],to_jsonb(main-p_amount),true);
  update public.book set data=d,version=version+1,updated_at=now() where id=1;
  update public.book2_wallets set reserve=reserve+p_amount,updated_at=now() where player=p_name;
  insert into public.book2_ledger(idem,player,kind,from_acct,to_acct,amount) values ('dep:'||p_name||':'||p_req,p_name,'deposit','main','reserve',p_amount);
  return public.book2_req_end(p_name,p_req,'deposit',public.book2_wallet_json(p_name));
end $$;

-- ---------- gameweeks ----------
create or replace function public.book2_week_create(p_name text, p_pin text, p_req text, p_size int, p_state jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; wk public.book2_weeks;
begin
  if public.book2_actor(p_name,p_pin)<>'admin' then raise exception 'Not the regime'; end if;
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  if not (select gameweek_enabled from public.book2_config where id=1) then raise exception 'Book2 gameweeks are not switched on yet.'; end if;
  if p_size not in (10,12) then raise exception 'Gameweeks are 10 or 12 players.'; end if;
  begin
    insert into public.book2_weeks(n,size,state,created_by)
      values ((select coalesce(max(n),0)+1 from public.book2_weeks),p_size,
              p_state||jsonb_build_object('size',p_size,'status','signup','entries','{}'::jsonb,'escrow',0),p_name)
      returning * into wk;
  exception when unique_violation then raise exception 'Finish or cancel the current Book2 gameweek first.'; end;
  update public.book2_weeks set state=jsonb_set(state,'{id}',to_jsonb(wk.id::text)) where id=wk.id returning * into wk;
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekCreate',public.book2_week_json(wk));
end $$;

create or replace function public.book2_week_enter(p_name text, p_pin text, p_req text, p_week uuid, p_source text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; d jsonb; main bigint; wk public.book2_weeks; wl public.book2_wallets;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  if not (select gameweek_enabled from public.book2_config where id=1) then raise exception 'Book2 gameweeks are not switched on yet.'; end if;
  if p_source not in ('reserve','main') then raise exception 'Pay from Book2 savings or your main balance.'; end if;
  if p_source='main' then select data into d from public.book where id=1 for update; end if;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null or wk.status<>'signup' then raise exception 'Entries for that gameweek are closed.'; end if;
  if wk.state->'entries' ? p_name then raise exception 'You are already in.'; end if;
  if (select count(*) from jsonb_object_keys(wk.state->'entries'))>=wk.size then raise exception 'That gameweek is full.'; end if;
  if p_source='reserve' then
    insert into public.book2_wallets(player) values (p_name) on conflict do nothing;
    select * into wl from public.book2_wallets where player=p_name for update;
    if wl.reserve<50000 then raise exception 'You need 50,000 chips in Book2 savings (you have %).', wl.reserve; end if;
    update public.book2_wallets set reserve=reserve-50000,committed=committed+50000,updated_at=now() where player=p_name;
  else
    main:=public.book2_main_chips(d,p_name);
    if main<50000 then raise exception 'You need 50,000 chips (you have %).', main; end if;
    d:=jsonb_set(d,array['chips',p_name],to_jsonb(main-50000),true);
    update public.book set data=d,version=version+1,updated_at=now() where id=1;
  end if;
  update public.book2_weeks set escrow=escrow+50000,version=version+1,updated_at=now(),
    state=jsonb_set(jsonb_set(state,array['entries',p_name],to_jsonb(p_source),true),'{escrow}',to_jsonb(escrow+50000))
    where id=p_week returning * into wk;
  insert into public.book2_ledger(idem,player,kind,from_acct,to_acct,amount,week_id)
    values ('entry:'||p_name||':'||p_req,p_name,'entry',p_source,'escrow',50000,p_week);
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekEnter',jsonb_build_object('week',public.book2_week_json(wk),'wallet',public.book2_wallet_json(p_name)));
end $$;

create or replace function public.book2_refund_entry(p_week uuid, p_player text, p_source text, p_tag text, inout d jsonb)
language plpgsql security definer set search_path=public as $$
begin
  if p_source='reserve' then
    update public.book2_wallets set reserve=reserve+50000,committed=committed-50000,updated_at=now() where player=p_player;
    if not found then raise exception 'Missing Book2 wallet for %', p_player; end if;
  else
    d:=jsonb_set(d,array['chips',p_player],to_jsonb(public.book2_main_chips(d,p_player)+50000),true);
  end if;
  insert into public.book2_ledger(idem,player,kind,from_acct,to_acct,amount,week_id)
    values ('refund:'||p_week||':'||p_player||':'||p_tag,p_player,'refund','escrow',p_source,50000,p_week);
end $$;

create or replace function public.book2_week_leave(p_name text, p_pin text, p_req text, p_week uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; d jsonb; wk public.book2_weeks; src text;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select data into d from public.book where id=1 for update;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null or wk.status<>'signup' then raise exception 'Your entry is locked once the draw is made.'; end if;
  src:=wk.state->'entries'->>p_name;
  if src is null then raise exception 'You are not in this gameweek.'; end if;
  d:=public.book2_refund_entry(p_week,p_name,src,p_req,d);
  if src='main' then update public.book set data=d,version=version+1,updated_at=now() where id=1; end if;
  update public.book2_weeks set escrow=escrow-50000,version=version+1,updated_at=now(),
    state=jsonb_set(state #- array['entries',p_name],'{escrow}',to_jsonb(escrow-50000)) where id=p_week returning * into wk;
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekLeave',jsonb_build_object('week',public.book2_week_json(wk),'wallet',public.book2_wallet_json(p_name)));
end $$;

create or replace function public.book2_week_results(st jsonb) returns jsonb
language sql immutable set search_path=public as $$
  select coalesce(jsonb_object_agg(x->>'id',x->'result'),'{}'::jsonb)
  from jsonb_array_elements(coalesce(st->'fixtures','[]')||coalesce(st->'playoffs','[]')||coalesce(st->'deciders','[]')) x
  where x->'result' is not null and x->'result'<>'null'::jsonb
$$;

-- Non-money transitions computed by league.mjs in the Edge Function (draw, playoffs, deciders, tie order).
-- Entries, escrow and recorded results can never be changed through this path.
create or replace function public.book2_week_save(p_name text, p_pin text, p_req text, p_week uuid, p_version int, p_state jsonb, p_auto boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; wk public.book2_weeks; role text; ns text;
begin
  role:=public.book2_actor(p_name,p_pin);
  if role<>'admin' and not p_auto then raise exception 'Not the regime'; end if;
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null then raise exception 'Unknown gameweek'; end if;
  if wk.version<>p_version then raise exception 'STALE: gameweek changed, reloading.' using errcode='40001'; end if;
  ns:=p_state->>'status';
  if not ((wk.status='signup' and ns='league') or (wk.status='league' and ns in ('league','playoffs')) or (wk.status='playoffs' and ns='playoffs')) then
    raise exception 'Invalid gameweek transition % -> %', wk.status, ns; end if;
  if p_auto and not (wk.status='league' and ns='playoffs') then raise exception 'Only the playoff draw can run automatically'; end if;
  if p_auto and role<>'admin' and not (wk.state->'entries' ? p_name) then raise exception 'Not a participant'; end if;
  if wk.status='signup' and (select count(*) from jsonb_object_keys(wk.state->'entries'))<>wk.size then raise exception 'Gameweek is not full yet.'; end if;
  if p_state->'entries' is distinct from wk.state->'entries' or (p_state->>'escrow')::bigint is distinct from wk.escrow
     or (p_state->>'size')::int is distinct from wk.size or p_state->>'id' is distinct from wk.id::text then
    raise exception 'Entries and escrow cannot be changed here'; end if;
  if public.book2_week_results(p_state) is distinct from public.book2_week_results(wk.state) then
    raise exception 'Results can only come from authoritative matches'; end if;
  update public.book2_weeks set state=p_state,status=ns,version=version+1,updated_at=now() where id=p_week returning * into wk;
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekSave',public.book2_week_json(wk));
end $$;

create or replace function public.book2_fixture_start(p_name text, p_pin text, p_req text, p_week uuid, p_fixture text, p_state jsonb, p_engine text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; wk public.book2_weeks; f jsonb; m public.book2_matches; b int;
begin
  perform public.book2_actor(p_name,p_pin);
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null or wk.status not in ('league','playoffs') then raise exception 'That gameweek is not being played.'; end if;
  select x into f from jsonb_array_elements(coalesce(wk.state->'fixtures','[]')||coalesce(wk.state->'playoffs','[]')||coalesce(wk.state->'deciders','[]')) x where x->>'id'=p_fixture;
  if f is null or f->>'p1' is null or f->>'p2' is null then raise exception 'That fixture is not ready.'; end if;
  if p_name not in (f->>'p1',f->>'p2') then raise exception 'That is not your fixture.'; end if;
  if f->'result' is not null and f->'result'<>'null'::jsonb then raise exception 'That fixture has been played.'; end if;
  select * into m from public.book2_matches where week_id=p_week and fixture_id=p_fixture and status in ('pending','playing','done');
  if m.id is null then
    b:=case when random()<.5 then 0 else 1 end;
    insert into public.book2_matches(p1,p2,kind,status,target,breaker,seq,state,engine,week_id,fixture_id)
      values (f->>'p1',f->>'p2','fixture','playing',1,b,1,
        jsonb_set(jsonb_set(p_state,'{t}',to_jsonb(b)),'{msg}',to_jsonb('Player '||(b+1)||' to break')),p_engine,p_week,p_fixture)
      returning * into m;
    perform public.book2_notify(public.book2_topic(case when p_name=m.p1 then m.p2 else m.p1 end),'m',jsonb_build_object('m',m.id,'s',m.seq,'status',m.status,'fixture',p_fixture));
  end if;
  return public.book2_req_end(p_name,p_req,'fixtureStart',public.book2_match_json(m,true));
end $$;

-- Prize table mirrors the Book1 cash league x5,000 chips (12: 45/15,25/10,15/5,5 ; 10: 40/15,20/10,10/5).
create or replace function public.book2_prize(p_size int, p_slot text, p_place int) returns bigint
language sql immutable set search_path=public as $$
  select case p_size
    when 12 then case p_slot when 'gold' then (array[225000,75000])[p_place] when 'silver' then (array[125000,50000])[p_place]
                             when 'bronze' then (array[75000,25000])[p_place] when 'mongoff' then (array[25000,0])[p_place] end
    when 10 then case p_slot when 'gold' then (array[200000,75000])[p_place] when 'silver' then (array[100000,50000])[p_place]
                             when 'bronze' then (array[50000,25000])[p_place] end
  end::bigint
$$;

create or replace function public.book2_week_settle(p_name text, p_pin text, p_req text, p_week uuid, p_auto boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; role text; d jsonb; wk public.book2_weeks; f jsonb; payouts jsonb:='[]'; total bigint:=0; amt bigint; loser text; p record; n_entries int;
begin
  role:=public.book2_actor(p_name,p_pin);
  if role<>'admin' and not p_auto then raise exception 'Not the regime'; end if;
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select data into d from public.book where id=1 for update;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null then raise exception 'Unknown gameweek'; end if;
  if wk.status='closed' then raise exception 'That gameweek has already been paid out.'; end if;
  if wk.status<>'playoffs' then raise exception 'Finals are not complete.'; end if;
  if p_auto and p_name not in (select jsonb_object_keys(wk.state->'entries')) then raise exception 'Not a participant'; end if;
  select count(*) into n_entries from jsonb_object_keys(wk.state->'entries');
  if n_entries<>wk.size or wk.escrow<>n_entries*50000 then raise exception 'Escrow mismatch'; end if;
  if jsonb_array_length(wk.state->'playoffs')<>(case when wk.size=12 then 7 else 6 end)
     or exists(select 1 from jsonb_array_elements(wk.state->'playoffs') x where x->'result' is null or x->'result'='null'::jsonb) then
    raise exception 'Finals are not complete.'; end if;
  for f in select x from jsonb_array_elements(wk.state->'playoffs') x where x->>'phase'='final' loop
    amt:=public.book2_prize(wk.size,f->>'slot',1);
    if amt is null then raise exception 'No prize defined for %', f->>'slot'; end if;
    payouts:=payouts||jsonb_build_array(jsonb_build_object('player',f->'result'->>'winner','amount',amt,'slot',f->>'slot','place',1));
    total:=total+amt;
    amt:=public.book2_prize(wk.size,f->>'slot',2);
    loser:=case when f->'result'->>'winner'=f->>'p1' then f->>'p2' else f->>'p1' end;
    if amt>0 then
      payouts:=payouts||jsonb_build_array(jsonb_build_object('player',loser,'amount',amt,'slot',f->>'slot','place',2));
      total:=total+amt;
    end if;
  end loop;
  if total<>wk.escrow then raise exception 'Prize total % does not match escrow %', total, wk.escrow; end if;
  for f in select x from jsonb_array_elements(payouts) x loop
    if not (wk.state->'entries' ? (f->>'player')) then raise exception 'Prize winner % is not an entrant', f->>'player'; end if;
    d:=jsonb_set(d,array['chips',f->>'player'],to_jsonb(public.book2_main_chips(d,f->>'player')+(f->>'amount')::bigint),true);
    insert into public.book2_ledger(idem,player,kind,from_acct,to_acct,amount,week_id,meta)
      values ('prize:'||p_week||':'||(f->>'slot')||':'||(f->>'place'),f->>'player','prize','escrow','main',(f->>'amount')::bigint,p_week,f);
  end loop;
  for p in select key as player, value#>>'{}' as src from jsonb_each(wk.state->'entries') order by key loop
    if p.src='reserve' then
      update public.book2_wallets set committed=committed-50000,updated_at=now() where player=p.player;
      insert into public.book2_ledger(idem,player,kind,from_acct,to_acct,amount,week_id)
        values ('release:'||p_week||':'||p.player,p.player,'release','committed','spent',50000,p_week);
    end if;
  end loop;
  update public.book set data=d,version=version+1,updated_at=now() where id=1;
  update public.book2_weeks set status='closed',escrow=0,version=version+1,updated_at=now(),settled_at=now(),
    state=state||jsonb_build_object('status','closed','escrow',0,'prizes',payouts) where id=p_week returning * into wk;
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekSettle',jsonb_build_object('week',public.book2_week_json(wk),'payouts',payouts));
end $$;

create or replace function public.book2_week_cancel(p_name text, p_pin text, p_req text, p_week uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; d jsonb; wk public.book2_weeks; p record; touched_main boolean:=false; m record;
begin
  if public.book2_actor(p_name,p_pin)<>'admin' then raise exception 'Not the regime'; end if;
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  select data into d from public.book where id=1 for update;
  select * into wk from public.book2_weeks where id=p_week for update;
  if wk.id is null or wk.status not in ('signup','league','playoffs') then raise exception 'That gameweek is already finished.'; end if;
  if wk.escrow<>(select count(*) from jsonb_object_keys(wk.state->'entries'))*50000 then raise exception 'Escrow mismatch'; end if;
  for m in select id from public.book2_matches where week_id=p_week and status in ('pending','playing') order by id for update loop
    update public.book2_matches set status='cancelled',seq=seq+1,end_reason='gameweek cancelled',updated_at=now(),finished_at=now() where id=m.id;
    perform public.book2_notify('book2-m-'||m.id,'m',jsonb_build_object('m',m.id,'s',-1));
  end loop;
  for p in select key as player, value#>>'{}' as src from jsonb_each(wk.state->'entries') order by key loop
    d:=public.book2_refund_entry(p_week,p.player,p.src,'cancel',d);
    if p.src='main' then touched_main:=true; end if;
  end loop;
  if touched_main then update public.book set data=d,version=version+1,updated_at=now() where id=1; end if;
  update public.book2_weeks set status='cancelled',escrow=0,version=version+1,updated_at=now(),
    state=state||jsonb_build_object('status','cancelled','escrow',0) where id=p_week returning * into wk;
  perform public.book2_notify('book2-lobby','w',jsonb_build_object('w',wk.id,'v',wk.version));
  return public.book2_req_end(p_name,p_req,'weekCancel',public.book2_week_json(wk));
end $$;

create or replace function public.book2_week_get(p_name text, p_pin text, p_week uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare wk public.book2_weeks;
begin
  perform public.book2_actor(p_name,p_pin);
  select * into wk from public.book2_weeks where id=p_week;
  return public.book2_week_json(wk);
end $$;

create or replace function public.book2_admin(p_name text, p_pin text, p_req text, p_action jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior jsonb; m public.book2_matches; cfg public.book2_config;
begin
  if public.book2_actor(p_name,p_pin)<>'admin' then raise exception 'Not the regime'; end if;
  prior:=public.book2_req_begin(p_name,p_req); if prior is not null then return prior; end if;
  if p_action->>'t'='flags' then
    update public.book2_config set casual_enabled=coalesce((p_action->>'casual')::boolean,casual_enabled),
      gameweek_enabled=coalesce((p_action->>'gameweek')::boolean,gameweek_enabled),updated_at=now(),updated_by=p_name where id=1 returning * into cfg;
    return public.book2_req_end(p_name,p_req,'flags',jsonb_build_object('casual',cfg.casual_enabled,'gameweek',cfg.gameweek_enabled));
  elsif p_action->>'t'='void' then
    select * into m from public.book2_matches where id=(p_action->>'match')::uuid;
    if m.week_id is not null then perform 1 from public.book2_weeks where id=m.week_id for update; end if;
    select * into m from public.book2_matches where id=(p_action->>'match')::uuid for update;
    if m.id is null or m.status not in ('pending','playing') then raise exception 'Only live matches can be voided.'; end if;
    update public.book2_matches set status='void',seq=seq+1,end_reason='voided by '||p_name,updated_at=now(),finished_at=now() where id=m.id returning * into m;
    perform public.book2_notify('book2-m-'||m.id,'m',jsonb_build_object('m',m.id,'s',m.seq));
    return public.book2_req_end(p_name,p_req,'void',public.book2_match_json(m,false));
  end if;
  raise exception 'Unknown admin action';
end $$;

-- ---------- privileges: Edge Function (service_role) only ----------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname like 'book2\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

create or replace function public.book_version() returns integer
language sql stable set search_path to 'public','extensions' as $$ select 85; $$;
