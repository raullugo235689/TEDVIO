-- TEDVIO · Crossword activities
-- Student-facing RPCs never return answer_key. The tables have no anon/authenticated grants.

create schema if not exists tedvio_private;

create table if not exists public.v2_crossword_activities (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique,
  title text not null check (char_length(btrim(title)) between 3 and 160),
  instructions text not null default '',
  grid_rows integer not null check (grid_rows between 5 and 60),
  grid_cols integer not null check (grid_cols between 5 and 60),
  entries jsonb not null check (jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) between 10 and 60),
  answer_key jsonb not null check (jsonb_typeof(answer_key) = 'object'),
  published boolean not null default true,
  created_at timestamptz not null default clock_timestamp()
);

create table if not exists public.v2_crossword_attempts (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.v2_crossword_activities(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 5 and 120),
  student_key text not null,
  declared_group text not null check (declared_group in ('5A','5B')),
  token_hash text not null unique check (length(token_hash) = 64),
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  status text not null default 'in_progress' check (status in ('in_progress','submitted')),
  score integer,
  max_score integer not null check (max_score between 10 and 60),
  percentage numeric(5,1),
  started_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  submitted_at timestamptz,
  unique (activity_id, student_key, declared_group)
);

create index if not exists v2_crossword_attempts_activity_idx
  on public.v2_crossword_attempts(activity_id, started_at desc);

alter table public.v2_crossword_activities enable row level security;
alter table public.v2_crossword_attempts enable row level security;
revoke all on table public.v2_crossword_activities, public.v2_crossword_attempts from public, anon, authenticated;
grant all on table public.v2_crossword_activities, public.v2_crossword_attempts to service_role;

create or replace function tedvio_private.crossword_public_activity(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id,
    'code', a.code,
    'title', a.title,
    'instructions', a.instructions,
    'rows', a.grid_rows,
    'cols', a.grid_cols,
    'entries', a.entries
  )
  from public.v2_crossword_activities a
  where a.code = upper(btrim(coalesce(p_code,'')))
    and a.published = true;
$$;

create or replace function tedvio_private.crossword_create(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_title text := btrim(coalesce(p_payload->>'title',''));
  v_instructions text := btrim(coalesce(p_payload->>'instructions',''));
  v_rows integer;
  v_cols integer;
  v_entry jsonb;
  v_safe_entries jsonb := '[]'::jsonb;
  v_answer_key jsonb := '{}'::jsonb;
  v_id text;
  v_answer text;
  v_clue text;
  v_length integer;
  v_number integer;
  v_row integer;
  v_col integer;
  v_direction text;
  v_code text;
  v_activity_id uuid;
  v_cells jsonb := '{}'::jsonb;
  v_cell text;
  v_letter text;
  v_i integer;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  if char_length(v_title) not between 3 and 160 then raise exception 'El título de la actividad no es válido.'; end if;
  if jsonb_typeof(p_payload->'grid') <> 'object' then raise exception 'CROSSWORD_INVALID_PAYLOAD'; end if;
  v_rows := nullif(p_payload->'grid'->>'rows','')::integer;
  v_cols := nullif(p_payload->'grid'->>'cols','')::integer;
  if v_rows is null or v_cols is null or v_rows not between 5 and 60 or v_cols not between 5 and 60 then
    raise exception 'CROSSWORD_INVALID_GRID';
  end if;
  if jsonb_typeof(p_payload->'entries') <> 'array' or jsonb_array_length(p_payload->'entries') not between 10 and 60 then
    raise exception 'El crucigrama debe incluir entre 10 y 60 conceptos.';
  end if;

  for v_entry in select value from jsonb_array_elements(p_payload->'entries') loop
    v_id := btrim(coalesce(v_entry->>'id',''));
    v_answer := regexp_replace(upper(coalesce(v_entry->>'answer','')), '[^A-Z0-9]', '', 'g');
    v_clue := btrim(coalesce(v_entry->>'clue',''));
    v_length := nullif(v_entry->>'length','')::integer;
    v_number := nullif(v_entry->>'number','')::integer;
    v_row := nullif(v_entry->>'row','')::integer;
    v_col := nullif(v_entry->>'col','')::integer;
    v_direction := coalesce(v_entry->>'direction','');

    if v_id = '' or v_answer = '' or v_clue = '' or v_length is null or v_number is null or v_number < 1
      or v_row is null or v_col is null
      or v_direction not in ('across','down')
      or char_length(v_answer) <> v_length
      or v_length < 2
      or v_row < 0 or v_col < 0 or v_row >= v_rows or v_col >= v_cols
      or (v_direction = 'across' and v_col + v_length > v_cols)
      or (v_direction = 'down' and v_row + v_length > v_rows)
      or (v_answer_key ? v_id) then
      raise exception 'CROSSWORD_INVALID_ENTRY';
    end if;

    for v_i in 0..v_length-1 loop
      v_cell := (v_row + case when v_direction='down' then v_i else 0 end)::text || ',' || (v_col + case when v_direction='across' then v_i else 0 end)::text;
      v_letter := substr(v_answer,v_i+1,1);
      if v_cells ? v_cell and v_cells->>v_cell <> v_letter then raise exception 'CROSSWORD_CONFLICTING_INTERSECTION'; end if;
      v_cells := v_cells || jsonb_build_object(v_cell,v_letter);
    end loop;
    v_safe_entries := v_safe_entries || jsonb_build_array(jsonb_build_object(
      'id',v_id,'number',v_number,'direction',v_direction,'row',v_row,'col',v_col,
      'length',v_length,'clue',v_clue
    ));
    v_answer_key := v_answer_key || jsonb_build_object(v_id, v_answer);
  end loop;

  if jsonb_array_length(v_safe_entries) <> jsonb_array_length(p_payload->'entries') then raise exception 'CROSSWORD_INVALID_ANSWER_KEY'; end if;

  loop
    v_code := upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,12));
    exit when not exists (select 1 from public.v2_crossword_activities a where a.code = v_code);
  end loop;

  insert into public.v2_crossword_activities(
    teacher_id, code, title, instructions, grid_rows, grid_cols, entries, answer_key, published
  ) values (
    v_owner, v_code, v_title, v_instructions, v_rows, v_cols, v_safe_entries, v_answer_key, true
  ) returning id into v_activity_id;

  return jsonb_build_object('id',v_activity_id,'code',v_code,'title',v_title);
