import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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
