import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const page = await readFile(new URL('../src/features/forms/CrosswordPage.tsx', import.meta.url), 'utf8');
const sql = await readFile(new URL('../../../supabase/migrations/20261208143100_crossword_activities.sql', import.meta.url), 'utf8');

test('student identity is collected before starting', () => {
  assert.match(page, /Nombre completo/);
  assert.match(page, /value="5A"/);
  assert.match(page, /value="5B"/);
  assert.match(page, /v2_crossword_start/);
});

test('student client never contains or requests the answer key', () => {
  assert.doesNotMatch(page, /answer_key/i);
  const publicFn = sql.split('function tedvio_private.crossword_public_activity')[1]?.split('create or replace function tedvio_private.crossword_create')[0] || '';
  assert.match(publicFn, /'entries', a\.entries/);
  assert.doesNotMatch(publicFn, /answer_key/i);
});

test('answer storage is inaccessible to browser roles', () => {
  assert.match(sql, /alter table public\.v2_crossword_activities enable row level security/i);
  assert.match(sql, /alter table public\.v2_crossword_attempts enable row level security/i);
  assert.match(sql, /revoke all on table public\.v2_crossword_activities, public\.v2_crossword_attempts from public, anon, authenticated/i);
  assert.match(sql, /grant all on table public\.v2_crossword_activities, public\.v2_crossword_attempts to service_role/i);
});

