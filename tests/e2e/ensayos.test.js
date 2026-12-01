// Pruebas de Control de ensayos, Ocupación y Muestras (control-ensayos/app.js) con el acceso por correo y con la clave
// de GitHub, sobre la simulación de tests/e2e/lab-mock.js (datos inventados).
// Uso, desde la raíz del repositorio: node tests/e2e/ensayos.test.js
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setupLab, CLAVE_PRUEBA } = require('./lab-mock.js');

const BASE = 'https://polinya-lab.github.io/management-tools/';
const ENSAYOS = BASE + 'control-ensayos/';
const OCUPACION = BASE + 'ocupacion/';
const MUESTRAS = BASE + 'muestras/';
const FICHERO = 'ensayos/ensayos.json';
const CONTENTS = '/functions/v1/github/';

const USUARIOS = [
  { email: 'ana.ruiz@fluidra.com', nombre: 'Ana Ruiz', roles: { ensayos: 'editar', muestras: 'editar' }, admin: false },
  { email: 'luis.ver@fluidra.com', nombre: 'Luis Ver', roles: { ensayos: 'ver' }, admin: false },
  { email: 'marta.m@fluidra.com', nombre: 'Marta Muestras', roles: { ensayos: 'ver', muestras: 'editar' }, admin: false },
  { email: 'nora.n@fluidra.com', nombre: 'Nora Nadie', roles: { muestras: 'editar' }, admin: false },
];

let fallos = 0;
async function check(nombre, fn) {
  try {
    await fn();
    console.log(`ok   ${nombre}`);
  } catch (e) {
    fallos++;
    console.log(`FAIL ${nombre}\n     ${String(e && e.stack || e).split('\n').slice(0, 5).join('\n     ')}`);
  }
}

// Los 4xx esperados (400 de una contraseña incorrecta, 401 de la sesión caducada, 403 de un rol sin acceso, 409/422 de
// conflictos) salen en la consola como "Failed to load resource"; cualquier otro error cuenta.
// También el 404 de la lectura anónima de raw.githubusercontent.com (lab-data es privado, como hoy): se comprueba aparte
// que ningún otro recurso responde 404.
const erroresReales = (errores) =>
  errores.filter((e) => !/Failed to load resource: the server responded with a status of (40[0134]|409|422)/.test(e));
const otros404 = (respuestas) => respuestas.filter((r) => r.status === 404 && !r.url.startsWith('https://raw.githubusercontent.com/'));

// Datos extra para estas pruebas (inventados): un PLR con piezas y sin muestras (propuesta de códigos en Muestras)
// y el PLR del enlace del QR.
function datosExtra(lab) {
  const d = lab.datos('lab-data', FICHERO);
  const base = d.tests['t-demo-002'];
  // Importado después del corte de códigos QTS (SMP_SINCE): los PLR anteriores no reciben propuesta.
  d.tests['t-demo-004'] = { ...base, plr: 'PLR900004', qtp: 'QTP9002', title: 'Grifo demo D - ciclos', pieces: 2, sequence: 1, created: '2026-11-05T09:00:00Z', imported: '2026-11-05T09:00:00Z' };
  // Un PLR con dos líneas de ensayo, para repartir sus unidades entre ellas en la tabla de asignación.
  d.tests['t-demo-051'] = { ...base, plr: 'PLR900005', qtp: 'QTP9002', title: 'Bomba demo E - temperatura', pieces: 3, sequence: 1, created: '2026-11-05T09:00:00Z', imported: '2026-11-05T09:00:00Z' };
  d.tests['t-demo-052'] = { ...base, plr: 'PLR900005', qtp: 'QTP9003', title: 'Bomba demo E - embalaje', pieces: 1, sequence: 2, created: '2026-11-05T09:00:00Z', imported: '2026-11-05T09:00:00Z' };
  d.tests['t-demo-qr'] = { ...base, plr: 'PLR003715', qtp: 'QTP9001', title: 'Filtro demo QR - resistencia', pieces: 0 };
  lab.fijarDatos('lab-data', FICHERO, d);
}

// La función github responde `estado.status` a GET …/user mientras estado.status no sea 0 (se registra después de
// setupLab, así que gana a sus rutas).
async function averiarUser(ctx, estado) {
  await ctx.route(/\/functions\/v1\/github\/[^/]+\/user$/, (route) => {
    if (!estado.status || route.request().method() === 'OPTIONS') return route.fallback();
    estado.fallos = (estado.fallos || 0) + 1;
    return route.fulfill({ status: estado.status, contentType: 'application/json',
      headers: { 'access-control-allow-origin': 'https://polinya-lab.github.io' }, body: '{"message":"Error al contactar con el servicio"}' });
  });
}

async function abrir(browser, url, opts = {}) {
  const { reloj, clave, idioma, ...lab_opts } = opts;
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const lab = await setupLab(ctx, { usuarios: USUARIOS, ...lab_opts });
  datosExtra(lab);
  // Idioma elegido con el selector ES/EN (lab-lang.js); sin él, el del navegador (Chromium: en-US → inglés).
  if (idioma) await ctx.addInitScript((l) => { try { if (!localStorage.getItem('lab.lang')) localStorage.setItem('lab.lang', l); } catch (e) { /* */ } }, idioma);
  if (clave) await ctx.addInitScript((t) => { try { if (!sessionStorage.getItem('__k')) { localStorage.setItem('pd-gh-token', t); sessionStorage.setItem('__k', '1'); } } catch (e) { /* */ } }, clave);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errores = [];
  const peticiones = [];
  const respuestas = [];
  errores.otros404 = () => otros404(respuestas);
  page.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
  page.on('pageerror', (e) => errores.push(String(e)));
  page.on('request', (r) => peticiones.push({ url: r.url(), method: r.method(), headers: r.headers() }));
  page.on('response', (r) => respuestas.push({ url: r.url(), status: r.status() }));
  if (reloj) await page.clock.install();
  await page.goto(url);
  await esperarCarga(page);
  return { ctx, page, lab, errores, peticiones };
}
const esperarCarga = (page) => page.waitForFunction(() => {
  const v = document.querySelector('#view');
  return v && !/Loading lab data|Cargando datos del laboratorio/.test(v.textContent);
});
const textoBoton = (page) => page.locator('#btn-gh span').textContent();
const lecturasFuncion = (peticiones) =>
  peticiones.filter((p) => p.method === 'GET' && p.url.includes(CONTENTS) && p.url.includes('/contents/' + FICHERO)).length;
