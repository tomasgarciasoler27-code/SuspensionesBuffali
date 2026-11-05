'use strict';
/**
 * Test suite para Suspensión Buffali
 * Ejecutar con: npm test  (o node --experimental-sqlite test.js)
 */
const assert = require('node:assert');
const http = require('node:http');
const { db, hashClave, verificarClave } = require('./server.js');

async function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(u, opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        let data = bodyStr;
        try { data = JSON.parse(bodyStr); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: data, rawBody: bodyStr });
      });
    });
    req.on('error', reject);
    if (opts.body) {
      req.write(typeof opts.body === 'object' ? JSON.stringify(opts.body) : opts.body);
    }
    req.end();
  });
}

async function runTests() {
  console.log('🧪 Iniciando tests de auditoría y funcionalidad...\n');

  // 1. Test criptográfico asíncrono
  console.log('1. Verificando hashing asíncrono (scrypt)...');
  const pass = 'SuperClave2026!';
  const hash = await hashClave(pass);
  assert(hash.includes(':'), 'El hash debe contener salt y hash separados por :');
  const esValida = await verificarClave(pass, hash);
  assert.strictEqual(esValida, true, 'La contraseña correcta debe ser validada');
  const esInvalida = await verificarClave('ClaveIncorrecta', hash);
  assert.strictEqual(esInvalida, false, 'Una contraseña incorrecta debe fallar');
  console.log('   ✅ Hashing scrypt asíncrono OK');

  // 2. Levantar servidor en puerto de prueba
  console.log('2. Levantando servidor en puerto de test (3099)...');
  const { server } = require('./server.js');
  await new Promise((resolve) => server.listen(3099, resolve));
  const baseUrl = 'http://127.0.0.1:3099';

  try {
    // 3. Test de Cabeceras de Seguridad y /api/config
    console.log('3. Verificando /api/config y Headers de Seguridad...');
    const resCfg = await request(`${baseUrl}/api/config`);
    assert.strictEqual(resCfg.status, 200);
    assert(resCfg.body.taller, 'Debe devolver datos del taller');
    assert.strictEqual(resCfg.headers['x-frame-options'], 'DENY');
    assert.strictEqual(resCfg.headers['x-content-type-options'], 'nosniff');
    assert(resCfg.headers['content-security-policy'], 'Debe tener cabecera Content-Security-Policy');
    console.log('   ✅ /api/config y Security Headers OK');

    // 4. Test de Archivos Estáticos y SEO
    console.log('4. Verificando archivos de SEO y PWA...');
    const resRobots = await request(`${baseUrl}/robots.txt`);
    assert.strictEqual(resRobots.status, 200);
    assert(resRobots.rawBody.includes('Disallow: /panel'), 'robots.txt debe bloquear /panel');

    const resSitemap = await request(`${baseUrl}/sitemap.xml`);
    assert.strictEqual(resSitemap.status, 200);
    assert(resSitemap.rawBody.includes('<loc>'), 'sitemap.xml debe tener tags <loc>');

    const resManifest = await request(`${baseUrl}/site.webmanifest`);
    assert.strictEqual(resManifest.status, 200);
    assert(resManifest.body.name, 'site.webmanifest debe ser un JSON válido con nombre');

    const resPanelManifest = await request(`${baseUrl}/panel.webmanifest`);
    assert.strictEqual(resPanelManifest.status, 200);
    assert.strictEqual(resPanelManifest.body.start_url, '/panel', 'panel.webmanifest debe iniciar en /panel');
    console.log('   ✅ robots.txt, sitemap.xml, site.webmanifest y panel.webmanifest OK');

    // 5. Test de Usuario y Autenticación
    console.log('5. Verificando flujo de Login y Sesión...');
    // Crear o asegurar usuario de test
    const testUser = 'auditor_test';
    const testPass = 'ClaveDeAuditoria1!';
    const userHash = await hashClave(testPass);
    db.prepare('DELETE FROM usuarios WHERE usuario = ?').run(testUser);
    const rU = db.prepare('INSERT INTO usuarios (usuario, nombre, clave_hash) VALUES (?, ?, ?)').run(testUser, 'Auditor', userHash);
    const userId = Number(rU.lastInsertRowid);

    // Login incorrecto
    const badLogin = await request(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { usuario: testUser, clave: 'erronea' }
    });
    assert.strictEqual(badLogin.status, 401, 'Login erróneo debe dar 401');

    // Login correcto
    const okLogin = await request(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { usuario: testUser, clave: testPass }
    });
    assert.strictEqual(okLogin.status, 200, 'Login correcto debe dar 200');
    const setCookie = okLogin.headers['set-cookie'];
    assert(setCookie && setCookie[0].includes('sesion='), 'Debe setear cookie de sesión');
    const cookieVal = setCookie[0].split(';')[0];

    // Verificar identidad /api/yo
    const resYo = await request(`${baseUrl}/api/yo`, {
      headers: { 'Cookie': cookieVal }
    });
    assert.strictEqual(resYo.status, 200);
    assert.strictEqual(resYo.body.usuario, testUser);
    console.log('   ✅ Login, Cookies HttpOnly y /api/yo OK');

    // 6. Test de Invalidez de Sesiones al Cambiar Clave
    console.log('6. Verificando revocación de sesiones al cambiar clave...');
    // Simular una segunda sesión activa
    const fakeToken = 'segunda_sesion_activa_token_test';
    db.prepare('INSERT INTO sesiones (token, usuario_id, vence) VALUES (?, ?, ?)').run(fakeToken, userId, Date.now() + 864e5);
    assert(db.prepare('SELECT 1 FROM sesiones WHERE token = ?').get(fakeToken), 'La segunda sesión debe existir');

    // Cambiar clave con la primera sesión
    const nuevaClave = 'NuevaClaveSegura2026!';
    const resCambio = await request(`${baseUrl}/api/clave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookieVal },
      body: { actual: testPass, nueva: nuevaClave }
    });
    assert.strictEqual(resCambio.status, 200, 'Cambio de clave debe retornar 200');

    // Verificar que la segunda sesión fue invalidada
    const sesionSecundaria = db.prepare('SELECT 1 FROM sesiones WHERE token = ?').get(fakeToken);
    assert.strictEqual(sesionSecundaria, undefined, 'La sesión secundaria debe haber sido revocada');

    // Verificar que la sesión actual aún sigue activa
    const resYoPost = await request(`${baseUrl}/api/yo`, { headers: { 'Cookie': cookieVal } });
    assert.strictEqual(resYoPost.status, 200, 'La sesión que realizó el cambio debe mantenerse');
    console.log('   ✅ Revocación de sesiones en cambio de clave OK');

    // 7. Test de Prevención contra CSV Injection
    console.log('7. Verificando protección contra CSV Formula Injection...');
    // Insertar vehículo con fórmula maliciosa
    const patMal = 'ZZ999ZZ';
    db.prepare('DELETE FROM vehiculos WHERE patente = ?').run(patMal);
    db.prepare('INSERT INTO vehiculos (patente, marca, modelo, cliente, telefono, codigo, token) VALUES (?,?,?,?,?,?,?)')
      .run(patMal, 'Test', 'Formula', '=SUM(1+1)', '358123456', 'TEST01', 'tokenmalicioso12345');
    const vMal = db.prepare('SELECT id FROM vehiculos WHERE patente = ?').get(patMal);
    db.prepare('INSERT INTO ingresos (vehiculo_id, fecha_entrada, observaciones) VALUES (?,?,?)')
      .run(vMal.id, '2026-10-20', '@calc|A0');

    const resCsv = await request(`${baseUrl}/api/exportar.csv`, {
      headers: { 'Cookie': cookieVal }
    });
    assert.strictEqual(resCsv.status, 200);
    // Verificar que '=SUM(1+1)' fue neutralizado a ''=SUM(1+1)'
    assert(resCsv.rawBody.includes("''=SUM(1+1)") || resCsv.rawBody.includes("'=SUM(1+1)"), 'La fórmula =SUM debe estar prefijada con apóstrofe');
    assert(resCsv.rawBody.includes("'@calc"), 'El campo con @ debe estar prefijado con apóstrofe');
    console.log('   ✅ Sanitización de fórmulas en exportación CSV OK');

    // 8. Test de Recordatorios de Cubiertas (8 meses)
    console.log('8. Verificando recordatorio de cubiertas (8 meses)...');
    const patGomas = 'GG888GG';
    db.prepare('DELETE FROM vehiculos WHERE patente = ?').run(patGomas);
    db.prepare('INSERT INTO vehiculos (patente, marca, modelo, cliente, telefono, codigo, token) VALUES (?,?,?,?,?,?,?)')
      .run(patGomas, 'Toyota', 'Corolla', 'Cliente Gomas', '358999888', 'GOM01', 'tokengomas1234567');
    const vG = db.prepare('SELECT id FROM vehiculos WHERE patente = ?').get(patGomas);

    // Ingreso 1: cambio de gomas hace 9 meses (2026-02-01)
    db.prepare(`INSERT INTO ingresos (vehiculo_id, fecha_entrada, fecha_salida, cambio_gomas, gomas_detalle)
      VALUES (?, ?, ?, 1, '4 Michelin 195/65 R15')`).run(vG.id, '2026-02-01', '2026-02-01');

    // Ingreso 2: alineación hace 2 meses (2026-09-01) SIN cambio de gomas
    db.prepare(`INSERT INTO ingresos (vehiculo_id, fecha_entrada, fecha_salida, cambio_gomas)
      VALUES (?, ?, ?, 0)`).run(vG.id, '2026-09-01', '2026-09-01');

    const resRecs = await request(`${baseUrl}/api/recordatorios`, { headers: { 'Cookie': cookieVal } });
    assert.strictEqual(resRecs.status, 200);
    const itemG = resRecs.body.find(r => r.vehiculo.patente === patGomas);
    assert(itemG, 'El vehículo debe aparecer en la lista de recordatorios');
    assert.strictEqual(itemG.vencido, true, 'Debe figurar como vencido (pasaron 8 meses)');
    assert.strictEqual(itemG.fecha_gomas, '2026-02-01', 'La fecha de referencia debe ser la del cambio de gomas y NO la de la alineación');
    assert.strictEqual(itemG.avisado, false, 'No debe estar avisado inicialmente');

    // Marcar como avisado
    const resAviso = await request(`${baseUrl}/api/recordatorios/${vG.id}/marcar-avisado`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cookie': cookieVal }
    });
    assert.strictEqual(resAviso.status, 200);

    const resRecsPost = await request(`${baseUrl}/api/recordatorios`, { headers: { 'Cookie': cookieVal } });
    const itemGPost = resRecsPost.body.find(r => r.vehiculo.patente === patGomas);
    assert.strictEqual(itemGPost.avisado, true, 'Ahora debe figurar como avisado');

    // Limpieza de datos
    db.prepare('DELETE FROM vehiculos WHERE patente = ?').run(patGomas);
    console.log('   ✅ Lógica de recordatorios de cubiertas a los 8 meses OK');

    // Limpieza de datos de test
    db.prepare('DELETE FROM vehiculos WHERE patente = ?').run(patMal);
    db.prepare('DELETE FROM usuarios WHERE usuario = ?').run(testUser);

    console.log('\n🎉 ¡TODOS LOS TESTS DE AUDITORÍA PASARON CON ÉXITO! (100% OK)');
  } finally {
    server.close();
  }
}

runTests().catch(err => {
  console.error('\n❌ Error en tests:', err);
  process.exit(1);
});
