import { test, expect } from '@playwright/test';

const legacyAsset = /(?:teacher-core-v68-6|teacher-router-v76-2|teacher-command-center-v70|teacher-periods-v76)\.(?:js|css)/;

test('la ruta canónica carga TEDVIO 2.0 sin capas heredadas', async ({ page }) => {
  const legacyRequests = [];
  page.on('request', (request) => {
    if (legacyAsset.test(request.url())) legacyRequests.push(request.url());
  });

  await page.goto('/teacher', { waitUntil: 'networkidle' });

  await expect(page).toHaveTitle(/TEDVIO · Docente/);
  await expect(page.locator('.login-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bienvenido de nuevo' })).toBeVisible();
  await expect(page.locator('.login-story h1')).toHaveCount(1);
  await expect(page.locator('.login-story h1')).toHaveText('Todo tu trabajo docente, en un solo lugar.');
  await expect(page.locator('.login-story')).not.toContainText('migración');
  await expect(page.locator('.login-story')).not.toContainText('reconstrucción');
  await expect(page.locator('#root')).not.toBeEmpty();
  expect(legacyRequests).toEqual([]);
});

test('el alias de construcción conserva la misma aplicación', async ({ page }) => {
  await page.goto('/teacher-v2/', { waitUntil: 'networkidle' });
  await expect(page.locator('.login-page')).toBeVisible();
  await expect(page.locator('a.login-brand')).toHaveAttribute('href', '/teacher');
  await expect(page.locator('a.legacy-link')).toHaveAttribute('href', '/teacher-legacy');
});

test('el rollback abre la versión anterior de forma separada', async ({ page }) => {
  await page.goto('/teacher-legacy', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle('TEDVIO · Docente');
  await expect(page.locator('script[src*="teacher-core-v68-6.js"]')).toHaveCount(1);
  await expect(page.locator('script[src*="teacher-router-v76-2.js"]')).toHaveCount(1);
});

test('la PWA instala la ruta canónica', async ({ request }) => {
  const response = await request.get('/manifest.webmanifest');
  expect(response.ok()).toBeTruthy();
  const manifest = await response.json();
  expect(manifest.id).toBe('/teacher');
  expect(manifest.start_url).toBe('/teacher');
});

test('el shell no queda en blanco durante el arranque móvil', async ({ page }) => {
  await page.goto('/teacher', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toBeVisible();
  await expect.poll(async () => page.locator('#root').evaluate((node) => node.childElementCount)).toBeGreaterThan(0);
  const rect = await page.locator('.login-card').boundingBox();
  expect(rect).not.toBeNull();
  expect(rect.width).toBeGreaterThan(250);
});

test('el acceso docente reduce errores de contraseña y responde a la conectividad', async ({ page, context }) => {
  await page.goto('/teacher', { waitUntil: 'networkidle' });
  const password = page.getByLabel('Contraseña', { exact: true });
  const reveal = page.getByRole('button', { name: 'Mostrar contraseña' });
  const submit = page.getByRole('button', { name: 'Entrar a TEDVIO' });

  await password.fill('PruebaVisible!23');
  await reveal.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Ocultar contraseña' })).toBeVisible();

  await context.setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true })).toBeVisible();
  await expect(submit).toBeDisabled();
  await context.setOffline(false);
  await expect(submit).toBeEnabled();
});

