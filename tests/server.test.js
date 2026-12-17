/* Tests du backend (API réelle sur un port local) : node tests/server.test.js */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Stockage isolé pour ne pas toucher aux données réelles
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gps-test-'));
process.env.PORT = '0';
const srvPath = path.join(__dirname, '..', 'server', 'server.js');
const storage = path.join(__dirname, '..', 'server', 'storage');
const backup = fs.existsSync(storage) ? fs.renameSync(storage, tmp + '/storage-backup') || true : false;

const { server, db } = require(srvPath);
let base;
let pass = 0;
const req = async (method, p, body, headers) => {
  const r = await fetch(base + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { /* non JSON */ }
  return { status: r.status, body: j, headers: r.headers };
};
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  console.log('Backend GPS');
  const A = { 'X-Client-Id': 'client-a' }, B = { 'X-Client-Id': 'client-b' };
  let id;

  await test('GET /api/config : trafic non configuré annoncé comme tel', async () => {
    const r = await req('GET', '/api/config');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.traffic, process.env.TOMTOM_API_KEY ? true : false);
  });
  await test('Création d\'un signalement valide (position, catégorie, gravité, date, expiration)', async () => {
    const r = await req('POST', '/api/reports', { category: 'accident', lat: 50.85, lon: 4.35, severity: 3, description: 'Deux voitures <script>' }, A);
    assert.strictEqual(r.status, 201);
    id = r.body.report.id;
    assert.ok(r.body.report.createdAt && r.body.report.expiresAt - r.body.report.createdAt === 120 * 60e3);
    assert.ok(!/</.test(r.body.report.description), 'description assainie');
  });
  await test('Validation : catégorie et position invalides refusées', async () => {
    assert.strictEqual((await req('POST', '/api/reports', { category: 'police', lat: 50, lon: 4 }, { 'X-Client-Id': 'z1' })).status, 400);
    assert.strictEqual((await req('POST', '/api/reports', { category: 'jam', lat: 999, lon: 4 }, { 'X-Client-Id': 'z2' })).status, 400);
  });
  await test('Anti-abus : 2e signalement en moins de 30 s refusé (429)', async () => {
    const r = await req('POST', '/api/reports', { category: 'jam', lat: 50.9, lon: 4.4 }, A);
    assert.strictEqual(r.status, 429);
  });
  await test('Vote : confirmation unique par utilisateur', async () => {
    const r1 = await req('POST', '/api/reports/' + id + '/vote', { vote: 'confirm' }, B);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.body.report.confirms, 2);
    const r2 = await req('POST', '/api/reports/' + id + '/vote', { vote: 'confirm' }, B);
    assert.strictEqual(r2.status, 409);
  });
  await test('Invalidation : retiré quand les invalidations dépassent les confirmations de 2', async () => {
    const r = db.reports.find((x) => x.id === id);
    r.denies = 3; r.voters = r.voters.filter((v) => !v.startsWith('ip:'));
    const v = await req('POST', '/api/reports/' + id + '/vote', { vote: 'deny' }, { 'X-Client-Id': 'client-c' });
    assert.strictEqual(v.body.removed, true);
    const l = await req('GET', '/api/reports?bbox=4,50,5,51');
    assert.ok(!l.body.reports.some((x) => x.id === id));
  });
  await test('Expiration : un signalement périmé n\'est plus renvoyé', async () => {
    db.reports.push({ id: 'old', category: 'jam', lat: 50.1, lon: 4.1, severity: 2, description: '', createdAt: 0, expiresAt: Date.now() - 1, confirms: 1, denies: 0, author: 'x', voters: [] });
    const l = await req('GET', '/api/reports');
    assert.ok(!l.body.reports.some((x) => x.id === 'old'));
  });
  await test('Comptes : inscription, mot de passe haché, connexion, mauvais mot de passe refusé', async () => {
    const r = await req('POST', '/api/auth/register', { email: 'test@example.com', password: 'motdepasse-solide' });
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.token);
    const u = db.users.find((x) => x.email === 'test@example.com');
    assert.ok(u.hash && !JSON.stringify(u).includes('motdepasse-solide'));
    assert.strictEqual((await req('POST', '/api/auth/login', { email: 'test@example.com', password: 'mauvais-mot-de-passe' })).status, 401);
    const ok = await req('POST', '/api/auth/login', { email: 'test@example.com', password: 'motdepasse-solide' });
    assert.strictEqual(ok.status, 200);
    const s = await req('POST', '/api/sync', { data: { 'fav.places': [{ label: 'x' }], evil: 1 } }, { Authorization: 'Bearer ' + ok.body.token });
    assert.strictEqual(s.status, 200);
    const g = await req('GET', '/api/sync', null, { Authorization: 'Bearer ' + ok.body.token });
    assert.deepStrictEqual(Object.keys(g.body.data), ['fav.places']);
    assert.strictEqual((await req('GET', '/api/sync')).status, 401);
  });
  await test('Sécurité : fichiers sensibles non servis, en-têtes CSP présents', async () => {
    for (const p of ['/server/server.js', '/server/.env', '/server/storage/users.json', '/tests/server.test.js', '/.claude/skills', '/package.json']) {
      const r = await fetch(base + p); assert.strictEqual(r.status, 404, p);
    }
    const r = await fetch(base + '/../../etc/passwd'); assert.notStrictEqual(r.status, 200);
    const h = await fetch(base + '/trajet.html');
    assert.strictEqual(h.status, 200);
    assert.ok(h.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.strictEqual(h.headers.get('x-frame-options'), 'DENY');
  });
  await test('CORS : origine file:// (null) autorisée, origine externe refusée', async () => {
    const a = await fetch(base + '/api/config', { headers: { Origin: 'null' } });
    assert.strictEqual(a.headers.get('access-control-allow-origin'), 'null');
    const b = await fetch(base + '/api/config', { headers: { Origin: 'https://evil.example' } });
    assert.strictEqual(b.headers.get('access-control-allow-origin'), null);
  });
  await test('Trafic sans clé : 503 explicite (aucune donnée simulée)', async () => {
    if (process.env.TOMTOM_API_KEY) return;
    const r = await req('GET', '/api/traffic/incidents?bbox=4,50,4.1,50.1');
    assert.strictEqual(r.status, 503);
  });
  await test('Corps trop volumineux refusé (413)', async () => {
    const r = await req('POST', '/api/reports', { category: 'other', lat: 1, lon: 1, description: 'x'.repeat(10000) }, { 'X-Client-Id': 'big' });
    assert.strictEqual(r.status, 413);
  });

  console.log(`\n${pass} test(s) réussi(s)` + (process.exitCode ? ' — ÉCHECS ci-dessus' : ''));
  server.close();
  setTimeout(() => {
    fs.rmSync(storage, { recursive: true, force: true });
    if (backup) fs.renameSync(tmp + '/storage-backup', storage);
    process.exit(process.exitCode || 0);
  }, 400);
});
