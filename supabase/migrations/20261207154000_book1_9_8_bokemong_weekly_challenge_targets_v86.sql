-- Book1 SQL v86: align server-side Bokémong weekly challenge targets with the client.
-- Mong Champion (bokwin1) is one win; Double Champion (bokwin2) is two wins.

DO $$
DECLARE
  src text;
  old_block text := $old$
 elsif p_key in ('bokplay1','bokwin1','bokplay3','bokwin2') then
  select count(*)::int into v from jsonb_array_elements(coalesce(d->'bokemongs'->'battles','[]'::jsonb)) x
  where (x->>'a'=p_player or x->>'b'=p_player) and coalesce(nullif(x->>'completedAt','')::bigint,nullif(x->>'at','')::bigint,0)>=challenge_start and (x->>'winner' is not null) and (p_key in ('bokplay1','bokplay3') or x->>'winner'=p_player);
  target:=case p_key when 'bokplay1' then 1 when 'bokplay3' then 3 else 2 end;
  reward:=case p_key when 'bokplay1' then 10000 when 'bokplay3' then 22000 else 25000 end;
  xp_reward:=case p_key when 'bokplay1' then 1500 when 'bokplay3' then 3000 else 3500 end;
$old$;
  new_block text := $new$
 elsif p_key in ('bokplay1','bokwin1','bokplay3','bokwin2') then
  select count(*)::int into v from jsonb_array_elements(coalesce(d->'bokemongs'->'battles','[]'::jsonb)) x
  where (x->>'a'=p_player or x->>'b'=p_player) and coalesce(nullif(x->>'completedAt','')::bigint,nullif(x->>'at','')::bigint,0)>=challenge_start and (x->>'winner' is not null) and (p_key in ('bokplay1','bokplay3') or x->>'winner'=p_player);
  target:=case p_key when 'bokplay1' then 1 when 'bokplay3' then 3 when 'bokwin1' then 1 else 2 end;
  reward:=case p_key when 'bokplay1' then 10000 when 'bokplay3' then 22000 when 'bokwin1' then 15000 else 25000 end;
  xp_reward:=case p_key when 'bokplay1' then 1500 when 'bokplay3' then 3000 when 'bokwin1' then 2200 else 3500 end;
$new$;
BEGIN
  SELECT pg_get_functiondef('public.book_weekly_challenge_189(jsonb,text,text)'::regprocedure) INTO src;
  IF length(src)-length(replace(src,old_block,'')) <> length(old_block) THEN
    RAISE EXCEPTION 'Expected exactly one Bokémong weekly challenge validation block';
  END IF;
  EXECUTE replace(src,old_block,new_block);
END $$;

CREATE OR REPLACE FUNCTION public.book_version()
RETURNS integer
LANGUAGE sql STABLE
SET search_path TO 'public','extensions'
AS $function$ SELECT 86; $function$;
