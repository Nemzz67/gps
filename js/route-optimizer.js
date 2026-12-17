/* Optimiseur de tournée (TSP asymétrique avec contraintes).
 *
 * Entrée : matrice de durées/distances routières réelles (index 0 = départ, 1..n = destinations).
 * Méthodes :
 *   - EXACTE (Held-Karp, programmation dynamique) quand il n'y a ni créneau horaire ni priorité et
 *     au plus 12 destinations libres → optimum GARANTI pour la matrice fournie.
 *   - HEURISTIQUE sinon : plus proche voisin + insertion la moins coûteuse, puis recherche locale
 *     2-opt + Or-opt + échanges, et recherche locale itérée (perturbation « double-bridge »).
 *     → « meilleure solution trouvée », l'optimum global n'est PAS garanti.
 * Contraintes : première/dernière destination imposées, retour au départ, durée de visite,
 * créneaux horaires (pénalité de retard), priorités (arrivée plus tôt favorisée).
 *
 * Module sans dépendance : utilisable dans le navigateur (GPS.optimizer) et dans Node (tests).
 */
(function (root) {
  'use strict';

  const BIG = 1e12;

  function rng(seed) { // Mulberry32 : générateur déterministe (tests reproductibles)
    let a = seed >>> 0 || 0x9e3779b9;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function build(input) {
    const D = input.matrix.durations, L = input.matrix.distances;
    const N = D.length;
    const objective = input.objective || 'time';
    const fuel = input.fuel || { litersPer100: 6.5, pricePerLiter: 1.75, timeValuePerHour: 5 };
    const clean = (v) => (v == null || !isFinite(v) ? BIG : v);
    const metric = [];
    let sumM = 0, sumD = 0, cnt = 0;
    for (let i = 0; i < N; i++) {
      metric.push(new Float64Array(N));
      for (let j = 0; j < N; j++) {
        const d = clean(D[i][j]), l = clean(L ? L[i][j] : D[i][j]);
        let m;
        if (objective === 'distance') m = l;
        else if (objective === 'economic') m = (l >= BIG || d >= BIG) ? BIG : (l / 1000) * fuel.litersPer100 / 100 * fuel.pricePerLiter + d / 3600 * fuel.timeValuePerHour;
        else m = d;
        metric[i][j] = m;
        if (i !== j && m < BIG && d < BIG) { sumM += m; sumD += d; cnt++; }
      }
    }
    // Facteur de conversion secondes → unité de l'objectif (pour exprimer retards et priorités)
    const k = cnt && sumD ? sumM / sumD : 1;
    const stops = input.stops || [];
    const hasWindows = stops.some((s) => s && (s.open != null || s.close != null));
    const hasPriority = stops.some((s) => s && s.priority > 1);
    return { D: D.map((r) => r.map(clean)), metric, N, k, stops, hasWindows, hasPriority, objective, input };
  }

  // Évalue un ordre complet [0, ..., (0 si retour)]
  function evaluate(P, order) {
    let cost = 0, t = 0, travel = 0, wait = 0, late = 0, prio = 0, dist = 0;
    const arrivals = [0];
    const L = P.input.matrix.distances;
    for (let i = 1; i < order.length; i++) {
      const a = order[i - 1], b = order[i];
      cost += P.metric[a][b];
      travel += P.D[a][b];
      dist += L ? (isFinite(L[a][b]) ? L[a][b] : BIG) : 0;
      t += P.D[a][b];
      const s = P.stops[b] || {};
      if (s.open != null && t < s.open) { wait += s.open - t; t = s.open; }
      arrivals.push(t);
      if (s.close != null && t > s.close) late += t - s.close;
      if (s.priority > 1) prio += (s.priority - 1) * t;
      if (!(i === order.length - 1 && b === 0)) t += s.service || 0;
    }
    let total = cost;
    if (P.objective === 'time') total += wait;
    total += P.k * (late * 10 + prio * 0.05);
    return { total, cost, travel, wait, late, distance: dist, duration: t, arrivals };
  }

  function frame(input, N) {
    const f = input.fixedFirst != null ? input.fixedFirst : null;
    const l = input.fixedLast != null ? input.fixedLast : null;
    if (f != null && f === l) throw new Error('La même destination ne peut pas être à la fois première et dernière.');
    const free = [];
    for (let i = 1; i < N; i++) if (i !== f && i !== l) free.push(i);
    const wrap = (perm) => {
      const o = [0];
      if (f != null) o.push(f);
      for (const x of perm) o.push(x);
      if (l != null) o.push(l);
      if (input.returnToStart) o.push(0);
      return o;
    };
    return { f, l, free, wrap };
  }

  /* ---------- Méthode exacte : Held-Karp ---------- */
  function heldKarp(P, F) {
    const m = F.free.length, c = P.metric;
    const origin = F.f != null ? F.f : 0;
    const end = F.l != null ? F.l : (P.input.returnToStart ? 0 : null);
    if (m === 0) return F.wrap([]);
    const S = 1 << m;
    const dp = new Float64Array(S * m).fill(Infinity);
    const par = new Int8Array(S * m).fill(-1);
    for (let j = 0; j < m; j++) dp[(1 << j) * m + j] = c[origin][F.free[j]];
    for (let mask = 1; mask < S; mask++) {
      for (let j = 0; j < m; j++) {
        if (!(mask & (1 << j))) continue;
        const cur = dp[mask * m + j];
        if (cur === Infinity) continue;
        for (let n = 0; n < m; n++) {
          if (mask & (1 << n)) continue;
          const nm = mask | (1 << n);
          const v = cur + c[F.free[j]][F.free[n]];
          if (v < dp[nm * m + n]) { dp[nm * m + n] = v; par[nm * m + n] = j; }
        }
      }
    }
    const full = S - 1;
    let best = Infinity, bj = 0;
    for (let j = 0; j < m; j++) {
      let v = dp[full * m + j] + (end != null ? c[F.free[j]][end] : 0);
      if (v < best) { best = v; bj = j; }
    }
    const perm = [];
    let mask = full, j = bj;
    while (j >= 0) { perm.push(F.free[j]); const pj = par[mask * m + j]; mask &= ~(1 << j); j = pj; }
    perm.reverse();
    return F.wrap(perm);
  }

  /* ---------- Heuristiques ---------- */
  function nearestNeighbor(P, F) {
    const left = new Set(F.free), perm = [];
    let cur = F.f != null ? F.f : 0;
    while (left.size) {
      let best = null, bv = Infinity;
      for (const x of left) { const v = P.metric[cur][x]; if (v < bv) { bv = v; best = x; } }
      perm.push(best); left.delete(best); cur = best;
    }
    return perm;
  }

  function cheapestInsertion(P, F) {
    const perm = [];
    const left = new Set(F.free);
    const costOf = (p) => evaluate(P, F.wrap(p)).total;
    while (left.size) {
      let best = null, bpos = 0, bv = Infinity;
      for (const x of left) {
        for (let pos = 0; pos <= perm.length; pos++) {
          const trial = perm.slice(0, pos).concat([x], perm.slice(pos));
          const v = costOf(trial);
          if (v < bv) { bv = v; best = x; bpos = pos; }
        }
      }
      perm.splice(bpos, 0, best); left.delete(best);
    }
    return perm;
  }

  function localSearch(P, F, perm, deadline) {
    let cur = perm.slice(), curV = evaluate(P, F.wrap(cur)).total;
    const n = cur.length;
    let improved = true;
    while (improved) {
      improved = false;
      if (Date.now() > deadline) break;
      // 2-opt : inversion de segment (évaluation complète, valable en asymétrique)
      for (let i = 0; i < n - 1 && !improved; i++) {
        for (let j = i + 1; j < n; j++) {
          const t = cur.slice(0, i).concat(cur.slice(i, j + 1).reverse(), cur.slice(j + 1));
          const v = evaluate(P, F.wrap(t)).total;
          if (v < curV - 1e-9) { cur = t; curV = v; improved = true; break; }
        }
      }
      if (improved) continue;
      // Or-opt : déplacement de segments de 1 à 3 destinations
      for (let len = 1; len <= Math.min(3, n - 1) && !improved; len++) {
        for (let i = 0; i + len <= n && !improved; i++) {
          const seg = cur.slice(i, i + len);
          const rest = cur.slice(0, i).concat(cur.slice(i + len));
          for (let p = 0; p <= rest.length; p++) {
            if (p === i) continue;
            const t = rest.slice(0, p).concat(seg, rest.slice(p));
            const v = evaluate(P, F.wrap(t)).total;
            if (v < curV - 1e-9) { cur = t; curV = v; improved = true; break; }
          }
        }
      }
      if (improved) continue;
      // Échange de deux destinations
      for (let i = 0; i < n - 1 && !improved; i++) {
        for (let j = i + 1; j < n; j++) {
          const t = cur.slice(); const x = t[i]; t[i] = t[j]; t[j] = x;
          const v = evaluate(P, F.wrap(t)).total;
          if (v < curV - 1e-9) { cur = t; curV = v; improved = true; break; }
        }
      }
    }
    return { perm: cur, value: curV };
  }

  function doubleBridge(perm, rnd) {
    const n = perm.length;
    if (n < 8) { // petite taille : échange aléatoire de deux éléments
      const t = perm.slice(); const i = Math.floor(rnd() * n), j = Math.floor(rnd() * n);
      const x = t[i]; t[i] = t[j]; t[j] = x; return t;
    }
    const p = [1 + Math.floor(rnd() * (n / 4)), 0, 0];
    p[1] = p[0] + 1 + Math.floor(rnd() * (n / 4));
    p[2] = p[1] + 1 + Math.floor(rnd() * (n / 4));
    return perm.slice(0, p[0]).concat(perm.slice(p[2]), perm.slice(p[1], p[2]), perm.slice(p[0], p[1]));
  }

  /* ---------- Point d'entrée ---------- */
  function optimize(input) {
    const t0 = Date.now();
    const P = build(input);
    const F = frame(input, P.N);
    const budget = input.timeBudgetMs != null ? input.timeBudgetMs : 1500;
    const deadline = t0 + budget;
    const rnd = rng(input.seed || 12345);
    const simple = !P.hasWindows && !P.hasPriority;
    const exactHK = !input.forceHeuristic && simple && F.free.length <= (input.exactLimit || 12);
    const exactEnum = !input.forceHeuristic && !simple && F.free.length <= 8;

    let order, method, iterations = 0;
    if (exactHK) {
      order = heldKarp(P, F);
      method = 'exact';
    } else if (exactEnum) {
      // Énumération complète (≤ 8! = 40 320 ordres) : exacte même avec créneaux et priorités
      order = bruteForce(input).order;
      method = 'exact';
    } else {
      const starts = [nearestNeighbor(P, F)];
      if (F.free.length <= 30) starts.push(cheapestInsertion(P, F));
      if (input.initialPerm) starts.push(input.initialPerm.filter((x) => F.free.includes(x)));
      let best = null;
      for (const s of starts) {
        const r = localSearch(P, F, s, deadline);
        if (!best || r.value < best.value) best = r;
      }
      // Recherche locale itérée
      const maxIter = input.maxIterations != null ? input.maxIterations : 5000;
      let cur = best;
      while (Date.now() < deadline && iterations < maxIter && F.free.length > 2) {
        iterations++;
        const r = localSearch(P, F, doubleBridge(cur.perm, rnd), deadline);
        if (r.value < cur.value - 1e-9 || rnd() < 0.02) cur = r;
        if (r.value < best.value - 1e-9) best = r;
      }
      order = F.wrap(best.perm);
      method = 'heuristic';
    }
    const ev = evaluate(P, order);
    return {
      order,
      method,
      guaranteedOptimal: method === 'exact',
      objective: P.objective,
      value: ev.total,
      travelTime: ev.travel, waitTime: ev.wait, lateness: ev.late,
      distance: ev.distance, duration: ev.duration, arrivals: ev.arrivals,
      iterations, elapsedMs: Date.now() - t0,
      unreachable: ev.total >= BIG / 10
    };
  }

  // Évaluation d'un ordre donné (ex. ordre saisi) avec les mêmes règles
  function evaluateOrder(input, order) {
    const P = build(input);
    const ev = evaluate(P, order);
    return { order, value: ev.total, travelTime: ev.travel, waitTime: ev.wait, lateness: ev.late, distance: ev.distance, duration: ev.duration, arrivals: ev.arrivals };
  }

  // Force brute (tests uniquement, n ≤ 9)
  function bruteForce(input) {
    const P = build(input);
    const F = frame(input, P.N);
    let best = null;
    const permute = (arr, k) => {
      if (k === arr.length) {
        const o = F.wrap(arr); const v = evaluate(P, o).total;
        if (!best || v < best.value - 1e-9) best = { order: o.slice(), value: v };
        return;
      }
      for (let i = k; i < arr.length; i++) {
        [arr[k], arr[i]] = [arr[i], arr[k]]; permute(arr, k + 1); [arr[k], arr[i]] = [arr[i], arr[k]];
      }
    };
    permute(F.free.slice(), 0);
    if (!F.free.length) best = { order: F.wrap([]), value: evaluate(P, F.wrap([])).total };
    return best;
  }

  const api = { optimize, evaluateOrder, bruteForce };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.GPS = root.GPS || {}; root.GPS.optimizer = api; }
})(typeof window !== 'undefined' ? window : globalThis);
