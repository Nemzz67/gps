/* Onglet TRAJET : tournée multi-destinations et optimisation de l'ordre de passage. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;
  const KEY = 'trajet.current';

  let tour = null;           // état persistant
  let result = null;         // dernier résultat d'optimisation (non persistant au-delà de la session)
  let layers = { markers: null, route: null, initial: null };
  let busy = false;

  const blankStop = () => ({ id: U.uid(), label: '', lat: null, lon: null, service: 0, open: '', close: '', priority: 1, fixed: null });

  function load() {
    tour = GPS.store.get(KEY, null) || {};
    tour.start = tour.start || null;
    tour.stops = (tour.stops || []).map((s) => Object.assign(blankStop(), s));
    tour.options = Object.assign({ objective: 'time', avoidTolls: GPS.settings.get('avoidTolls'), avoidHighways: GPS.settings.get('avoidHighways'), returnToStart: false, depart: '' }, tour.options || {});
    if (!tour.stops.length) tour.stops.push(blankStop(), blankStop());
  }
  function save() { GPS.store.set(KEY, tour); }

  /* ===================== Rendu de la liste ===================== */
  const ICON = {
    pick: GPS.map.icon('target'),
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    drag: '<svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg>',
    me: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>'
  };

  function renderStart() {
    const box = $('#tour-start');
    const s = tour.start;
    box.innerHTML =
      '<div class="stop stop--start">' +
      '<span class="stop__letter stop__letter--start" aria-hidden="true">A</span>' +
      '<div class="stop__field field"><label class="sr-only" for="start-input">Adresse de départ (A)</label>' +
      '<input id="start-input" class="input" placeholder="Adresse de départ" value="' + U.esc(s ? s.label : '') + '"></div>' +
      '<button class="iconbtn" id="start-me" title="Utiliser ma position" aria-label="Utiliser ma position comme départ">' + ICON.me + '</button>' +
      '<button class="iconbtn" id="start-pick" title="Choisir sur la carte" aria-label="Choisir le départ sur la carte">' + ICON.pick + '</button>' +
      '</div>' + (s && s.lat == null && s.label ? '<p class="stop__warn">Adresse à valider — choisissez une suggestion ou elle sera recherchée au calcul.</p>' : '');
    const input = $('#start-input');
    GPS.search.attach(input, {
      onSelect: (it) => { tour.start = { label: it.label, lat: it.lat, lon: it.lon, source: it.source }; changed(true); },
      onInput: (v) => { tour.start = { label: v, lat: null, lon: null }; invalidate(); save(); }
    });
    $('#start-me').addEventListener('click', async () => {
      const fix = await GPS.geo.locateOnce();
      if (!fix) return;
      let label = 'Ma position';
      try { label = 'Ma position — ' + (await GPS.search.reverse(fix.lat, fix.lon)).label; } catch (e) { /* garde le libellé simple */ }
      tour.start = { label, lat: fix.lat, lon: fix.lon, source: 'gps' };
      changed(true);
    });
    $('#start-pick').addEventListener('click', () => pickFor('start'));
  }

  function stopRow(s, i, n) {
    const letter = U.letter(i + 1);
    const flags = [];
    if (s.fixed === 'first') flags.push('1re position');
    if (s.fixed === 'last') flags.push('dernière position');
    if (s.open || s.close) flags.push((s.open || '…') + '–' + (s.close || '…'));
    if (+s.service) flags.push(s.service + ' min sur place');
    if (s.priority > 1) flags.push(s.priority === 3 ? 'urgent' : 'prioritaire');
    return '<li class="stop" data-id="' + s.id + '" draggable="true">' +
      '<span class="stop__drag" aria-hidden="true" title="Glisser pour déplacer">' + ICON.drag + '</span>' +
      '<span class="stop__letter">' + letter + '</span>' +
      '<div class="stop__field field"><label class="sr-only" for="in-' + s.id + '">Destination ' + letter + '</label>' +
      '<input id="in-' + s.id + '" class="input" placeholder="Adresse de la destination ' + letter + '" value="' + U.esc(s.label) + '"></div>' +
      '<div class="stop__tools">' +
      '<button class="iconbtn" data-act="pick" title="Choisir sur la carte" aria-label="Choisir ' + letter + ' sur la carte">' + ICON.pick + '</button>' +
      '<button class="iconbtn" data-act="more" title="Contraintes" aria-label="Contraintes de ' + letter + '" aria-expanded="false">' + ICON.more + '</button>' +
      '<button class="iconbtn" data-act="up" title="Monter" aria-label="Monter ' + letter + '"' + (i === 0 ? ' disabled' : '') + '>' + ICON.up + '</button>' +
      '<button class="iconbtn" data-act="down" title="Descendre" aria-label="Descendre ' + letter + '"' + (i === n - 1 ? ' disabled' : '') + '>' + ICON.down + '</button>' +
      '<button class="iconbtn iconbtn--danger" data-act="del" title="Supprimer" aria-label="Supprimer ' + letter + '">' + ICON.del + '</button>' +
      '</div>' +
      (flags.length ? '<div class="stop__flags">' + flags.map((f) => '<span class="badge">' + U.esc(f) + '</span>').join('') + '</div>' : '') +
      (s.label && s.lat == null ? '<p class="stop__warn">Adresse à valider — choisissez une suggestion ou elle sera recherchée au calcul.</p>' : '') +
      '<div class="stop__more" hidden>' +
      '<div class="seg seg--sm" role="radiogroup" aria-label="Position imposée">' +
      ['', 'first', 'last'].map((v) => '<label><input type="radio" name="fx-' + s.id + '" value="' + v + '"' + ((s.fixed || '') === v ? ' checked' : '') + '><span>' + ({ '': 'Position libre', first: 'Toujours en 1er', last: 'Toujours en dernier' })[v] + '</span></label>').join('') +
      '</div>' +
      '<div class="grid3">' +
      '<label class="field"><span>Arrivée après</span><input type="time" class="input" data-f="open" value="' + U.esc(s.open) + '"></label>' +
      '<label class="field"><span>Arrivée avant</span><input type="time" class="input" data-f="close" value="' + U.esc(s.close) + '"></label>' +
      '<label class="field"><span>Visite (min)</span><input type="number" min="0" max="600" class="input" data-f="service" value="' + (+s.service || 0) + '"></label>' +
      '</div>' +
      '<label class="field field--inline"><span>Priorité</span><select class="input" data-f="priority"><option value="1"' + (s.priority == 1 ? ' selected' : '') + '>Normale</option><option value="2"' + (s.priority == 2 ? ' selected' : '') + '>Prioritaire (passer tôt)</option><option value="3"' + (s.priority == 3 ? ' selected' : '') + '>Urgente</option></select></label>' +
      '</div></li>';
  }

  function renderList() {
    const list = $('#tour-list');
    const n = tour.stops.length;
    list.innerHTML = tour.stops.map((s, i) => stopRow(s, i, n)).join('');
    tour.stops.forEach((s) => {
      const li = list.querySelector('[data-id="' + s.id + '"]');
      const input = li.querySelector('input.input');
      GPS.search.attach(input, {
        onSelect: (it) => { Object.assign(s, { label: it.label, lat: it.lat, lon: it.lon, source: it.source }); changed(true); },
        onInput: (v) => { s.label = v; s.lat = null; s.lon = null; invalidate(); save(); }
      });
      li.querySelector('.stop__tools').addEventListener('click', (e) => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const idx = tour.stops.indexOf(s);
        if (b.dataset.act === 'del') {
          tour.stops.splice(idx, 1);
          if (!tour.stops.length) tour.stops.push(blankStop());
          changed(true);
        } else if (b.dataset.act === 'up' && idx > 0) { move(idx, idx - 1); }
        else if (b.dataset.act === 'down' && idx < tour.stops.length - 1) { move(idx, idx + 1); }
        else if (b.dataset.act === 'pick') { pickFor(s.id); }
        else if (b.dataset.act === 'more') {
          const m = li.querySelector('.stop__more');
          m.hidden = !m.hidden;
          b.setAttribute('aria-expanded', String(!m.hidden));
        }
      });
      const more = li.querySelector('.stop__more');
      more.addEventListener('change', (e) => {
        const t = e.target;
        if (t.name && t.name.startsWith('fx-')) {
          if (t.value) tour.stops.forEach((o) => { if (o !== s && o.fixed === t.value) o.fixed = null; });
          s.fixed = t.value || null;
        } else if (t.dataset.f === 'service') s.service = Math.max(0, Math.min(600, parseInt(t.value, 10) || 0));
        else if (t.dataset.f === 'priority') s.priority = +t.value;
        else if (t.dataset.f) s[t.dataset.f] = t.value;
        invalidate(); save();
        const open = !more.hidden;
        renderList();
        if (open) { const nm = $('#tour-list [data-id="' + s.id + '"] .stop__more'); nm.hidden = false; }
      });
      // Glisser-déposer
      li.addEventListener('dragstart', (e) => { if (e.target.closest('input,select,button')) return; li.classList.add('is-drag'); e.dataTransfer.setData('text/plain', s.id); e.dataTransfer.effectAllowed = 'move'; });
      li.addEventListener('dragend', () => li.classList.remove('is-drag'));
      li.addEventListener('dragover', (e) => { e.preventDefault(); li.classList.add('is-over'); });
      li.addEventListener('dragleave', () => li.classList.remove('is-over'));
      li.addEventListener('drop', (e) => {
        e.preventDefault(); li.classList.remove('is-over');
        const from = tour.stops.findIndex((x) => x.id === e.dataTransfer.getData('text/plain'));
        const to = tour.stops.indexOf(s);
        if (from >= 0 && from !== to) move(from, to);
      });
    });
    $('#btn-optimize').textContent = 'Optimiser mon trajet (' + tour.stops.filter((s) => s.label || s.lat != null).length + ' destinations)';
  }

  function move(from, to) {
    const [x] = tour.stops.splice(from, 1);
    tour.stops.splice(to, 0, x);
    changed(true);
    const btn = $('#tour-list [data-id="' + x.id + '"] input');
    if (btn) btn.focus();
  }

  async function pickFor(target) {
    const ll = await GPS.map.pick('Touchez la carte pour placer ' + (target === 'start' ? 'le départ (A)' : 'la destination'));
    if (!ll) return;
    let label = ll[0].toFixed(5) + ', ' + ll[1].toFixed(5);
    try { label = (await GPS.search.reverse(ll[0], ll[1])).label; } catch (e) { /* coordonnées */ }
    const p = { label, lat: ll[0], lon: ll[1], source: 'carte' };
    if (target === 'start') tour.start = p;
    else Object.assign(tour.stops.find((s) => s.id === target) || {}, p);
    changed(true);
    if (window.innerWidth <= 900) GPS.ui.setSheet('half');
  }

  function invalidate() {
    if (!result) return;
    result = null;
    $('#tour-result').innerHTML = '<p class="note">La tournée a changé : relancez l\'optimisation.</p>';
    $('#btn-nav').disabled = true;
    if (layers.route) { layers.route.remove(); layers.route = null; }
    if (layers.initial) { layers.initial.remove(); layers.initial = null; }
  }

  function changed(structure) {
    invalidate();
    save();
    if (structure) { renderStart(); renderList(); }
    drawMarkers();
  }

  /* ===================== Carte ===================== */
  function drawMarkers(order) {
    const map = GPS.map.get();
    if (layers.markers) layers.markers.remove();
    layers.markers = L.featureGroup().addTo(map);
    const pts = [];
    if (tour.start && tour.start.lat != null) {
      L.marker([tour.start.lat, tour.start.lon], { icon: GPS.map.letterIcon('A', { kind: 'start' }), zIndexOffset: 600, title: 'A — départ' })
        .bindPopup('<strong>A — Départ</strong><br>' + U.esc(tour.start.label)).addTo(layers.markers);
      pts.push([tour.start.lat, tour.start.lon]);
    }
    tour.stops.forEach((s, i) => {
      if (s.lat == null) return;
      const letter = U.letter(i + 1);
      const pos = order ? order.indexOf(i + 1) : -1;
      L.marker([s.lat, s.lon], { icon: GPS.map.letterIcon(letter, { kind: 'stop', badge: pos > 0 ? pos : null }), title: letter, zIndexOffset: 500 })
        .bindPopup('<strong>' + letter + (pos > 0 ? ' — passage n° ' + pos : '') + '</strong><br>' + U.esc(s.label)).addTo(layers.markers);
      pts.push([s.lat, s.lon]);
    });
    return pts;
  }

  function fitAll() {
    const pts = [];
    if (tour.start && tour.start.lat != null) pts.push([tour.start.lat, tour.start.lon]);
    tour.stops.forEach((s) => { if (s.lat != null) pts.push([s.lat, s.lon]); });
    if (pts.length) GPS.map.fit(pts, 14);
  }

  /* ===================== Optimisation ===================== */
  function progress(pct, text) {
    const box = $('#tour-progress');
    box.hidden = pct == null;
    if (pct == null) return;
    box.querySelector('.progress__bar').style.width = pct + '%';
    box.querySelector('.progress__text').textContent = text;
  }

  function toMinutes(hhmm) {
    if (!hhmm) return null;
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  async function geocodeAll() {
    const todo = [];
    if (!tour.start || (tour.start.lat == null && !tour.start.label)) throw new U.ApiError('Indiquez une adresse de départ (A).');
    if (tour.start.lat == null) todo.push(tour.start);
    tour.stops.forEach((s) => { if (s.lat == null && s.label.trim()) todo.push(s); });
    let k = 0;
    for (const p of todo) {
      progress(5 + (k++ / Math.max(1, todo.length)) * 25, 'Géocodage des adresses… (' + k + '/' + todo.length + ')');
      const r = await GPS.search.resolve(p.label.trim());
      Object.assign(p, { label: p.label.trim(), lat: r.lat, lon: r.lon, source: r.source, resolvedAs: r.label });
    }
    save();
  }

  async function optimize() {
    if (busy) return;
    busy = true;
    const btn = $('#btn-optimize');
    btn.disabled = true;
    try {
      // Retire les lignes vides
      tour.stops = tour.stops.filter((s) => s.label.trim() || s.lat != null);
      if (tour.stops.length < 2) { if (!tour.stops.length) tour.stops.push(blankStop()); renderList(); throw new U.ApiError('Ajoutez au moins deux destinations à optimiser.'); }
      const max = GPS.config.routing.maxMatrixLocations - 1;
      if (tour.stops.length > max) throw new U.ApiError('Maximum ' + max + ' destinations par tournée (limite du service de calcul).');
      const fixedFirst = tour.stops.filter((s) => s.fixed === 'first'), fixedLast = tour.stops.filter((s) => s.fixed === 'last');
      if (fixedFirst.length > 1 || fixedLast.length > 1) throw new U.ApiError('Une seule destination peut être imposée en première (ou dernière) position.');
      if (fixedLast.length && tour.options.returnToStart) GPS.ui.toast('Retour au départ activé : la destination « dernière » sera la dernière visitée avant le retour.', 'info');

      await geocodeAll();
      renderStart(); renderList(); drawMarkers(); fitAll();

      const pts = [[tour.start.lat, tour.start.lon]].concat(tour.stops.map((s) => [s.lat, s.lon]));
      const ropts = Object.assign(GPS.settings.routeOptions(), {
        mode: tour.options.objective === 'distance' ? 'shortest' : tour.options.objective === 'economic' ? 'economic' : 'fastest',
        avoidTolls: tour.options.avoidTolls || tour.options.objective === 'economic', avoidHighways: tour.options.avoidHighways
      });
      progress(35, 'Calcul de la matrice des temps et distances de conduite (' + pts.length + '×' + pts.length + ')…');
      const matrix = await GPS.routing.matrix(pts, ropts);

      // Points inaccessibles
      const bad = [];
      for (let i = 1; i < pts.length; i++) if (!isFinite(matrix.durations[0][i]) && !isFinite(matrix.durations[i][0])) bad.push(U.letter(i));
      if (bad.length) throw new U.ApiError('Aucune route trouvée vers : ' + bad.join(', ') + '. Vérifiez ces adresses.');

      // Contraintes horaires (en secondes depuis le départ)
      const now = new Date();
      const departMin = toMinutes(tour.options.depart) != null ? toMinutes(tour.options.depart) : now.getHours() * 60 + now.getMinutes();
      const stops = [{}].concat(tour.stops.map((s) => ({
        service: (+s.service || 0) * 60,
        open: toMinutes(s.open) != null ? (toMinutes(s.open) - departMin) * 60 : null,
        close: toMinutes(s.close) != null ? (toMinutes(s.close) - departMin) * 60 : null,
        priority: +s.priority || 1
      })));
      const input = {
        matrix, objective: tour.options.objective, returnToStart: !!tour.options.returnToStart, stops,
        fixedFirst: fixedFirst.length ? tour.stops.indexOf(fixedFirst[0]) + 1 : null,
        fixedLast: fixedLast.length ? tour.stops.indexOf(fixedLast[0]) + 1 : null,
        fuel: { litersPer100: GPS.settings.get('fuelConsumption'), pricePerLiter: GPS.settings.get('fuelPrice'), timeValuePerHour: 5 },
        timeBudgetMs: 1800, seed: 20261217
      };
      progress(60, 'Recherche du meilleur ordre de passage…');
      await U.sleep(30);
      const res = GPS.optimizer.optimize(input);
      const initialOrder = [0].concat(tour.stops.map((_, i) => i + 1)).concat(tour.options.returnToStart ? [0] : []);
      const before = GPS.optimizer.evaluateOrder(input, initialOrder);

      progress(80, 'Tracé de l\'itinéraire optimisé…');
      const ordered = res.order.map((i) => pts[i]);
      let route = null;
      try { route = await GPS.routing.route(ordered, ropts); }
      catch (e) { GPS.ui.toast('Tracé indisponible (' + e.message + ') — l\'ordre optimisé reste valable.', 'warn'); }

      result = { res, before, initialOrder, matrix, route, departMin, pts, ropts, input, at: Date.now() };
      progress(100, 'Terminé');
      renderResult();
      setTimeout(() => progress(null), 600);
    } catch (e) {
      progress(null);
      console.error(e);
      $('#tour-result').innerHTML = '<div class="card card--error" role="alert"><strong>Optimisation impossible</strong><p>' + U.esc(e.message) + '</p></div>';
      GPS.ui.toast(e.message, 'error');
    } finally {
      busy = false; btn.disabled = false;
    }
  }

  /* ===================== Résultat ===================== */
  function lettersOf(order) {
    return order.map((i) => (i === 0 ? 'A' : U.letter(i))).join(' → ');
  }

  function renderResult() {
    const { res, before, route, departMin, matrix } = result;
    const obj = tour.options.objective;
    const totalAfterDist = route ? route.distance : res.distance;
    const totalAfterTime = route ? route.duration : res.travelTime;
    const savedTime = before.travelTime - res.travelTime;
    const savedDist = before.distance - res.distance;
    const metricBefore = obj === 'distance' ? before.distance : obj === 'economic' ? before.value : before.travelTime + before.waitTime;
    const metricAfter = obj === 'distance' ? res.distance : obj === 'economic' ? res.value : res.travelTime + res.waitTime;
    const pct = metricBefore > 0 ? (1 - metricAfter / metricBefore) * 100 : 0;
    const same = res.order.join() === result.initialOrder.join();
    const fuelBefore = GPS.routing.fuelCost(before.distance), fuelAfter = GPS.routing.fuelCost(res.distance);

    const method = res.method === 'exact'
      ? '<span class="badge badge--ok">Optimum garanti</span> <span class="note">Méthode exacte (' + (result.input.stops.some((s) => s.open != null || s.close != null || s.priority > 1) ? 'énumération complète' : 'programmation dynamique Held-Karp') + ') sur la matrice des trajets réels calculée par ' + U.esc(matrix.provider) + '. Le trafic en temps réel n\'est pas pris en compte.</span>'
      : '<span class="badge badge--warn">Meilleure solution trouvée</span> <span class="note">Heuristique (plus proche voisin, insertion, 2-opt, Or-opt, recherche locale itérée — ' + res.iterations + ' itérations en ' + res.elapsedMs + ' ms). L\'optimum global n\'est pas garanti.</span>';

    const depart = departMin * 60;
    const clock = (sec) => { const m = Math.round(depart / 60 + sec / 60); return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

    const rows = res.order.map((idx, k) => {
      if (k === 0) return '<li class="leg leg--start" data-idx="0"><span class="stop__letter stop__letter--start">A</span><div class="leg__body"><div class="leg__title">Départ — ' + U.esc(tour.start.label) + '</div><div class="leg__sub">' + clock(0) + '</div></div></li>';
      const prev = res.order[k - 1];
      const s = idx === 0 ? tour.start : tour.stops[idx - 1];
      const st = result.input.stops[idx] || {};
      const arr = res.arrivals[k];
      const late = st.close != null && arr > st.close;
      const wait = st.open != null && arr <= st.open + 1 && k > 0 && (result.res.arrivals[k] === st.open);
      return '<li class="leg" data-idx="' + idx + '"><span class="leg__num">' + (idx === 0 && k === res.order.length - 1 ? '↩' : k) + '</span>' +
        '<span class="stop__letter' + (idx === 0 ? ' stop__letter--start' : '') + '">' + (idx === 0 ? 'A' : U.letter(idx)) + '</span>' +
        '<div class="leg__body"><div class="leg__title">' + U.esc(idx === 0 ? 'Retour au départ' : s.label) + '</div>' +
        '<div class="leg__sub">+' + U.fmtDist(matrix.distances[prev][idx]) + ' · ' + U.fmtDur(matrix.durations[prev][idx]) + ' · arrivée ' + clock(arr) +
        (st.service ? ' · visite ' + Math.round(st.service / 60) + ' min' : '') +
        (wait ? ' · <span class="badge">attente ouverture</span>' : '') +
        (late ? ' · <span class="badge badge--danger">en retard sur le créneau</span>' : '') + '</div></div></li>';
    }).join('');

    $('#tour-result').innerHTML =
      '<section class="result" aria-live="polite">' +
      '<h2 class="result__title">' + (same ? 'Votre ordre est déjà le meilleur' : 'Ordre optimisé') + '</h2>' +
      '<div class="result__method">' + method + '</div>' +
      '<div class="orders"><div><span class="orders__k">Ordre initial</span><span class="orders__v">' + lettersOf(result.initialOrder) + '</span></div>' +
      '<div><span class="orders__k">Nouvel ordre</span><span class="orders__v orders__v--new">' + lettersOf(res.order) + '</span></div></div>' +
      '<table class="cmp"><thead><tr><th></th><th>Avant</th><th>Après</th><th>Gain</th></tr></thead><tbody>' +
      '<tr><th>Distance</th><td>' + U.fmtDist(before.distance) + '</td><td>' + U.fmtDist(res.distance) + '</td><td class="' + (savedDist > 0 ? 'gain' : '') + '">' + (savedDist > 0 ? '−' + U.fmtDist(savedDist) : savedDist < 0 ? '+' + U.fmtDist(-savedDist) : '=') + '</td></tr>' +
      '<tr><th>Conduite</th><td>' + U.fmtDur(before.travelTime) + '</td><td>' + U.fmtDur(res.travelTime) + '</td><td class="' + (savedTime > 0 ? 'gain' : '') + '">' + (savedTime > 0 ? '−' + U.fmtDur(savedTime) : savedTime < 0 ? '+' + U.fmtDur(-savedTime) : '=') + '</td></tr>' +
      '<tr><th>Durée totale<br><small>visites et attentes incluses</small></th><td>' + U.fmtDur(before.duration) + '</td><td>' + U.fmtDur(res.duration) + '</td><td class="' + (before.duration - res.duration > 0 ? 'gain' : '') + '">' + (before.duration - res.duration > 0 ? '−' + U.fmtDur(before.duration - res.duration) : '=') + '</td></tr>' +
      '<tr><th>Carburant<br><small>estimation</small></th><td>' + fuelBefore.toFixed(2).replace('.', ',') + ' €</td><td>' + fuelAfter.toFixed(2).replace('.', ',') + ' €</td><td class="' + (fuelBefore - fuelAfter > 0.005 ? 'gain' : '') + '">' + (fuelBefore - fuelAfter > 0.005 ? '−' + (fuelBefore - fuelAfter).toFixed(2).replace('.', ',') + ' €' : '=') + '</td></tr>' +
      '</tbody></table>' +
      '<div class="result__pct"><strong>' + (pct > 0.05 ? pct.toFixed(1).replace('.', ',') + ' %' : '0 %') + '</strong> d\'amélioration sur l\'objectif « ' + ({ time: 'le plus rapide', distance: 'le plus court', economic: 'le plus économique' })[obj] + ' »</div>' +
      (res.lateness > 0 ? '<p class="card card--warn">Certains créneaux horaires ne peuvent pas être respectés (retard cumulé ' + U.fmtDur(res.lateness) + ').</p>' : '') +
      (route ? '<p class="note">Itinéraire tracé : ' + U.fmtDist(totalAfterDist) + ' · ' + U.fmtDur(totalAfterTime) + ' de conduite (' + U.esc(route.provider) + ').' + (route.hasToll ? ' Contient des péages.' : '') + '</p>' : '') +
      (matrix.warnings.length ? '<p class="note note--warn">' + matrix.warnings.map(U.esc).join(' ') + '</p>' : '') +
      '<label class="switch"><input type="checkbox" id="show-initial"><span>Afficher aussi l\'ordre initial sur la carte (pointillés)</span></label>' +
      '<h3 class="result__sub">Étapes dans l\'ordre de passage</h3>' +
      '<ol class="legs" id="legs">' + rows + '</ol>' +
      '<p class="note">Calculé le ' + U.fmtDateTime(result.at) + '. Temps de conduite sans trafic en temps réel.</p>' +
      '</section>';

    $('#legs').addEventListener('click', (e) => {
      const li = e.target.closest('[data-idx]');
      if (!li) return;
      const p = result.pts[+li.dataset.idx];
      GPS.map.get().flyTo(p, 16, { duration: 0.7 });
      U.$$('#legs .leg').forEach((x) => x.classList.toggle('is-active', x === li));
      if (window.innerWidth <= 900) GPS.ui.setSheet('peek');
    });
    $('#show-initial').addEventListener('change', async (e) => {
      if (!e.target.checked) { if (layers.initial) layers.initial.remove(); layers.initial = null; return; }
      try {
        const r = await GPS.routing.route(result.initialOrder.map((i) => result.pts[i]), result.ropts);
        layers.initial = GPS.map.drawRoute(r.coords, { color: '#8a96aa', dash: '6 9', weight: 4 });
        if (layers.route) layers.route.eachLayer((l) => l.bringToFront && l.bringToFront());
      } catch (err) { GPS.ui.toast('Tracé de l\'ordre initial impossible : ' + err.message, 'error'); e.target.checked = false; }
    });

    // Carte
    drawMarkers(res.order);
    if (layers.route) layers.route.remove();
    if (route) {
      layers.route = GPS.map.drawRoute(route.coords, { color: getComputedStyle(document.documentElement).getPropertyValue('--trajet').trim() || '#e8890c', casing: '#5a3300' });
      GPS.map.fit(route.coords, 15);
    } else fitAll();
    $('#btn-nav').disabled = false;
  }

  /* ===================== Actions ===================== */
  function startNavigation() {
    if (!result) return;
    const pts = result.res.order.map((i) => (i === 0 ? tour.start : tour.stops[i - 1])).map((p) => ({ label: p.label, lat: p.lat, lon: p.lon }));
    GPS.store.set('nav.pending', { points: pts, options: result.ropts, source: 'trajet', createdAt: Date.now() });
    GPS.favorites.addHistory({ kind: 'tour', from: pts[0], to: pts[pts.length - 1], via: pts.slice(1, -1), distance: result.route ? result.route.distance : result.res.distance, duration: result.route ? result.route.duration : result.res.travelTime });
    location.href = 'navigation.html?pending=1';
  }

  async function reset() {
    if (!(await GPS.ui.confirm('Réinitialiser la tournée ?', 'Toutes les adresses saisies seront effacées (les tournées enregistrées sont conservées).', 'Réinitialiser'))) return;
    GPS.store.remove(KEY);
    result = null;
    load();
    ['route', 'initial'].forEach((k) => { if (layers[k]) { layers[k].remove(); layers[k] = null; } });
    $('#tour-result').innerHTML = '';
    $('#btn-nav').disabled = true;
    syncOptions(); renderStart(); renderList(); drawMarkers();
  }

  async function saveTour() {
    const name = await GPS.ui.modal({
      title: 'Enregistrer la tournée',
      html: '<label class="field"><span>Nom de la tournée</span><input id="tour-name" class="input" maxlength="60" value="Tournée du ' + new Date().toLocaleDateString('fr-BE') + '"></label>',
      buttons: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', primary: true, value: (w) => w.querySelector('#tour-name').value.trim() }]
    });
    if (!name) return;
    GPS.favorites.saveTour(name, tour);
    GPS.ui.toast('Tournée « ' + name + ' » enregistrée.', 'ok');
  }

  async function bulkAdd() {
    const text = await GPS.ui.modal({
      title: 'Coller une liste d\'adresses',
      html: '<p>Une adresse par ligne. Elles seront géocodées au moment de l\'optimisation.</p><textarea id="bulk" placeholder="Rue de la Loi 16, 1000 Bruxelles&#10;Place Saint-Lambert, 4000 Liège"></textarea>',
      buttons: [{ label: 'Annuler', value: null }, { label: 'Ajouter', primary: true, value: (w) => w.querySelector('#bulk').value }]
    });
    if (!text) return;
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 49);
    tour.stops = tour.stops.filter((s) => s.label.trim() || s.lat != null);
    lines.forEach((l) => tour.stops.push(Object.assign(blankStop(), { label: l })));
    changed(true);
    GPS.ui.toast(lines.length + ' adresse(s) ajoutée(s).', 'ok');
  }

  function syncOptions() {
    const o = tour.options;
    const r = document.querySelector('input[name="objective"][value="' + o.objective + '"]');
    if (r) r.checked = true;
    $('#o-tolls').checked = !!o.avoidTolls;
    $('#o-highways').checked = !!o.avoidHighways;
    $('#o-return').checked = !!o.returnToStart;
    $('#o-depart').value = o.depart || '';
  }

  function bindOptions() {
    $('#tour-opts').addEventListener('change', (e) => {
      const t = e.target;
      if (t.name === 'objective') tour.options.objective = t.value;
      if (t.id === 'o-tolls') tour.options.avoidTolls = t.checked;
      if (t.id === 'o-highways') tour.options.avoidHighways = t.checked;
      if (t.id === 'o-return') tour.options.returnToStart = t.checked;
      if (t.id === 'o-depart') tour.options.depart = t.value;
      invalidate(); save();
    });
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      load();
      // Chargement d'une tournée enregistrée (?tour=id)
      const params = new URLSearchParams(location.search);
      const tid = params.get('tour');
      if (tid) {
        const t = GPS.favorites.tours().find((x) => x.id === tid);
        if (t) { GPS.store.set(KEY, t.tour); load(); GPS.ui.toast('Tournée « ' + t.name + ' » chargée.', 'ok'); }
        history.replaceState(null, '', 'trajet.html');
      }
      syncOptions(); bindOptions();
      renderStart(); renderList();
      drawMarkers(); fitAll();
      $('#btn-add').addEventListener('click', () => {
        const s = blankStop();
        tour.stops.push(s);
        changed(true);
        const inp = $('#in-' + s.id); if (inp) inp.focus();
      });
      $('#btn-bulk').addEventListener('click', bulkAdd);
      $('#btn-optimize').addEventListener('click', optimize);
      $('#btn-nav').addEventListener('click', startNavigation);
      $('#btn-reset').addEventListener('click', reset);
      $('#btn-save').addEventListener('click', saveTour);
      GPS.map.contextActions.unshift(
        { label: 'Définir comme départ (A)', run: async (ll) => { let label = ll.map((v) => v.toFixed(5)).join(', '); try { label = (await GPS.search.reverse(ll[0], ll[1])).label; } catch (e) { /* */ } tour.start = { label, lat: ll[0], lon: ll[1], source: 'carte' }; changed(true); } },
        { label: 'Ajouter comme destination', run: async (ll) => { let label = ll.map((v) => v.toFixed(5)).join(', '); try { label = (await GPS.search.reverse(ll[0], ll[1])).label; } catch (e) { /* */ } const empty = tour.stops.find((s) => !s.label && s.lat == null); const s = empty || blankStop(); Object.assign(s, { label, lat: ll[0], lon: ll[1], source: 'carte' }); if (!empty) tour.stops.push(s); changed(true); } }
      );
    },
    // Accès pour les tests automatisés
    _state: () => ({ tour, result })
  };
})(window.GPS = window.GPS || {});
