import { test, expect } from '@playwright/test';

// Isolate mocked Supabase across reloads: the PWA service worker otherwise
// serves the real config.js and escapes the synthetic fixture on refresh.
test.use({ serviceWorkers: 'block' });

const code = 'RECV01';
const token = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const activity = {
  id: '55555555-5555-4555-8555-555555555555', code, title: 'Crucigrama de recuperación',
  instructions: 'Datos ficticios para pruebas', rows: 1, cols: 3,
  entries: [{ id: '1', number: 1, direction: 'across', row: 0, col: 0, length: 3, clue: 'Tres letras' }],
};
const attempt = () => ({
  id: '11111111-1111-4111-8111-111111111111', status: 'in_progress', answers: {},
  display_name: 'Alumno de prueba', declared_group: '5A', score: null, max_score: 1, percentage: null,
});
async function setup(page) {
  let current = attempt(), failSave = true, loseSubmitAck = false, saves = 0;
  // Isolate the complete Supabase origin. Matching only RPC paths can let
  // WebKit use the real configured origin and reject the synthetic response.
  await page.route('**/config.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://crossword-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};',
  }));
  await page.route('https://crossword-fixture.supabase.test/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const body = JSON.parse(route.request().postData() || '{}');
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info', 'Access-Control-Allow-Methods': 'POST,GET,OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors, body: '' });
    const good = (data) => route.fulfill({ status: 200, headers: cors, json: data });
    const rejected = () => route.fulfill({ status: 503, headers: cors, json: { code: 'PGRST000', message: 'Fallo simulado de red' } });
    if (name === 'v2_crossword_public_activity') return good(activity);
    if (name === 'v2_crossword_start') return good({ activity, attempt: { ...current } });
    if (name === 'v2_crossword_state') return good({ activity, attempt: { ...current } });
    if (name === 'v2_crossword_save') {
      saves += 1;
      if (failSave) return rejected();
      current = { ...current, answers: body.p_answers };
      return good({ saved: true });
    }
    if (name === 'v2_crossword_submit') {
      current = { ...current, status: 'submitted', score: 1, percentage: 100, submitted_at: new Date().toISOString() };
      if (loseSubmitAck) return rejected();
      return good(current);
    }
    return rejected();
  });
  return { setFailSave: value => { failSave = value; }, setLoseSubmitAck: value => { loseSubmitAck = value; }, getSaves: () => saves };
}

test('Crucigrama: preserva letras sin confirmar tras caída de red y recarga', async ({ page }) => {
  const stub = await setup(page);
  await page.goto('/teacher#/crossword/RECV01', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Crucigrama de recuperación' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Nombre completo' }).fill('Alumno de prueba');
  await page.getByLabel('Grupo').selectOption('5A');
  await page.getByRole('button', { name: 'Comenzar actividad' }).click();
  const firstCell = page.getByRole('textbox', { name: 'Fila 1, columna 1' });
  await expect(firstCell).toBeVisible();
  await firstCell.fill('U');
  await expect(page.getByText('Guardado pendiente')).toBeVisible();
  await expect.poll(stub.getSaves).toBeGreaterThan(0);
  await page.reload();
  await expect(firstCell).toHaveValue('U');
  stub.setFailSave(false);
  await page.getByRole('button', { name: 'Reintentar guardado' }).click();
  await expect(page.getByText('Avance confirmado', { exact: true })).toBeVisible();
});

test('Crucigrama: verifica una entrega cuyo acuse se perdió', async ({ page }) => {
  const stub = await setup(page);
  stub.setFailSave(false);
  stub.setLoseSubmitAck(true);
  await page.goto('/teacher#/crossword/RECV01', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Crucigrama de recuperación' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Nombre completo' }).fill('Alumno de prueba');
  await page.getByLabel('Grupo').selectOption('5A');
  await page.getByRole('button', { name: 'Comenzar actividad' }).click();
  const firstCell = page.getByRole('textbox', { name: 'Fila 1, columna 1' });
  await expect(firstCell).toBeVisible();
  await firstCell.fill('U');
  await expect(page.getByText('Avance confirmado', { exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Entregar actividad' }).click();
  await expect(page.getByText('Entrega confirmada por el servidor. Tu resultado está registrado.')).toBeVisible();
  await expect(page.getByText('RESULTADO REGISTRADO')).toBeVisible();
});
