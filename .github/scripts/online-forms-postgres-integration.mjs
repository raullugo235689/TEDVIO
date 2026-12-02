import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

// This suite can only use the disposable PostgreSQL service defined in CI.
// Its own database avoids collisions with the attendance/restore fixtures.
if (process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55432'
    || process.env.PGDATABASE !== 'postgres' || process.env.PGUSER !== 'postgres') {
  throw new Error('Only the isolated CI PostgreSQL service is allowed.');
}
const root = new URL('../../', import.meta.url);
const database = `tedvio_forms_${randomUUID().replaceAll('-', '')}`;
const owner = randomUUID(), other = randomUUID();
const bank = Array.from({ length: 4 }, () => randomUUID());
const service = new pg.Client();
const admin = new pg.Client({ database });
const connections = new Set();
let serviceConnected = false, databaseCreated = false, adminConnected = false;

before(async () => {
  await service.connect(); serviceConnected = true;
  const version = Number((await service.query('show server_version_num')).rows[0].server_version_num);
  assert.ok(version >= 170000 && version < 180000, 'Use the PostgreSQL 17 CI service.');
  // PostgreSQL roles are cluster-wide; the preceding attendance suite may
  // already have created these roles. All schema/data lives in our new DB.
  for (const role of ['anon', 'authenticated']) {
    if (!(await service.query('select 1 from pg_roles where rolname=$1', [role])).rowCount) {
      await service.query(`create role ${role}`);
    }
  }
  await service.query(`create database "${database}"`); databaseCreated = true;
  await admin.connect(); adminConnected = true;
  await admin.query("set statement_timeout='15s'; set lock_timeout='5s'; set timezone='UTC'");
  const fixture = readFileSync(new URL('supabase/tests/online_forms_fixture.sql', root), 'utf8')
    .replace(/^create role (?:anon|authenticated);\r?$/gm, '');
  await admin.query(fixture);
  await admin.query('insert into auth.users values($1),($2)', [owner, other]);
  for (const file of [
    '20261124213410_online_forms_question_bank_attempts.sql',
    '20261126164641_online_forms_declared_groups.sql',
    '20261201202038_online_forms_management.sql',
    '20261202180000_online_form_validated_draw_plans.sql',
  ]) {
    await admin.query(readFileSync(new URL(`supabase/migrations/${file}`, root), 'utf8'));
  }
  for (let i = 0; i < bank.length; i++) {
    const options = [`Correct ${i}`, `Distractor ${i}`, `Alternative ${i}`];
    await admin.query(`insert into public.v2_question_bank
      (id,teacher_id,title,subject,topic,question_type,prompt,options,correct_answer,explanation,difficulty)
      values($1,$2,$3,'Synthetic subject','Synthetic topic','multiple_choice',$4,$5,$6,'Synthetic explanation','media')`,
    [bank[i], owner, `Synthetic item ${i}`, `Synthetic prompt ${i}`, JSON.stringify(options), JSON.stringify(options[0])]);
  }
});

after(async () => {
  if (adminConnected) await admin.end();
  // Terminate any interrupted test's clients before dropping only our own DB.
  if (serviceConnected && databaseCreated) {
    await service.query('select pg_terminate_backend(pid) from pg_stat_activity where datname=$1 and pid<>pg_backend_pid()', [database]);
  }
  await Promise.allSettled([...connections].map(client => client.end()));
  if (databaseCreated) await service.query(`drop database "${database}"`);
  if (serviceConnected) await service.end();
});

async function actor(t, subject = owner, role = subject ? 'authenticated' : 'anon') {
  assert.ok(['authenticated', 'anon'].includes(role));
  const client = new pg.Client({ database });
  // Expected when cleanup terminates a connection after an interrupted test.
  client.on('error', () => {});
  await client.connect(); connections.add(client);
  t.after(async () => {
    await client.query('rollback').catch(() => {});
    await client.end(); connections.delete(client);
  });
  await client.query("set statement_timeout='15s'; set lock_timeout='5s'; set timezone='UTC'");
  await client.query(`set role ${role}`);
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [subject || '']);
  client.fixturePid = (await client.query('select pg_backend_pid() pid')).rows[0].pid;
  return client;
}

