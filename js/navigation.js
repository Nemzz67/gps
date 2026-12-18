/* Page Navigation : planification d'itinéraire, alternatives, alertes et guidage pas à pas. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;

  /* ===================== État ===================== */
  let wps = [];            // [{id, label, lat, lon, me:bool}]
  let routes = [];         // [principal, alternatives…]
  let sel = 0;             // itinéraire sélectionné
  let drawn = [];          // calques des tracés
  let wpLayer = null, alertLayer = null;
  let ctx = { country: null, alerts: null, limits: null, traffic: null };
  let nav = null;          // état du guidage
  let calcCtrl = null;

  const newWp = (p) => Object.assign({ id: U.uid(), label: '', lat: null, lon: null, me: false }, p || {});

  /* ===================== Formulaire ===================== */
  function renderWps() {
    const box = $('#wps');
    box.innerHTML = wps.map((w, i) => {
      const kind = i === 0 ? 'start' : i === wps.length - 1 ? 'end' : 'via';
      const ph = kind === 'start' ? 'Départ' : kind === 'end' ? 'Destination' : 'Étape ' + i;
      return '<li class="wp wp--' + kind + '" data-id="' + w.id + '">' +
        '<span class="wp__dot" aria-hidden="true">' + (kind === 'via' ? i : '') + '</span>' +
        '<div class="field wp__field"><label class="sr-only" for="wp-' + w.id + '">' + ph + '</label>' +
        '<input id="wp-' + w.id + '" class="input' + (w.me ? ' input--me' : '') + '" placeholder="' + ph + '" value="' + U.esc(w.me ? 'Ma position' : w.label) + '"></div>' +
        '<button type="button" class="iconbtn" data-act="pick" title="Choisir sur la carte" aria-label="Choisir ' + ph + ' sur la carte">' + GPS.map.icon('target') + '</button>' +
        (kind === 'via' ? '<button type="button" class="iconbtn iconbtn--danger" data-act="del" aria-label="Supprimer l\'étape">×</button>' : '') +
        '</li>';
    }).join('');
    wps.forEach((w) => {
      const li = box.querySelector('[data-id="' + w.id + '"]');
      const input = li.querySelector('input');
      GPS.search.attach(input, {
        onSelect: (it) => { Object.assign(w, { label: it.label, lat: it.lat, lon: it.lon, me: false, country: it.country }); renderWps(); drawWps(); maybeAutoCalc(); },
        onInput: (v) => { w.label = v; w.lat = null; w.lon = null; w.me = false; input.classList.remove('input--me'); }
      });
      if (w.me) input.addEventListener('focus', () => { if (w.me) { input.select(); } });
      li.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        if (b.dataset.act === 'del') { wps = wps.filter((x) => x !== w); renderWps(); drawWps(); }
        if (b.dataset.act === 'pick') {
          const ll = await GPS.map.pick('Touchez la carte pour placer ce point');
          if (!ll) return;
          let label = ll.map((v) => v.toFixed(5)).join(', ');
          try { const r = await GPS.search.reverse(ll[0], ll[1]); label = r.label; w.country = r.country; } catch (err) { /* */ }
          Object.assign(w, { label, lat: ll[0], lon: ll[1], me: false });
          renderWps(); drawWps();
          if (window.innerWidth <= 900) GPS.ui.setSheet('half');
        }
      });
    });
  }

  function drawWps() {
    const map = GPS.map.get();
    if (wpLayer) wpLayer.remove();
    wpLayer = L.layerGroup().addTo(map);
    wps.forEach((w, i) => {
      if (w.lat == null) return;
      const kind = i === 0 ? 'start' : i === wps.length - 1 ? 'end' : 'via';
      L.marker([w.lat, w.lon], { icon: GPS.map.letterIcon(kind === 'via' ? String(i) : kind === 'start' ? 'D' : 'A', { kind }), zIndexOffset: 400 })
        .bindPopup(U.esc(w.label)).addTo(wpLayer);
    });
  }

  function formOptions() {
    const f = $('#route-form');
    const s = GPS.settings;
    const opts = GPS.settings.routeOptions();
    opts.mode = (f.querySelector('input[name="mode"]:checked') || {}).value || s.get('routeMode');
    ['avoidTolls', 'avoidHighways', 'preferHighways', 'avoidFerries'].forEach((k) => { opts[k] = f.querySelector('[name="' + k + '"]').checked; });
    opts.vehicle.type = f.querySelector('[name="vehicleType"]').value;
    return opts;
  }

  function syncForm() {
    const f = $('#route-form');
    const s = GPS.settings.all();
    const r = f.querySelector('input[name="mode"][value="' + s.routeMode + '"]'); if (r) r.checked = true;
    ['avoidTolls', 'avoidHighways', 'preferHighways', 'avoidFerries'].forEach((k) => { f.querySelector('[name="' + k + '"]').checked = !!s[k]; });
    f.querySelector('[name="vehicleType"]').value = s.vehicleType;
    summarizeOpts();
  }

  function summarizeOpts() {
    const o = formOptions();
    const parts = [({ best: 'Meilleur (rapide + court)', fastest: 'Rapide', shortest: 'Court', economic: 'Économique' })[o.mode] || 'Meilleur'];
    if (o.avoidTolls) parts.push('sans péage');
    if (o.avoidHighways) parts.push('sans autoroute');
    if (o.preferHighways) parts.push('autoroutes');
    if (o.avoidFerries) parts.push('sans ferry');
    if (o.vehicle.type !== 'car') parts.push(o.vehicle.type === 'truck' ? 'poids lourd' : 'utilitaire');
    $('#opts-sum').textContent = parts.join(' · ');
  }

  function status(msg, isErr) {
    const el = $('#route-status');
    el.textContent = msg || '';
    el.classList.toggle('is-error', !!isErr);
  }

  let autoCalcPending = false;
  function maybeAutoCalc() {
    if (autoCalcPending) return;
    const ready = wps.length >= 2 && wps.every((w) => w.me || w.lat != null);
    if (ready && wps[wps.length - 1].lat != null) { autoCalcPending = true; setTimeout(() => { autoCalcPending = false; calculate(); }, 50); }
  }

  /* ===================== Calcul ===================== */
  async function resolvePoints() {
    const pts = [];
    for (const w of wps) {
      if (w.me) {
        // Uniquement après un recalcul pendant le guidage (position déjà connue) : jamais de demande ici
        const fix = GPS.geo.last;
        if (!fix) throw new U.ApiError('Indiquez une adresse de départ.');
        w.lat = fix.lat; w.lon = fix.lon; w.heading = fix.heading;
      } else if (w.lat == null) {
        if (!w.label.trim()) throw new U.ApiError(wps.indexOf(w) === wps.length - 1 ? 'Indiquez une destination.' : 'Un point de passage est vide.');
        const r = await GPS.search.resolve(w.label.trim());
        Object.assign(w, { lat: r.lat, lon: r.lon, label: w.label.trim(), country: r.country });
      }
      pts.push([w.lat, w.lon]);
    }
    return pts;
  }

  async function calculate(extra) {
    extra = extra || {};
    if (calcCtrl) calcCtrl.abort();
    calcCtrl = new AbortController();
    const btn = $('#calc');
    btn.disabled = true;
    status('Calcul de l\'itinéraire…');
    $('#route-results').innerHTML = '';
    $('#route-alerts').innerHTML = '';
    try {
      const pts = await resolvePoints();
      drawWps();
      const opts = Object.assign(formOptions(), { alternatives: pts.length === 2, avoid: extra.avoid || [] });
      if (wps[0].me && wps[0].heading != null) opts.heading = wps[0].heading;
      let main;
      if (opts.mode === 'best') {
        // « Meilleur » : on calcule le plus rapide (avec alternatives) ET le plus court, puis on retient le meilleur compromis
        const [fast, short] = await Promise.allSettled([
          GPS.routing.route(pts, Object.assign({}, opts, { mode: 'fastest' }), calcCtrl.signal),
          GPS.routing.route(pts, Object.assign({}, opts, { mode: 'shortest', alternatives: false }), calcCtrl.signal)
        ]);
        if (fast.status === 'rejected' && short.status === 'rejected') throw fast.reason;
        const all = [];
        if (fast.status === 'fulfilled') all.push(fast.value, ...(fast.value.alternatives || []));
        if (short.status === 'fulfilled') all.push(short.value);
        // Le mode « plus court » de Valhalla ignore certaines préférences : on écarte toute variante qui ne les respecte pas
        const ok = all.filter((r) => !(opts.avoidHighways && r.hasHighway) && !(opts.avoidTolls && r.hasToll) && !(opts.avoidFerries && r.hasFerry));
        routes = pickBest(ok.length ? ok : all);
        main = routes[0];
      } else {
        main = await GPS.routing.route(pts, opts, calcCtrl.signal);
        routes = [main].concat(main.alternatives || []);
      }
      sel = 0;
      ctx = { country: wps[0].country || null, alerts: null, limits: null, traffic: null, points: pts, opts };
      drawRoutes();
      renderRoutes();
      renderSteps();
      status(main.warnings.length ? main.warnings.join(' ') : '', main.warnings.length > 0);
      if (!extra.silent) GPS.map.fit(main.coords);
      enrich(main);
      return main;
    } catch (e) {
      if (e.name === 'AbortError') return null;
      console.error(e);
      status(e.message, true);
      if (!extra.silent) GPS.ui.toast('Itinéraire impossible : ' + e.message, 'error');
      return null;
    } finally { btn.disabled = false; }
  }

  // Données complémentaires (pays, alertes, limitations, trafic) — chacune peut échouer sans bloquer
  async function enrich(route) {
    if (!ctx.country) {
      try { ctx.country = (await GPS.search.reverse(route.coords[0][0], route.coords[0][1])).country; } catch (e) { /* inconnu → plafond par défaut */ }
    }
    GPS.routing.lanes(route, ctx.points).then((n) => { if (n && route === routes[sel]) renderSteps(); }).catch((e) => console.warn('Voies indisponibles', e));
    const [al, sl, tr] = await Promise.allSettled([
      GPS.alerts.collect(route, { country: ctx.country }),
      GPS.routing.speedLimits(route),
      GPS.traffic.routeDelay(route.coords.filter((_, i) => i % Math.max(1, Math.floor(route.coords.length / 40)) === 0).concat([route.coords[route.coords.length - 1]]))
    ]);
    if (route !== routes[sel]) return;
    ctx.alerts = al.status === 'fulfilled' ? al.value : { alerts: [], status: { all: { ok: false, error: al.reason && al.reason.message } } };
    ctx.limits = sl.status === 'fulfilled' ? sl.value : { limits: new Int16Array(route.coords.length), available: false };
    ctx.traffic = tr.status === 'fulfilled' ? tr.value : null;
    renderAlerts();
    renderRoutes();
    drawAlerts();
  }

  /* ===================== Rendu itinéraires ===================== */
  function drawRoutes() {
    drawn.forEach((l) => l.remove());
    drawn = [];
    routes.forEach((r, i) => {
      if (i === sel) return;
      drawn.push(GPS.map.drawRoute(r.coords, { alt: true, className: 'route-alt', onClick: () => selectRoute(i) }));
    });
    drawn.push(GPS.map.drawRoute(routes[sel].coords, {}));
  }

  function selectRoute(i) {
    sel = i;
    drawRoutes(); renderRoutes(); renderSteps();
    ctx.alerts = null; ctx.limits = null;
    $('#route-alerts').innerHTML = '';
    enrich(routes[sel]);
  }

  function routeFlags(r) {
    const f = [];
    if (r.hasToll) f.push('<span class="badge badge--warn">Péages</span>');
    if (r.hasHighway) f.push('<span class="badge">Autoroute</span>');
    if (r.hasFerry) f.push('<span class="badge badge--accent">Ferry</span>');
    return f.join(' ');
  }

  /* Classement : 1 km de plus « coûte » 30 s (carburant, usure, risque). Le meilleur score passe en tête.
   * On marque aussi le plus rapide et le plus court pour que le choix reste visible. */
  const KM_SECONDS = 30;
  function pickBest(list) {
    const uniq = [];
    list.forEach((r) => {
      if (!uniq.some((u) => Math.abs(u.distance - r.distance) < Math.max(50, r.distance * 0.005) && Math.abs(u.duration - r.duration) < Math.max(20, r.duration * 0.005))) uniq.push(r);
    });
    const minT = Math.min.apply(null, uniq.map((r) => r.duration));
    const minD = Math.min.apply(null, uniq.map((r) => r.distance));
    uniq.forEach((r) => {
      r.score = r.duration + r.distance / 1000 * KM_SECONDS;
      r.tags = { fastest: r.duration === minT, shortest: r.distance === minD };
    });
    uniq.sort((a, b) => a.score - b.score);
    uniq[0].tags.best = true;
    return uniq.slice(0, 4);
  }

  function renderRoutes() {
    const box = $('#route-results');
    if (!routes.length) { box.innerHTML = ''; return; }
    const fastest = Math.min.apply(null, routes.map((r) => r.duration));
    box.innerHTML = '<div class="rcards">' + routes.map((r, i) => {
      const eta = new Date(Date.now() + r.duration * 1000);
      const tr = i === sel && ctx.traffic;
      return '<button class="rcard' + (i === sel ? ' is-sel' : '') + '" data-i="' + i + '" aria-pressed="' + (i === sel) + '">' +
        '<div class="rcard__time">' + U.fmtDur(r.duration) + (tr && tr.trafficDelay > 60 ? ' <span class="badge badge--danger">+' + U.fmtDur(tr.trafficDelay) + ' trafic</span>' : '') + '</div>' +
        '<div class="rcard__sub">' + U.fmtDist(r.distance) + ' · arrivée ' + U.fmtClock(eta) + (r.duration > fastest + 30 ? ' · +' + U.fmtDur(r.duration - fastest) : '') + '</div>' +
        '<div class="rcard__flags">' + (r.tags
          ? (r.tags.best ? '<span class="badge badge--ok">★ Meilleur choix</span> ' : '') + (r.tags.fastest ? '<span class="badge badge--info">⚡ Le plus rapide</span> ' : '') + (r.tags.shortest ? '<span class="badge badge--info">📏 Le plus court</span> ' : '') + (!r.tags.best && !r.tags.fastest && !r.tags.shortest ? '<span class="badge">Alternative</span> ' : '')
          : (i === 0 ? '<span class="badge badge--ok">Recommandé</span> ' : '<span class="badge">Alternative ' + i + '</span> ')) + routeFlags(r) + '</div>' +
        '</button>';
    }).join('') + '</div>' +
      '<div class="rmeta">' +
      '<span>Carburant estimé : ' + GPS.routing.fuelCost(routes[sel].distance).toFixed(2).replace('.', ',') + ' €</span>' +
      '<span>Source : ' + U.esc(routes[sel].provider) + '</span>' +
      '<span>' + (ctx.traffic ? 'Trafic : ' + (ctx.traffic.trafficDelay > 60 ? 'retard estimé ' + U.fmtDur(ctx.traffic.trafficDelay) : 'fluide') + ' (TomTom, ' + U.fmtClock(ctx.traffic.updatedAt || Date.now()) + ')' : 'Trafic temps réel non connecté : durée sans trafic') + '</span>' +
      (ctx.limits ? '<span>Limitations de vitesse : ' + (ctx.limits.available ? 'disponibles (OpenStreetMap)' : 'non disponibles') + '</span>' : '') +
      '</div>' +
      '<div class="ractions">' +
      '<button class="btn btn--ok btn--lg" id="go">▶ Démarrer le guidage</button>' +
      (GPS.geo.enabled() ? '' : '<p class="note">Le guidage suit votre voiture : il a besoin de la localisation, actuellement désactivée (<a href="position.html">onglet Position</a>). La démo fonctionne sans.</p>') +
      '<div class="tour__row"><button class="btn btn--ghost btn--sm" id="sim">Démo (simulation)</button><button class="btn btn--ghost btn--sm" id="save-route">Enregistrer</button></div>' +
      '</div>';
    U.$$('.rcard', box).forEach((b) => b.addEventListener('click', () => selectRoute(+b.dataset.i)));
    $('#go').addEventListener('click', () => {
      if (!GPS.geo.enabled()) {
        GPS.ui.toast('Localisation désactivée : le guidage ne peut pas suivre votre voiture. Activez-la dans l\'onglet Position si vous le souhaitez.', 'info', { duration: 7000, action: { label: 'Onglet Position', run: () => { location.href = 'position.html'; } } });
        return;
      }
      startGuidance(false);
    });
    $('#sim').addEventListener('click', () => startGuidance(true));
    $('#save-route').addEventListener('click', () => {
      GPS.favorites.saveRoute({ from: pick(wps[0]), to: pick(wps[wps.length - 1]), via: wps.slice(1, -1).map(pick), distance: routes[sel].distance, duration: routes[sel].duration, options: ctx.opts });
      GPS.ui.toast('Trajet enregistré dans vos favoris.', 'ok');
    });
  }
  const pick = (w) => ({ label: w.me ? 'Ma position' : w.label, lat: w.lat, lon: w.lon });

  function maneuverIcon(type) {
    return '<span class="mnv mnv--' + type + '" aria-hidden="true"></span>';
  }

  // Flèches de voies : voie conseillée en surbrillance
  const LANE_ROT = { left: -90, 'sharp left': -135, 'slight left': -45, straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: -180, merge_to_left: -30, merge_to_right: 30, none: 0 };
  function lanesHtml(lanes, small) {
    if (!lanes) return '';
    return '<div class="lanes' + (small ? ' lanes--sm' : '') + '" role="img" aria-label="' + U.esc(laneAdvice(lanes) || 'Voies') + '">' + lanes.map((l) =>
      '<span class="lane' + (l.valid ? ' lane--ok' : '') + '">' + l.ind.map((i) => '<i class="lane__arrow" style="--r:' + (LANE_ROT[i] || 0) + 'deg"></i>').join('') + '</span>').join('') + '</div>';
  }
  function laneAdvice(lanes) {
    if (!lanes) return '';
    const n = lanes.length, ok = lanes.map((l, i) => (l.valid ? i : -1)).filter((i) => i >= 0);
    if (!ok.length || ok.length === n) return '';
    if (ok.length === 1) {
      const i = ok[0];
      if (i === 0) return 'Placez-vous sur la voie de gauche';
      if (i === n - 1) return 'Placez-vous sur la voie de droite';
      return 'Placez-vous sur la ' + (i + 1) + (i === 0 ? 're' : 'e') + ' voie en partant de la gauche';
    }
    if (ok[ok.length - 1] === n - 1 && ok[0] > 0) return 'Placez-vous sur les ' + ok.length + ' voies de droite';
    if (ok[0] === 0 && ok[ok.length - 1] < n - 1) return 'Placez-vous sur les ' + ok.length + ' voies de gauche';
    return 'Placez-vous sur les voies du milieu';
  }
  // Panneau de direction façon signalisation (sortie, numéro de route, destinations)
  function signHtml(m) {
    if (!(m.exit || m.branch || m.toward || m.exitName)) return '';
    const hw = /exit|ramp|keep|merge/.test(m.type) || m.highway;
    return '<div class="signpost' + (hw ? ' signpost--hw' : '') + '">' +
      (m.exit ? '<span class="signpost__exit">SORTIE ' + U.esc(m.exit) + '</span>' : '') +
      (m.branch ? '<span class="signpost__ref">' + U.esc(m.branch) + '</span>' : '') +
      '<span class="signpost__to">' + (m.toward ? '→ ' + U.esc(m.toward) : U.esc(m.exitName || '')) + '</span></div>';
  }
  function roadName(m) {
    if (m.type === 'roundabout' || m.type === 'roundabout-exit') return m.roundaboutExit ? 'Rond-point : ' + m.roundaboutExit + (m.roundaboutExit === 1 ? 're' : 'e') + ' sortie' : 'Rond-point';
    if (m.type === 'arrive') return 'Destination';
    if (m.exit) return 'Sortie ' + m.exit;
    const st = m.streets && m.streets[0];
    return st || (m.branch ? m.branch : '');
  }

  function renderSteps() {
    const r = routes[sel];
    $('#route-steps-box').hidden = false;
    $('#route-steps').innerHTML = r.maneuvers.map((m, i) =>
      '<li class="step" data-i="' + i + '">' + maneuverIcon(m.type) + '<div class="step__body"><div>' + U.esc(m.instruction) + '</div>' +
      signHtml(m) + lanesHtml(m.lanes, true) +
      '<div class="step__sub">' + (m.distance > 0 ? U.fmtDist(m.distance) : '') + (m.roundaboutExit ? ' · ' + m.roundaboutExit + (m.roundaboutExit === 1 ? 're' : 'e') + ' sortie du rond-point' : '') + (m.toll ? ' · péage' : '') + '</div></div></li>').join('');
    $('#route-steps').onclick = (e) => {
      const li = e.target.closest('[data-i]');
      if (!li) return;
      const m = r.maneuvers[+li.dataset.i];
      GPS.map.get().flyTo(r.coords[Math.min(m.shapeIndex, r.coords.length - 1)], 17, { duration: 0.6 });
    };
  }

  /* ===================== Alertes ===================== */
  function renderAlerts() {
    const box = $('#route-alerts');
    const a = ctx.alerts;
    if (!a) return;
    const st = a.status || {};
    const srcLine = Object.keys(st).map((k) => ({ reports: 'signalements', cameras: 'contrôles', weather: 'météo', traffic: 'trafic' }[k] || k) + (st[k].ok ? ' ✓' : ' indisponible')).join(' · ');
    const blocking = GPS.alerts.blocking(a.alerts);
    box.innerHTML = '<section class="block"><div class="block__row"><h2 class="block__title">Alertes sur le parcours (' + a.alerts.length + ')</h2></div>' +
      (blocking.length ? '<div class="card card--error"><strong>' + blocking.length + ' obstacle(s) bloquant(s) sur le parcours.</strong><div class="card__actions"><button class="btn btn--sm btn--danger" id="detour">Chercher un itinéraire alternatif</button></div></div>' : '') +
      (a.alerts.length ? '<div class="list">' + a.alerts.map((x) =>
        '<div class="item alert-item sevb--' + x.severity + '" data-along="' + x.along + '"><span class="item__icon">' + x.icon + '</span><div class="item__body"><div class="item__title">' + U.esc(x.label) + '</div>' +
        '<div class="item__sub">' + U.esc(x.source) + (x.updatedAt ? ' · ' + U.fmtAgo(x.updatedAt) : '') + (x.uncertain ? ' · <em>à confirmer</em>' : '') + '</div></div><span class="item__meta">à ' + U.fmtDist(x.along) + '</span></div>').join('') + '</div>'
        : '<p class="empty">Aucune alerte connue sur ce parcours.</p>') +
      '<p class="note">Contrôles de vitesse : ' + ({ off: 'désactivés', zone: 'zones de danger uniquement', precise: 'radars fixes (OSM)' })[a.cameraMode] + (a.country ? ' (pays : ' + a.country.toUpperCase() + ')' : '') + '. Sources : ' + srcLine + '. Mis à jour ' + U.fmtClock(a.fetchedAt) + '.</p></section>';
    const d = $('#detour');
    if (d) d.addEventListener('click', () => detour(blocking));
    U.$$('.alert-item', box).forEach((el) => el.addEventListener('click', () => {
      const along = +el.dataset.along, r = routes[sel];
      let i = 0; while (i < r.cum.length - 1 && r.cum[i] < along) i++;
      GPS.map.get().flyTo(r.coords[i], 16);
    }));
  }

  function drawAlerts() {
    const map = GPS.map.get();
    if (alertLayer) alertLayer.remove();
    alertLayer = L.layerGroup().addTo(map);
    if (!ctx.alerts) return;
    const r = routes[sel];
    ctx.alerts.alerts.forEach((a) => {
      if (a.hideMarker) {
        // zone de danger : surlignage d'un tronçon, sans point précis
        const seg = r.coords.filter((_, i) => r.cum[i] >= a.along && r.cum[i] <= a.zoneEnd);
        if (seg.length > 1) L.polyline(seg, { color: '#ffb020', weight: 12, opacity: 0.45, interactive: true }).bindTooltip('Zone de danger').addTo(alertLayer);
        return;
      }
      if (a.lat == null) return;
      L.marker([a.lat, a.lon], { icon: GPS.map.emojiIcon(a.icon, { kind: 'alert' }), zIndexOffset: 450 })
        .bindPopup('<strong>' + U.esc(a.label) + '</strong><div class="muted">' + U.esc(a.source) + '</div>' + (a.updatedAt ? '<div class="muted">Mis à jour ' + U.fmtAgo(a.updatedAt) + '</div>' : '') + (a.uncertain ? '<div class="muted"><em>Information non confirmée</em></div>' : '')).addTo(alertLayer);
    });
  }

  async function detour(blocking) {
    const avoid = blocking.filter((b) => b.lat != null).map((b) => ({ lat: b.lat, lon: b.lon, radius: 80 }));
    GPS.ui.toast('Recherche d\'un itinéraire évitant ' + avoid.length + ' obstacle(s)…', 'info');
    const r = await calculate({ avoid, silent: !!nav });
    if (r) GPS.ui.toast('Itinéraire alternatif calculé.', 'ok');
    if (r && nav) restartGuidance();
  }

  /* ===================== Guidage ===================== */
  function legEnds(r) {
    // distance cumulée de fin de chaque tronçon (points de passage)
    const ends = [];
    r.maneuvers.forEach((m) => { if (m.type === 'arrive') ends.push(r.cum[Math.min(m.shapeIndex, r.cum.length - 1)]); });
    return ends;
  }

  function startGuidance(simulate) {
    const r = routes[sel];
    if (!r) return;
    if (r.providerKey !== 'valhalla' && r.providerKey !== 'osrm') return;
    nav = {
      route: r, simulate, idx: 0, along: 0, off: 0, lastSpoken: {}, overview: false, rerouting: false,
      tracker: GPS.alerts.tracker(ctx.alerts ? ctx.alerts.alerts : [], { onApproach: onAlert, onNear: () => {} }),
      legEnds: legEnds(r), legReached: 0, lastLimit: 0, overspeedAt: 0, startedAt: Date.now()
    };
    drawn.forEach((l) => l.remove());
    drawn = [];
    guideLayers(r);
    document.documentElement.classList.add('is-guiding');
    $('#guide').hidden = false;
    $('#g-sim').hidden = !simulate;
    $('#g-mute').textContent = GPS.voice.muted ? '🔇' : '🔊';
    GPS.ui.keepAwake(true);
    GPS.map.invalidate();
    const first = r.maneuvers[0];
    GPS.voice.say((simulate ? 'Simulation. ' : '') + (first ? first.verbalPre : 'C\'est parti.'), { interrupt: true });
    GPS.favorites.addHistory({ kind: 'route', from: pick(wps[0]), to: pick(wps[wps.length - 1]), via: wps.slice(1, -1).map(pick), distance: r.distance, duration: r.duration });
    if (simulate) { GPS.geo.listen(onFix); runSimulation(); }
    else GPS.geo.watch(onFix).then((ok) => { if (!ok) stopGuidance(); });
    updateBanner();
  }

  function restartGuidance() {
    if (!nav) return;
    const sim = nav.simulate;
    const keep = { simPos: nav.simAlong != null ? null : null };
    stopSimulation();
    nav.route = routes[sel];
    guideLayers(nav.route);
    nav.idx = 0; nav.along = 0; nav.off = 0; nav.lastSpoken = {}; nav.legEnds = legEnds(nav.route); nav.legReached = 0;
    nav.tracker = GPS.alerts.tracker(ctx.alerts ? ctx.alerts.alerts : [], { onApproach: onAlert, onNear: () => {} });
    if (sim) runSimulation(keep);
  }

  function stopGuidance() {
    if (!nav) return;
    stopSimulation();
    if (!nav.simulate) GPS.geo.stop(); else GPS.geo.off(onFix);
    nav = null;
    clearGuideLayers();
    document.documentElement.classList.remove('is-guiding');
    $('#guide').hidden = true;
    GPS.ui.keepAwake(false);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    GPS.map.invalidate();
    if (routes[sel]) { drawRoutes(); GPS.map.fit(routes[sel].coords); }
  }

  /* ---------- Tracé pendant le guidage : parcouru (gris), restant (bleu épais), flèche de manœuvre ---------- */
  let gl = null;
  function clearGuideLayers() { if (gl) { gl.group.remove(); gl = null; } }
  function guideLayers(r) {
    clearGuideLayers();
    const map = GPS.map.get();
    const group = L.layerGroup().addTo(map);
    gl = {
      group,
      done: L.polyline([], { color: '#8a96aa', weight: 9, opacity: 0.85, lineJoin: 'round', interactive: false }).addTo(group),
      casing: L.polyline(r.coords, { color: '#082a63', weight: 16, opacity: 0.95, lineJoin: 'round', interactive: false }).addTo(group),
      todo: L.polyline(r.coords, { color: '#2f7bff', weight: 11, opacity: 1, lineJoin: 'round', interactive: false }).addTo(group),
      arrowCase: L.polyline([], { color: '#082a63', weight: 15, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group),
      arrow: L.polyline([], { color: '#ffffff', weight: 8, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group),
      chev: GPS.map.chevrons(r.coords, group, { spacing: 110 }),
      head: null, man: -1
    };
  }
  // Portion du tracé entre deux distances cumulées, extrémités interpolées (les sommets peuvent être espacés sur autoroute)
  function pointAt(r, d) {
    const c = r.cum, n = c.length;
    if (d <= 0) return r.coords[0];
    if (d >= c[n - 1]) return r.coords[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c[mid] <= d) lo = mid; else hi = mid; }
    const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1), a = r.coords[lo], b = r.coords[hi];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  function sliceAlong(r, from, to) {
    from = Math.max(0, from); to = Math.min(r.cum[r.cum.length - 1], to);
    const out = [pointAt(r, from)];
    for (let i = 0; i < r.coords.length; i++) if (r.cum[i] > from && r.cum[i] < to) out.push(r.coords[i]);
    out.push(pointAt(r, to));
    return out;
  }
  function updateGuideLayers(r, snapPoint, manIdx) {
    if (!gl) return;
    const i = nav.idx;
    gl.done.setLatLngs(r.coords.slice(0, i + 1).concat([snapPoint]));
    const rest = [snapPoint].concat(r.coords.slice(i + 1));
    gl.todo.setLatLngs(rest); gl.casing.setLatLngs(rest);
    if (manIdx === gl.man) return;
    gl.man = manIdx;
    const m = r.maneuvers[manIdx];
    if (gl.head) { gl.head.remove(); gl.head = null; }
    if (!m || m.type === 'arrive' || m.type === 'depart') { gl.arrow.setLatLngs([]); gl.arrowCase.setLatLngs([]); return; }
    const at = r.cum[Math.min(m.shapeIndex, r.cum.length - 1)];
    const seg = sliceAlong(r, at - 45, at + (m.type.startsWith('roundabout') ? 80 : 40));
    if (seg.length < 2) { gl.arrow.setLatLngs([]); gl.arrowCase.setLatLngs([]); return; }
    gl.arrow.setLatLngs(seg); gl.arrowCase.setLatLngs(seg);
    const a = seg[seg.length - 2], b = seg[seg.length - 1];
    gl.head = L.marker(b, { icon: L.divIcon({ className: 'mhead-wrap', html: '<div class="mhead" style="--r:' + U.bearing(a, b) + 'deg"></div>', iconSize: [30, 30], iconAnchor: [15, 15] }), interactive: false, zIndexOffset: 900 }).addTo(gl.group);
  }

  // Caméra : zoom plus serré à l'approche d'un carrefour ; le véhicule reste dans la zone visible
  // (entre les panneaux du haut et la barre du bas), décalé pour montrer la route devant lui.
  function followCamera(p, heading, distToMan, speed) {
    const map = GPS.map.get();
    let z = speed > 25 ? 15 : 16;
    if (distToMan < 600) z = 17;
    if (distToMan < 250) z = 18;
    const mr = map.getContainer().getBoundingClientRect();
    const top = $('.guide__top'), bot = $('.guide__bottom');
    let y0 = 0, y1 = mr.height, x0 = 0;
    if (top) { const r = top.getBoundingClientRect(); y0 = Math.max(0, r.bottom - mr.top + 10); if (mr.width > 900) { y0 = 0; x0 = Math.max(0, r.right - mr.left); } }
    if (bot) { const r = bot.getBoundingClientRect(); y1 = Math.min(mr.height, r.top - mr.top - 10); }
    if (y1 - y0 < 120) { y0 = 0; y1 = mr.height; }
    const h = (heading || 0) * Math.PI / 180;
    const cx = (x0 + mr.width) / 2, cy = (y0 + y1) / 2;
    const ax = (mr.width - x0) * 0.2, ay = (y1 - y0) * 0.25;
    const vehicle = L.point(cx - Math.sin(h) * ax, cy + Math.cos(h) * ay);
    const mapCenter = L.point(mr.width / 2, mr.height / 2);
    const center = map.unproject(map.project(p, z).subtract(vehicle.subtract(mapCenter)), z);
    map.setView(center, z, { animate: true, duration: 0.6 });
  }

  function onFix(fix) {
    if (!nav || nav.rerouting) return;
    const r = nav.route;
    const p = [fix.lat, fix.lon];
    // Recherche dans une fenêtre autour de la dernière position connue, puis globale si besoin
    let s = U.snapToLine(p, r.coords, r.cum, nav.idx - 5, nav.idx + 400);
    if (s.dist > 60) { const g = U.snapToLine(p, r.coords, r.cum, 0, r.coords.length - 1); if (g.dist < s.dist) s = g; }
    const acc = fix.accuracy || 20;
    const tol = Math.max(35, Math.min(acc * 1.5, 120));
    if (s.dist > tol && acc < 80) nav.off++; else nav.off = 0;

    if (nav.off >= 3) {
      if (GPS.settings.get('autoReroute')) reroute(fix);
      else setAlert('Vous avez quitté l\'itinéraire.', 2);
      return;
    }
    if (s.along >= nav.along - 30 || s.dist < 15) { nav.idx = s.index; nav.along = s.along; }
    nav.speed = fix.speed;

    // Suivi caméra + tracé
    const shown = s.dist < 25 ? s.point : p;
    const kMan = currentManeuver(r, nav.idx) + 1;
    const nm = r.maneuvers[Math.min(kMan, r.maneuvers.length - 1)];
    const distMan = r.cum[Math.min(nm.shapeIndex, r.cum.length - 1)] - nav.along;
    updateGuideLayers(r, shown, Math.min(kMan, r.maneuvers.length - 1));
    if (!nav.overview) followCamera(shown, fix.heading, distMan, fix.speed || 0);

    // Étapes atteintes
    while (nav.legReached < nav.legEnds.length - 1 && nav.along >= nav.legEnds[nav.legReached] - 30) {
      nav.legReached++;
      GPS.voice.say('Vous avez atteint l\'étape ' + nav.legReached + '.', { interrupt: true });
      GPS.voice.beep('info');
    }
    // Arrivée
    const total = r.cum[r.cum.length - 1];
    if (total - nav.along < 25) {
      GPS.voice.say('Vous êtes arrivé à destination.', { interrupt: true });
      GPS.ui.toast('Vous êtes arrivé à destination.', 'ok');
      stopGuidance();
      return;
    }
    // Limitation de vitesse
    const limit = ctx.limits && ctx.limits.limits ? ctx.limits.limits[Math.min(nav.idx + 1, r.coords.length - 1)] : 0;
    speedWidgets(fix, limit);
    // Alertes
    const next = nav.tracker.update(nav.along, fix.speed);
    if (next && next.distance < 3000) setAlert(next.icon + ' ' + GPS.alerts.describe(next, next.distance), next.severity);
    else setAlert(null);
    updateBanner(fix);
  }

  function speedWidgets(fix, limit) {
    const units = GPS.settings.get('units');
    const kmh = fix.speed != null ? fix.speed * 3.6 : null;
    $('#g-speed-v').textContent = kmh != null ? U.fmtSpeed(kmh, units) : '—';
    $('#g-speed-u').textContent = units === 'mi' ? 'mph' : 'km/h';
    const box = $('#g-limit');
    const enabled = GPS.settings.get('alertCategories').speedlimit !== false;
    box.hidden = !(limit > 0 && enabled);
    if (limit > 0 && enabled) {
      $('#g-limit-v').textContent = U.fmtSpeed(limit, units);
      if (nav.lastLimit && limit !== nav.lastLimit) { GPS.voice.beep('info'); }
      nav.lastLimit = limit;
      const over = kmh != null && kmh > limit + (+GPS.settings.get('speedTolerance') || 0);
      $('#g-speed').classList.toggle('is-over', over);
      if (over && Date.now() - nav.overspeedAt > 15000) { nav.overspeedAt = Date.now(); GPS.voice.beep('speed'); }
    } else $('#g-speed').classList.remove('is-over');
  }

  function currentManeuver(r, idx) {
    let k = 0;
    for (let i = 0; i < r.maneuvers.length; i++) { if (r.maneuvers[i].shapeIndex <= idx) k = i; else break; }
    return k;
  }

  function updateBanner(fix) {
    if (!nav) return;
    const r = nav.route;
    const k = currentManeuver(r, nav.idx);
    const next = r.maneuvers[k + 1] || r.maneuvers[k];
    const nextAt = r.cum[Math.min(next.shapeIndex, r.cum.length - 1)];
    const dist = Math.max(0, nextAt - nav.along);
    $('#g-icon').innerHTML = maneuverIcon(next.type) + (next.roundaboutExit ? '<span class="mnv__exit">' + next.roundaboutExit + '</span>' : '');
    $('#g-dist').textContent = U.fmtDist(dist);
    $('#g-road').textContent = roadName(next);
    $('#g-instr').textContent = next.instruction;
    const sign = signHtml(next), lanes = lanesHtml(next.lanes);
    $('#g-sign').hidden = !sign; $('#g-sign').innerHTML = sign;
    $('#g-lanes').hidden = !(lanes && dist < 1500); $('#g-lanes').innerHTML = lanes + (next.lanes ? '<div class="lanes__txt">' + U.esc(laneAdvice(next.lanes)) + '</div>' : '');
    // Barre d'approche : se remplit sur les 800 derniers mètres
    $('#g-bar').style.width = Math.max(0, Math.min(100, (1 - dist / 800) * 100)) + '%';
    $('#g-next').classList.toggle('is-close', dist < 150);
    const curM = r.maneuvers[k];
    $('#g-street').textContent = (curM && curM.streets && curM.streets[0]) || (curM && curM.beginStreets && curM.beginStreets[0]) || '';
    const then = r.maneuvers[k + 2];
    const thenBox = $('#g-then');
    if (then && r.cum[Math.min(then.shapeIndex, r.cum.length - 1)] - nextAt < 200) { thenBox.hidden = false; thenBox.innerHTML = 'Puis ' + maneuverIcon(then.type); }
    else thenBox.hidden = true;

    // Temps restant (au prorata de la manœuvre en cours)
    const cur = r.maneuvers[k];
    const curStart = r.cum[Math.min(cur.shapeIndex, r.cum.length - 1)];
    const frac = cur.distance > 0 ? Math.min(1, Math.max(0, (nav.along - curStart) / cur.distance)) : 1;
    let left = cur.duration * (1 - frac);
    for (let i = k + 1; i < r.maneuvers.length; i++) left += r.maneuvers[i].duration;
    if (ctx.traffic && ctx.traffic.trafficDelay) left += ctx.traffic.trafficDelay * (1 - nav.along / r.distance);
    $('#g-eta').textContent = U.fmtClock(Date.now() + left * 1000);
    $('#g-left').textContent = U.fmtDur(left);
    $('#g-km').textContent = U.fmtDist(r.cum[r.cum.length - 1] - nav.along);

    // Annonces vocales à des distances adaptées à la vitesse
    const v = (fix && fix.speed) || 14;
    const far = v > 22 ? 1500 : v > 14 ? 700 : 350;
    const near = Math.max(50, v * 7);
    const key = k + 1;
    const adv = laneAdvice(next.lanes);
    if (dist < far && dist > near * 2 && !nav.lastSpoken[key + 'f']) { nav.lastSpoken[key + 'f'] = 1; GPS.voice.say('Dans ' + U.fmtDist(dist).replace(' m', ' mètres').replace(' km', ' kilomètres') + ', ' + lowerFirst(next.verbalAlert) + (adv ? '. ' + adv + '.' : '')); }
    if (dist <= near && !nav.lastSpoken[key + 'n']) { nav.lastSpoken[key + 'n'] = 1; GPS.voice.say(next.verbalPre, { interrupt: true }); }
  }
  const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : '');

  function setAlert(text, severity) {
    const el = $('#g-alert');
    if (!text) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = text;
    el.className = 'guide__alert sevb--' + (severity || 1);
  }

  function onAlert(a, dist) {
    GPS.voice.beep(a.severity >= 3 ? 'danger' : a.severity === 2 ? 'warn' : 'info');
    GPS.voice.say(GPS.alerts.describe(a, dist).replace(/ — .*$/, '') + '.');
    if (a.blocking) {
      GPS.ui.toast(a.label + ' sur votre itinéraire.', 'warn', { duration: 12000, action: { label: 'Itinéraire alternatif', run: () => detour([a]) } });
    }
  }

  async function reroute(fix) {
    if (!nav || nav.rerouting) return;
    nav.rerouting = true;
    setAlert('Recalcul de l\'itinéraire…', 1);
    GPS.voice.say('Recalcul de l\'itinéraire.', { interrupt: true });
    // Points restants : position actuelle + étapes non atteintes
    const remaining = wps.slice(nav.legReached + 1);
    wps = [newWp({ me: true, label: 'Ma position', lat: fix.lat, lon: fix.lon, heading: fix.heading })].concat(remaining);
    wps[0].me = false; wps[0].label = 'Position actuelle';
    renderWps();
    const r = await calculate({ silent: true });
    if (nav) nav.rerouting = false;
    if (r && nav) { restartGuidance(); setAlert(null); }
    else if (nav) { nav.off = 0; setAlert('Recalcul impossible, nouvel essai bientôt.', 2); }
  }

  /* ---------- Simulation (démonstration, signalée à l'écran) ---------- */
  let simTimer = null;
  function runSimulation() {
    const r = nav.route;
    let along = 0, last = Date.now();
    const factor = 4; // accéléré ×4
    nav.simJump = (m) => { along = m; nav.idx = 0; nav.along = 0; };
    stopSimulation();
    simTimer = setInterval(() => {
      if (!nav) return stopSimulation();
      const now = Date.now(); const dt = (now - last) / 1000; last = now;
      const k = currentManeuver(r, nav.idx);
      const m = r.maneuvers[k];
      const speed = m && m.duration > 0 ? Math.min(36, Math.max(5, m.distance / m.duration)) : 12;
      along += speed * dt * factor;
      const total = r.cum[r.cum.length - 1];
      if (along > total) along = total;
      let i = nav.idx; while (i < r.cum.length - 2 && r.cum[i + 1] < along) i++;
      const segLen = r.cum[i + 1] - r.cum[i] || 1;
      const t = (along - r.cum[i]) / segLen;
      const a = r.coords[i], b = r.coords[i + 1] || a;
      GPS.geo.inject({ lat: a[0] + (b[0] - a[0]) * t, lon: a[1] + (b[1] - a[1]) * t, accuracy: 5, heading: U.bearing(a, b), speed, time: now });
    }, 1000);
  }
  function stopSimulation() { if (simTimer) clearInterval(simTimer); simTimer = null; }

  /* ---------- Signalement rapide pendant la conduite ---------- */
  function quickReport() {
    const sheet = $('#report-sheet');
    const cats = GPS.config.reportCategories;
    sheet.hidden = false;
    sheet.innerHTML = '<div class="report-sheet__card" role="dialog" aria-label="Signaler"><h2>Signaler à votre position</h2><div class="rgrid">' +
      Object.keys(cats).map((k) => '<button class="rgrid__btn" data-cat="' + k + '"><span>' + cats[k].icon + '</span>' + U.esc(cats[k].label) + '</button>').join('') +
      '</div><button class="btn btn--ghost btn--block" id="rs-cancel">Annuler</button></div>';
    $('#rs-cancel').addEventListener('click', () => { sheet.hidden = true; });
    sheet.querySelector('.rgrid').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      const fix = GPS.geo.last;
      sheet.hidden = true;
      if (!fix) return GPS.ui.toast('Position indisponible.', 'error');
      if (fix.simulated) return GPS.ui.toast('Signalement impossible en simulation : la position n\'est pas réelle.', 'warn');
      try {
        await GPS.incidents.create({ category: b.dataset.cat, lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy, positionSource: 'gps' });
        GPS.ui.toast('Merci ! Signalement envoyé (' + GPS.incidents.modeLabel() + ').', 'ok');
      } catch (err) { GPS.ui.toast(err.message, 'error'); }
    });
  }

  /* ===================== Initialisation ===================== */
  function parsePoint(s) {
    if (!s) return null;
    const [lat, lon, ...rest] = s.split(',');
    if (isNaN(+lat) || isNaN(+lon)) return null;
    return newWp({ lat: +lat, lon: +lon, label: rest.length ? decodeURIComponent(rest.join(',')) : (+lat).toFixed(5) + ', ' + (+lon).toFixed(5) });
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      const q = new URLSearchParams(location.search);
      const pending = q.get('pending') && GPS.store.get('nav.pending');
      if (pending && pending.points && pending.points.length >= 2) {
        wps = pending.points.map((p) => newWp(p));
        GPS.store.remove('nav.pending');
      } else {
        const from = parsePoint(q.get('from'));
        const to = parsePoint(q.get('to'));
        const via = q.getAll('via').map(parsePoint).filter(Boolean);
        // Départ à saisir : la position n'est jamais demandée pour calculer un itinéraire
        wps = [from || newWp()].concat(via, [to || newWp()]);
      }
      history.replaceState(null, '', 'navigation.html');
      syncForm();
      if (pending && pending.options) {
        const f = $('#route-form');
        const r = f.querySelector('input[name="mode"][value="' + pending.options.mode + '"]'); if (r) r.checked = true;
        f.querySelector('[name="avoidTolls"]').checked = !!pending.options.avoidTolls;
        f.querySelector('[name="avoidHighways"]').checked = !!pending.options.avoidHighways;
        summarizeOpts();
      }
      renderWps(); drawWps();
      $('#route-opts').addEventListener('change', summarizeOpts);
      $('#add-via').addEventListener('click', () => {
        if (wps.length >= GPS.config.routing.maxRouteLocations * 2) return GPS.ui.toast('Trop d\'étapes : utilisez l\'onglet TRAJET pour les tournées.', 'warn');
        wps.splice(wps.length - 1, 0, newWp()); renderWps();
        const ins = U.$$('#wps input'); ins[ins.length - 2].focus();
      });
      $('#swap').addEventListener('click', () => { wps.reverse(); renderWps(); drawWps(); });
      $('#route-form').addEventListener('submit', (e) => { e.preventDefault(); calculate(); });
      $('#g-stop').addEventListener('click', stopGuidance);
      $('#g-mute').addEventListener('click', () => { GPS.voice.setMuted(!GPS.voice.muted); $('#g-mute').textContent = GPS.voice.muted ? '🔇' : '🔊'; });
      $('#g-over').addEventListener('click', () => { if (!nav) return; nav.overview = !nav.overview; if (nav.overview) GPS.map.fit(nav.route.coords); });
      $('#g-report').addEventListener('click', quickReport);
      GPS.map.get().on('dragstart', () => { if (nav) nav.overview = true; });
      GPS.map.contextActions.unshift({ label: 'Aller ici', run: (ll) => { wps[wps.length - 1] = newWp({ lat: ll[0], lon: ll[1], label: ll.map((v) => v.toFixed(5)).join(', ') }); renderWps(); drawWps(); calculate(); } });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav) stopGuidance(); });
      // Calcul automatique si départ et arrivée sont connus
      if (wps[wps.length - 1].lat != null && (wps[0].lat != null || (wps[0].me && GPS.store.get('geo.enabled')))) calculate();
      else if (wps[wps.length - 1].lat != null) {
        status('Indiquez le départ ou autorisez la localisation, puis « Calculer ».');
      }
    },
    _state: () => ({ wps, routes, sel, ctx, nav, gl })
  };
})(window.GPS = window.GPS || {});
