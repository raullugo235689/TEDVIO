import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createOnlineFormsTestDatabase } from '../../apps/teacher-v2/scripts/online-forms-fixture.mjs';
import ExcelJS from '../../apps/teacher-v2/node_modules/exceljs/excel.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(90_000);

async function routeFixture(page, fixture, teacher = false, requests = []) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (teacher) await page.addInitScript(({ id }) => localStorage.setItem('sb-forms-fixture-auth-token', JSON.stringify({
    access_token: 'synthetic-teacher-token', refresh_token: 'synthetic-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer',
    user: { id, email: 'docente@example.test', aud: 'authenticated', role: 'authenticated' },
  })), { id: fixture.owner });
  await page.route('**/config.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://forms-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};' }));
  await page.route('https://forms-fixture.supabase.test/**', async route => {
    const request = route.request(), url = new URL(request.url()), name = url.pathname.split('/').at(-1);
    const authenticated = request.headers().authorization === 'Bearer synthetic-teacher-token';
    let data = [];
    try {
      if (/^v2_online_forms?_/.test(name)) {
        const args = request.postDataJSON() || {};
        requests.push({ name, args, authenticated });
        data = await fixture.call(name, args, authenticated ? fixture.owner : null);
      }
      else if (name === 'user') data = { id: fixture.owner, email: 'docente@example.test', aud: 'authenticated', role: 'authenticated', user_metadata: {} };
      else if (name === 'tedvio_required_legal_documents_v21') data = [{ document_key: 'terms', version: 'test', required: true, title: 'Prueba' }];
      else if (name === 'tedvio_user_consents') data = [{ document_key: 'terms', document_version: 'test' }];
      else if (name === 'tedvio_onboarding_snapshot_v21') data = { completed: true, score: 5, dismissed: true };
      else if (name === 'tedvio_user_profiles') data = [{ status: 'active', plan: 'free', role: 'teacher', full_name: 'Docente de prueba' }];
      else if (name === 'profiles') data = [{ id: fixture.owner, display_name: 'Docente de prueba' }];
      else if (name === 'tedvio_current_entitlements') data = { plan: 'free', display_name: 'Free' };
      else if (name === 'v2_teacher_today_dashboard') data = { groups: [], groups_count: 0, pending_attendance: 0, risk_students: 0, watch_students: 0, priority_students: [] };
      else if (name === 'v2_question_bank') {
        if (!authenticated) throw new Error('Student attempted to read private bank');
        data = fixture.questions.map(q => ({ ...q, tags: [], favorite: false, folder: '', created_at: '2026-11-24T00:00:00Z', updated_at: '2026-11-24T00:00:00Z' }));
      } else if (name === 'v2_groups') data = authenticated ? [{ id: fixture.group, teacher_id: fixture.owner, name: 'Grupo de prueba', group_name: 'Grupo de prueba', subject: 'Materia' }] : [];
      if (request.headers().accept?.includes('vnd.pgrst.object+json') && Array.isArray(data)) data = data[0] ?? null;
      await route.fulfill({ json: data });
    } catch (error) { await route.fulfill({ status: 400, json: { code: error.code || 'TEST_ERROR', message: error.message } }); }
  });
  return errors;
}
async function noOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
}

async function publishedFixtureForm(fixture, overrides = {}) {
  const draft = await fixture.call('v2_online_form_save', { p_form: {
    title: 'Formulario de gestión', instructions: 'Consulta el manual.', max_attempts: 1,
    group_choices: ['3-01', '3-09'], shuffle_questions: true, shuffle_options: true, feedback_mode: 'score_only',
    sections: [{ title: 'Unidad 1', draw_count: 2, items: fixture.bank.slice(0, 4).map(bank_id => ({ bank_id, points: 1 })) }],
    ...overrides,
  } });
  return fixture.call('v2_online_form_set_status', { p_form_id: draft.id, p_status: 'published' });
}