const lecturasGithub = (peticiones) =>
  peticiones.filter((p) => p.method === 'GET' && p.url.startsWith('https://api.github.com/') && p.url.includes('/contents/' + FICHERO)).length;

// Entra con correo y contraseña desde el botón de la cabecera; textos en inglés (es=false) o castellano (idioma 'es').
async function entrar(page, email, nombre, es = false) {
  await page.click('#btn-gh');
  await page.waitForSelector('#gh-mail');
  assert.ok(await page.locator('#dlg').getByText(es ? 'Entrar con tu correo' : 'Sign in with your email').isVisible());
  await page.fill('#gh-mail', email);
  await page.fill('#gh-pass', CLAVE_PRUEBA);
  assert.ok(await page.isVisible('#dlg button[type="submit"]'), 'botón de entrar visible');
  await page.click('#dlg button[type="submit"]'); // con el ratón, como la mayoría
  await page.waitForFunction((n) => document.querySelector('#btn-gh span').textContent === n && !document.querySelector('#dlg').open, nombre);
}

(async () => {
  const browser = await chromium.launch();
  try {
    // ---------- Control de ensayos, editar ----------
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, ENSAYOS);
      await check('diálogo: "Sign in with your email" arriba y "Use a GitHub key" debajo', async () => {
        await page.click('#btn-gh');
        await page.waitForSelector('#gh-mail');
        const a = await page.locator('#dlg').getByText('Sign in with your email').boundingBox();
        const b = await page.locator('#dlg').getByText('Use a GitHub key').boundingBox();
        assert.ok(a && b, 'los dos textos están en el diálogo');
        assert.ok(a.y < b.y, `correo (${a.y}) antes que clave (${b.y})`);
        await page.click('#dlg [data-act="close"]');
      });
      await check('diálogo de un paso: correo, contraseña, "Sign in" y "Forgot your password? Ask an administrator."', async () => {
        await page.click('#btn-gh');
        await page.waitForSelector('#gh-mail');
        assert.equal(await page.getAttribute('#gh-pass', 'type'), 'password');
        assert.equal(await page.getAttribute('#gh-pass', 'autocomplete'), 'current-password');
        assert.equal(await page.locator('#dlg button[type="submit"]').textContent(), 'Sign in');
        assert.ok(await page.isVisible('#dlg button[type="submit"]'), 'el botón Sign in se ve antes de entrar');
        assert.ok(await page.locator('#dlg').getByText('Forgot your password? Ask an administrator.').isVisible());
        assert.equal(await page.locator('#gh-code').count(), 0, 'sin paso de código');
        await page.click('#dlg [data-act="close"]');
      });
      await check('contraseña incorrecta → "Wrong email or password.", sin sesión y el campo de contraseña vacío', async () => {
        await page.click('#btn-gh');
        await page.fill('#gh-mail', 'ana.ruiz@fluidra.com');
        await page.fill('#gh-pass', 'no-es-la-clave-1234');
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => !document.querySelector('#f-err').hidden);
        assert.equal(await page.locator('#f-err').textContent(), 'Wrong email or password.');
        assert.equal(await page.inputValue('#gh-pass'), '', 'la contraseña no se queda en la página');
        assert.equal(await page.evaluate(() => window.LabAuth.sesion()), null);
        assert.equal(await textoBoton(page), 'Sign in');
        await page.click('#dlg [data-act="close"]');
      });
      await check('correo no dado de alta → el mismo aviso; sin contraseña → "Enter your password." sin petición', async () => {
        await page.click('#btn-gh');
        await page.fill('#gh-mail', 'nadie@fluidra.com');
        await page.fill('#gh-pass', CLAVE_PRUEBA);
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => !document.querySelector('#f-err').hidden);
        assert.equal(await page.locator('#f-err').textContent(), 'Wrong email or password.');
        const n = lab.logins.length;
        await page.fill('#gh-mail', 'ana.ruiz@fluidra.com');
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => /Enter your password/.test(document.querySelector('#f-err').textContent));
        assert.equal(lab.logins.length, n);
        await page.click('#dlg [data-act="close"]');
      });
      await check('correo y contraseña → la cabecera muestra el nombre (Ana Ruiz)', async () => {
        await entrar(page, '  Ana.Ruiz@Fluidra.com ', 'Ana Ruiz');
        assert.equal(await page.isVisible('#btn-new'), true, '+ New test visible con editar');
      });
      await check('editar: cambiar el estado de un ensayo hace un PUT a la función "Control de ensayos: update …"', async () => {
        await page.click('#tabs [data-view="queue"]');
        await page.selectOption('select[data-setstatus="t-demo-002"]', 'Planned');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz');
        await waitFor(() => lab.puts.length === 1);
        const p = lab.puts[0];
        assert.equal(p.via, 'funcion');
        assert.match(p.message, /^Control de ensayos: update PLR900002 · QTP9002/);
        assert.deepEqual(p.author, { name: 'Ana Ruiz', email: 'ana.ruiz@fluidra.com' });
        assert.equal(p.data.tests['t-demo-002'].status, 'Planned');
      });
      await check('la sesión sigue al recargar (cabecera con el nombre)', async () => {
        await page.reload();
        await esperarCarga(page);
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz');
      });
      await check('salir: vuelve a "Sign in" y queda en solo lectura', async () => {
        await page.click('#btn-gh');
        await page.click('#dlg [data-act="gh-out"]');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Sign in');
        assert.equal(await page.isVisible('#btn-new'), false);
      });
      await check('salir: los datos privados salen de la pantalla y de la memoria, sale el aviso de datos privados y no hay peticiones con credenciales a GitHub', async () => {
        const t = await page.evaluate(() => document.body.innerText);
        assert.doesNotMatch(t, /PLR9000|QTP900/);
        assert.match(await page.locator('#view').textContent(), /lab data is private/i);
        assert.equal(peticiones.filter((q) => q.url.startsWith('https://api.github.com/') || ((q.headers.authorization || q.headers.apikey) && q.url.startsWith('https://raw.githubusercontent.com/'))).length, 0);
      });
      await check('Control de ensayos (editar): sin errores de consola ni peticiones bloqueadas', async () => {
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- Control de ensayos, ver ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS);
      await check('ver: no aparecen "+ New test" ni la carga de Import ARAS; ningún PUT', async () => {
        await entrar(page, 'luis.ver@fluidra.com', 'Luis Ver');
        assert.equal(await page.isVisible('#btn-new'), false);
        await page.click('#tabs [data-view="import"]');
        assert.equal(await page.locator('[data-dz="aras"]').count(), 0);
        await page.click('#tabs [data-view="queue"]');
        assert.equal(await page.locator('select[data-setstatus]').count(), 0, 'sin selectores de estado editables');
        assert.match(await page.locator('#view').textContent(), /cannot change|view the data/i);
        assert.equal(lab.puts.length, 0);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
        assert.deepEqual(lab.bloqueadas, []);
      });
      await ctx.close();
    }

    // ---------- Muestras ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      await check('Muestras: contraseña incorrecta → "Correo o contraseña incorrectos.", sin sesión y campo vacío', async () => {
        await page.click('#btn-gh');
        await page.waitForSelector('#gh-mail');
        assert.ok(await page.locator('#dlg').getByText('¿Has olvidado la contraseña? Pídesela a un administrador.').isVisible());
        assert.equal(await page.locator('#dlg button[type="submit"]').textContent(), 'Entrar');
        assert.ok(await page.isVisible('#dlg button[type="submit"]'));
        await page.fill('#gh-mail', 'marta.m@fluidra.com');
        await page.fill('#gh-pass', 'no-es-la-clave-1234');
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => !document.querySelector('#f-err').hidden);
        assert.equal(await page.locator('#f-err').textContent(), 'Correo o contraseña incorrectos.');
        assert.equal(await page.inputValue('#gh-pass'), '');
        assert.equal(await page.evaluate(() => window.LabAuth.sesion()), null);
        await page.click('#dlg [data-act="close"]');
      });
      await check('Muestras (editar muestras, ver ensayos): "Entrar con tu correo"; no aparece Import ARAS', async () => {
        assert.equal(await textoBoton(page), 'Entrar');
        await entrar(page, 'marta.m@fluidra.com', 'Marta Muestras', true);
        assert.equal(await page.locator('#tabs [data-view="import"]').count(), 0);
      });
      await check('Muestras: validar una propuesta guarda (PUT aceptado por la función)', async () => {
        await page.click('#tabs [data-view="samples"]');
        await page.click('[data-sa="prop-ok"][data-plr="PLR900004"]');
        await waitFor(() => lab.puts.length === 1);
        const p = lab.puts[0];
        assert.equal(p.via, 'funcion');
        assert.match(p.message, /^Muestras: /);
        const nuevas = Object.values(p.data.muestras).filter((m) => (m.plrs || []).includes('PLR900004'));
        assert.ok(nuevas.length >= 1, 'muestra nueva del PLR900004');
        assert.equal(p.data.config.samples.seq >= 3, true);
      });
      await check('Muestras: sin errores de consola ni peticiones bloqueadas', async () => {
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }
    {
      // Códigos por grupos y tabla de asignación: qué unidad va a qué ensayo (PLR + QTP).
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      await entrar(page, 'marta.m@fluidra.com', 'Marta Muestras', true);
      await page.click('#tabs [data-view="samples"]');
      // Vista por PLR: una fila por PLR, que se despliega para ver sus ensayos, sus códigos y los botones.
      const tarjeta = page.locator('details.prow[data-plr="PLR900005"]');
      await check('Vista por PLR: listado compacto; la fila se despliega y sigue abierta al redibujar', async () => {
        assert.equal(await page.textContent('[data-sa="sv"][data-v="list"]'), 'Por QTS');
        assert.ok(await tarjeta.locator('summary').isVisible());
        assert.ok(await tarjeta.locator('[data-sa="gen"]').isHidden(), 'plegada al principio');
        await tarjeta.locator('summary .plr').click();
        assert.ok(await tarjeta.locator('[data-sa="gen"]').isVisible());
        await page.fill('#q', 'PLR9'); await page.fill('#q', '');
        assert.ok(await tarjeta.locator('[data-sa="gen"]').isVisible(), 'sigue abierta');
        assert.deepEqual(await page.$$eval('[data-sa="sst"]', (e) => e.map((x) => x.textContent)), ['Pendiente de recibir', 'Recibida', 'En ensayo', 'Almacenada', 'Desechada']);
      });
      await check('Vista por PLR: la cabecera PLR ordena ascendente, descendente o por estado, y se recuerda', async () => {
        const plrs = () => page.$$eval('details.prow', (e) => e.map((x) => x.dataset.plr));
        const porEstado = await plrs();
        await page.click('[data-sa="psort"]');
        assert.deepEqual(await plrs(), [...porEstado].sort());
        await page.click('[data-sa="psort"]');
        assert.deepEqual(await plrs(), [...porEstado].sort().reverse());
        assert.equal(await page.evaluate(() => localStorage.getItem('tl.smp.psort')), 'desc');
        await page.click('[data-sa="psort"]');
        assert.deepEqual(await plrs(), porEstado);
      });
      await check('Generar códigos: grupos definidos a mano, cada uno un QTS con sus unidades; un solo PUT', async () => {
        await tarjeta.locator('[data-sa="gen"]').click();
        await page.waitForSelector('.gen-tbl');
        assert.equal(await page.locator('[data-gen="desc"]').count(), 1, 'empieza con un grupo');
        assert.equal(await page.inputValue('[data-gen="qty"][data-i="0"]'), '3', 'con la línea más grande de ARAS');
        await page.fill('[data-gen="desc"][data-i="0"]', 'Bomba tipo A');
        await page.click('[data-sa="gen-add"]');
        await page.fill('[data-gen="desc"][data-i="1"]', 'Bomba tipo B');
        await page.fill('[data-gen="qty"][data-i="1"]', '2');
        assert.match(await page.textContent('#smp-gen-sum'), /2 códigos QTS · 5 unidades/);
        const antes = lab.puts.length;
        await page.click('[data-sa="gen-ok"]');
        await page.waitForSelector('#dlg[data-kind="smp-mx"] table.mx');
        assert.equal(lab.puts.length, antes + 1);
        const m = Object.values(lab.puts[antes].data.muestras).filter((x) => (x.plrs || []).includes('PLR900005'));
        assert.deepEqual(m.map((x) => [x.desc, x.units.length]).sort(), [['Bomba tipo A', 3], ['Bomba tipo B', 2]]);
        assert.ok(m.every((x) => x.units.every((u) => Array.isArray(u.tests) && u.tests.length === 0)), 'con varios ensayos empiezan sin asignar');
        assert.equal(new Set(m.map((x) => x.code)).size, 2);
      });
      await check('Tabla de asignación: las primeras N de un código, una unidad suelta y los totales por ensayo', async () => {
        const totales = () => page.$$eval('.mx thead .mx-c', (e) => e.map((x) => x.textContent));
        assert.deepEqual(await totales(), ['0 / 3', '0 / 1']);
        const n = page.locator('.mx-g [data-mxn]');
        await n.nth(0).fill('3'); await n.nth(0).blur(); // tipo A entero al primer ensayo
        await n.nth(3).fill('1'); await n.nth(3).blur(); // la primera de tipo B al segundo
        await page.locator('.mx tbody tr:not(.mx-g) input[data-mx]').nth(8).check(); // B-2 al primer ensayo, a mano
        assert.deepEqual(await totales(), ['4 / 3', '1 / 1']);
        const antes = lab.puts.length;
        await page.click('[data-sa="mx-save"]');
        await waitFor(() => lab.puts.length === antes + 1);
        const m = Object.values(lab.puts[antes].data.muestras).filter((x) => (x.plrs || []).includes('PLR900005'));
        const de = (desc) => m.find((x) => x.desc === desc).units.map((u) => u.tests.join('+'));
        assert.deepEqual(de('Bomba tipo A'), ['t-demo-051', 't-demo-051', 't-demo-051']);
        assert.deepEqual(de('Bomba tipo B'), ['t-demo-052', 't-demo-051']);
        await page.waitForFunction(() => !document.querySelector('#dlg').open);
        assert.match((await tarjeta.locator('.qlines').innerText()).replace(/\s+/g, ' '), /4\/3.*1\/1/);
      });
      await check('Editor de un ensayo: abajo salen solo las muestras asignadas a ese PLR + QTP', async () => {
        await tarjeta.locator('.qlines [data-act="edit"]', { hasText: 'QTP9003' }).click();
        await page.waitForSelector('#dlg .lots .lot');
        const bloque = page.locator('#dlg .lots').last();
        assert.match(await page.locator('#dlg').innerText(), /MUESTRAS DE ESTE ENSAYO · 0 \/ 1/i);
        assert.equal(await bloque.locator('.lot').count(), 1, 'solo el código con unidades de este ensayo');
        assert.match(await bloque.locator('.lot').innerText(), /Bomba tipo B/);
        assert.equal(await bloque.locator('.uchips .u').count(), 1, 'y solo su unidad asignada');
        await page.click('#dlg [data-act="close"]');
        await tarjeta.locator('.qlines [data-act="edit"]', { hasText: 'QTP9002' }).click();
        await page.waitForSelector('#dlg .lots .lot');
        assert.equal(await page.locator('#dlg .lots').last().locator('.uchips .u').count(), 4);
        await page.click('#dlg [data-act="close"]');
      });
      await check('Ficha del código: su propia tabla; cambiarla guarda la lista de cada unidad y la etiqueta lleva su QTP', async () => {
        await tarjeta.locator('.lot', { hasText: 'Bomba tipo B' }).click();
        await page.waitForSelector('#smp-lot-tests table.mx');
        assert.deepEqual(await page.$$eval('#smp-lot-tests .mx tbody tr:not(.mx-g) input[data-mx]', (e) => e.map((x) => x.checked)), [false, true, true, false]);
        await page.locator('#smp-lot-tests .mx tbody tr:not(.mx-g) input[data-mx]').nth(2).uncheck(); // B-2 deja el primer ensayo
        const antes = lab.puts.length;
        await page.click('#dlg button[type="submit"]');
        await waitFor(() => lab.puts.length === antes + 1);
        const b = Object.values(lab.puts[antes].data.muestras).find((x) => x.desc === 'Bomba tipo B');
        assert.deepEqual(b.units.map((u) => u.tests), [['t-demo-052'], []]);
        assert.match(await page.evaluate((id) => smpLabel(`${id}:1`, { ...smpLblCfg(), size: '11354', code: 'none' }), Object.entries(lab.puts[antes].data.muestras).find(([, x]) => x.desc === 'Bomba tipo B')[0]), /QTP9003/);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
      });
      await check('Borrar el último código creado libera su número: el siguiente lo vuelve a usar', async () => {
        const codigos = () => Object.values(lab.datos('lab-data', FICHERO).muestras).map((x) => x.code).sort();
        const ultimo = codigos().pop();
        await tarjeta.locator('.lot', { hasText: 'Bomba tipo B' }).click();
        await page.waitForSelector('#dlg [data-sa="del"]');
        assert.match(await page.textContent('#dlg .eyebrow'), new RegExp(ultimo));
        const antes = lab.puts.length;
        await page.click('#dlg [data-sa="del"]'); await page.click('#dlg [data-sa="del"]'); // pide confirmar
        await waitFor(() => lab.puts.length === antes + 1);
        assert.ok(!codigos().includes(ultimo));
        await tarjeta.locator('[data-sa="gen"]').click();
        await page.waitForSelector('.gen-tbl');
        assert.match(await page.textContent('[data-genc="0"]'), new RegExp('^' + ultimo));
        await page.click('#dlg [data-act="close"]');
      });
      await ctx.close();
    }
    {
      // Impresora del laboratorio: la cola (función impresion real) y la estación simulada en lab.impresion.
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      const imp = lab.impresion;
      await entrar(page, 'marta.m@fluidra.com', 'Marta Muestras', true);
      await page.click('#tabs [data-view="samples"]');
      await page.click('[data-sa="prop-ok"][data-plr="PLR900004"]');
      await waitFor(() => lab.puts.length === 1);
      await check('Sin estación configurada: el cuadro de etiquetas sigue como siempre (imprimir aquí, con giro)', async () => {
        await page.click('[data-sa="labels-pending"]');
        await page.waitForSelector('#smp-lb-rot');
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(await page.locator('input[name="smp-lb-dest"]').count(), 0);
        assert.match(await page.textContent('[data-sa="do-print"]'), /Imprimir/);
        await page.click('#dlg [data-act="close"]');
      });
      Object.assign(imp.est, { token_hash: 'x', visto: new Date().toISOString(), estado: { dymo: true, conectada: true, impresora: 'DYMO LabelWriter 550' } });
      await page.evaluate(() => impLoad());
      await check('Impresora del laboratorio: por defecto; estado conectada; envía un PNG de 1 bit por unidad sin marcarlas aún', async () => {
        await page.click('[data-sa="labels-pending"]');
        await page.waitForSelector('input[name="smp-lb-dest"][value="lab"]:checked');
        await page.waitForFunction(() => /Conectada/.test(document.querySelector('#imp-status').textContent));
        assert.equal(await page.locator('#smp-lb-rot').count(), 0, 'sin giro con la impresora del laboratorio');
        assert.match(await page.textContent('[data-sa="do-print"]'), /Enviar a la impresora del laboratorio/);
        await page.waitForSelector('#smp-lb-prev .dlbl');
        await page.click('[data-sa="do-print"]');
        await waitFor(() => imp.posts.length === 1);
        const t = imp.posts[0];
        assert.equal(t.por, 'marta.m@fluidra.com');
        assert.equal(t.rollo, '11354');
        assert.equal(t.etiquetas.length, t.unidades.length);
        assert.ok(t.etiquetas.every((e) => /^QTS-\d{5}-\d+$/.test(e.codigo) && e.png.startsWith('iVBORw0KGgo')));
        const png = Buffer.from(t.etiquetas[0].png, 'base64');
        assert.equal(png[24], 1, 'profundidad de 1 bit'); assert.equal(png[25], 0, 'escala de grises');
        assert.equal(png.readUInt32BE(16), 673, 'ancho a 300 ppp para 57 mm');
        assert.equal(lab.puts.length, 1, 'no marca impresas hasta que la estación confirme');
        await page.waitForSelector('.imp-jobs .imp-pendiente');
      });
      await check('Impresora del laboratorio: al confirmarse, las unidades quedan impresas (un solo PUT)', async () => {
        Object.assign(imp.trabajos[0], { estado: 'impreso', hechas: imp.trabajos[0].n });
        await waitFor(() => lab.puts.length === 2, 9000);
        const p = lab.puts[1];
        const claves = new Set(imp.trabajos[0].unidades);
        const marcadas = Object.entries(p.data.muestras).flatMap(([id, m]) => (m.units || []).filter((u) => claves.has(`${id}:${u.n}`)));
        assert.equal(marcadas.length, claves.size);
        assert.ok(marcadas.every((u) => u.printed === true));
        await page.waitForSelector('.imp-jobs .imp-impreso');
        await new Promise((r) => setTimeout(r, 5500));
        assert.equal(lab.puts.length, 2, 'no vuelve a marcarlas');
      });
      await check('Impresora del laboratorio: un error se puede reintentar; un rollo cambiado avisa y no envía', async () => {
        Object.assign(imp.trabajos[0], { estado: 'error', error: 'Sin papel' });
        await page.waitForSelector('.imp-jobs [data-sa="imp-retry"]', { timeout: 9000 });
        assert.match(await page.textContent('.imp-jobs'), /Sin papel/);
        await page.click('.imp-jobs [data-sa="imp-retry"]');
        await waitFor(() => imp.trabajos[0].estado === 'pendiente');
        imp.est.rollo = '99012';
        await page.click('#smp-lb-side input[data-lbk]'); // vuelve a marcar algo para poder enviar
        if (await page.isDisabled('[data-sa="do-print"]')) await page.click('#smp-lb-side input[data-lbk]');
        await page.click('[data-sa="do-print"]');
        await page.waitForFunction(() => /rollo puesto ha cambiado/.test(document.querySelector('#toast').textContent));
        assert.equal(imp.posts.length, 1);
        await page.waitForFunction(() => document.querySelector('#smp-imp-rollo').value === '99012');
      });
      await check('Imprimir aquí: vuelve el formato y el giro de siempre', async () => {
        await page.click('input[name="smp-lb-dest"][value="here"]');
        await page.waitForSelector('#smp-lb-rot');
        assert.match(await page.textContent('[data-sa="do-print"]'), /Imprimir/);
        assert.equal(await page.locator('#smp-lb-prev img.dlbl-img').count(), 0);
      });
      await check('Impresora del laboratorio: sin errores de consola ni peticiones bloqueadas', async () => {
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
      });
      await ctx.close();
    }
    {
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      await check('Muestras con editar en ensayos: Import ARAS sí aparece', async () => {
        await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz', true);
        assert.equal(await page.locator('#tabs [data-view="import"]').count(), 1);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }
    {
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      await check('Muestras con ninguno: "No tienes acceso a esta app" y ningún dato', async () => {
        lab.setUsuarios([...USUARIOS, { email: 'sin.muestras@fluidra.com', nombre: 'Sin Muestras', roles: { ensayos: 'editar' }, admin: false }]);
        await entrar(page, 'sin.muestras@fluidra.com', 'Sin Muestras', true);
        await page.waitForFunction(() => /No tienes acceso a esta app/.test(document.querySelector('#view').textContent));
        assert.doesNotMatch(await page.locator('#view').textContent(), /QTS-00001/);
        assert.equal(await page.locator('#tabs [data-view="import"]').count(), 0, 'sin Import ARAS aunque tenga editar en ensayos');
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- Ocupación sin acceso ----------
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, OCUPACION);
      await check('Ocupación con ninguno en ensayos: "You don\'t have access to this app"; no se leen datos', async () => {
        await entrar(page, 'nora.n@fluidra.com', 'Nora Nadie');
        await page.waitForFunction(() => /You don't have access to this app\. Ask an administrator\./.test(document.querySelector('#view').textContent));
        assert.equal(lecturasFuncion(peticiones), 0);
        assert.equal(peticiones.filter((p) => p.url.includes('/contents/')).length, 0);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- 401 con la app abierta y consulta periódica ----------
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, ENSAYOS, { reloj: true });
      await check('entrar (Ana) con el reloj simulado', async () => {
        await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz');
        await page.click('#tabs [data-view="queue"]');
      });
      await check('consulta periódica con sesión de correo: cada 60 s (no a los 30 s)', async () => {
        // Primero una consulta completa con la sesión ya abierta; luego se mide el intervalo siguiente.
        const n0 = lecturasFuncion(peticiones);
        await page.clock.fastForward(61000);
        await waitFor(() => lecturasFuncion(peticiones) === n0 + 1);
        const n = lecturasFuncion(peticiones);
        await page.clock.fastForward(31000);
        await page.waitForTimeout(400);
        assert.equal(lecturasFuncion(peticiones), n, 'sin lectura a los 31 s');
        await page.clock.fastForward(30000);
        await waitFor(() => lecturasFuncion(peticiones) === n + 1);
      });
      await check('cambio pendiente cuando la sesión deja de valer → aviso (no se pierde en silencio) y "Sign in again"', async () => {
        lab.revocar('ana.ruiz@fluidra.com');
        await page.selectOption('select[data-setstatus="t-demo-001"]', 'On hold');
        await page.clock.fastForward(1000);
        await page.waitForFunction(() => !document.querySelector('#toast').hidden && /expired/i.test(document.querySelector('#toast').textContent));
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Sign in again');
        assert.equal(lab.puts.length, 0);
      });
      await check('401 en la siguiente consulta: los datos siguen en pantalla, solo lectura', async () => {
        await page.clock.fastForward(61000);
        await page.waitForTimeout(400);
        assert.equal(await textoBoton(page), 'Sign in again');
        const txt = await page.locator('#view').textContent();
        assert.match(txt, /PLR900002/);
        assert.match(txt, /session has expired/i);
        assert.equal(await page.isVisible('#btn-new'), false);
      });
      await check('"Sign in again" abre el diálogo con el correo puesto; volver a entrar recupera la edición', async () => {
        lab.setUsuarios(USUARIOS);
        await page.click('#btn-gh');
        await page.waitForSelector('#gh-mail');
        assert.equal(await page.inputValue('#gh-mail'), 'ana.ruiz@fluidra.com');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'gh-pass', 'el foco va a la contraseña');
        await page.fill('#gh-pass', CLAVE_PRUEBA);
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz');
        assert.equal(await page.isVisible('#btn-new'), true);
      });
      await check('401: sin errores de consola ni peticiones bloqueadas', async () => {
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- Persona dada de baja con la app abierta (403 en la siguiente consulta): datos en pantalla ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS, { reloj: true });
      await check('baja con la app abierta: la siguiente consulta falla y los datos siguen en pantalla', async () => {
        await entrar(page, 'luis.ver@fluidra.com', 'Luis Ver');
        lab.setUsuarios(USUARIOS.filter((u) => u.email !== 'luis.ver@fluidra.com'));
        lab.revocar('luis.ver@fluidra.com');
        await page.clock.fastForward(61000);
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Sign in again');
        assert.match(await page.locator('#view').textContent(), /PLR900001/);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- La función falla al arrancar con una sesión guardada (sin 401) ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS);
      const averia = { status: 0 };
      await averiarUser(ctx, averia);
      const conCabecera = [];
      ctx.on('request', (r) => {
        const h = r.headers();
        if (r.url().startsWith('https://api.github.com/') && (h.authorization || h.apikey)) conCabecera.push(r.url());
      });
      await check('función con 500 al arrancar: ninguna petición a api.github.com lleva la sesión; la siguiente consulta, ya recuperada, carga los datos', async () => {
        await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz');
        averia.status = 500;
        const p2 = await ctx.newPage();
        p2.setDefaultTimeout(8000);
        p2.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
        p2.on('pageerror', (e) => errores.push(String(e)));
        await p2.clock.install();
        await p2.goto(ENSAYOS);
        await esperarCarga(p2);
        assert.ok(averia.fallos >= 1, 'la función falló al arrancar');
        assert.match(await p2.locator('#view').textContent(), /Could not load the lab data/);
        assert.doesNotMatch(await p2.locator('#view').textContent(), /session has expired/i);
        assert.notEqual(await p2.locator('#btn-gh span').textContent(), 'Sign in again');
        averia.status = 0;
        await p2.clock.fastForward(61000);
        await p2.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz');
        await p2.waitForFunction(() => /PLR900001/.test(document.querySelector('#view').textContent));
        assert.equal(await p2.isVisible('#btn-new'), true);
        assert.deepEqual(conCabecera, []);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(errores.filter((e) => !/Failed to load resource: the server responded with a status of (40[134]|409|422|500)/.test(e)), []);
      });
      await ctx.close();
    }

    // ---------- Otra persona entra en otra pestaña ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS);
      await check('otra pestaña entra como Luis mientras esta muestra a Ana → esta pasa a Luis (nombre y rol ver)', async () => {
        await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz');
        await page.waitForFunction(() => /PLR900001/.test(document.querySelector('#view').textContent));
        assert.equal(await page.isVisible('#btn-new'), true);
        const p2 = await ctx.newPage();
        p2.setDefaultTimeout(8000);
        p2.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
        p2.on('pageerror', (e) => errores.push(String(e)));
        await p2.goto(ENSAYOS);
        await esperarCarga(p2);
        await p2.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz');
        await p2.evaluate((c) => window.LabAuth.entrar('luis.ver@fluidra.com', c), CLAVE_PRUEBA);
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Luis Ver');
        await page.waitForFunction(() => /PLR900001/.test(document.querySelector('#view').textContent));
        assert.equal(await page.isVisible('#btn-new'), false, 'Luis solo puede ver');
        assert.match(await page.locator('#btn-gh').getAttribute('title'), /luis\.ver@fluidra\.com/);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
      });
      await ctx.close();
    }

    // ---------- La función falla justo después de una contraseña correcta ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS);
      const averia = { status: 0 };
      await averiarUser(ctx, averia);
      await check('contraseña correcta pero la función responde 503 → mensaje concreto; reintentar sin volver a escribir la contraseña', async () => {
        await page.click('#btn-gh');
        await page.fill('#gh-mail', 'ana.ruiz@fluidra.com');
        await page.fill('#gh-pass', CLAVE_PRUEBA);
        averia.status = 503;
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => !document.querySelector('#f-err').hidden);
        assert.match(await page.locator('#f-err').textContent(), /not responding/i);
        assert.equal(await page.inputValue('#gh-pass'), '', 'la contraseña no se queda en la página');
        averia.status = 429;
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => /limiting requests/i.test(document.querySelector('#f-err').textContent));
        averia.status = 0;
        const logins = lab.logins.length;
        await page.press('#gh-pass', 'Enter');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'Ana Ruiz' && !document.querySelector('#dlg').open);
        assert.equal(lab.logins.length, logins, 'sin volver a enviar la contraseña');
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(errores.filter((e) => !/Failed to load resource: the server responded with a status of (40[134]|409|422|429|503)/.test(e)), []);
      });
      await ctx.close();
    }

    // ---------- Enlace del QR ----------
    for (const modo of ['correo', 'clave']) {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS, modo === 'clave'
        ? { clave: 'ghp_prueba', github: { login: 'persona-gh', push: true } } : {});
      await check(`QR control-ensayos/#queue?plr=PLR003715 abre la cola filtrada (${modo})`, async () => {
        if (modo === 'correo') await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz');
        else await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'persona-gh');
        // El QR abre la página de nuevo (no es un cambio de #): otra pestaña del mismo navegador.
        const qr = await ctx.newPage();
        qr.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
        qr.on('pageerror', (e) => errores.push(String(e)));
        await qr.goto(ENSAYOS + '#queue?plr=PLR003715');
        await esperarCarga(qr);
        await qr.waitForFunction((n) => document.querySelector('#btn-gh span').textContent === n, modo === 'correo' ? 'Ana Ruiz' : 'persona-gh');
        await qr.waitForFunction(() => /PLR003715/.test(document.querySelector('#view').textContent));
        assert.equal(await qr.inputValue('#q'), 'PLR003715');
        assert.equal(await qr.getAttribute('#tabs [data-view="queue"]', 'aria-current'), 'page');
        const txt = await qr.locator('#view tbody').textContent();
        assert.doesNotMatch(txt, /PLR900002/);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- Clave de GitHub con correo configurado ----------
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, ENSAYOS, { reloj: true, github: { login: 'persona-gh', push: true } });
      await check('con correo configurado, "Use a GitHub key" sigue funcionando (PUT por api.github.com)', async () => {
        await page.click('#btn-gh');
        await page.click('#dlg summary');
        await page.fill('#gh-token', 'ghp_prueba');
        await page.press('#gh-token', 'Enter');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'persona-gh' && !document.querySelector('#dlg').open);
        await page.click('#tabs [data-view="queue"]');
        await page.selectOption('select[data-setstatus="t-demo-002"]', 'Planned');
        await page.clock.fastForward(1000);
        await waitFor(() => lab.puts.length === 1);
        assert.equal(lab.puts[0].via, 'clave');
        assert.match(lab.puts[0].message, /^Control de ensayos: update /);
      });
      await check('clave en el diálogo con correo: sin errores de consola ni peticiones bloqueadas', async () => {
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, ENSAYOS, {
        reloj: true, clave: 'ghp_prueba', github: { login: 'persona-gh', push: true },
      });
      await check('consulta periódica con clave guardada: 30 s (sin cambios)', async () => {
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'persona-gh');
        const n = lecturasGithub(peticiones);
        await page.clock.fastForward(31000);
        await waitFor(() => lecturasGithub(peticiones) === n + 1);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }

    // ---------- Selector de idioma ES / EN (acceso/lab-lang.js) ----------
    {
      const { ctx, page, lab, errores } = await abrir(browser, ENSAYOS);
      await check('Control de ensayos: ES/EN cambia los textos sin recargar; los valores guardados siguen en inglés y no se escribe nada', async () => {
        await entrar(page, 'ana.ruiz@fluidra.com', 'Ana Ruiz');
        await page.click('#tabs [data-view="queue"]');
        const antes = JSON.stringify(lab.datos('lab-data', FICHERO));
        const sel = 'select[data-setstatus="t-demo-002"]';
        assert.match(await page.locator('#tabs [data-view="queue"]').textContent(), /^Queue\d*$/);
        assert.equal(await page.locator('#btn-new').textContent(), '+ New test');
        assert.equal(await page.locator(`${sel} option[value="Planned"]`).textContent(), 'Planned');
        await page.evaluate(() => { window.__sinRecarga = 1; });
        // Diálogo abierto con algo escrito: se redibuja en el otro idioma sin perderlo.
        await page.click('tr[data-id="t-demo-002"] td.ref');
        await page.fill('#f-labNotes', 'nota sin guardar');
        // Con el diálogo modal abierto la cabecera no se puede pulsar: el cambio llega por LabLang.set (p. ej. otra parte de la página).
        await page.evaluate(() => window.LabLang.set('es'));
        await page.waitForFunction(() => document.querySelector('#tabs [data-view="queue"]').textContent.startsWith('Cola'));
        assert.equal(await page.locator('#dlg legend').first().textContent(), 'Petición');
        assert.equal(await page.inputValue('#f-labNotes'), 'nota sin guardar');
        assert.equal(await page.locator('#f-status option[value="In progress"]').textContent(), 'En curso');
        await page.click('#dlg [data-act="close"]');
        await page.click('.lab-lang button[data-l="en"]');
        await page.waitForFunction(() => document.querySelector('#btn-new').textContent === '+ New test');
        await page.click('.lab-lang button[data-l="es"]');
        assert.equal(await page.locator('#btn-new').textContent(), '+ Nuevo ensayo');
        assert.equal(await page.locator(`${sel} option[value="Planned"]`).textContent(), 'Planificado');
        assert.equal(await page.inputValue(sel), (JSON.parse(antes).tests['t-demo-002'] || {}).status);
        assert.match(await page.locator('#view').textContent(), /Cola de ensayos/);
        assert.equal(await page.evaluate(() => [document.documentElement.lang, localStorage.getItem('lab.lang'), window.__sinRecarga]).then((x) => x.join()), 'es,es,1');
        await page.click('#tabs [data-view="overview"]');
        assert.match(await page.locator('#view').textContent(), /Resumen del laboratorio/);
        await page.click('.lab-lang button[data-l="en"]');
        await page.waitForFunction(() => /Lab overview/.test(document.querySelector('#view').textContent));
        await page.waitForTimeout(1200);
        assert.equal(lab.puts.length, 0, 'cambiar de idioma no guarda nada');
        assert.equal(JSON.stringify(lab.datos('lab-data', FICHERO)), antes);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(lab.bloqueadas, []);
      });
      await ctx.close();
    }
    {
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { idioma: 'es' });
      await check('Muestras: el selector global sustituye al suyo; ES → EN traduce y no cambia los datos; Control de ensayos sigue el idioma elegido', async () => {
        await entrar(page, 'marta.m@fluidra.com', 'Marta Muestras', true);
        await page.click('#tabs [data-view="samples"]');
        const antes = JSON.stringify(lab.datos('lab-data', FICHERO));
        assert.equal(await page.locator('[data-sa="lang"]').count(), 0, 'sin el selector propio de Muestras');
        assert.equal(await page.locator('.lab-lang').count(), 1);
        assert.match(await page.locator('#tabs [data-view="samples"]').textContent(), /^Muestras\d*$/);
        assert.match(await page.locator('#view').textContent(), /En el laboratorio/);
        await page.click('.lab-lang button[data-l="en"]');
        await page.waitForFunction(() => /^Samples\d*$/.test(document.querySelector('#tabs [data-view="samples"]').textContent));
        assert.match(await page.locator('#view').textContent(), /In the lab/);
        assert.equal(await page.locator('header h1').textContent(), 'Samples');
        assert.equal(await page.locator('#btn-gh span').textContent(), 'Marta Muestras');
        await page.waitForTimeout(1200);
        assert.equal(lab.puts.length, 0);
        assert.equal(JSON.stringify(lab.datos('lab-data', FICHERO)), antes);
        const p2 = await ctx.newPage();
        await p2.goto(ENSAYOS);
        await esperarCarga(p2);
        assert.equal(await p2.evaluate(() => window.LabLang.lang), 'en');
        await p2.close();
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(lab.bloqueadas, []);
      });
      await ctx.close();
    }

    // ---------- Sin configuración de Supabase: como hoy ----------
    {
      const { ctx, page, lab, errores, peticiones } = await abrir(browser, ENSAYOS, {
        supabaseUrl: '', anonKey: '', github: { login: 'persona-gh', push: true },
      });
      await check('sin config: el diálogo es el de hoy (Connect GitHub, sin correo) y la clave funciona', async () => {
        assert.equal(await textoBoton(page), 'Connect GitHub');
        await page.click('#btn-gh');
        assert.equal(await page.locator('#dlg h2').textContent(), 'Connect GitHub');
        assert.equal(await page.locator('#gh-mail').count(), 0);
        assert.equal(await page.locator('#dlg').getByText(/email/i).count(), 0);
        await page.fill('#gh-token', 'ghp_prueba');
        await page.press('#gh-token', 'Enter');
        await page.waitForFunction(() => document.querySelector('#btn-gh span').textContent === 'persona-gh');
        await page.click('#tabs [data-view="queue"]');
        await page.selectOption('select[data-setstatus="t-demo-002"]', 'Planned');
        await waitFor(() => lab.puts.length === 1);
        assert.equal(lab.puts[0].via, 'clave');
        assert.ok(!peticiones.some((p) => p.url.includes('supabase')), 'ninguna petición a Supabase');
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }
    {
      const { ctx, page, lab, errores } = await abrir(browser, MUESTRAS, { supabaseUrl: '', anonKey: '' });
      await check('sin config, Muestras: botón "Connect GitHub" e Import ARAS visible como hoy', async () => {
        assert.equal(await textoBoton(page), 'Connect GitHub');
        assert.equal(await page.locator('#tabs [data-view="import"]').count(), 1);
        assert.deepEqual(lab.bloqueadas, []);
        assert.deepEqual(erroresReales(errores), []);
        assert.deepEqual(errores.otros404(), []);
      });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(fallos ? `\n${fallos} prueba(s) fallida(s)` : '\nTodas las pruebas pasan');
  process.exit(fallos ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

async function waitFor(cond, ms = 5000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('condición no cumplida en ' + ms + ' ms');
}
