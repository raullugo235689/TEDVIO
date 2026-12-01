import { test, expect } from '@playwright/test';

// Keep the PWA worker from sending synthetic API calls outside Playwright's routes.
// https://playwright.dev/docs/network#missing-network-events-and-service-workers
test.use({ serviceWorkers: 'block' });

// Every API call is intercepted. These tests never use a real account or database.
async function attendanceFixture(page) {
  const diagnostics = [];
  page.on('pageerror', (error) => diagnostics.push(error.message));
  page.on('requestfailed', (request) => diagnostics.push(`${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText}`));
  const userId = '11111111-1111-4111-8111-111111111111';
  const groupId = '22222222-2222-4222-8222-222222222222';
  const students = ['a', 'b'].map((id) => ({ id, group_id: groupId, teacher_id: userId, enrollment: id.toUpperCase(), full_name: `Alumno ${id.toUpperCase()}`, active: true }));
  const sessions = Object.fromEntries(['2026-09-08', '2026-09-09'].map((date) => [date, {
    id: `list-${date}`, group_id: groupId, teacher_id: userId, attendance_date: date,
    revision: 0, status: 'open', late_after_minutes: 10, auto_mark_absent: true, notes: '',
  }]));
  const state = {
    sessions, failWrite: false, writes: 0, receipts: new Map(),
    records: {
      'list-2026-09-08': [{ id: 'record-a', student_id: 'a', status: 'present', note: '', observation: '' }],
      'list-2026-09-09': [{ id: 'record-b', student_id: 'a', status: 'late', note: '', observation: '' }],
    },
  };
  await page.addInitScript(({ userId }) => {
    localStorage.setItem('sb-attendance-fixture-auth-token', JSON.stringify({
      access_token: 'synthetic-access-token', refresh_token: 'synthetic-refresh-token',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer',
      user: { id: userId, email: 'teacher@example.test', aud: 'authenticated', role: 'authenticated' },
    }));
  }, { userId });
  await page.route('**/config.js*', (route) => route.fulfill({ contentType: 'application/javascript', body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://attendance-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};' }));
  await page.route('https://attendance-fixture.supabase.test/**', async (route) => {
    const request = route.request(), url = new URL(request.url());
    const table = url.pathname.split('/').at(-1);
    const eq = (key) => (url.searchParams.get(key) || '').replace(/^eq\./, '');
    let rows = [];
    if (table === 'tedvio_required_legal_documents_v21') rows = [{ document_key: 'terms', version: 'test', required: true, title: 'Condiciones de prueba', content_html: '<p>Prueba sintética.</p>' }];
    else if (table === 'tedvio_user_consents') rows = [{ document_key: 'terms', document_version: 'test' }];
    else if (table === 'tedvio_onboarding_snapshot_v21') rows = { completed: true, score: 5, dismissed: true };
    else if (table === 'v2_teacher_today_dashboard') rows = { groups: [{ id: groupId, name: 'Grupo de prueba', subject: 'Materia de prueba' }] };
    else if (table === 'v2_groups') rows = [{ id: groupId, teacher_id: userId, name: 'Grupo de prueba', subject: 'Materia de prueba' }];
    else if (table === 'v2_group_students') rows = students;
    else if (table === 'v2_commit_attendance') {
      const input = request.postDataJSON();
      const session = Object.values(sessions).find(item => item.id === input.p_session_id);
      if (state.receipts.has(input.p_request_id)) rows = state.receipts.get(input.p_request_id);
      else if (!session || session.revision !== input.p_expected_revision) {
        await route.fulfill({ status: 409, json: { code: 'PT409', message: 'La lista guardada cambió. Revisa los cambios de otro dispositivo.' } }); return;
      } else if (state.failWrite) {
        await route.fulfill({ status: 503, json: { message: 'Guardado simulado fallido' } }); return;
      } else {
        state.writes++;
        if (!(input.p_action === 'open' && session.status === 'closed')) {
          state.records[session.id] = input.p_records.map((row, i) => ({ id: `saved-${i}`, attendance_session_id: session.id, student_id: row.studentId, status: row.status, note: row.note, observation: row.note }));
          session.notes = input.p_options.notes;
          session.late_after_minutes = input.p_options.lateAfterMinutes;
          session.auto_mark_absent = input.p_options.autoMarkAbsent;
        }
        if (input.p_action !== 'save') session.status = input.p_action;
        session.revision++;
        rows = { request_id: input.p_request_id, session_id: session.id, revision: session.revision, status: session.status };
        state.receipts.set(input.p_request_id, rows);
      }
    }
    else if (table === 'v2_attendance_sessions') {
      if (request.method() === 'PATCH') {
        const session = Object.values(sessions).find((item) => item.id === eq('id'));
        Object.assign(session, request.postDataJSON());
      } else rows = sessions[eq('attendance_date')] ? [sessions[eq('attendance_date')]] : [];
    } else if (table === 'v2_attendance_records') {
      if (request.method() === 'POST') {
        state.writes += 1;
        if (state.failWrite) {
          await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Guardado simulado fallido' }) });
          return;
        }
        const input = request.postDataJSON();
        state.records[input[0].attendance_session_id] = input.map((row, i) => ({ ...row, id: `saved-${i}` }));
        rows = input.map((_, i) => ({ id: `saved-${i}` }));
      } else rows = state.records[eq('attendance_session_id')] || [];
    }
    if (request.headers().accept?.includes('vnd.pgrst.object+json') && Array.isArray(rows)) rows = rows[0] ?? null;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
  });
  await page.goto(`/teacher#/attendance/${groupId}?date=2026-09-08`);
  try {
    await expect(page.getByRole('heading', { name: 'Asistencia', exact: true, level: 1 })).toBeVisible();
  } catch (error) {
    console.error('Attendance fixture diagnostics:', diagnostics, await page.locator('body').innerText());
    throw error;
  }
  return state;
}

const statusA = (page, label) => page.getByRole('group', { name: 'Estado de Alumno A' }).getByRole('button', { name: label, exact: true });

test('asistencia conserva estado y observación en ediciones consecutivas antes de actualizar la vista', async ({ page }) => {
  const state = await attendanceFixture(page);
  await page.evaluate(() => {
    const picker = document.querySelector('[aria-label="Estado de Alumno A"]');
    const note = document.querySelector('[aria-label="Observación de Alumno A"]');
    // Deliver both edits in the same task while the query-cache notification is pending.
    picker.querySelector('button[title="Falta"]').click();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(note, 'Avisó al docente');
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(statusA(page, 'Falta')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');

  await page.evaluate(() => {
    const picker = document.querySelector('[aria-label="Estado de Alumno A"]');
    const note = document.querySelector('[aria-label="Observación de Alumno A"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(note, 'Llegó después de avisar');
    note.dispatchEvent(new Event('input', { bubbles: true }));
    picker.querySelector('button[title="Retardo"]').click();
  });
  await expect(statusA(page, 'Retardo')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Llegó después de avisar');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.locator('.attendance-work-status')).toContainText('Lista guardada');
  const saved = state.records['list-2026-09-08'].find(row => row.student_id === 'a');
  expect(saved.status).toBe('late');
  expect(saved.observation).toBe('Llegó después de avisar');
});

test('asistencia conserva la captura al navegar, perder conexión y reintentar un guardado', async ({ page, context }) => {
  const state = await attendanceFixture(page);
  await expect(page.locator('.attendance-work-status')).toContainText('Lista por guardar');
  await statusA(page, 'Falta').click();
  await page.getByLabel('Observación de Alumno A').fill('Avisó al docente');
  await page.getByRole('navigation', { name: 'Secciones del grupo' }).getByRole('link', { name: 'Calificaciones' }).click();
  await expect(page.getByRole('heading', { name: 'Calificaciones', exact: true, level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');
  await expect(statusA(page, 'Falta')).toHaveAttribute('aria-pressed', 'true');
  const date = page.locator('.attendance-date-controls input');
  await date.fill('2026-09-09');
  await expect(statusA(page, 'Retardo')).toHaveAttribute('aria-pressed', 'true');
  await date.fill('2026-09-08');
  await expect(statusA(page, 'Falta')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');

  await context.setOffline(true);
  await expect(page.locator('.attendance-work-status')).toContainText('Sin conexión');
  await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeDisabled();
  await date.fill('2026-09-10');
  await expect(page.getByRole('heading', { name: 'Lista no disponible en esta pestaña' })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
  state.failWrite = true;
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Guardado simulado fallido')).toBeVisible();
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');
  state.failWrite = false;
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.locator('.attendance-work-status')).toContainText('Lista guardada');
  expect(state.records['list-2026-09-08'].find((row) => row.student_id === 'a').status).toBe('absent');

  await page.getByRole('button', { name: 'Cerrar lista', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '¿Guardar y cerrar esta lista?' });
  await expect(dialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  expect(state.sessions['2026-09-08'].status).toBe('open');
  await page.getByRole('button', { name: 'Cerrar lista', exact: true }).click();
  await dialog.getByRole('button', { name: 'Guardar y cerrar' }).click();
  await expect(statusA(page, 'Falta')).toBeDisabled();
  await page.getByRole('button', { name: 'Reabrir lista', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reabrir lista', exact: true }).click();
  await expect(statusA(page, 'Falta')).toBeEnabled();
  await expect(page.getByLabel('Observación de Alumno A')).toHaveValue('Avisó al docente');
});

test('asistencia detecta cambios remotos y pide confirmar antes de descartar o salir', async ({ page }) => {
  const state = await attendanceFixture(page);
  await statusA(page, 'Falta').click();
  state.records['list-2026-09-08'][0].status = 'justified';
  state.sessions['2026-09-08'].revision++; // the database revision trigger increments on a remote write
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.locator('.attendance-work-status')).toContainText('La lista guardada cambió');
  expect(state.writes).toBe(0);
  await expect(statusA(page, 'Falta')).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '¿Salir con asistencia pendiente?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
  await expect(statusA(page, 'Falta')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented;
  })).toBe(true);
  await page.getByRole('button', { name: 'Descartar cambios', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Descartar cambios', exact: true }).click();
  await expect(statusA(page, 'Justificada')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented;
  })).toBe(false);
});

test('Group Detail 4.3: lista premium presenta nombres y observaciones completas sin modificar guardado', async ({ page }) => {
  const state = await attendanceFixture(page);
  await expect(page.locator('.group43-attendance-roster')).toBeVisible();
  await expect(page.locator('.group43-attendance-card')).toHaveCount(2);
  await expect(page.locator('.group43-attendance-identity strong').first()).toHaveText('Alumno A');
  await expect(page.locator('.group43-attendance-avatar').first()).toHaveText('AA');
  await expect(statusA(page, 'Presente')).toHaveAttribute('aria-pressed', 'true');

  const note = page.getByLabel('Observación de Alumno A');
  await expect(note).toHaveJSProperty('tagName', 'TEXTAREA');
  const longNote = 'Registro por asistencia conjunta, participación confirmada durante la sesión clínica. Se requiere seguimiento académico posterior.';
  await note.fill(longNote);
  await expect(note).toHaveValue(longNote);
  await statusA(page, 'Retardo').click();
  await expect(statusA(page, 'Retardo')).toHaveAttribute('aria-pressed', 'true');
  await expect(statusA(page, 'Presente')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.group43-attendance-card').first()).toHaveClass(/status-late/);

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth }));
    expect(layout.width).toBeLessThanOrEqual(layout.viewport + 1);
    const dimensions = await note.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth, note: element.value }));
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width + 1);
    expect(dimensions.note).toBe(longNote);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: test.info().outputPath('group43-attendance-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({ path: test.info().outputPath('group43-attendance-ipad-dark.png'), fullPage: true });
  expect(state.writes).toBe(0);
});
