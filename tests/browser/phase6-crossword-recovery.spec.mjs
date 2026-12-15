import { test, expect } from '@playwright/test';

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
  await page.route('**/rest/v1/rpc/v2_crossword_*', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const body = JSON.parse(route.request().postData() || '{}');
    const good = (data) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    const rejected = () => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST000', message: 'Fallo simulado de red' }) });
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
