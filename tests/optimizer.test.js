/* Tests unitaires de l'optimiseur (Node ≥ 18) : node tests/optimizer.test.js */
'use strict';
const assert = require('assert');
const opt = require('../js/route-optimizer.js');

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function randomMatrix(n, asym) {
  const pts = Array.from({ length: n }, () => [rnd() * 50000, rnd() * 50000]);
  const distances = pts.map((a) => pts.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * (1.2 + (asym ? rnd() * 0.3 : 0))));
  const durations = distances.map((r) => r.map((d) => d / (8 + rnd() * 20)));
  return { durations, distances };
}

let pass = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

console.log('Optimiseur de tournée');

test('Held-Karp = force brute sur 50 matrices asymétriques (6 destinations)', () => {
  for (let k = 0; k < 50; k++) {
    const matrix = randomMatrix(7, true);
    for (const objective of ['time', 'distance', 'economic']) {
      const input = { matrix, objective };
      const r = opt.optimize(input), b = opt.bruteForce(input);
      assert.strictEqual(r.method, 'exact');
      assert.ok(Math.abs(r.value - b.value) < 1e-6, `écart ${r.value} vs ${b.value}`);
    }
  }
});

test('Contraintes première/dernière position + retour au départ respectées', () => {
  for (let k = 0; k < 30; k++) {
    const matrix = randomMatrix(8, true);
    const input = { matrix, objective: 'time', fixedFirst: 3, fixedLast: 5, returnToStart: k % 2 === 0 };
    const r = opt.optimize(input), b = opt.bruteForce(input);
    assert.strictEqual(r.order[0], 0);
    assert.strictEqual(r.order[1], 3);
    const lastIdx = input.returnToStart ? r.order.length - 2 : r.order.length - 1;
    assert.strictEqual(r.order[lastIdx], 5);
    if (input.returnToStart) assert.strictEqual(r.order[r.order.length - 1], 0);
    assert.strictEqual(new Set(r.order.slice(0, input.returnToStart ? -1 : undefined)).size, 8);
    assert.ok(Math.abs(r.value - b.value) < 1e-6);
  }
});

test('Heuristique forcée (créneaux + priorités) ≤ 2 % de l\'optimum brut sur 30 cas', () => {
  let worst = 0;
  for (let k = 0; k < 30; k++) {
    const matrix = randomMatrix(8, true);
    const stops = [{}].concat(Array.from({ length: 7 }, (_, i) => ({ service: 600, open: i === 2 ? 3600 : null, close: i === 4 ? 7200 : null, priority: i === 1 ? 3 : 1 })));
    const input = { matrix, objective: 'time', stops, timeBudgetMs: 400, seed: k + 1, forceHeuristic: true };
    const r = opt.optimize(input), b = opt.bruteForce(input);
    assert.strictEqual(r.method, 'heuristic');
    assert.strictEqual(r.guaranteedOptimal, false);
    worst = Math.max(worst, (r.value - b.value) / b.value);
  }
  assert.ok(worst <= 0.02, 'écart max ' + (worst * 100).toFixed(2) + ' %');
  console.log('    écart max à l\'optimum : ' + (worst * 100).toFixed(3) + ' %');
});

test('Créneau horaire : une destination à fermeture précoce est servie à temps', () => {
  // 0 = départ ; destination 4 ferme 20 min après le départ et est loin dans l'ordre naïf
  const n = 5;
  const durations = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : 600 + Math.abs(i - j) * 300)));
  const stops = [{}, {}, {}, {}, { close: 2000 }];
  const r = opt.optimize({ matrix: { durations, distances: durations }, objective: 'time', stops, timeBudgetMs: 200 });
  assert.strictEqual(r.lateness, 0, 'retard ' + r.lateness);
  assert.strictEqual(r.order[1], 4);
});

test('Grande tournée : 45 destinations en < 3 s, meilleure que l\'ordre saisi', () => {
  const matrix = randomMatrix(46, true);
  const t = Date.now();
  const r = opt.optimize({ matrix, objective: 'time', timeBudgetMs: 2000 });
  const naive = opt.evaluateOrder({ matrix, objective: 'time' }, Array.from({ length: 46 }, (_, i) => i));
  assert.ok(Date.now() - t < 3000);
  assert.strictEqual(new Set(r.order).size, 46);
  assert.ok(r.value < naive.value * 0.6, `optimisé ${r.value} / saisi ${naive.value}`);
  console.log('    gain vs ordre saisi : ' + ((1 - r.value / naive.value) * 100).toFixed(1) + ' %, ' + r.iterations + ' itérations');
});

test('Créneaux + priorités avec ≤ 8 destinations : énumération exacte = force brute', () => {
  for (let k = 0; k < 10; k++) {
    const matrix = randomMatrix(8, true);
    const stops = [{}].concat(Array.from({ length: 7 }, (_, i) => ({ service: 300, open: i === 3 ? 2400 : null, priority: i === 0 ? 2 : 1 })));
    const input = { matrix, objective: 'time', stops };
    const r = opt.optimize(input), b = opt.bruteForce(input);
    assert.strictEqual(r.method, 'exact');
    assert.ok(Math.abs(r.value - b.value) < 1e-6);
  }
});

test('Paires inaccessibles signalées', () => {
  const durations = [[0, 10, Infinity], [10, 0, Infinity], [Infinity, Infinity, 0]];
  const r = opt.optimize({ matrix: { durations, distances: durations } });
  assert.strictEqual(r.unreachable, true);
});

console.log(`\n${pass} test(s) réussi(s)` + (process.exitCode ? ' — ÉCHECS ci-dessus' : ''));