test('docente crea y publica; alumno responde y reanuda; resultados y XLSX coinciden con PostgreSQL', async ({ page, browser }, info) => {
  const fixture = await createOnlineFormsTestDatabase();
  let studentContext;
  try {
    const errors = await routeFixture(page, fixture, true);
    await page.goto('/teacher#/forms/new');
    await expect(page.getByLabel('Título', { exact: true })).toBeVisible();
    await page.getByLabel('Título', { exact: true }).fill('Unidad 1 · Examen de prueba');
    await page.getByLabel('Instrucciones', { exact: true }).fill('Responde con base en el manual.');
    await page.getByLabel('Grupos disponibles para el alumno').fill('3-01, 3-02, 3-03, 3-04, 3-09');
    await page.getByRole('button', { name: 'Seleccionar 8 filtradas', exact: true }).click();
    await page.getByRole('radio', { name: /Cuotas por tema/ }).check();
    await page.getByLabel('Preguntas por alumno del tema Tema A').fill('2');
    await page.getByLabel('Preguntas por alumno del tema Tema B').fill('1');
    await expect(page.getByLabel('Retroalimentación al alumno')).toHaveValue('score_only');
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath('formulario-editor.png'), fullPage: true });
    await expect(page.getByRole('button', { name: 'Guardar borrador', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Publicar formulario', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Publicar formulario', exact: true }).click();
    await page.getByRole('button', { name: 'Publicar y obtener enlace', exact: true }).click();
    await expect(page.getByLabel('Enlace para alumnos')).toBeVisible();
    const published = (await fixture.call('v2_online_forms_list'))[0];
    expect(published.status).toBe('published'); expect(published.question_count).toBe(3); expect(published.pool_count).toBe(8);
    const link = await page.getByLabel('Enlace para alumnos').inputValue();
    expect(link).toContain(`/teacher#/form/${published.code}`);
    studentContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const student = await studentContext.newPage();
    const studentErrors = await routeFixture(student, fixture, false);
    await student.goto(link);
    await student.getByLabel('Nombre completo').fill('Alumna de prueba');
    await student.getByLabel('Matrícula', { exact: true }).fill('000123');
    await expect(student.getByRole('button', { name: /Comenzar formulario/ })).toBeDisabled();
    await expect(student.getByRole('combobox', { name: 'Grupo', exact: true }).locator('option')).toHaveCount(6);
    await student.getByRole('combobox', { name: 'Grupo', exact: true }).selectOption('3-09');
    await noOverflow(student);
    await student.screenshot({path:info.outputPath('formulario-alumno-acceso.png'),fullPage:true});
    await student.getByRole('button', { name: /Comenzar formulario/ }).click();
    await expect(student.locator('.respond-form-question')).toHaveCount(1);
    await expect(student.locator('.respond-form-question-top')).toContainText('Pregunta 1 de 3');
    await expect(student.getByRole('button', { name: 'Anterior', exact: true })).toBeDisabled();
    await expect(student.getByRole('button', { name: 'Revisar y enviar', exact: true })).toHaveCount(0);
    const session = await student.evaluate(code => JSON.parse(localStorage.getItem(`tedvio:online-form:${code}:session:v1`)), published.code);
    const state = await fixture.call('v2_online_form_state', { p_token: session.token }, null);
    expect(state.attempt.declared_group).toBe('3-09');
    expect(new Set(state.items.map(item => item.id)).size).toBe(3);
    expect(state.items.filter(item => item.topic === 'Tema A')).toHaveLength(2);
    expect(state.items.filter(item => item.topic === 'Tema B')).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain('correct_answer');
    const key = (await fixture.call('v2_online_form_results', { p_form_id: published.id })).items;
    const first = state.items[0], correct = key.find(item => item.id === first.id).correct_answer;
    await student.locator(`input[name="question-${first.id}"][value="${correct}"]`).check();
    await expect(student.locator('.respond-form-save-state')).toContainText('Respuestas guardadas');
    await student.getByRole('button', { name: 'Siguiente', exact: false }).click();
    await expect(student.locator('.respond-form-question-top')).toContainText('Pregunta 2 de 3');
    await expect(student.locator('.respond-form-question')).toHaveCount(1);
    await expect(student.locator(`input[name="question-${first.id}"]`)).toHaveCount(0);
    await student.reload();
    await expect(student.locator('.respond-form-question-top')).toContainText('Pregunta 2 de 3');
    await expect(student.locator('.respond-form-question')).toHaveCount(1);
    await student.getByRole('button', { name: 'Anterior', exact: true }).click();
    expect((await fixture.call('v2_online_form_state', { p_token: session.token }, null)).items.map(item => item.id)).toEqual(state.items.map(item => item.id));
    await expect(student.locator(`input[name="question-${first.id}"]:checked`)).toHaveValue(correct);
    await noOverflow(student);
    await student.screenshot({ path: info.outputPath('formulario-alumno-movil.png'), fullPage: true });
    await student.getByRole('button', { name: 'Siguiente', exact: false }).click();
    await student.getByRole('button', { name: 'Siguiente', exact: false }).click();
    await expect(student.locator('.respond-form-question-top')).toContainText('Pregunta 3 de 3');
    await expect(student.locator('.respond-form-question')).toHaveCount(1);
    await student.getByRole('button', { name: 'Revisar y enviar', exact: true }).click();
    await expect(student.getByRole('dialog')).toContainText('2 preguntas quedarán sin responder');
    await student.getByRole('button', { name: 'Sí, enviar formulario', exact: true }).click();
    await expect(student.getByRole('heading', { name: 'Tu formulario quedó entregado' })).toBeVisible();
    await expect(student.locator('.respond-form-feedback')).toHaveCount(0);
    const completedState = await fixture.call('v2_online_form_state', { p_token: session.token }, null);
    expect(completedState.show_answers).toBe(false); expect(completedState.feedback).toEqual([]);
    expect(JSON.stringify(completedState)).not.toContain('correct_answer');
    const results = await fixture.call('v2_online_form_results', { p_form_id: published.id });
    expect(results.attempts).toHaveLength(1); expect(results.attempts[0].score).toBe(1); expect(results.attempts[0].max_score).toBe(3);
    await page.getByRole('button', { name: 'Actualizar resultados', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Descargar Excel', exact: true })).toBeEnabled();
    await expect(page.getByText('Alumna de prueba', { exact: true })).toBeVisible();
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath('formulario-resultados.png'), fullPage: true });
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Descargar Excel', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await readFile(await download.path()));
    const sheet = workbook.getWorksheet('Respuestas');
    expect(sheet.getCell('L2').value).toBe('3-09');
    expect(sheet.getCell('C2').value).toBe('000123'); expect(sheet.getCell('G2').value).toBe(1); expect(sheet.getCell('H2').value).toBe(3);
    const row = sheet.getRow(2).values;
    expect(row.filter(value => value === 'No asignada')).toHaveLength(5);
    expect(row.filter(value => value === 'Sin responder')).toHaveLength(2);
    expect(errors).toEqual([]); expect(studentErrors).toEqual([]);
  } finally { await studentContext?.close(); await fixture.db.close(); }
});

