import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { MANDIBLE_DATA } from '../../apps/teacher-v2/src/features/mandible/mandible-data.ts';

test.use({ serviceWorkers: 'block' });
test.setTimeout(60_000);

const ownerId = '33333333-3333-4333-8333-333333333333';
const gameKey = `tedvio:mandible:v1:${ownerId}`;
const names = Array.from({ length: 35 }, (_, index) => `Estudiante de prueba ${String(index + 1).padStart(2, '0')}`);
const questionLabels = new Map(MANDIBLE_DATA.views.flatMap(view => view.structures.map(structure => [`${view.id}:${structure.id}`, structure.label])));

function syntheticSession() {
  return {
    access_token: 'synthetic-mandible-token', refresh_token: 'synthetic-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer',
    user: { id: ownerId, email: 'docente@example.test', aud: 'authenticated', role: 'authenticated', user_metadata: {} },
  };
}

async function fixture(page, authenticated = true) {
  const state = { errors: [], writes: [], signIns: 0 };
  page.on('pageerror', error => state.errors.push(error.message));
  if (authenticated) await page.addInitScript(session => {
    localStorage.setItem('sb-mandible-fixture-auth-token', JSON.stringify(session));
  }, syntheticSession());
  await page.route('**/config.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://mandible-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};',
  }));
  await page.route('https://mandible-fixture.supabase.test/**', async route => {
    const request = route.request(), url = new URL(request.url()), name = url.pathname.split('/').at(-1);
    let data = [];
    if (name === 'token') { state.signIns += 1; data = syntheticSession(); }
    else if (name === 'user') data = syntheticSession().user;
    else if (name === 'tedvio_required_legal_documents_v21') data = [{ document_key: 'terms', version: 'test', required: true, title: 'Prueba' }];
    else if (name === 'tedvio_user_consents') data = [{ document_key: 'terms', document_version: 'test' }];
    else if (name === 'tedvio_onboarding_snapshot_v21') data = { completed: true, score: 5, dismissed: true };
    else if (name === 'tedvio_user_profiles') data = [{ status: 'active', plan: 'free', role: 'teacher', full_name: 'Docente de prueba' }];
    else if (name === 'profiles') data = [{ id: ownerId, display_name: 'Docente de prueba' }];
    else if (name === 'tedvio_current_entitlements') data = { plan: 'free', display_name: 'Free' };
    else if (name === 'v2_teacher_today_dashboard') data = { groups: [], groups_count: 0, pending_attendance: 0, risk_students: 0, watch_students: 0, priority_students: [] };
    if (url.pathname.startsWith('/rest/v1/') && !url.pathname.includes('/rpc/') && request.method() !== 'GET') state.writes.push({ name, method: request.method() });
    if (request.headers().accept?.includes('vnd.pgrst.object+json') && Array.isArray(data)) data = data[0] ?? null;
    await route.fulfill({ json: data });
  });
  return state;
}

async function savedGame(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), gameKey);
}

async function activate(locator, info) {
  if (info.project.use.hasTouch) await locator.tap();
  else await locator.click();
}

