-- Private, immutable candidate sets for assessments with externally validated
-- blueprints. No student-facing RPC or public question/answer data is added.
-- Ordinary forms continue to use the existing selection path.
create table tedvio_private.online_form_draw_plans (
  form_id uuid primary key references public.v2_online_forms(id) on delete cascade,
  expected_count integer not null check (expected_count between 1 and 200),
  max_common integer not null,
  created_at timestamptz not null default now(),
  check (max_common >= 0 and max_common < expected_count)
);
create table tedvio_private.online_form_draw_variants (
  form_id uuid not null references tedvio_private.online_form_draw_plans(form_id) on delete cascade,
  variant_no integer not null check (variant_no > 0),
  item_ids uuid[] not null check (cardinality(item_ids) between 1 and 200 and array_position(item_ids,null) is null),
  primary key(form_id,variant_no)
);
alter table tedvio_private.online_form_draw_plans enable row level security;
alter table tedvio_private.online_form_draw_variants enable row level security;
revoke all on tedvio_private.online_form_draw_plans,tedvio_private.online_form_draw_variants from public,anon,authenticated;

create function tedvio_private.online_form_apply_draw_plan() returns trigger
language plpgsql set search_path='' as $$
declare
  v_plan tedvio_private.online_form_draw_plans%rowtype;
  v_form public.v2_online_forms%rowtype;
  v_ids uuid[];
  v_expected integer;
  v_count integer;
  v_max numeric;
begin
  -- Executed only by the existing server-side insertion of an admitted
  -- attempt. That RPC holds this same form lock before selecting items.
  select * into v_plan from tedvio_private.online_form_draw_plans p where p.form_id=new.form_id;
  if not found then return new; end if;
  select * into v_form from public.v2_online_forms f where f.id=new.form_id for update;
  select coalesce(sum(s.draw_count),0)::integer into v_expected
    from public.v2_online_form_sections s where s.form_id=new.form_id;
  if v_expected<>v_plan.expected_count then
    raise exception 'El plan de selección requiere revisión docente; no se inició el intento.' using errcode='P0001';
  end if;
  -- All variants must be validated against the complete blueprint at
  -- provisioning time. Enforce the overlap cap again against live attempts.
  -- Prefer less-exposed items; break equal exposure scores at random.
  with used as materialized (
    select a.item_ids from public.v2_online_form_attempts a where a.form_id=new.form_id
  ), exposure as materialized (
    select q.id,count(*) as uses from used a cross join lateral unnest(a.item_ids) q(id) group by q.id
  )
  select v.item_ids into v_ids
    from tedvio_private.online_form_draw_variants v
    where v.form_id=new.form_id and cardinality(v.item_ids)=v_expected
      and not exists (
        select 1 from used a
        where (select count(*) from unnest(v.item_ids) q(id) where q.id=any(a.item_ids))>v_plan.max_common
      )
    order by (select coalesce(sum(e.uses),0) from exposure e where e.id=any(v.item_ids)),random()
    limit 1;
  if v_ids is null then
    raise exception 'No hay una combinación disponible que cumpla el plan de selección. Contacta al docente.' using errcode='P0001';
  end if;
  select count(*),sum(i.points) into v_count,v_max from public.v2_online_form_items i
    where i.form_id=new.form_id and i.id=any(v_ids);
  if v_count<>v_expected or v_max is null or exists (
    select 1 from public.v2_online_form_sections s where s.form_id=new.form_id
      and (select count(*) from public.v2_online_form_items i where i.section_id=s.id and i.form_id=new.form_id and i.id=any(v_ids))<>s.draw_count
  ) then
    raise exception 'Las preguntas del plan no coinciden con la evaluación. Contacta al docente.' using errcode='P0001';
  end if;
  -- Keep the existing section order and shuffle within each section.
  select array_agg(i.id order by s.position,case when v_form.shuffle_questions then random() else i.position::float8 end)
    into new.item_ids
    from public.v2_online_form_items i join public.v2_online_form_sections s on s.id=i.section_id and s.form_id=i.form_id
    where i.form_id=new.form_id and i.id=any(v_ids);
  select jsonb_object_agg(i.id::text,case when v_form.shuffle_options then (
      select jsonb_agg(o.value order by random()) from jsonb_array_elements(i.options) o(value)
    ) else i.options end)
    into new.option_orders from public.v2_online_form_items i where i.form_id=new.form_id and i.id=any(v_ids);
  new.max_score:=v_max;
  return new;
end
$$;
revoke all on function tedvio_private.online_form_apply_draw_plan() from public,anon,authenticated;
create trigger online_form_apply_validated_draw_plan
before insert on public.v2_online_form_attempts
for each row execute function tedvio_private.online_form_apply_draw_plan();