test('Student 2.x carga su cliente local y permite preparar el acceso', async ({ page }) => {
  const failedRequests = [];
  const pageErrors = [];
  const scriptRequests = [];
  page.on('requestfailed', (request) => failedRequests.push(request.url()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(request.url());
  });

  await page.goto('/student-v2/', { waitUntil: 'networkidle' });

  await expect(page).toHaveTitle('Clase en vivo · TEDVIO');
  await expect(page.locator('html')).toHaveAttribute('data-tedvio-surface', 'student-v2-react');
  await expect(page.getByRole('heading', { name: 'Entra a tu sesión' })).toBeVisible();
  await expect(page.getByLabel('Código de clase')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Entrar a clase' })).toBeDisabled();
  await expect(page.locator('#studentApp')).not.toBeEmpty();
  expect(scriptRequests.some((url) => /\/student-v2\/assets\/dist-[^/]+\.js$/.test(url))).toBeFalsy();
  expect(failedRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('Projection 2.x carga su cliente local sin dejar una pantalla vacía', async ({ page }) => {
  const failedRequests = [];
  const pageErrors = [];
  const scriptRequests = [];
  page.on('requestfailed', (request) => failedRequests.push(request.url()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scriptRequests.push(request.url());
  });

  await page.goto('/projection-v2/', { waitUntil: 'networkidle' });

  await expect(page).toHaveTitle('TEDVIO · Projection 2.x');
  await expect(page.locator('html')).toHaveAttribute('data-tedvio-surface', 'projection-v2');
  await expect(page.getByRole('heading', { name: 'Pantalla de proyección' })).toBeVisible();
  await expect(page.getByPlaceholder('000000')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Abrir proyección' })).toBeDisabled();
  await expect(page.locator('#projectionApp')).not.toBeEmpty();
  expect(scriptRequests.some((url) => /\/projection-v2\/assets\/(?:dist|browser)-[^/]+\.js$/.test(url))).toBeFalsy();
  expect(failedRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test.describe('recorridos aislados de autenticación', () => {
  test.use({ serviceWorkers: 'block' });

test('el registro carga consentimientos y ofrece reintento tras un error (sin datos reales)', async ({ page }) => {
  await page.route('**/config.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://legal-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};',
  }));
  let requests = 0;
  let serviceUnreachable = true;
  await page.route('https://legal-fixture.supabase.test/**', async (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info', 'Access-Control-Allow-Methods': 'POST,GET,OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors, body: '' });
    requests += 1;
    if (serviceUnreachable) {
      await route.fulfill({ status: 503, headers: cors, json: { message: 'Servicio no disponible' } });
    } else {
      await route.fulfill({ status: 200, headers: cors, json: [
        { document_key: 'privacy', version: '2026', title: 'Aviso de privacidad', summary: 'Prueba', content_html: '<p>Aviso ficticio</p>', required: true },
        { document_key: 'terms', version: '2026', title: 'Términos de uso', summary: 'Prueba', content_html: '<p>Condiciones ficticias</p>', required: true },
      ] });
    }
  });
  await page.goto('/teacher', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Reintentar carga de documentos' })).toBeVisible();
  serviceUnreachable = false;
  await page.getByRole('button', { name: 'Reintentar carga de documentos' }).click();
  await expect(page.getByText('Acepto Aviso de privacidad · v2026')).toBeVisible();
  await expect(page.getByText('Acepto Términos de uso · v2026')).toBeVisible();
  expect(requests).toBeGreaterThanOrEqual(2);
});

test('el contador de recuperación termina sin cambiar de pantalla', async ({ page }) => {
  await page.goto('/teacher', { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('tedvio.auth.cooldown.v21.recover', String(Date.now() + 6000)));
  await page.getByRole('button', { name: 'Olvidé mi contraseña' }).click();
  await expect(page.getByRole('button', { name: /Reintentar en \d+s/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Enviar enlace de recuperación' })).toBeEnabled({ timeout: 11000 });
});


test('cambiar de Crear cuenta a Ingresar durante carga legal no bloquea el acceso', async ({ page }) => {
  await page.route('**/config.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.TEDVIO_CONFIG={SUPABASE_URL:"https://auth-switch-fixture.supabase.test",SUPABASE_PUBLISHABLE_KEY:"synthetic-publishable-key"};',
  }));
  await page.route('https://auth-switch-fixture.supabase.test/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' });
    // A request in progress when the user changes mode should not block login.
    await new Promise(resolve => setTimeout(resolve, 1800));
    await route.fulfill({ json: [] });
  });
  await page.goto('/teacher', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).first().click();
  await expect(page.getByText('Cargando documentos vigentes…')).toBeVisible();
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Entrar a TEDVIO' })).toBeEnabled();
});

});
