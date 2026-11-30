-- Rollback for Book1.9.8.3 / SQL v85 (Book2). Run ONLY after refunding or settling any open Book2 gameweek
-- and returning Book2 savings (see docs/book2/ROLLBACK.md): dropping book2_wallets destroys savings balances.
begin;
update public.book2_config set casual_enabled=false, gameweek_enabled=false where id=1;
do $$ declare f record; begin
  for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname like 'book2\_%' loop
    execute 'drop function if exists '||f.sig||' cascade';
  end loop;
end $$;
drop table if exists public.book2_shots, public.book2_requests, public.book2_auth_failures, public.book2_ledger,
  public.book2_matches, public.book2_weeks, public.book2_wallets, public.book2_config cascade;
create or replace function public.book_version() returns integer
language sql stable set search_path to 'public','extensions' as $$ select 84; $$;
commit;
