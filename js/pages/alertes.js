/* Page Alertes : liste des événements autour de soi, signalement communautaire. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;
  let filter = 'all';
  let reportPos = null; // {lat, lon, source:'gps'|'map', accuracy}
  let reportMarker = null;

  async function refresh() {
    const map = GPS.map.get();
    const box = $('#alert-list');
    box.innerHTML = '<p class="empty">Chargement…</p>';
    const bounds = map.getBounds().pad(0.2);
    const center = GPS.geo.last ? [GPS.geo.last.lat, GPS.geo.last.lon] : [map.getCenter().lat, map.getCenter().lng];
    $('#around-label').textContent = GPS.geo.last ? 'vous' : 'la zone affichée';
    const items = [];
    const errors = [];
    try {
      (await GPS.incidents.render(bounds)).forEach((r) => {
        const c = GPS.config.reportCategories[r.category] || GPS.config.reportCategories.other;
        items.push({ kind: 'report', cat: r.category, icon: c.icon, title: c.label, sub: (r.description ? r.description + ' · ' : '') + U.fmtAgo(r.createdAt) + ' · ' + GPS.incidents.reliability(r) + ' (' + (r.confirms || 0) + '✓ ' + (r.denies || 0) + '✗)', lat: r.lat, lon: r.lon, severity: r.severity, id: r.id, src: 'Communauté' });
      });
    } catch (e) { errors.push('signalements : ' + e.message); }
    try {
      (await GPS.traffic.incidents(bounds)).forEach((x) => items.push({ kind: 'traffic', cat: x.category, icon: GPS.traffic.ICON[x.category] || '⚠️', title: x.label, sub: (x.delay ? '+' + U.fmtDur(x.delay) + ' · ' : '') + (x.source || 'TomTom') + (x.updatedAt ? ' · ' + U.fmtAgo(x.updatedAt) : ''), lat: x.lat, lon: x.lon, severity: x.severity || 2, src: 'Officiel / fournisseur' }));
    } catch (e) { errors.push('trafic : ' + e.message); }
    try {
      const [w] = await GPS.weather.current([center]);
      const h = GPS.weather.hazard(w);
      if (h) items.push({ kind: 'weather', cat: 'weather', icon: '🌧️', title: h.label, sub: 'Open-Meteo · relevé ' + (w.time || '').replace('T', ' ') + ' · prévision modèle', lat: center[0], lon: center[1], severity: h.severity, src: 'Météo' });
    } catch (e) { errors.push('météo : ' + e.message); }

    items.forEach((it) => { it.dist = U.haversine(center, [it.lat, it.lon]); });
    items.sort((a, b) => a.dist - b.dist);
    const shown = items.filter((it) => filter === 'all' || it.kind === filter);
    box.innerHTML = shown.length ? shown.map((it, i) =>
      '<div class="item alert-item sevb--' + it.severity + '" data-i="' + i + '" tabindex="0"><span class="item__icon">' + it.icon + '</span><div class="item__body"><div class="item__title">' + U.esc(it.title) + '</div><div class="item__sub">' + U.esc(it.sub) + '</div></div><span class="item__meta">' + U.fmtDist(it.dist) + '</span></div>').join('')
      : '<p class="empty">Aucun événement connu dans cette zone.' + (GPS.incidents.shared() ? '' : ' (Mode local : seuls vos propres signalements sont visibles.)') + '</p>';
    U.$$('.item', box).forEach((el) => el.addEventListener('click', () => { const it = shown[+el.dataset.i]; map.flyTo([it.lat, it.lon], 16); }));
    $('#alert-updated').textContent = 'Mis à jour à ' + U.fmtClock(Date.now()) + (errors.length ? ' — indisponible : ' + errors.join(' ; ') : '') + (GPS.traffic.available() ? '' : ' — Trafic officiel non connecté.');
  }

  function renderFilter() {
    const opts = [['all', 'Tout'], ['report', 'Communauté'], ['traffic', 'Trafic officiel'], ['weather', 'Météo']];
    $('#alert-filter').innerHTML = opts.map(([k, l]) => '<button class="chip" data-f="' + k + '" aria-pressed="' + (k === filter) + '">' + l + '</button>').join('');
    $('#alert-filter').onclick = (e) => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; renderFilter(); refresh(); };
  }

  /* ---------- Formulaire de signalement ---------- */
  function setReportPos(p) {
    reportPos = p;
    const map = GPS.map.get();
    if (reportMarker) reportMarker.remove();
    if (p) reportMarker = L.marker([p.lat, p.lon], { icon: GPS.map.letterIcon('!', { kind: 'end' }), draggable: true }).addTo(map)
      .on('dragend', (e) => { const ll = e.target.getLatLng(); reportPos = { lat: ll.lat, lon: ll.lng, source: 'map' }; posText(); });
    posText();
  }
  function posText() {
    const el = $('#rf-pos');
    if (!el) return;
    el.innerHTML = reportPos
      ? 'Position : ' + reportPos.lat.toFixed(5) + ', ' + reportPos.lon.toFixed(5) + ' — ' + (reportPos.source === 'gps' ? 'GPS (±' + Math.round(reportPos.accuracy || 0) + ' m)' : 'choisie sur la carte')
      : 'Position : non définie';
  }

  function openForm(prefill) {
    const cats = GPS.config.reportCategories;
    const box = $('#report-form');
    box.hidden = false;
    $('#btn-report').hidden = true;
    let cat = null;
    box.innerHTML = '<form class="report-form" id="rf"><h2>Signaler un événement</h2>' +
      '<div class="rgrid" role="radiogroup" aria-label="Catégorie">' + Object.keys(cats).map((k) => '<button type="button" class="rgrid__btn" role="radio" aria-checked="false" aria-pressed="false" data-cat="' + k + '"><span>' + cats[k].icon + '</span>' + U.esc(cats[k].label) + '</button>').join('') + '</div>' +
      '<fieldset class="seg" role="radiogroup" aria-label="Gravité"><label><input type="radio" name="sev" value="1"><span>Faible</span></label><label><input type="radio" name="sev" value="2" checked><span>Moyenne</span></label><label><input type="radio" name="sev" value="3"><span>Élevée</span></label></fieldset>' +
      '<label class="field"><span>Description (facultative)</span><textarea name="desc" maxlength="280" placeholder="Ex. : voie de droite bloquée"></textarea></label>' +
      '<p class="report-pos" id="rf-pos"></p>' +
      '<div class="tour__row"><button type="button" class="btn btn--ghost btn--sm" id="rf-gps" data-needs-geo>Ma position GPS</button><button type="button" class="btn btn--ghost btn--sm" id="rf-map">Choisir sur la carte</button></div>' +
      '<p class="note">Date et heure enregistrées automatiquement. Le signalement expire après une durée propre à sa catégorie et peut être confirmé ou invalidé par les autres conducteurs. Mode : ' + U.esc(GPS.incidents.modeLabel()) + '.</p>' +
      '<div class="tour__row"><button type="button" class="btn btn--ghost" id="rf-cancel">Annuler</button><button type="submit" class="btn btn--warn" id="rf-send">Publier</button></div></form>';
    box.querySelector('.rgrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      cat = b.dataset.cat;
      U.$$('.rgrid__btn', box).forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); x.setAttribute('aria-checked', String(x === b)); });
      const sev = cats[cat].severity;
      box.querySelector('input[name="sev"][value="' + sev + '"]').checked = true;
    });
    $('#rf-gps').addEventListener('click', async () => {
      const fix = await GPS.geo.locateOnce({ fly: true });
      if (fix) setReportPos({ lat: fix.lat, lon: fix.lon, source: 'gps', accuracy: fix.accuracy });
    });
    $('#rf-map').addEventListener('click', async () => {
      const ll = await GPS.map.pick('Touchez l\'endroit de l\'événement');
      if (ll) setReportPos({ lat: ll[0], lon: ll[1], source: 'map' });
      if (window.innerWidth <= 900) GPS.ui.setSheet('full');
    });
    $('#rf-cancel').addEventListener('click', closeForm);
    $('#rf').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!cat) return GPS.ui.toast('Choisissez une catégorie.', 'warn');
      if (!reportPos) return GPS.ui.toast('Indiquez la position de l\'événement.', 'warn');
      const f = e.target;
      $('#rf-send').disabled = true;
      try {
        await GPS.incidents.create({ category: cat, lat: reportPos.lat, lon: reportPos.lon, severity: +f.sev.value, description: f.desc.value.trim(), positionSource: reportPos.source, accuracy: reportPos.accuracy });
        GPS.ui.toast('Merci ! Signalement publié (' + GPS.incidents.modeLabel() + ').', 'ok');
        closeForm();
        refresh();
      } catch (err) { GPS.ui.toast(err.message, 'error'); $('#rf-send').disabled = false; }
    });
    if (prefill) setReportPos(prefill);
    else if (GPS.geo.last && !GPS.geo.last.simulated) setReportPos({ lat: GPS.geo.last.lat, lon: GPS.geo.last.lon, source: 'gps', accuracy: GPS.geo.last.accuracy });
    else posText();
    if (window.innerWidth <= 900) GPS.ui.setSheet('full');
  }

  function closeForm() {
    $('#report-form').hidden = true; $('#report-form').innerHTML = '';
    $('#btn-report').hidden = false;
    setReportPos(null);
  }

  function legalText() {
    const law = GPS.config.speedCameraLaw;
    const mode = GPS.settings.get('speedCameraMode');
    $('#cam-legal').textContent = 'Votre réglage : ' + ({ off: 'désactivés', zone: 'zones de danger uniquement', precise: 'radars fixes précis' })[mode] +
      '. Plafonds appliqués automatiquement : France → zones de danger ; Suisse et Allemagne → aucun avertissement ; Belgique, Pays-Bas, Royaume-Uni → radars fixes autorisés. Autres pays : ' + ({ off: 'aucun', zone: 'zones de danger', precise: 'radars fixes' })[law.default] + '.';
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      renderFilter();
      legalText();
      $('#rep-mode').textContent = 'Signalements : vérification du serveur…';
      document.addEventListener('gps:backend', () => { $('#rep-mode').textContent = 'Signalements : ' + GPS.incidents.modeLabel(); refresh(); });
      $('#btn-report').addEventListener('click', () => openForm());
      $('#btn-refresh').addEventListener('click', refresh);
      document.addEventListener('gps:reports-changed', refresh);
      GPS.map.get().on('moveend', U.debounce(refresh, 900));
      GPS.map.contextActions.unshift({ label: 'Signaler ici', run: (ll) => openForm({ lat: ll[0], lon: ll[1], source: 'map' }) });
      const q = new URLSearchParams(location.search).get('report');
      if (q) {
        const [lat, lon] = q.split(',').map(Number);
        if (!isNaN(lat) && !isNaN(lon)) { GPS.map.get().setView([lat, lon], 16); setTimeout(() => openForm({ lat, lon, source: 'map' }), 50); }
        history.replaceState(null, '', 'alertes.html');
      }
      if (GPS.store.get('geo.enabled')) GPS.geo.locateOnce().then((f) => { if (f && !q) GPS.map.get().setView([f.lat, f.lon], 14); });
    }
  };
})(window.GPS = window.GPS || {});