end;
$$;

create or replace function tedvio_private.crossword_start(
  p_code text, p_name text, p_group text, p_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_activity public.v2_crossword_activities%rowtype;
  v_attempt public.v2_crossword_attempts%rowtype;
  v_name text := btrim(regexp_replace(coalesce(p_name,''), '\s+', ' ', 'g'));
  v_group text := upper(btrim(coalesce(p_group,'')));
  v_hash text;
begin
  if p_token is null then raise exception 'Se necesita un token seguro para iniciar.'; end if;
  if char_length(v_name) < 5 or char_length(v_name) > 120 then raise exception 'CROSSWORD_NAME_REQUIRED'; end if;
  if v_group not in ('5A','5B') then raise exception 'CROSSWORD_INVALID_GROUP'; end if;

  select * into v_activity
  from public.v2_crossword_activities a
  where a.code = upper(btrim(coalesce(p_code,''))) and a.published = true;
  if v_activity.id is null then raise exception 'CROSSWORD_NOT_OPEN'; end if;

  v_hash := encode(extensions.digest(convert_to(p_token::text,'UTF8'),'sha256'),'hex');
  select * into v_attempt from public.v2_crossword_attempts a where a.token_hash = v_hash;
  if v_attempt.id is not null then
    if v_attempt.activity_id <> v_activity.id then raise exception 'CROSSWORD_TOKEN_MISMATCH' using errcode='42501'; end if;
    return jsonb_build_object(
      'attempt', jsonb_build_object('id',v_attempt.id,'display_name',v_attempt.display_name,'declared_group',v_attempt.declared_group,'status',v_attempt.status,'answers',v_attempt.answers,
        'score',v_attempt.score,'max_score',v_attempt.max_score,'percentage',v_attempt.percentage,
        'submitted_at',v_attempt.submitted_at),
      'activity', tedvio_private.crossword_public_activity(v_activity.code)
    );
  end if;

  if (select count(*) from public.v2_crossword_attempts a where a.activity_id = v_activity.id) >= 500 then
    raise exception 'La actividad alcanzó el límite de intentos registrados.';
  end if;

  if exists (
    select 1 from public.v2_crossword_attempts a
    where a.activity_id = v_activity.id
      and a.student_key = lower(v_name)
      and a.declared_group = v_group
  ) then
    raise exception 'CROSSWORD_DUPLICATE_STUDENT';
  end if;

  insert into public.v2_crossword_attempts(
    activity_id, display_name, student_key, declared_group, token_hash, max_score
  ) values (
    v_activity.id, v_name, lower(v_name), v_group, v_hash, jsonb_array_length(v_activity.entries)
  ) returning * into v_attempt;

  return jsonb_build_object(
    'attempt', jsonb_build_object('id',v_attempt.id,'display_name',v_attempt.display_name,'declared_group',v_attempt.declared_group,'status',v_attempt.status,'answers',v_attempt.answers,
      'score',v_attempt.score,'max_score',v_attempt.max_score,'percentage',v_attempt.percentage,
      'submitted_at',v_attempt.submitted_at),
    'activity', tedvio_private.crossword_public_activity(v_activity.code)
  );
end;
$$;

create or replace function tedvio_private.crossword_state(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.v2_crossword_attempts%rowtype;
  v_activity public.v2_crossword_activities%rowtype;
  v_hash text;
begin
  if p_token is null then raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND'; end if;
  v_hash := encode(extensions.digest(convert_to(p_token::text,'UTF8'),'sha256'),'hex');
  select * into v_attempt from public.v2_crossword_attempts a where a.token_hash = v_hash;
  if v_attempt.id is null then raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND'; end if;
  select * into v_activity from public.v2_crossword_activities a where a.id = v_attempt.activity_id;
  return jsonb_build_object(
    'attempt', jsonb_build_object('id',v_attempt.id,'display_name',v_attempt.display_name,'declared_group',v_attempt.declared_group,'status',v_attempt.status,'answers',v_attempt.answers,
      'score',v_attempt.score,'max_score',v_attempt.max_score,'percentage',v_attempt.percentage,
      'submitted_at',v_attempt.submitted_at),
    'activity', tedvio_private.crossword_public_activity(v_activity.code)
  );
end;
$$;

create or replace function tedvio_private.crossword_save(p_token uuid, p_answers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.v2_crossword_attempts%rowtype;
  v_activity public.v2_crossword_activities%rowtype;
  v_hash text;
  v_key text;
  v_value text;
  v_limit integer;
  v_clean jsonb := '{}'::jsonb;
begin
  if p_token is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'CROSSWORD_INVALID_ANSWERS'; end if;
  v_hash := encode(extensions.digest(convert_to(p_token::text,'UTF8'),'sha256'),'hex');
  select * into v_attempt from public.v2_crossword_attempts a where a.token_hash = v_hash for update;
  if v_attempt.id is null then raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND'; end if;
  if v_attempt.status <> 'in_progress' then raise exception 'CROSSWORD_ALREADY_SUBMITTED'; end if;
  select * into v_activity from public.v2_crossword_activities a where a.id = v_attempt.activity_id;

  for v_key, v_value in select key, value from jsonb_each_text(p_answers) loop
    select nullif(e->>'length','')::integer into v_limit
    from jsonb_array_elements(v_activity.entries) e where e->>'id' = v_key;
    if v_limit is null or char_length(v_value) > v_limit then raise exception 'CROSSWORD_INVALID_ANSWERS'; end if;
    v_clean := v_clean || jsonb_build_object(v_key, regexp_replace(upper(v_value),'[^A-Z0-9 ]','','g'));
  end loop;

  update public.v2_crossword_attempts
  set answers = v_clean, updated_at = clock_timestamp()
  where id = v_attempt.id;

  return jsonb_build_object('saved',true,'updated_at',clock_timestamp());
end;
$$;

create or replace function tedvio_private.crossword_submit(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.v2_crossword_attempts%rowtype;
  v_activity public.v2_crossword_activities%rowtype;
  v_hash text;
  v_entry jsonb;
  v_id text;
  v_expected text;
  v_given text;
  v_correct integer := 0;
  v_max integer;
  v_percentage numeric(5,1);
begin
  if p_token is null then raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND'; end if;
  v_hash := encode(extensions.digest(convert_to(p_token::text,'UTF8'),'sha256'),'hex');
  select * into v_attempt from public.v2_crossword_attempts a where a.token_hash = v_hash for update;
  if v_attempt.id is null then raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND'; end if;
  if v_attempt.status = 'submitted' then
    return jsonb_build_object('id',v_attempt.id,'status',v_attempt.status,'score',v_attempt.score,
      'max_score',v_attempt.max_score,'percentage',v_attempt.percentage,'submitted_at',v_attempt.submitted_at);
  end if;
  select * into v_activity from public.v2_crossword_activities a where a.id = v_attempt.activity_id;
  v_max := jsonb_array_length(v_activity.entries);

  for v_entry in select value from jsonb_array_elements(v_activity.entries) loop
    v_id := v_entry->>'id';
    v_expected := v_activity.answer_key->>v_id;
    v_given := upper(regexp_replace(coalesce(v_attempt.answers->>v_id,''),'[^A-Z0-9]','','g'));
    if v_given = v_expected then v_correct := v_correct + 1; end if;
  end loop;

  v_percentage := round((v_correct::numeric / greatest(v_max,1)) * 100,1);
  update public.v2_crossword_attempts
  set status='submitted', score=v_correct, max_score=v_max, percentage=v_percentage,
      submitted_at=clock_timestamp(), updated_at=clock_timestamp()
  where id=v_attempt.id;

  return jsonb_build_object('id',v_attempt.id,'status','submitted','score',v_correct,
    'max_score',v_max,'percentage',v_percentage,'submitted_at',clock_timestamp());
end;
$$;

create or replace function tedvio_private.crossword_teacher_list()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_result jsonb;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'code',a.code,'title',a.title,'created_at',a.created_at,
    'attempts',(select count(*) from public.v2_crossword_attempts t where t.activity_id=a.id)
  ) order by a.created_at desc),'[]'::jsonb)
  into v_result
  from public.v2_crossword_activities a
  where a.teacher_id=v_owner;
  return jsonb_build_object('activities',v_result);
end;
$$;

create or replace function tedvio_private.crossword_results(p_activity_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_result jsonb;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  if not exists (select 1 from public.v2_crossword_activities a where a.id=p_activity_id and a.teacher_id=v_owner) then
    raise exception 'La actividad no está disponible para esta cuenta.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',t.id,'display_name',t.display_name,'declared_group',t.declared_group,
    'status',t.status,'score',t.score,'max_score',t.max_score,'percentage',t.percentage,
    'started_at',t.started_at,'submitted_at',t.submitted_at
  ) order by t.started_at desc),'[]'::jsonb)
  into v_result
  from public.v2_crossword_attempts t
  where t.activity_id=p_activity_id;
  return v_result;
