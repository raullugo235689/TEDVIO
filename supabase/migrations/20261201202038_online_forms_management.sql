-- Owner-scoped management of existing evaluations. Settings never replace
-- question snapshots or assigned item/option order. Destructive operations
-- use the reviewed form revision, and a form deletion also confirms its title.
create function tedvio_private.online_form_update_settings(p_form_id uuid,p_settings jsonb,p_revision bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_owner uuid:=auth.uid(); v_form public.v2_online_forms%rowtype;
  v_next public.v2_online_forms%rowtype; v_attempt public.v2_online_form_attempts%rowtype;
  v_key text; v_deadline_changed boolean; v_previous_deadline timestamptz; v_expires timestamptz;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  if jsonb_typeof(p_settings) is distinct from 'object' or octet_length(p_settings::text)>100000 then
    raise exception 'Configuración inválida o demasiado grande.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_object_keys(p_settings) k(key) where not (k.key=any(array[
    'title','instructions','opens_at','closes_at','time_limit_minutes','max_attempts',
    'shuffle_questions','shuffle_options','feedback_mode','group_choices']))) then
    raise exception 'La configuración contiene campos que no se pueden modificar aquí.' using errcode='22023';
  end if;
  select * into v_form from public.v2_online_forms f where f.id=p_form_id and f.teacher_id=v_owner for update;
  if v_form.id is null then raise exception 'La evaluación no está disponible para esta cuenta.' using errcode='42501'; end if;
  if p_revision is distinct from v_form.revision then
    raise exception 'La evaluación cambió. Recarga antes de continuar.' using errcode='PT409';
  end if;
  v_next:=v_form;
  foreach v_key in array array['title','instructions','feedback_mode'] loop
    if p_settings ? v_key and jsonb_typeof(p_settings->v_key) is distinct from 'string' then
      raise exception 'El campo % debe ser texto.',v_key using errcode='22023';
    end if;
  end loop;
  foreach v_key in array array['opens_at','closes_at'] loop
    if p_settings ? v_key and jsonb_typeof(p_settings->v_key) not in ('string','null') then
      raise exception 'La fecha % no es válida.',v_key using errcode='22023';
    end if;
  end loop;
  foreach v_key in array array['shuffle_questions','shuffle_options'] loop
    if p_settings ? v_key and jsonb_typeof(p_settings->v_key) is distinct from 'boolean' then
      raise exception 'El campo % debe ser verdadero o falso.',v_key using errcode='22023';
    end if;
  end loop;
  if p_settings ? 'max_attempts' and (jsonb_typeof(p_settings->'max_attempts') is distinct from 'number' or (p_settings->>'max_attempts') !~ '^[1-5]$') then
    raise exception 'Selecciona entre 1 y 5 intentos.' using errcode='22023';
  end if;
  if p_settings ? 'time_limit_minutes' and jsonb_typeof(p_settings->'time_limit_minutes')<>'null'
    and (jsonb_typeof(p_settings->'time_limit_minutes') is distinct from 'number' or (p_settings->>'time_limit_minutes') !~ '^[0-9]+$') then
    raise exception 'La duración debe ser un número entero de minutos.' using errcode='22023';
  end if;
  if p_settings ? 'title' then v_next.title:=btrim(p_settings->>'title'); end if;
  if p_settings ? 'instructions' then v_next.instructions:=p_settings->>'instructions'; end if;
  if p_settings ? 'opens_at' then v_next.opens_at:=nullif(p_settings->>'opens_at','')::timestamptz; end if;
  if p_settings ? 'closes_at' then v_next.closes_at:=nullif(p_settings->>'closes_at','')::timestamptz; end if;
  if p_settings ? 'time_limit_minutes' then v_next.time_limit_minutes:=(p_settings->>'time_limit_minutes')::integer; end if;
  if p_settings ? 'max_attempts' then v_next.max_attempts:=(p_settings->>'max_attempts')::integer; end if;
  if p_settings ? 'shuffle_questions' then v_next.shuffle_questions:=(p_settings->>'shuffle_questions')::boolean; end if;
  if p_settings ? 'shuffle_options' then v_next.shuffle_options:=(p_settings->>'shuffle_options')::boolean; end if;
  if p_settings ? 'feedback_mode' then v_next.feedback_mode:=p_settings->>'feedback_mode'; end if;
  if p_settings ? 'group_choices' then v_next.group_choices:=tedvio_private.online_form_validate_group_choices(p_settings->'group_choices'); end if;
  if char_length(v_next.title) not between 1 and 200 then raise exception 'Escribe un título de 1 a 200 caracteres.' using errcode='22023'; end if;
  if char_length(v_next.instructions)>12000 then raise exception 'Las instrucciones admiten hasta 12000 caracteres.' using errcode='22023'; end if;
  if v_next.opens_at is not null and v_next.closes_at is not null and v_next.opens_at>=v_next.closes_at then
    raise exception 'El cierre debe ser posterior a la apertura.' using errcode='22023';
  end if;
  if v_next.time_limit_minutes is not null and v_next.time_limit_minutes not between 1 and 300 then
    raise exception 'La duración debe estar entre 1 y 300 minutos.' using errcode='22023';
  end if;
  if v_next.feedback_mode not in ('score_only','after_submit','after_close') then
    raise exception 'Selecciona una opción de retroalimentación válida.' using errcode='22023';
  end if;
  if cardinality(v_next.group_choices)>0 and (v_form.group_id is not null or v_form.roster_required) then
    raise exception 'Un grupo vinculado no puede combinarse con grupos declarados.' using errcode='22023';
  end if;

  v_deadline_changed:=v_next.closes_at is distinct from v_form.closes_at
    or v_next.time_limit_minutes is distinct from v_form.time_limit_minutes;
  update public.v2_online_forms set
    title=v_next.title,instructions=v_next.instructions,opens_at=v_next.opens_at,closes_at=v_next.closes_at,
    time_limit_minutes=v_next.time_limit_minutes,max_attempts=v_next.max_attempts,
    shuffle_questions=v_next.shuffle_questions,shuffle_options=v_next.shuffle_options,
    feedback_mode=v_next.feedback_mode,group_choices=v_next.group_choices,
    revision=revision+1,updated_at=clock_timestamp()
  where id=p_form_id and teacher_id=v_owner;

  if v_deadline_changed then
    -- All starts and management operations lock the form first. Lock active
    -- attempts in stable order, matching result finalization. Never revive a
    -- submitted attempt or one whose previous deadline has already elapsed.
    for v_attempt in select a.* from public.v2_online_form_attempts a
      where a.form_id=p_form_id and a.status='in_progress' order by a.id for update loop
      v_previous_deadline:=least(v_attempt.expires_at,v_form.closes_at,
        case when v_form.time_limit_minutes is not null then v_attempt.started_at+make_interval(mins=>v_form.time_limit_minutes) end);
      if v_form.status='closed' or (v_previous_deadline is not null and clock_timestamp()>=v_previous_deadline) then
        perform tedvio_private.online_form_finalize(v_attempt.id,true);
        continue;
      end if;
      -- Durations run from the original start; editing never restarts a clock.
      v_expires:=least(v_next.closes_at,
        case when v_next.time_limit_minutes is not null then v_attempt.started_at+make_interval(mins=>v_next.time_limit_minutes) end);
      update public.v2_online_form_attempts set expires_at=v_expires
      where id=v_attempt.id and form_id=p_form_id and status='in_progress';
      if v_expires is not null and clock_timestamp()>=v_expires then
        perform tedvio_private.online_form_finalize(v_attempt.id,true);
      end if;
    end loop;
  end if;
  return tedvio_private.online_form_detail(p_form_id);
