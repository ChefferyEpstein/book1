-- Minimal local replica of the production surfaces Book2 touches (players, book, realtime, roles).
drop schema if exists public cascade; create schema public;
drop schema if exists extensions cascade; create schema extensions;
drop schema if exists realtime cascade; create schema realtime;
create extension if not exists pgcrypto with schema extensions;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
create table realtime.messages_log(id bigserial, topic text, event text, payload jsonb, private boolean, at timestamptz default now());
create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as $$
  insert into realtime.messages_log(topic,event,payload,private) values (topic,event,payload,private) $$;
create table public.players(name text primary key, pin_hash text, role text check (role in ('player','admin')), active boolean default true);
create table public.book(id int primary key, data jsonb, version int, updated_at timestamptz);
create table public.book_pulse(id int primary key, version int, at timestamptz);
insert into public.book_pulse values (1,0,now());
create function public.book_pulse_tick() returns trigger language plpgsql as $$ begin update book_pulse set version=new.version,at=now() where id=1; return new; end $$;
create trigger book_pulse_trg after update on public.book for each row execute function public.book_pulse_tick();
create function public.book_version() returns int language sql as $$ select 84 $$;
alter table public.players enable row level security; alter table public.book enable row level security;