end;
$$;

-- Private implementation functions are callable only through the wrappers below.
revoke all on function tedvio_private.crossword_public_activity(text),
  tedvio_private.crossword_create(jsonb),
  tedvio_private.crossword_start(text,text,text,uuid),
  tedvio_private.crossword_state(uuid),
  tedvio_private.crossword_save(uuid,jsonb),
  tedvio_private.crossword_submit(uuid),
  tedvio_private.crossword_teacher_list(),
  tedvio_private.crossword_results(uuid)
from public, anon, authenticated;

grant usage on schema tedvio_private to anon, authenticated;
grant execute on function tedvio_private.crossword_public_activity(text),
  tedvio_private.crossword_start(text,text,text,uuid),
  tedvio_private.crossword_state(uuid),
  tedvio_private.crossword_save(uuid,jsonb),
  tedvio_private.crossword_submit(uuid)
to anon, authenticated;
grant execute on function tedvio_private.crossword_create(jsonb),
  tedvio_private.crossword_teacher_list(),
  tedvio_private.crossword_results(uuid)
to authenticated;

create or replace function public.v2_crossword_public_activity(p_code text)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_public_activity(p_code) $$;
create or replace function public.v2_crossword_create(p_payload jsonb)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_create(p_payload) $$;
create or replace function public.v2_crossword_start(p_code text,p_name text,p_group text,p_token uuid)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_start(p_code,p_name,p_group,p_token) $$;
create or replace function public.v2_crossword_state(p_token uuid)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_state(p_token) $$;
create or replace function public.v2_crossword_save(p_token uuid,p_answers jsonb)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_save(p_token,p_answers) $$;
create or replace function public.v2_crossword_submit(p_token uuid)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_submit(p_token) $$;
create or replace function public.v2_crossword_teacher_list()
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_teacher_list() $$;
create or replace function public.v2_crossword_results(p_activity_id uuid)
returns jsonb language sql security invoker set search_path=''
as $$ select tedvio_private.crossword_results(p_activity_id) $$;

revoke all on function public.v2_crossword_public_activity(text),
  public.v2_crossword_create(jsonb),
  public.v2_crossword_start(text,text,text,uuid),
  public.v2_crossword_state(uuid),
  public.v2_crossword_save(uuid,jsonb),
  public.v2_crossword_submit(uuid),
  public.v2_crossword_teacher_list(),
  public.v2_crossword_results(uuid)
from public, anon, authenticated;

grant execute on function public.v2_crossword_public_activity(text),
  public.v2_crossword_start(text,text,text,uuid),
  public.v2_crossword_state(uuid),
  public.v2_crossword_save(uuid,jsonb),
  public.v2_crossword_submit(uuid)
to anon, authenticated;
grant execute on function public.v2_crossword_create(jsonb),
  public.v2_crossword_teacher_list(),
  public.v2_crossword_results(uuid)
to authenticated;