end $$;

create function tedvio_private.online_form_delete_attempt(p_form_id uuid,p_attempt_id uuid,p_revision bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=auth.uid(); v_form public.v2_online_forms%rowtype;
  v_attempt public.v2_online_form_attempts%rowtype; v_revision bigint; v_remaining integer;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  select * into v_form from public.v2_online_forms f where f.id=p_form_id and f.teacher_id=v_owner for update;
  if v_form.id is null then raise exception 'La evaluación no está disponible para esta cuenta.' using errcode='42501'; end if;
  if p_revision is distinct from v_form.revision then
    raise exception 'La evaluación cambió. Recarga antes de continuar.' using errcode='PT409';
  end if;
  select * into v_attempt from public.v2_online_form_attempts a where a.id=p_attempt_id and a.form_id=p_form_id for update;
  if v_attempt.id is null then raise exception 'El intento no está disponible en esta evaluación.' using errcode='42501'; end if;
  -- Responses cascade through attempt_id; no other student's data is changed.
  delete from public.v2_online_form_attempts where id=p_attempt_id and form_id=p_form_id;
  update public.v2_online_forms set revision=revision+1,updated_at=clock_timestamp()
    where id=p_form_id and teacher_id=v_owner returning revision into v_revision;
  select greatest(v_form.max_attempts-count(*),0)::integer into v_remaining
    from public.v2_online_form_attempts a where a.form_id=p_form_id and a.enrollment_key=v_attempt.enrollment_key;
  return jsonb_build_object('deleted',true,'form_id',p_form_id,'attempt_id',p_attempt_id,'revision',v_revision,'remaining_attempts',v_remaining);
end $$;

create function tedvio_private.online_form_delete(p_form_id uuid,p_revision bigint,p_confirmation text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_owner uuid:=auth.uid(); v_form public.v2_online_forms%rowtype;
begin
  if v_owner is null then raise exception 'Inicia sesión como docente.' using errcode='42501'; end if;
  select * into v_form from public.v2_online_forms f where f.id=p_form_id and f.teacher_id=v_owner for update;
  if v_form.id is null then raise exception 'La evaluación no está disponible para esta cuenta.' using errcode='42501'; end if;
  if p_revision is distinct from v_form.revision then
    raise exception 'La evaluación cambió. Recarga antes de continuar.' using errcode='PT409';
  end if;
  if p_confirmation is distinct from v_form.title then
    raise exception 'Escribe el título exacto de la evaluación para confirmar su eliminación.' using errcode='22023';
  end if;
  perform 1 from public.v2_online_form_attempts a where a.form_id=p_form_id order by a.id for update;
  -- Existing foreign keys cascade sections, snapshots, attempts and responses.
  -- The bank is deliberately independent and remains unchanged.
  delete from public.v2_online_forms where id=p_form_id and teacher_id=v_owner;
  return jsonb_build_object('deleted',true,'form_id',p_form_id);
end $$;

create function public.v2_online_form_update_settings(p_form_id uuid,p_settings jsonb,p_revision bigint) returns jsonb
language sql security invoker set search_path='' as $$select tedvio_private.online_form_update_settings(p_form_id,p_settings,p_revision)$$;
create function public.v2_online_form_delete_attempt(p_form_id uuid,p_attempt_id uuid,p_revision bigint) returns jsonb
language sql security invoker set search_path='' as $$select tedvio_private.online_form_delete_attempt(p_form_id,p_attempt_id,p_revision)$$;
create function public.v2_online_form_delete(p_form_id uuid,p_revision bigint,p_confirmation text) returns jsonb
language sql security invoker set search_path='' as $$select tedvio_private.online_form_delete(p_form_id,p_revision,p_confirmation)$$;

revoke all on function tedvio_private.online_form_update_settings(uuid,jsonb,bigint),tedvio_private.online_form_delete_attempt(uuid,uuid,bigint),tedvio_private.online_form_delete(uuid,bigint,text),public.v2_online_form_update_settings(uuid,jsonb,bigint),public.v2_online_form_delete_attempt(uuid,uuid,bigint),public.v2_online_form_delete(uuid,bigint,text) from public,anon,authenticated;
grant execute on function tedvio_private.online_form_update_settings(uuid,jsonb,bigint),tedvio_private.online_form_delete_attempt(uuid,uuid,bigint),tedvio_private.online_form_delete(uuid,bigint,text),public.v2_online_form_update_settings(uuid,jsonb,bigint),public.v2_online_form_delete_attempt(uuid,uuid,bigint),public.v2_online_form_delete(uuid,bigint,text) to authenticated;


create or replace function tedvio_private.online_form_start_grouped(p_code text,p_name text,p_enrollment text,p_token uuid,p_group text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_form public.v2_online_forms%rowtype; v_existing public.v2_online_form_attempts%rowtype; v_student public.v2_group_students%rowtype; v_section record; v_item record; v_old record;
  v_hash text; v_name text:=btrim(coalesce(p_name,'')); v_enrollment text:=btrim(coalesce(p_enrollment,'')); v_count int; v_attempt_no int;
  v_declared text:=nullif(btrim(coalesce(p_group,'')),'');
  v_ids uuid[]:='{}'::uuid[]; v_section_ids uuid[]; v_orders jsonb:='{}'::jsonb; v_options jsonb; v_expires timestamptz; v_max numeric; v_started_at timestamptz;
begin
  if p_token is null then raise exception 'Se necesita un token seguro para iniciar el intento.'; end if;
  if char_length(v_enrollment) not between 1 and 100 then raise exception 'Escribe una matrícula válida.'; end if;
  v_hash:=tedvio_private.online_form_token_hash(p_token);
  select * into v_form from public.v2_online_forms f where f.code=upper(btrim(p_code)) for update;
  if v_form.id is null then raise exception 'La evaluación no está disponible.'; end if;
  -- now() is the transaction start and may predate a wait on the form lock.
  -- Admission and the attempt clock begin only after acquiring that lock.
  v_started_at:=clock_timestamp();
  select * into v_existing from public.v2_online_form_attempts a where a.token_hash=v_hash;
  if v_existing.id is not null then
    if v_existing.form_id<>v_form.id or v_existing.enrollment_key<>lower(v_enrollment) then raise exception 'El token no corresponde a este intento.' using errcode='42501'; end if;
    if v_declared is not null and v_existing.declared_group is distinct from v_declared then raise exception 'El grupo no corresponde al intento registrado.' using errcode='42501'; end if;
    return tedvio_private.online_form_state(p_token);
  end if;
  if cardinality(v_form.group_choices)>0 and (v_declared is null or not (v_declared=any(v_form.group_choices))) then raise exception 'Selecciona un grupo válido y actualiza la página si no aparece la lista.'; end if;
  if cardinality(v_form.group_choices)=0 and v_declared is not null then raise exception 'Este formulario no admite un grupo declarado.'; end if;
  if v_form.status<>'published' then raise exception 'La evaluación no está abierta.'; end if;
  if v_form.opens_at is not null and v_started_at<v_form.opens_at then raise exception 'La evaluación todavía no abre.'; end if;
  if v_form.closes_at is not null and v_started_at>=v_form.closes_at then raise exception 'La evaluación ya cerró.'; end if;
  if (select count(*) from public.v2_online_form_attempts a where a.form_id=v_form.id)>=1000 then raise exception 'Esta evaluación alcanzó el límite de 1000 intentos registrados.'; end if;
  if v_form.roster_required then
    if v_form.group_id is null or not exists(select 1 from public.v2_groups g where g.id=v_form.group_id and g.teacher_id=v_form.teacher_id) then raise exception 'El grupo de esta evaluación ya no está disponible.'; end if;
    select count(*) into v_count from public.v2_group_students s where s.group_id=v_form.group_id and s.teacher_id=v_form.teacher_id and s.active and lower(btrim(s.enrollment))=lower(v_enrollment);
    if v_count<>1 then raise exception 'La matrícula no identifica a un alumno activo de este grupo.'; end if;
    select * into v_student from public.v2_group_students s where s.group_id=v_form.group_id and s.teacher_id=v_form.teacher_id and s.active and lower(btrim(s.enrollment))=lower(v_enrollment);
    v_name:=btrim(v_student.full_name); v_enrollment:=btrim(v_student.enrollment);
  end if;
  if char_length(v_name) not between 1 and 200 then raise exception 'Escribe tu nombre completo.'; end if;
  for v_old in select a.id from public.v2_online_form_attempts a where a.form_id=v_form.id and a.enrollment_key=lower(v_enrollment) and a.status='in_progress' and a.expires_at is not null and v_started_at>=a.expires_at loop
    perform tedvio_private.online_form_finalize(v_old.id,true);
  end loop;
  if exists(select 1 from public.v2_online_form_attempts a where a.form_id=v_form.id and a.enrollment_key=lower(v_enrollment) and a.status='in_progress') then raise exception 'Ya existe un intento activo. Reanúdalo con el token guardado en el dispositivo original.'; end if;
  select count(*) into v_count from public.v2_online_form_attempts a where a.form_id=v_form.id and a.enrollment_key=lower(v_enrollment);
  if v_count>=v_form.max_attempts then raise exception 'Ya utilizaste los intentos permitidos.'; end if;
  -- Deleting a past attempt frees a slot without renumbering retained history.
  -- The form lock serializes allocation with starts and owner deletions.
  select min(slot.n) into v_attempt_no from generate_series(1,5) slot(n)
    where not exists(select 1 from public.v2_online_form_attempts a
      where a.form_id=v_form.id and a.enrollment_key=lower(v_enrollment) and a.attempt_no=slot.n);
  if v_attempt_no is null then raise exception 'Ya utilizaste los intentos permitidos.'; end if;
  for v_section in select s.* from public.v2_online_form_sections s where s.form_id=v_form.id order by s.position loop
    -- Sampling and display order are independent. Even with shuffle disabled,
    -- a fresh subset is drawn; sections keep their teacher-defined order.
    select array_agg(q.id order by case when v_form.shuffle_questions then q.r else q.position::float8 end) into v_section_ids
      from (select i.id,i.position,random() r from public.v2_online_form_items i where i.section_id=v_section.id order by r limit v_section.draw_count) q;
    if coalesce(cardinality(v_section_ids),0)<>v_section.draw_count then raise exception 'No hay suficientes preguntas en una sección.'; end if;
    v_ids:=v_ids||v_section_ids;
  end loop;
  if cardinality(v_ids)=0 then raise exception 'La evaluación no contiene preguntas.'; end if;
  for v_item in select i.* from public.v2_online_form_items i where i.form_id=v_form.id and i.id=any(v_ids) loop
    if v_form.shuffle_options then select jsonb_agg(e.value order by random()) into v_options from jsonb_array_elements(v_item.options) e(value); else v_options:=v_item.options; end if;
    v_orders:=v_orders||jsonb_build_object(v_item.id::text,v_options);
  end loop;
  if v_form.time_limit_minutes is not null then v_expires:=v_started_at+make_interval(mins=>v_form.time_limit_minutes); end if;
  if v_form.closes_at is not null then v_expires:=case when v_expires is null then v_form.closes_at else least(v_expires,v_form.closes_at) end; end if;
  select sum(i.points) into v_max from public.v2_online_form_items i where i.form_id=v_form.id and i.id=any(v_ids);
  insert into public.v2_online_form_attempts(form_id,group_student_id,token_hash,display_name,enrollment,attempt_no,started_at,item_ids,option_orders,expires_at,max_score,declared_group)
    values(v_form.id,v_student.id,v_hash,v_name,v_enrollment,v_attempt_no,v_started_at,v_ids,v_orders,v_expires,v_max,v_declared);
  return tedvio_private.online_form_state(p_token);
end $$;

-- After waiting on an attempt lock, use wall-clock time at the guard.
-- A request that began before the deadline must not save after the wait.
create or replace function tedvio_private.online_form_answer(p_token uuid,p_item_id uuid,p_answer text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_attempt public.v2_online_form_attempts%rowtype; v_form public.v2_online_forms%rowtype; v_item public.v2_online_form_items%rowtype;
begin
  select * into v_attempt from public.v2_online_form_attempts a where a.token_hash=tedvio_private.online_form_token_hash(p_token) for update;
  if v_attempt.id is null then raise exception 'El intento no está disponible.' using errcode='42501'; end if;
  select * into v_form from public.v2_online_forms f where f.id=v_attempt.form_id;
  if v_attempt.status='submitted' then return jsonb_build_object('saved',false,'submitted',true,'server_now',clock_timestamp()); end if;
  if v_form.status='closed' or (v_attempt.expires_at is not null and clock_timestamp()>=v_attempt.expires_at) then
    perform tedvio_private.online_form_finalize(v_attempt.id,true);
    return jsonb_build_object('saved',false,'submitted',true,'expired',true,'server_now',clock_timestamp());
  end if;
  if p_item_id is null or not (p_item_id=any(v_attempt.item_ids)) then raise exception 'La pregunta no pertenece a este intento.' using errcode='42501'; end if;
  select * into v_item from public.v2_online_form_items i where i.id=p_item_id and i.form_id=v_attempt.form_id;
  if p_answer is null then
    delete from public.v2_online_form_responses where attempt_id=v_attempt.id and item_id=p_item_id;
  else
    if not (v_item.options ? p_answer) then raise exception 'La respuesta debe coincidir con una de las opciones.'; end if;
    insert into public.v2_online_form_responses(attempt_id,item_id,answer) values(v_attempt.id,p_item_id,p_answer)
      on conflict(attempt_id,item_id) do update set answer=excluded.answer,updated_at=clock_timestamp();
  end if;
  return jsonb_build_object('saved',true,'submitted',false,'server_now',clock_timestamp());
end $$;

create or replace function tedvio_private.online_form_state(p_token uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_attempt public.v2_online_form_attempts%rowtype; v_form public.v2_online_forms%rowtype; v_released boolean; v_show boolean; v_items jsonb; v_answers jsonb; v_responses jsonb; v_feedback jsonb:='[]'::jsonb;
begin
  select * into v_attempt from public.v2_online_form_attempts a where a.token_hash=tedvio_private.online_form_token_hash(p_token) for update;
  if v_attempt.id is null then raise exception 'El intento no está disponible. Usa su enlace de reanudación en este dispositivo.' using errcode='42501'; end if;
  select * into v_form from public.v2_online_forms f where f.id=v_attempt.form_id;
  if v_attempt.status='in_progress' and (v_form.status='closed' or (v_attempt.expires_at is not null and clock_timestamp()>=v_attempt.expires_at)) then
    perform tedvio_private.online_form_finalize(v_attempt.id,true);
    select * into v_attempt from public.v2_online_form_attempts a where a.id=v_attempt.id;
  end if;
  v_released:=v_attempt.status='submitted' and (v_form.feedback_mode<>'after_close' or v_form.status='closed' or (v_form.closes_at is not null and clock_timestamp()>=v_form.closes_at));
  v_show:=v_released and v_form.feedback_mode<>'score_only';
  select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'section_id',i.section_id,'section_title',s.title,'position',array_position(v_attempt.item_ids,i.id),'prompt',i.prompt,'question_type',i.question_type,'options',coalesce(v_attempt.option_orders->i.id::text,i.options),'points',i.points,'topic',i.topic,'media_url',i.media_url,'media_type',i.media_type) order by array_position(v_attempt.item_ids,i.id)),'[]'::jsonb)
    into v_items from public.v2_online_form_items i join public.v2_online_form_sections s on s.id=i.section_id where i.form_id=v_form.id and i.id=any(v_attempt.item_ids);
  select coalesce(jsonb_object_agg(r.item_id::text,r.answer),'{}'::jsonb),coalesce(jsonb_agg(jsonb_build_object('item_id',r.item_id,'answer',r.answer) order by array_position(v_attempt.item_ids,r.item_id)),'[]'::jsonb)
    into v_answers,v_responses from public.v2_online_form_responses r where r.attempt_id=v_attempt.id;
  if v_show then
    select coalesce(jsonb_agg(jsonb_build_object('item_id',i.id,'answer',r.answer,'is_correct',coalesce(r.is_correct,false),'points',coalesce(r.points,0),'correct_answer',i.correct_answer,'explanation',i.explanation) order by array_position(v_attempt.item_ids,i.id)),'[]'::jsonb)
      into v_feedback from public.v2_online_form_items i left join public.v2_online_form_responses r on r.item_id=i.id and r.attempt_id=v_attempt.id where i.form_id=v_form.id and i.id=any(v_attempt.item_ids);
  end if;
  return jsonb_build_object(
    'form',jsonb_build_object('id',v_form.id,'code',v_form.code,'title',v_form.title,'instructions',v_form.instructions,'status',v_form.status,'feedback_mode',v_form.feedback_mode,'closes_at',v_form.closes_at,'max_attempts',v_form.max_attempts),
    'attempt',jsonb_build_object('id',v_attempt.id,'display_name',v_attempt.display_name,'enrollment',v_attempt.enrollment,'declared_group',v_attempt.declared_group,'attempt_no',v_attempt.attempt_no,'status',v_attempt.status,'started_at',v_attempt.started_at,'expires_at',v_attempt.expires_at,'submitted_at',v_attempt.submitted_at,'auto_submitted',v_attempt.auto_submitted,'score',case when v_released then v_attempt.score else null end,'max_score',v_attempt.max_score,'percentage',case when v_released then v_attempt.percentage else null end),
    'sections',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'position',s.position,'draw_count',s.draw_count) order by s.position),'[]'::jsonb) from public.v2_online_form_sections s where s.form_id=v_form.id),
    'items',v_items,'answers',v_answers,'responses',v_responses,'response_count',jsonb_array_length(v_responses),'released',v_released,'show_answers',v_show,'feedback',v_feedback,'server_now',clock_timestamp());
end $$;

create or replace function tedvio_private.online_form_submit(p_token uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_attempt public.v2_online_form_attempts%rowtype; v_closed boolean;
begin
  select * into v_attempt from public.v2_online_form_attempts a where a.token_hash=tedvio_private.online_form_token_hash(p_token) for update;
  if v_attempt.id is null then raise exception 'El intento no está disponible.' using errcode='42501'; end if;
  select f.status='closed' into v_closed from public.v2_online_forms f where f.id=v_attempt.form_id;
  perform tedvio_private.online_form_finalize(v_attempt.id,v_closed or (v_attempt.expires_at is not null and clock_timestamp()>=v_attempt.expires_at));
  return tedvio_private.online_form_state(p_token);
end $$;
