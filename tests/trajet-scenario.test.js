/* Scénario TRAJET avec 6 adresses réelles (requiert Internet) : node tests/trajet-scenario.test.js
 * Utilise les mêmes services que l'application : Nominatim (géocodage), Valhalla (matrice + tracé).
 * Respecte la limite Nominatim (1 requête/s). */
'use strict';
const assert = require('assert');
const opt = require('../js/route-optimizer.js');

const UA = { 'User-Agent': 'GPS-app-test/1.0 (tests automatisés, faible volume)' };
const ADDRESSES = [
  'Grand-Place, 1000 Bruxelles',            // A — départ
  'Atomium, Bruxelles',                      // B
  'Place Flagey, Ixelles',                   // C
  'Basilique de Koekelberg',                 // D
  'Parc du Cinquantenaire, Bruxelles',       // E
  'Place Dumon, Woluwe-Saint-Pierre'         // F
];
const L = (i) => String.fromCharCode(65 + i);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}
async function valhalla(ep, body) {
  const r = await fetch('https://valhalla1.openstreetmap.de/' + ep, { method: 'POST', body: JSON.stringify(body), headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(ep + ' HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}

(async () => {
  console.log('Scénario TRAJET — 6 destinations réelles');
  const pts = [];
  await test('Les 6 adresses sont géocodées (Nominatim)', async () => {
    for (const a of ADDRESSES) {
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(a), { headers: UA });
      const j = await r.json();
      assert.ok(j.length, 'introuvable : ' + a);
      pts.push([+j[0].lat, +j[0].lon]);
      console.log('    ' + L(pts.length - 1) + ' ' + a.padEnd(36) + ' → ' + (+j[0].lat).toFixed(5) + ', ' + (+j[0].lon).toFixed(5));
      await sleep(1100);
    }
    assert.strictEqual(pts.length, 6);
    pts.forEach((p) => assert.ok(p[0] > 50.7 && p[0] < 51 && p[1] > 4.2 && p[1] < 4.5, 'hors Bruxelles'));
  });

  let matrix;
  await test('Matrice 6×6 des temps et distances de conduite réels (Valhalla)', async () => {
    const locs = pts.map((p) => ({ lat: p[0], lon: p[1] }));
    const d = await valhalla('sources_to_targets', { sources: locs, targets: locs, costing: 'auto', units: 'kilometers' });
    matrix = { durations: d.sources_to_targets.map((r) => r.map((c) => c.time)), distances: d.sources_to_targets.map((r) => r.map((c) => c.distance * 1000)) };
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if (i !== j) assert.ok(matrix.durations[i][j] > 0 && matrix.distances[i][j] > 0);
    // Les distances routières dépassent la distance à vol d'oiseau (preuve que ce n'est pas un tri à vol d'oiseau)
    const hav = (a, b) => { const r = (x) => x * Math.PI / 180; return 2 * 6371000 * Math.asin(Math.sqrt(Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2)); };
    assert.ok(matrix.distances[0][1] > hav(pts[0], pts[1]));
  });

  const input = () => ({ matrix, objective: 'time' });
  let res, before;
  await test('L\'ordre initial est conservé pour la comparaison', async () => {
    before = opt.evaluateOrder(input(), [0, 1, 2, 3, 4, 5]);
    assert.deepStrictEqual(before.order, [0, 1, 2, 3, 4, 5]);
    console.log('    Ordre saisi    : ' + before.order.map(L).join(' → ') + '  (' + (before.distance / 1000).toFixed(1) + ' km, ' + Math.round(before.travelTime / 60) + ' min)');
  });
  await test('L\'algorithme trouve l\'optimum (vérifié par force brute sur les 120 ordres)', async () => {
    res = opt.optimize(input());
    const bf = opt.bruteForce(input());
    console.log('    Ordre optimisé : ' + res.order.map(L).join(' → ') + '  (' + (res.distance / 1000).toFixed(1) + ' km, ' + Math.round(res.travelTime / 60) + ' min) — méthode ' + res.method);
    assert.strictEqual(res.method, 'exact');
    assert.ok(Math.abs(res.value - bf.value) < 1e-6);
    assert.ok(res.travelTime <= before.travelTime);
    const pct = (1 - res.travelTime / before.travelTime) * 100;
    console.log('    Gain : ' + Math.round((before.travelTime - res.travelTime) / 60) + ' min, ' + ((before.distance - res.distance) / 1000).toFixed(1) + ' km, ' + pct.toFixed(1) + ' %');
  });
  await test('Objectif « le plus court » : optimisation sur les distances', async () => {
    const r = opt.optimize({ matrix, objective: 'distance' });
    const bf = opt.bruteForce({ matrix, objective: 'distance' });
    assert.ok(Math.abs(r.distance - bf.value) < 1e-6);
  });
  await test('Contraintes : D imposée en premier, B en dernier', async () => {
    const r = opt.optimize({ matrix, objective: 'time', fixedFirst: 3, fixedLast: 1 });
    assert.strictEqual(r.order[1], 3);
    assert.strictEqual(r.order[r.order.length - 1], 1);
    console.log('    Avec contraintes : ' + r.order.map(L).join(' → '));
  });
  await test('Suppression d\'une destination (E) puis recalcul cohérent', async () => {
    const keep = [0, 1, 2, 3, 5];
    const sub = { durations: keep.map((i) => keep.map((j) => matrix.durations[i][j])), distances: keep.map((i) => keep.map((j) => matrix.distances[i][j])) };
    const r = opt.optimize({ matrix: sub, objective: 'time' });
    assert.strictEqual(r.order.length, 5);
    assert.ok(r.travelTime <= res.travelTime + 1, 'retirer un arrêt ne doit pas allonger la tournée optimale');
  });
  await test('Tracé de l\'itinéraire optimisé : distance/durée cohérentes avec la matrice', async () => {
    const d = await valhalla('route', { locations: res.order.map((i) => ({ lat: pts[i][0], lon: pts[i][1] })), costing: 'auto', units: 'kilometers', language: 'fr-FR' });
    const km = d.trip.summary.length, min = d.trip.summary.time / 60;
    console.log('    Itinéraire tracé : ' + km.toFixed(1) + ' km, ' + Math.round(min) + ' min, ' + d.trip.legs.length + ' tronçons');
    assert.strictEqual(d.trip.legs.length, 5);
    assert.ok(Math.abs(km * 1000 - res.distance) / res.distance < 0.05, 'écart distance > 5 %');
  });
  console.log(`\n${pass} test(s) réussi(s)` + (process.exitCode ? ' — ÉCHECS ci-dessus' : ''));
})();