test('only authenticated teachers can create activities and view results', () => {
  assert.match(sql, /if v_owner is null then raise exception 'Inicia sesión como docente\.'/);
  const grants = [...sql.matchAll(/grant execute on function\s+([\s\S]*?)\s+to\s+([^;]+);/gi)];
  const create = grants.find(g => g[1].includes('public.v2_crossword_create(jsonb)'));
  const results = grants.find(g => g[1].includes('public.v2_crossword_results(uuid)'));
  assert.equal(create?.[2].trim(), 'authenticated');
  assert.equal(results?.[2].trim(), 'authenticated');
  assert.ok(!grants.some(g => /\banon\b/.test(g[2]) && /public\.v2_crossword_(create|results)\(/.test(g[1])));
});

test('the server scores submissions without returning the solution', () => {
  assert.match(sql, /v_given := upper\(regexp_replace/);
  assert.match(sql, /v_expected := v_activity\.answer_key->>v_id/);
  assert.match(sql, /'percentage',v_percentage/);
  assert.doesNotMatch(page, /Mostrar respuestas|Revelar clave|Solucionario/);
});

test('one attempt is allowed for each name and group', () => {
  assert.match(sql, /unique \(activity_id, student_key, declared_group\)/i);
  assert.match(page, /Un intento por nombre y grupo/);
});

test('progress is saved and can be resumed from the same browser', () => {
  assert.match(page, /v2_crossword_save/);
  assert.match(page, /v2_crossword_state/);
  assert.match(page, /localStorage\.setItem\(storageKey\(code\)/);
});

test('supports the 39-entry activity and validates intersections', () => {
  assert.match(page, /candidate\.entries\.length < 10 \|\| candidate\.entries\.length > 60/);
  assert.match(sql, /jsonb_array_length\(p_payload->'entries'\) not between 10 and 60/);
  assert.match(sql, /CROSSWORD_CONFLICTING_INTERSECTION/);
  assert.doesNotMatch(sql, /jsonb_object_length/);
});

test('teachers can correct and delete their own crossword attempts', async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  const owner = randomUUID(), other = randomUUID();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated, anon;
  `);
  await db.query('insert into auth.users values ($1),($2)', [owner, other]);
  await db.exec(sql);
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261208183715_crossword_attempt_management.sql', import.meta.url), 'utf8'));

  // Each call is a separate transaction with the same role and subject as its HTTP caller.
  async function rpc(subject, name, args = []) {
    assert.match(name, /^[a-z_]+$/);
    return db.transaction(async tx => {
      await tx.exec(subject ? 'set local role authenticated' : 'set local role anon');
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [subject || '']);
      const params = args.map((_, i) => `$${i + 1}`).join(',');
      return (await tx.query(`select public.v2_crossword_${name}(${params}) result`, args)).rows[0].result;
    });
  }
  const activity = () => rpc(owner, 'create', [{
    title: 'Crucigrama de prueba', grid: { rows: 10, cols: 5 },
    entries: Array.from({ length: 10 }, (_, row) => ({
      id: String(row + 1), number: row + 1, length: 3, direction: 'across',
      row, col: 0, clue: 'Pista de prueba', answer: 'UNO',
    })),
  }]);
  const puzzle = await activity(), second = await activity();
  const firstToken = randomUUID(), secondToken = randomUUID();
  const start = (token, group = '5A') => rpc(null, 'start', [puzzle.code, 'Alumno de prueba', group, token]);
  const attempt = (await start(firstToken)).attempt;
  const changeGroup = (group, actor = owner, activityId = puzzle.id) =>
    rpc(actor, 'set_attempt_group', [activityId, attempt.id, group]);
  const remove = (actor = owner, activityId = puzzle.id) => rpc(actor, 'delete_attempt', [activityId, attempt.id]);
  const state = async token => (await rpc(null, 'state', [token])).attempt;
  const count = async () => (await rpc(owner, 'teacher_list')).activities.find(a => a.id === puzzle.id).attempts;
  await rpc(null, 'save', [firstToken, { 1: 'UNO' }]);
  const before = await state(firstToken);

  await t.test('rejects anonymous access, another owner, another activity, and an invalid group', async () => {
    for (const action of [() => changeGroup('5B', null), () => remove(null)]) {
      await assert.rejects(action, { code: '42501' });
    }
    for (const action of [() => changeGroup('5B', other), () => remove(other),
      () => changeGroup('5B', owner, second.id), () => remove(owner, second.id)]) {
      await assert.rejects(action, /CROSSWORD_ATTEMPT_NOT_FOUND/);
    }
    await assert.rejects(() => changeGroup('5C'), /CROSSWORD_INVALID_GROUP/);
    assert.deepEqual(await state(firstToken), before);
  });

  await t.test('keeps work, grades and timestamps, and rejects a group collision', async () => {
    assert.deepEqual(await changeGroup('5B'), { id: attempt.id, declared_group: '5B' });
    assert.deepEqual(await state(firstToken), { ...before, declared_group: '5B' });
    // The old group can now accept the same name; moving back would create a duplicate.
    await start(secondToken);
    await assert.rejects(() => changeGroup('5A'), /CROSSWORD_DUPLICATE_STUDENT/);
    assert.equal((await state(firstToken)).declared_group, '5B');
    const draft = await state(secondToken);
    await rpc(owner, 'delete_attempt', [puzzle.id, draft.id]);
    await assert.rejects(() => state(secondToken), /CROSSWORD_ATTEMPT_NOT_FOUND/);
    await rpc(null, 'submit', [firstToken]);
    const submitted = await state(firstToken);
    assert.equal(submitted.score, 1);
    assert.ok(submitted.submitted_at);
    await changeGroup('5A');
    assert.deepEqual(await state(firstToken), { ...submitted, declared_group: '5A' });
    const [row] = await rpc(owner, 'results', [puzzle.id]);
    assert.equal(row.declared_group, '5A');
    assert.equal(row.score, submitted.score);
    assert.equal(await count(), 1);
  });

  await t.test('deletion removes the selected submission, invalidates its token, and releases the name and group', async () => {
    assert.deepEqual(await remove(), { id: attempt.id, deleted: true });
    await assert.rejects(() => state(firstToken), /CROSSWORD_ATTEMPT_NOT_FOUND/);
    await assert.rejects(() => rpc(null, 'save', [firstToken, { 1: 'DOS' }]), /CROSSWORD_ATTEMPT_NOT_FOUND/);
    await assert.rejects(() => rpc(null, 'submit', [firstToken]), /CROSSWORD_ATTEMPT_NOT_FOUND/);
    assert.deepEqual(await rpc(owner, 'results', [puzzle.id]), []);
    assert.equal(await count(), 0);
    const replacement = (await start(randomUUID())).attempt;
    assert.notEqual(replacement.id, attempt.id);
    assert.equal(replacement.status, 'in_progress');
    assert.deepEqual(replacement.answers, {});
  });
});

test('crossword preserves local pending letters, avoids stale auto-save on loading, and verifies uncertain submissions', () => {
  assert.match(page, /draftKey = /);
  assert.match(page, /saveLocalDraft\(code, token, next\)/);
  assert.match(page, /restoreLocalDraft\(code, currentToken\)/);
  assert.match(page, /clearLocalDraftIfSaved/);
  assert.match(page, /if \(!dirty \|\| !token/);
  assert.match(page, /v2_crossword_state.*p_token: token/);
  assert.match(page, /Entrega confirmada por el servidor/);
  assert.match(page, /Reintentar guardado/);
});