test('docente edita configuración publicada y conserva preguntas, enlace e intento activo', async ({ page }, info) => {
  const fixture = await createOnlineFormsTestDatabase();
  try {
    const form = await publishedFixtureForm(fixture);
    const token = randomUUID();
    const active = await fixture.call('v2_online_form_start_grouped', { p_code: form.code, p_name: 'Alumna activa', p_enrollment: '0001', p_token: token, p_group: '3-09' }, null);
    const requests = [], errors = await routeFixture(page, fixture, true, requests);
    await page.goto(`/teacher#/forms/${form.id}`);
    await page.getByRole('button', { name: 'Editar configuración', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Título', { exact: true }).fill('Unidad 1 · Anatomoclínica');
    await dialog.getByRole('textbox', { name: 'Instrucciones', exact: true }).fill('Usa el manual de la unidad.');
    await dialog.getByLabel(/^Cierre/).fill('2099-12-02T14:00');
    await dialog.getByLabel('Duración por intento (minutos)').fill('45');
    await dialog.getByLabel('Intentos máximos por matrícula').selectOption('2');
    await dialog.getByLabel('Grupos disponibles para el alumno').fill('3-01, 3-02');
    await dialog.getByLabel('Mezclar el orden de las preguntas en nuevos intentos').uncheck();
    await dialog.getByLabel('Mezclar las opciones de respuesta en nuevos intentos').uncheck();
    await dialog.getByLabel('Retroalimentación al alumno').selectOption('after_close');
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath('formulario-configuracion-publicada.png'), fullPage: true });
    if (info.project.name === 'desktop-chromium') {
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow(page);
      await page.screenshot({ path: info.outputPath('formulario-configuracion-movil-chromium.png'), fullPage: true });
      await page.setViewportSize(viewport);
    }
    await dialog.getByRole('button', { name: 'Guardar configuración', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unidad 1 · Anatomoclínica', exact: true })).toBeVisible();
    const request = requests.find(value => value.name === 'v2_online_form_update_settings');
    expect(request.authenticated).toBe(true);
    expect(request.args.p_form_id).toBe(form.id);
    expect(request.args.p_revision).toBe(form.revision);
    expect(request.args.p_settings).toEqual({
      title: 'Unidad 1 · Anatomoclínica', instructions: 'Usa el manual de la unidad.', opens_at: null,
      closes_at: await page.evaluate(() => new Date('2099-12-02T14:00').toISOString()),
      time_limit_minutes: 45, max_attempts: 2, group_choices: ['3-01', '3-02'],
      shuffle_questions: false, shuffle_options: false, feedback_mode: 'after_close',
    });
    const saved = await fixture.call('v2_online_form_detail', { p_form_id: form.id });
    expect(saved.status).toBe('published'); expect(saved.code).toBe(form.code);
    expect(saved.sections).toEqual(form.sections);
    const resumed = await fixture.call('v2_online_form_state', { p_token: token }, null);
    expect(resumed.items).toEqual(active.items);
    expect(resumed.attempt.declared_group).toBe('3-09');
    expect(resumed.attempt.expires_at).toBeTruthy();
    await page.reload();
    await page.getByRole('button', { name: 'Editar configuración', exact: true }).click();
    await expect(page.getByRole('dialog').getByLabel('Título', { exact: true })).toHaveValue('Unidad 1 · Anatomoclínica');
    await expect(page.getByRole('dialog').getByLabel('Duración por intento (minutos)')).toHaveValue('45');
    // Another teacher tab changes the revision while this dialog stays open.
    await fixture.call('v2_online_form_update_settings', { p_form_id: form.id, p_settings: { instructions: 'Cambio en otra pestaña.' }, p_revision: saved.revision });
    await page.getByRole('dialog').getByLabel('Título', { exact: true }).fill('Cambio obsoleto');
    await page.getByRole('dialog').getByRole('button', { name: 'Guardar configuración', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('La evaluación cambió');
    expect((await fixture.call('v2_online_form_detail', { p_form_id: form.id })).title).toBe('Unidad 1 · Anatomoclínica');
    expect(errors).toEqual([]);
  } finally { await fixture.db.close(); }
});

test('borrado docente confirma identidad y título exacto, y conserva las preguntas del banco', async ({ page }, info) => {
  const fixture = await createOnlineFormsTestDatabase();
  try {
    const form = await publishedFixtureForm(fixture);
    const active = await fixture.call('v2_online_form_start_grouped', { p_code: form.code, p_name: 'Alumno en curso', p_enrollment: '0001', p_token: randomUUID(), p_group: '3-01' }, null);
    const submittedToken = randomUUID();
    await fixture.call('v2_online_form_start_grouped', { p_code: form.code, p_name: 'Alumna entregada', p_enrollment: '0002', p_token: submittedToken, p_group: '3-09' }, null);
    await fixture.call('v2_online_form_submit', { p_token: submittedToken }, null);
    const bankCount = (await fixture.db.query('select count(*) n from public.v2_question_bank')).rows[0].n;
    const requests = [], errors = await routeFixture(page, fixture, true, requests);
    await page.goto(`/teacher#/forms/${form.id}`);
    const deleteAttemptButton = page.getByRole('button', { name: 'Eliminar intento 1 de Alumno en curso, matrícula 0001', exact: true });
    await deleteAttemptButton.click();
    await expect(page.getByRole('dialog')).toContainText('Alumno en curso, matrícula 0001');
    await expect(page.getByRole('dialog')).toContainText('dejará de contar');
    expect(requests.filter(value => value.name === 'v2_online_form_delete_attempt')).toHaveLength(0);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect((await fixture.call('v2_online_form_results', { p_form_id: form.id })).attempts).toHaveLength(2);
    await deleteAttemptButton.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Eliminar este intento', exact: true }).click();
    await expect(deleteAttemptButton).toHaveCount(0);
    await expect(page.locator('.of-message[role="status"]')).toContainText('1 intento disponible');
    const deletion = requests.find(value => value.name === 'v2_online_form_delete_attempt');
    expect(deletion.args).toEqual({ p_form_id: form.id, p_attempt_id: active.attempt.id, p_revision: form.revision });
    await page.getByRole('button', { name: 'Eliminar formulario', exact: true }).click();
    const dialog = page.getByRole('dialog'), confirm = dialog.getByRole('button', { name: 'Eliminar formulario y resultados', exact: true });
    await expect(confirm).toBeDisabled();
    await expect(dialog.locator('dl')).toContainText('Resultados entregados1');
    await dialog.getByLabel('Escribe el título exacto para confirmar').fill('Nombre incorrecto');
    await expect(confirm).toBeDisabled();
    expect(requests.filter(value => value.name === 'v2_online_form_delete')).toHaveLength(0);
    await dialog.getByLabel('Escribe el título exacto para confirmar').fill(form.title);
    await expect(confirm).toBeEnabled();
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath('formulario-confirmar-eliminacion.png'), fullPage: true });
    await confirm.click();
    await expect(page).toHaveURL(/#\/forms$/);
    const formDeletion = requests.find(value => value.name === 'v2_online_form_delete');
    expect(formDeletion.args).toEqual({ p_form_id: form.id, p_revision: form.revision + 1, p_confirmation: form.title });
    expect(await fixture.call('v2_online_forms_list')).toEqual([]);
    expect(await fixture.call('v2_online_form_meta', { p_code: form.code }, null)).toBeNull();
    expect((await fixture.db.query('select count(*) n from public.v2_question_bank')).rows[0].n).toBe(bankCount);
    expect(errors).toEqual([]);
  } finally { await fixture.db.close(); }
});

test('un formulario publicado sin intentos vuelve a borrador antes de editar las preguntas', async ({ page }) => {
  const fixture = await createOnlineFormsTestDatabase();
  try {
    const form = await publishedFixtureForm(fixture);
    const requests = [], errors = await routeFixture(page, fixture, true, requests);
    await page.goto(`/teacher#/forms/${form.id}`);
    await page.getByRole('button', { name: 'Volver a borrador para editar preguntas', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('El enlace dejará de aceptar intentos');
    expect(requests.filter(value => value.name === 'v2_online_form_set_status')).toHaveLength(0);
    await page.getByRole('dialog').getByRole('button', { name: 'Volver a borrador', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Editar borrador', exact: true })).toBeVisible();
    await expect(page.getByLabel('Título', { exact: true })).toHaveValue(form.title);
    expect((await fixture.call('v2_online_form_detail', { p_form_id: form.id })).status).toBe('draft');
    expect(requests.find(value => value.name === 'v2_online_form_set_status').args).toEqual({ p_form_id: form.id, p_status: 'draft' });
    expect(errors).toEqual([]);
  } finally { await fixture.db.close(); }
});

test('alumno conserva acceso ante error temporal y puede reiniciar tras borrado confirmado', async ({ page }) => {
  const fixture = await createOnlineFormsTestDatabase();
  try {
    const form = await publishedFixtureForm(fixture);
    const requests = [], errors = await routeFixture(page, fixture, false, requests);
    await page.goto(`/teacher#/form/${form.code}`);
    await page.getByLabel('Nombre completo').fill('Alumna que repetirá');
    await page.getByLabel('Matrícula', { exact: true }).fill('000123');
    await page.getByRole('combobox', { name: 'Grupo', exact: true }).selectOption('3-09');
    await page.getByRole('button', { name: /Comenzar formulario/ }).click();
    await expect(page.locator('.respond-form-question')).toHaveCount(1);
    const storageKey = `tedvio:online-form:${form.code}:session:v1`;
    const original = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
    const state = await fixture.call('v2_online_form_state', { p_token: original.token }, null);
    const stateRoute = 'https://forms-fixture.supabase.test/rest/v1/rpc/v2_online_form_state';
    await page.route(stateRoute, route => route.fulfill({ status: 503, json: { code: '42501', message: 'El intento no está disponible.' } }));
    await page.reload();
    await expect(page.getByRole('button', { name: 'Reintentar mi intento', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Preparar un nuevo intento', exact: true })).toHaveCount(0);
    expect((await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey)).token).toBe(original.token);
    await page.unroute(stateRoute);
    await fixture.call('v2_online_form_delete_attempt', { p_form_id: form.id, p_attempt_id: state.attempt.id, p_revision: form.revision });
    await page.getByRole('button', { name: 'Reintentar mi intento', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Preparar un nuevo intento', exact: true })).toBeVisible();
    expect((await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey)).token).toBe(original.token);
    expect(requests.filter(value => value.name === 'v2_online_form_start_grouped')).toHaveLength(1);
    await page.getByRole('button', { name: 'Preparar un nuevo intento', exact: true }).click();
    await expect(page.getByLabel('Nombre completo')).toHaveValue('Alumna que repetirá');
    await expect(page.getByLabel('Matrícula', { exact: true })).toHaveValue('000123');
    await expect(page.getByRole('combobox', { name: 'Grupo', exact: true })).toHaveValue('3-09');
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull();
    await page.getByRole('button', { name: /Comenzar formulario/ }).click();
    await expect(page.locator('.respond-form-question')).toHaveCount(1);
    const replacement = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
    expect(replacement.token).not.toBe(original.token);
    const newState = await fixture.call('v2_online_form_state', { p_token: replacement.token }, null);
    expect(newState.attempt.id).not.toBe(state.attempt.id);
    expect(newState.items).toHaveLength(2);
    expect((await fixture.call('v2_online_form_results', { p_form_id: form.id })).attempts).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await fixture.db.close(); }
});
