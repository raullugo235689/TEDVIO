-- Correct a student's group without changing their work, score, or attempt token.
create or replace function tedvio_private.crossword_set_attempt_group(
  p_activity_id uuid, p_attempt_id uuid, p_group text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group text := upper(btrim(coalesce(p_group, '')));
  v_attempt_id uuid;
begin
  if v_group not in ('5A', '5B') then
    raise exception 'CROSSWORD_INVALID_GROUP' using errcode = '22023';
  end if;

  update public.v2_crossword_attempts as t
  set declared_group = v_group
  from public.v2_crossword_activities as a
  where t.id = p_attempt_id
    and t.activity_id = p_activity_id
    and a.id = t.activity_id
    and a.teacher_id = auth.uid()
  returning t.id into v_attempt_id;

  if not found then
    raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_attempt_id, 'declared_group', v_group);
exception
  when unique_violation then
    -- The per-activity student/group constraint also covers concurrent starts.
    raise exception 'CROSSWORD_DUPLICATE_STUDENT' using errcode = '23505';
end;
$$;

create or replace function tedvio_private.crossword_delete_attempt(
  p_activity_id uuid, p_attempt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt_id uuid;
begin
  delete from public.v2_crossword_attempts as t
  using public.v2_crossword_activities as a
  where t.id = p_attempt_id
    and t.activity_id = p_activity_id
    and a.id = t.activity_id
    and a.teacher_id = auth.uid()
  returning t.id into v_attempt_id;

  if not found then
    raise exception 'CROSSWORD_ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_attempt_id, 'deleted', true);
end;
$$;

create or replace function public.v2_crossword_set_attempt_group(
  p_activity_id uuid, p_attempt_id uuid, p_group text
)
returns jsonb language sql security invoker set search_path = ''
as $$ select tedvio_private.crossword_set_attempt_group(p_activity_id, p_attempt_id, p_group) $$;

create or replace function public.v2_crossword_delete_attempt(
  p_activity_id uuid, p_attempt_id uuid
)
returns jsonb language sql security invoker set search_path = ''
as $$ select tedvio_private.crossword_delete_attempt(p_activity_id, p_attempt_id) $$;

revoke all on function
  public.v2_crossword_set_attempt_group(uuid, uuid, text),
  public.v2_crossword_delete_attempt(uuid, uuid),
  tedvio_private.crossword_set_attempt_group(uuid, uuid, text),
  tedvio_private.crossword_delete_attempt(uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.v2_crossword_set_attempt_group(uuid, uuid, text),
  public.v2_crossword_delete_attempt(uuid, uuid),
  tedvio_private.crossword_set_attempt_group(uuid, uuid, text),
  tedvio_private.crossword_delete_attempt(uuid, uuid)
to authenticated;
