/* Page Carte : recherche, points d'intérêt, couches, météo locale. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;
  let placeMarker = null, nearbyLayer = null, nearbyCtrl = null;

  function showPlace(p) {
    const map = GPS.map.get();
    if (placeMarker) placeMarker.remove();
    placeMarker = L.marker([p.lat, p.lon], { icon: GPS.map.letterIcon('•', { kind: 'end' }) }).addTo(map);
    map.flyTo([p.lat, p.lon], 16, { duration: 0.7 });
    const dist = GPS.geo.last ? U.haversine([GPS.geo.last.lat, GPS.geo.last.lon], [p.lat, p.lon]) : null;
    $('#place-card').innerHTML = '<div class="card"><div class="card__title">' + U.esc(p.name || p.label) + '</div>' +
      '<div class="card__sub">' + U.esc(p.kind ? p.kind + ' · ' : '') + p.lat.toFixed(5) + ', ' + p.lon.toFixed(5) + (dist != null ? ' · à ' + U.fmtDist(dist) + ' à vol d\'oiseau' : '') + '</div>' +
      '<div class="card__actions">' +
      '<a class="btn btn--primary btn--sm" href="navigation.html?to=' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6) + ',' + encodeURIComponent(p.label) + '">Itinéraire</a>' +
      '<button class="btn btn--ghost btn--sm" id="pc-tour">Ajouter à la tournée</button>' +
      '<button class="btn btn--ghost btn--sm" id="pc-fav">★ Favori</button>' +
      '<button class="btn btn--ghost btn--sm" id="pc-close" aria-label="Fermer">×</button></div></div>';
    $('#pc-fav').addEventListener('click', () => { GPS.favorites.add(p) ? GPS.ui.toast('Ajouté aux favoris.', 'ok') : GPS.ui.toast('Déjà dans vos favoris.', 'info'); });
    $('#pc-tour').addEventListener('click', () => {
      const t = GPS.store.get('trajet.current', { start: null, stops: [] });
      t.stops = (t.stops || []).filter((s) => s.label || s.lat != null);
      t.stops.push({ id: U.uid(), label: p.label, lat: p.lat, lon: p.lon, source: p.source });
      GPS.store.set('trajet.current', t);
      GPS.ui.toast('Ajouté à la tournée (' + t.stops.length + ' destinations).', 'ok', { action: { label: 'Ouvrir TRAJET', run: () => { location.href = 'trajet.html'; } } });
    });
    $('#pc-close').addEventListener('click', () => { $('#place-card').innerHTML = ''; if (placeMarker) placeMarker.remove(); placeMarker = null; });
  }

  async function nearby(cat, btn) {
    const map = GPS.map.get();
    U.$$('#nearby-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c === btn && c.getAttribute('aria-pressed') !== 'true')));
    if (nearbyLayer) { nearbyLayer.remove(); nearbyLayer = null; }
    const box = $('#nearby-results');
    if (btn.getAttribute('aria-pressed') !== 'true') { box.innerHTML = ''; return; }
    const center = GPS.geo.last ? [GPS.geo.last.lat, GPS.geo.last.lon] : [map.getCenter().lat, map.getCenter().lng];
    const where = GPS.geo.last ? 'de votre position' : 'du centre de la carte';
    box.innerHTML = '<p class="empty">Recherche autour ' + where + '…</p>';
    if (nearbyCtrl) nearbyCtrl.abort();
    nearbyCtrl = new AbortController();
    try {
      const list = await GPS.poi.nearby(cat, center, 5000, nearbyCtrl.signal);
      const c = GPS.poi.CATEGORIES[cat];
      nearbyLayer = L.featureGroup().addTo(map);
      list.slice(0, 40).forEach((it) => L.marker([it.lat, it.lon], { icon: GPS.map.emojiIcon(c.icon, { color: c.color }) }).bindPopup(GPS.poi.popupHtml(it)).addTo(nearbyLayer));
      box.innerHTML = list.length ? list.slice(0, 25).map((it, i) =>
        '<div class="item" data-i="' + i + '" tabindex="0"><span class="item__icon">' + c.icon + '</span><div class="item__body"><div class="item__title">' + U.esc(it.name) + '</div><div class="item__sub">' + U.esc(it.address || it.extra || c.label) + '</div></div><span class="item__meta">' + U.fmtDist(it.dist) + '</span></div>').join('') +
        '<p class="note">' + list.length + ' résultat(s) dans un rayon de 5 km autour ' + where + '. Source : OpenStreetMap (peut être incomplet).</p>'
        : '<p class="empty">Aucun résultat dans un rayon de 5 km.</p>';
      U.$$('.item', box).forEach((el) => {
        const go = () => { const it = list[+el.dataset.i]; map.flyTo([it.lat, it.lon], 17); nearbyLayer.eachLayer((m) => { if (m.getLatLng().lat === it.lat && m.getLatLng().lng === it.lon) m.openPopup(); }); };
        el.addEventListener('click', go);
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      });
      if (list.length) GPS.map.fit(list.slice(0, 15).map((x) => [x.lat, x.lon]).concat([center]), 16);
    } catch (e) {
      if (e.name !== 'AbortError') box.innerHTML = '<p class="empty">Recherche impossible : ' + U.esc(e.message) + '</p>';
    }
  }

  async function weatherHere() {
    const map = GPS.map.get();
    const c = map.getCenter();
    try {
      const [w] = await GPS.weather.current([[c.lat, c.lng]]);
      const h = GPS.weather.hazard(w);
      const box = $('#wx-now');
      box.hidden = false;
      box.innerHTML = '<h2 class="block__title">Météo (centre de la carte)</h2><p>' + U.esc(GPS.weather.label(w.weather_code)) + ' · ' + Math.round(w.temperature_2m) + ' °C' + (w.visibility != null ? ' · visibilité ' + U.fmtDist(w.visibility) : '') + '</p>' +
        (h ? '<p class="card card--warn">⚠️ ' + U.esc(h.label) + '</p>' : '') + '<p class="note">Open-Meteo, relevé de ' + U.esc((w.time || '').replace('T', ' ')) + ' (heure locale du lieu).</p>';
    } catch (e) { /* météo facultative */ }
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      GPS.poi.bindMap();
      GPS.search.attach($('#q'), { onSelect: showPlace });

      // Domicile / travail
      U.$$('[data-go]').forEach((b) => b.addEventListener('click', () => {
        const p = b.dataset.go === 'home' ? GPS.favorites.home() : GPS.favorites.work();
        if (!p) { GPS.ui.toast('Définissez d\'abord cette adresse dans Favoris.', 'info', { action: { label: 'Favoris', run: () => { location.href = 'favoris.html'; } } }); return; }
        location.href = 'navigation.html?to=' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6) + ',' + encodeURIComponent(p.label);
      }));

      // Puces « à proximité » et calques
      const cats = GPS.poi.CATEGORIES;
      const visible = Object.keys(cats).filter((k) => !cats[k].hidden);
      $('#nearby-chips').innerHTML = visible.map((k) => '<button class="chip" data-cat="' + k + '" aria-pressed="false"><span aria-hidden="true">' + cats[k].icon + '</span>' + cats[k].label + '</button>').join('');
      $('#nearby-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) nearby(b.dataset.cat, b); });
      const active = GPS.poi.active();
      $('#layer-chips').innerHTML = visible.map((k) => '<button class="chip" data-cat="' + k + '" aria-pressed="' + active.includes(k) + '"><span aria-hidden="true">' + cats[k].icon + '</span>' + cats[k].label + '</button>').join('');
      $('#layer-chips').addEventListener('click', (e) => {
        const b = e.target.closest('[data-cat]');
        if (!b) return;
        b.setAttribute('aria-pressed', String(GPS.poi.toggle(b.dataset.cat)));
      });

      // Signalements
      const showCam = $('#show-cameras');
      showCam.checked = GPS.radars.enabled();
      showCam.addEventListener('change', () => GPS.radars.setEnabled(showCam.checked));
      GPS.radars.onStatus((st) => { $('#cameras-status').textContent = st.text; });
      const showRep = $('#show-reports');
      showRep.checked = GPS.store.get('home.reports', true);
      const refreshReports = U.debounce(() => { if (showRep.checked) GPS.incidents.render(); }, 600);
      showRep.addEventListener('change', () => { GPS.store.set('home.reports', showRep.checked); if (showRep.checked) GPS.incidents.render(); else location.reload(); });
      GPS.map.get().on('moveend', refreshReports);
      document.addEventListener('gps:backend', (e) => {
        const li = $('#src-backend');
        li.textContent = e.detail.ok ? 'Serveur communautaire : connecté' : 'Serveur communautaire : non lancé (signalements en mode local)';
        li.className = e.detail.ok ? 'ok' : 'ko';
        refreshReports();
      });
      document.addEventListener('gps:reports-changed', refreshReports);

      // Trafic
      const tr = $('#show-traffic');
      tr.checked = GPS.settings.get('showTraffic');
      tr.addEventListener('change', () => {
        GPS.settings.set('showTraffic', tr.checked);
        if (tr.checked && !GPS.traffic.available()) GPS.ui.toast('Aucun fournisseur de trafic n\'est connecté : rien à afficher.', 'warn');
        GPS.traffic.showFlow(tr.checked);
      });

      weatherHere();
      GPS.map.get().on('moveend', U.debounce(weatherHere, 4000));
    }
  };
})(window.GPS = window.GPS || {});