test('el enlace de mandíbula exige acceso docente y vuelve al juego después de iniciar sesión', async ({ page }) => {
  const state = await fixture(page, false);
  await page.goto('/teacher#/games/mandibula');
  await expect(page.getByRole('heading', { name: 'Bienvenido de nuevo', exact: true })).toBeVisible();
  await expect(page.getByTestId('mandible-game')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/login$/);
  await page.getByLabel('Correo', { exact: true }).fill('docente@example.test');
  await page.getByLabel('Contraseña', { exact: true }).fill('ContraseñaSintetica!35');
  await page.getByRole('button', { name: 'Entrar a TEDVIO', exact: true }).click();
  await expect(page.getByTestId('mandible-game')).toBeVisible();
  await expect(page.getByLabel('Lista de alumnos', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#\/games\/mandibula$/);
  expect(state.signIns).toBe(1);
  expect(state.errors).toEqual([]);
});

test('Biblioteca abre el juego: 35 alumnos, respuesta táctil, reanudación, ampliación y CSV', async ({ page }, info) => {
  const state = await fixture(page);
  await page.goto('/teacher#/prepare');
  await expect(page.getByRole('heading', { name: 'Biblioteca', exact: true })).toBeVisible();
  const card = page.locator('.prepare-tools').getByRole('link', { name: /Juego de mandíbula/ });
  await expect(card).toHaveAttribute('href', '#/games/mandibula');
  await card.click();
  await expect(page).toHaveURL(/#\/games\/mandibula$/);
  const game = page.getByTestId('mandible-game');
  await expect(game).toBeVisible();
  await game.getByLabel('Lista de alumnos', { exact: true }).fill(names.join('\n'));
  await expect(game.locator('.form-meta')).toContainText('35 alumnos');
  await game.getByRole('button', { name: 'Comenzar juego', exact: true }).click();
  await expect(game.locator('.progress-status')).toHaveText('0 / 35 turnos');
  await game.getByRole('button', { name: 'Sortear alumno', exact: true }).click();
  const options = game.getByRole('group', { name: 'Etiquetas anatómicas', exact: true });
  await expect(options.getByRole('button')).toHaveCount(6);
  await expect(options.getByRole('button').first()).toBeEnabled();
  const pending = await savedGame(page);
  expect(pending.ownerId).toBe(ownerId);
  expect(pending.game.remaining).toHaveLength(34);
  const student = pending.game.roster.find(row => row.id === pending.game.current.studentId);
  const answer = questionLabels.get(pending.game.current.questionKey);
  expect(answer).toBeTruthy();
  await expect(game.locator('#mandible-student-name')).toHaveText(student.name);

  await game.getByRole('button', { name: 'Ampliar imagen', exact: true }).click();
  const imageDialog = game.locator('.image-dialog');
  await expect(imageDialog).toBeVisible();
  await expect(imageDialog.locator('.enlarged-target')).toHaveText('?');
  const enlarged = imageDialog.getByRole('img', { name: 'Vista ampliada de la mandíbula con el señalamiento del turno actual.', exact: true });
  await expect.poll(() => enlarged.evaluate(image => ({ width: image.naturalWidth, height: image.naturalHeight }))).toEqual({ width: 3840, height: 3295 });
  await imageDialog.getByRole('button', { name: 'Cerrar imagen', exact: true }).click();
  await expect(imageDialog).not.toBeVisible();

  await activate(options.getByRole('button', { name: answer, exact: true }), info);
  await activate(game.getByRole('button', { name: 'Colocar la etiqueta elegida en el señalamiento resaltado', exact: true }), info);
  await expect(game.locator('.placement-area')).toContainText(answer);
  await expect(game.getByRole('button', { name: 'Confirmar respuesta', exact: true })).toBeEnabled();
  await page.reload();
  await expect(game.locator('#mandible-student-name')).toHaveText(student.name);
  await expect(game.locator('.placement-area')).toContainText(answer);
  await expect(game.locator('.progress-status')).toHaveText('0 / 35 turnos');
  expect((await savedGame(page)).game.current.id).toBe(pending.game.current.id);
  await game.getByRole('button', { name: 'Confirmar respuesta', exact: true }).click();
  await expect(game.locator('.feedback')).toContainText('Correcto · 1 punto');
  await expect(game.locator('.progress-status')).toHaveText('1 / 35 turnos');
  expect((await savedGame(page)).game.history).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('mandibula-con-grupo.png'), fullPage: true });

  await game.getByRole('button', { name: 'Siguiente alumno', exact: true }).click();
  await expect(game.getByRole('button', { name: 'Marcar ausente', exact: true })).toBeEnabled();
  await game.getByRole('button', { name: 'Marcar ausente', exact: true }).click();
  await expect(game.locator('.feedback')).toContainText('Ausencia registrada');
  await expect(game.locator('.progress-status')).toHaveText('2 / 35 turnos');
  const completed = await savedGame(page);
  expect(completed.game.history).toHaveLength(2);
  expect(completed.game.history[0].result).toBe('correct');
  expect(completed.game.history[1].result).toBe('absent');
  expect(completed.game.history[0].studentId).not.toBe(completed.game.history[1].studentId);

  await game.getByRole('button', { name: 'Resultados', exact: true }).click();
  const results = game.getByRole('dialog', { name: 'Resultados', exact: true });
  await expect(results).toBeVisible();
  await expect(results.locator('tbody tr')).toHaveCount(35);
  const downloadPromise = page.waitForEvent('download');
  await results.getByRole('button', { name: 'Descargar CSV', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^mandibula-resultados-.+\.csv$/);
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv.startsWith('\uFEFF')).toBe(true);
  expect(csv.split('\r\n')).toHaveLength(3);
  expect(csv).toContain('"Correcta","1"');
  expect(csv).toContain('"Ausente",""');
  await results.getByRole('button', { name: 'Cerrar resultados', exact: true }).click();
  await expect(results).not.toBeVisible();
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});