async function rpc(client, name, args = []) {
  assert.match(name, /^v2_online_forms?_[a-z_]+$/);
  return (await client.query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) value`, args)).rows[0].value;
}
async function ready(teacher, patch = {}) {
  const form = await rpc(teacher, 'v2_online_form_save', [{
    title: 'Synthetic evaluation', instructions: 'Synthetic instructions',
    max_attempts: 1, feedback_mode: 'after_submit', shuffle_questions: true, shuffle_options: true,
    sections: [{ title: 'Synthetic section', draw_count: 2, items: bank.map(bank_id => ({ bank_id, points: 1 })) }],
    ...patch,
  }]);
  return rpc(teacher, 'v2_online_form_set_status', [form.id, 'published']);
}
const start = (student, form, enrollment, token = randomUUID()) =>
  rpc(student, 'v2_online_form_start', [form.code, 'Synthetic student', enrollment, token]);
const settings = (teacher, form, patch) => rpc(teacher, 'v2_online_form_update_settings', [form.id, patch, form.revision]);
const deleteAttempt = (teacher, form, attemptId) => rpc(teacher, 'v2_online_form_delete_attempt', [form.id, attemptId, form.revision]);
const deleteForm = (teacher, form) => rpc(teacher, 'v2_online_form_delete', [form.id, form.revision, form.title]);
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const attempt = id => row(`select id,form_id,enrollment_key,attempt_no,item_ids,option_orders,status,
  started_at,expires_at,submitted_at,auto_submitted,score,max_score,percentage
  from public.v2_online_form_attempts where id=$1`, [id]);
const expires = minutes => new Date(Date.now() + minutes * 60_000).toISOString();

async function waitForLock(contender, holder) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    const { blocked } = await row('select $2::integer=any(pg_blocking_pids($1::integer)) blocked', [contender.fixturePid, holder.fixturePid]);
    if (blocked) return;
    await delay(10);
  }
  assert.fail('The concurrent RPC did not wait for the first transaction’s lock.');
}

async function crossDeadline(client, deadline) {
  assert.equal((await row('select xact_start < $2::timestamptz before_close from pg_stat_activity where pid=$1', [client.fixturePid, deadline])).before_close, true,
    'The student request must begin before the deadline to exercise the lock race.');
  while (!(await row('select clock_timestamp()>$1::timestamptz passed', [deadline])).passed) await delay(20);
}

async function overlap(holder, contender, first, second, beforeCommit = async () => {}) {
  await holder.query('begin');
  let pending;
  try {
    const initial = await first();
    // Attach rejection handling immediately; a failed contender is evidence,
    // not an unhandled rejection while the first transaction is still open.
    pending = second().then(value => ({ value }), error => ({ error }));
    await waitForLock(contender, holder);
    await beforeCommit();
    await holder.query('commit');
    return { initial, concurrent: await pending };
  } finally {
    await holder.query('rollback');
    if (pending) await pending;
  }
}
function successful(outcome) {
  if (outcome.error) throw outcome.error;
  return outcome.value;
}
async function noOrphans() {
  const counts = await row(`select
    (select count(*) from public.v2_online_form_attempts a left join public.v2_online_forms f on f.id=a.form_id where f.id is null) attempts,
    (select count(*) from public.v2_online_form_responses r left join public.v2_online_form_attempts a on a.id=r.attempt_id
      left join public.v2_online_form_items i on i.id=r.item_id where a.id is null or i.id is null) responses`);
  assert.deepEqual(counts, { attempts: '0', responses: '0' });
}
async function removed(form) {
  for (const table of ['v2_online_forms', 'v2_online_form_sections', 'v2_online_form_items', 'v2_online_form_attempts']) {
    const key = table === 'v2_online_forms' ? 'id' : 'form_id';
    assert.equal((await row(`select count(*) n from public.${table} where ${key}=$1`, [form.id])).n, '0');
  }
  assert.equal((await row('select count(*) n from public.v2_question_bank')).n, String(bank.length));
  await noOrphans();
}

test('management RPCs reject other teachers, anonymous users and missing claims without changing data', async t => {
  const teacher = await actor(t), intruder = await actor(t, other), student = await actor(t, null);
  const noClaim = await actor(t, null, 'authenticated');
  const form = await ready(teacher), token = randomUUID(), started = await start(student, form, 'ACCESS', token);
  await rpc(student, 'v2_online_form_answer', [token, started.items[0].id, started.items[0].options[0]]);
  const beforeForm = await rpc(teacher, 'v2_online_form_detail', [form.id]);
  const beforeAttempt = await attempt(started.attempt.id);
  for (const forbidden of [intruder, student, noClaim]) {
    for (const operation of [
      () => settings(forbidden, form, { title: 'Unauthorized title' }),
      () => deleteAttempt(forbidden, form, started.attempt.id),
      () => deleteForm(forbidden, form),
    ]) await assert.rejects(operation, error => error.code === '42501');
  }
  const another = await ready(teacher);
  await assert.rejects(() => deleteAttempt(teacher, another, started.attempt.id), error => error.code === '42501');
  await assert.rejects(() => rpc(teacher, 'v2_online_form_delete', [form.id, form.revision, 'Wrong confirmation']), error => error.code === '22023');
  assert.deepEqual(await rpc(teacher, 'v2_online_form_detail', [form.id]), beforeForm);
  assert.deepEqual(await attempt(started.attempt.id), beforeAttempt);
  assert.equal((await row('select count(*) n from public.v2_online_form_responses where attempt_id=$1', [started.attempt.id])).n, '1');
});

test('two real owner connections cannot overwrite the same reviewed settings revision', async t => {
  const a = await actor(t), b = await actor(t), form = await ready(a);
  const { initial, concurrent } = await overlap(a, b,
    () => settings(a, form, { title: 'First reviewed update' }),
    () => settings(b, form, { instructions: 'Stale concurrent update' }));
  assert.equal(concurrent.error?.code, 'PT409');
  const saved = await rpc(a, 'v2_online_form_detail', [form.id]);
  assert.equal(saved.title, 'First reviewed update');
  assert.equal(saved.instructions, form.instructions);
  assert.equal(saved.revision, form.revision + 1);
  assert.equal(saved.revision, initial.revision);
  assert.deepEqual(saved.sections, form.sections);
});

test('settings before a concurrent start give all active attempts the same deadline and preserve submissions', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher, { closes_at: expires(120), time_limit_minutes: 60 });
  const active = await start(student, form, 'ACTIVE');
  const finishedToken = randomUUID(), finished = await start(student, form, 'FINISHED', finishedToken);
  await rpc(student, 'v2_online_form_answer', [finishedToken, finished.items[0].id, finished.items[0].options[0]]);
  await rpc(student, 'v2_online_form_submit', [finishedToken]);
  const finishedBefore = await attempt(finished.attempt.id), activeBefore = await attempt(active.attempt.id);
  const deadline = expires(30);
  let beforeUnlock;
  const { concurrent } = await overlap(teacher, student,
    () => settings(teacher, form, { closes_at: deadline, time_limit_minutes: 45 }),
    () => start(student, form, 'WAITING'),
    async () => { beforeUnlock = (await row('select clock_timestamp() value')).value; });
  const started = successful(concurrent);
  assert.ok(new Date(started.attempt.started_at).getTime() >= beforeUnlock.getTime(),
    'The new attempt clock starts after obtaining the form lock.');
  for (const id of [active.attempt.id, started.attempt.id]) {
    const saved = await attempt(id);
    assert.equal(saved.status, 'in_progress');
    assert.equal(saved.expires_at.toISOString(), deadline);
  }
  const activeAfter = await attempt(active.attempt.id);
  assert.deepEqual(activeAfter.item_ids, activeBefore.item_ids);
  assert.deepEqual(activeAfter.option_orders, activeBefore.option_orders);
  assert.equal(activeAfter.started_at.getTime(), activeBefore.started_at.getTime());
  assert.deepEqual(await attempt(finished.attempt.id), finishedBefore);
});

test('a start that commits before a waiting settings update is included in its deadline recalculation', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher, { closes_at: expires(120), time_limit_minutes: 60 });
  const existing = await start(student, form, 'EXISTING'), deadline = expires(20);
  const { initial, concurrent } = await overlap(student, teacher,
    () => start(student, form, 'START-FIRST'),
    () => settings(teacher, form, { closes_at: deadline }));
  successful(concurrent);
  for (const id of [existing.attempt.id, initial.attempt.id]) {
    assert.equal((await attempt(id)).expires_at.toISOString(), deadline);
  }
});

test('a start waiting across the closing time is rejected after the form lock is released', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher);
  let deadline;
  const { concurrent } = await overlap(teacher, student,
    () => {
      deadline = new Date(Date.now() + 600).toISOString();
      return settings(teacher, form, { closes_at: deadline });
    },
    () => start(student, form, 'CLOSING-RACE'),
    () => crossDeadline(student, deadline));
  assert.equal(concurrent.error?.code, 'P0001');
  assert.match(concurrent.error.message, /ya cerró/);
  assert.equal((await row('select count(*) n from public.v2_online_form_attempts where form_id=$1', [form.id])).n, '0');
});

test('an answer waiting across expiry cannot insert a new response or overwrite an earlier response', async t => {
  const teacher = await actor(t), holder = await actor(t, null), student = await actor(t, null);
  for (const hasEarlierAnswer of [false, true]) {
    const form = await ready(teacher), token = randomUUID();
    const started = await start(student, form, 'ANSWER-RACE', token), item = started.items[0];
    if (hasEarlierAnswer) await rpc(student, 'v2_online_form_answer', [token, item.id, item.options[0]]);
    const responses = () => admin.query('select item_id,answer,answered_at,updated_at from public.v2_online_form_responses where attempt_id=$1 order by item_id', [started.attempt.id]);
    const beforeResponses = (await responses()).rows;
    const deadline = new Date(Date.now() + 600).toISOString();
    await settings(teacher, form, { closes_at: deadline });
    const { initial, concurrent } = await overlap(holder, student,
      () => rpc(holder, 'v2_online_form_state', [token]),
      () => rpc(student, 'v2_online_form_answer', [token, item.id, item.options[1]]),
      () => crossDeadline(student, deadline));
    assert.equal(initial.attempt.status, 'in_progress');
    const late = successful(concurrent);
    assert.deepEqual([late.saved, late.submitted, late.expired], [false, true, true]);
    assert.deepEqual((await responses()).rows, beforeResponses);
    const saved = await attempt(started.attempt.id);
    assert.equal(saved.status, 'submitted');
    assert.equal(saved.auto_submitted, true);
  }
});

test('deleting an active attempt serializes with its replacement start and cascades only its responses', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher), oldToken = randomUUID();
  const old = await start(student, form, 'RETRY', oldToken), untouched = await start(student, form, 'OTHER-STUDENT');
  await rpc(student, 'v2_online_form_answer', [oldToken, old.items[0].id, old.items[0].options[0]]);
  const untouchedBefore = await attempt(untouched.attempt.id);
  const { initial, concurrent } = await overlap(teacher, student,
    () => deleteAttempt(teacher, form, old.attempt.id),
    () => start(student, form, ' retry '));
  const replacement = successful(concurrent);
  assert.equal(initial.remaining_attempts, 1);
  assert.equal(initial.revision, form.revision + 1);
  assert.notEqual(replacement.attempt.id, old.attempt.id);
  assert.equal(replacement.attempt.attempt_no, 1);
  assert.equal(await attempt(old.attempt.id), undefined);
  assert.equal((await row('select count(*) n from public.v2_online_form_responses where attempt_id=$1', [old.attempt.id])).n, '0');
  assert.deepEqual(await attempt(untouched.attempt.id), untouchedBefore);
  await assert.rejects(() => rpc(student, 'v2_online_form_state', [oldToken]), error => error.code === '42501');
  await assert.rejects(() => start(student, form, 'RETRY'), /intento activo/);
  await noOrphans();
});

test('deleting the middle of three attempts frees that ordinal for a concurrent start without renumbering history', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher, { max_attempts: 3 });
  const previous = [];
  for (let i = 0; i < 3; i++) {
    const token = randomUUID(), started = await start(student, form, 'MIDDLE', token);
    await rpc(student, 'v2_online_form_submit', [token]);
    previous.push(await attempt(started.attempt.id));
  }
  const { concurrent } = await overlap(teacher, student,
    () => deleteAttempt(teacher, form, previous[1].id),
    () => start(student, form, 'MIDDLE'));
  const replacement = successful(concurrent);
  assert.equal(replacement.attempt.attempt_no, 2);
  assert.deepEqual(await attempt(previous[0].id), previous[0]);
  assert.deepEqual(await attempt(previous[2].id), previous[2]);
  assert.deepEqual((await admin.query('select attempt_no from public.v2_online_form_attempts where form_id=$1 and enrollment_key=$2 order by attempt_no', [form.id, 'middle'])).rows,
    [{ attempt_no: 1 }, { attempt_no: 2 }, { attempt_no: 3 }]);
  await noOrphans();
});

test('a submission holding its attempt lock completes before a waiting close without deadlock or rewritten grades', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher), token = randomUUID();
  const started = await start(student, form, 'SUBMIT-FIRST', token);
  await rpc(student, 'v2_online_form_answer', [token, started.items[0].id, started.items[0].options[0]]);
  const { initial, concurrent } = await overlap(student, teacher,
    () => rpc(student, 'v2_online_form_submit', [token]),
    () => settings(teacher, form, { closes_at: new Date(Date.now() - 1000).toISOString() }));
  successful(concurrent);
  const saved = await attempt(started.attempt.id);
  assert.equal(saved.status, 'submitted');
  assert.equal(saved.auto_submitted, false);
  assert.equal(Number(saved.score), initial.attempt.score);
  assert.equal(saved.submitted_at.getTime(), new Date(initial.attempt.submitted_at).getTime());
  assert.equal(saved.expires_at, null);
});

test('deleting a form before a waiting start rejects that start and removes dependents while retaining the bank', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher), token = randomUUID();
  const started = await start(student, form, 'EXISTING', token);
  await rpc(student, 'v2_online_form_answer', [token, started.items[0].id, started.items[0].options[0]]);
  const { initial, concurrent } = await overlap(teacher, student,
    () => deleteForm(teacher, form),
    () => start(student, form, 'WAITING'));
  assert.equal(initial.deleted, true);
  assert.equal(concurrent.error?.code, 'P0001');
  assert.match(concurrent.error.message, /no está disponible/);
  await removed(form);
  await assert.rejects(() => rpc(student, 'v2_online_form_state', [token]), error => error.code === '42501');
});

test('a form deletion waiting for a student start includes that newly committed attempt in its cascade', async t => {
  const teacher = await actor(t), student = await actor(t, null), form = await ready(teacher), token = randomUUID();
  const { initial, concurrent } = await overlap(student, teacher,
    () => start(student, form, 'START-FIRST', token),
    () => deleteForm(teacher, form));
  assert.equal(successful(concurrent).deleted, true);
  assert.equal(await attempt(initial.attempt.id), undefined);
  await removed(form);
  await assert.rejects(() => rpc(student, 'v2_online_form_state', [token]), error => error.code === '42501');
});


test('private validated draw plans allocate distinct variants atomically, preserve resume and fail closed', async t => {
  const teacher=await actor(t), student=await actor(t,null), second=await actor(t,null);
  const form=await ready(teacher,{time_limit_minutes:50,feedback_mode:'score_only'});
  const items=(await admin.query('select id from public.v2_online_form_items where form_id=$1 order by position',[form.id])).rows.map(x=>x.id);
  await admin.query('insert into tedvio_private.online_form_draw_plans(form_id,expected_count,max_common) values($1,2,0)',[form.id]);
  await admin.query('insert into tedvio_private.online_form_draw_variants(form_id,variant_no,item_ids) values($1,1,$2),($1,2,$3)',[form.id,items.slice(0,2),items.slice(2,4)]);
  for(const client of [student,teacher]) {
    await assert.rejects(()=>client.query('select * from tedvio_private.online_form_draw_variants'),e=>e.code==='42501');
  }
  const token=randomUUID(),token2=randomUUID();
  const {initial,concurrent}=await overlap(student,second,
    ()=>start(student,form,'SMART-ONE',token),
    ()=>start(second,form,'SMART-TWO',token2));
  const next=successful(concurrent);
  const firstRow=await attempt(initial.attempt.id),secondRow=await attempt(next.attempt.id);
  assert.equal(firstRow.item_ids.length,2);
  assert.equal(secondRow.item_ids.length,2);
  assert.equal(new Set([...firstRow.item_ids,...secondRow.item_ids]).size,4);
  assert.equal(Number(firstRow.max_score),2);
  assert.equal(new Date(firstRow.expires_at).getTime()-new Date(firstRow.started_at).getTime(),3000000);
  for(const a of [firstRow,secondRow]) assert.deepEqual(Object.keys(a.option_orders).sort(),[...a.item_ids].sort());
  const resumed=await start(student,form,'SMART-ONE',token);
  assert.equal(resumed.attempt.id,initial.attempt.id);
  assert.deepEqual((await attempt(initial.attempt.id)).item_ids,firstRow.item_ids);
  await assert.rejects(()=>start(student,form,'SMART-THREE'),/No hay una combinación disponible/);
  assert.equal((await row('select count(*) n from public.v2_online_form_attempts where form_id=$1',[form.id])).n,'2');
  await deleteForm(teacher,form);
  assert.equal((await row('select count(*) n from tedvio_private.online_form_draw_plans where form_id=$1',[form.id])).n,'0');
  assert.equal((await row('select count(*) n from tedvio_private.online_form_draw_variants where form_id=$1',[form.id])).n,'0');
});

test('stale or invalid draw plan cannot fall back to ordinary random selection',async t=>{
  const teacher=await actor(t),student=await actor(t,null);
  const form=await ready(teacher);
  const item=(await row('select id from public.v2_online_form_items where form_id=$1 limit 1',[form.id])).id;
  await admin.query('insert into tedvio_private.online_form_draw_plans(form_id,expected_count,max_common) values($1,2,0)',[form.id]);
  await admin.query('insert into tedvio_private.online_form_draw_variants(form_id,variant_no,item_ids) values($1,1,$2)',[form.id,[item,item]]);
  await assert.rejects(()=>start(student,form,'STALE'),/Las preguntas del plan no coinciden/);
  assert.equal((await row('select count(*) n from public.v2_online_form_attempts where form_id=$1',[form.id])).n,'0');
});
