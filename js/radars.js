/* Radars fixes sur toute la carte.
 * Source : OpenStreetMap (highway=speed_camera) via Overpass — données réelles, mises à jour en continu par les
 * contributeurs, mais pouvant être incomplètes. Aucune position de radar mobile ni de police n'est affichée.
 * Loi : un radar n'est affiché précisément que s'il se trouve dans un pays où c'est autorisé (config.speedCameraLaw
 * = 'precise') ET à plus de 3 km d'un pays où ce n'est pas autorisé (marge pour l'imprécision des frontières). */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const R = {};
  const CELL = 1;                 // cellules de 1° × 1°, mises en cache 24 h
  const TTL = 24 * 3600 * 1000;
  const MIN_ZOOM = 10;
  const BORDER_MARGIN = 3000;     // m
  const mem = {};
  const legal = new Map();   // id → affichage autorisé (calcul des frontières mis en cache)
  let layer = null, map = null, running = false, statusCb = null;
  R.status = { text: '', ok: true, count: 0, osmDate: null };

  /* ---------- Géométrie des frontières ---------- */
  const B = () => GPS.borders || {};
  const law = () => GPS.config.speedCameraLaw;
  function inRing(lat, lon, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][0], xi = ring[i][1], yj = ring[j][0], xj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distToRing(lat, lon, ring) {
    const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    let best = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j][1] - lon) * kx, ay = (ring[j][0] - lat) * ky, bx = (ring[i][1] - lon) * kx, by = (ring[i][0] - lat) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
    return best;
  }
  R.countryAt = function (lat, lon) {
    const b = B();
    for (const iso in b) if (b[iso].some((r) => inRing(lat, lon, r))) return iso;
    return null;
  };
  // Affichage précis autorisé à cet endroit ?
  R.preciseAllowed = function (lat, lon) {
    if (GPS.settings.get('speedCameraMode') !== 'precise') return false;
    const iso = R.countryAt(lat, lon);
    if (!iso || law()[iso] !== 'precise') return false;
    const b = B();
    for (const other in b) {
      if (law()[other] === 'precise') continue;
      for (const r of b[other]) if (distToRing(lat, lon, r) < BORDER_MARGIN) return false;
    }
    return true;
  };

  /* ---------- Données ---------- */
  function cellKey(la, lo) { return la + '_' + lo; }
  async function loadCell(la, lo) {
    const k = cellKey(la, lo);
    if (mem[k] && Date.now() - mem[k].t < TTL) return mem[k];
    const cached = GPS.store.get('radars.' + k);
    if (cached && Date.now() - cached.t < TTL) { mem[k] = cached; return cached; }
    const q = '[out:json][timeout:25];node["highway"="speed_camera"](' + [la, lo, la + CELL, lo + CELL].join(',') + ');out 3000;';
    const d = await GPS.poi.overpass(q);
    const items = (d.elements || []).map((e) => {
      const t = e.tags || {};
      return [+e.lat.toFixed(6), +e.lon.toFixed(6), t.maxspeed || '', t.direction || '', e.id];
    });
    const entry = { t: Date.now(), osm: d.osm3s && d.osm3s.timestamp_osm_base, items };
    mem[k] = entry;
    try { GPS.store.set('radars.' + k, entry); } catch (e) { /* quota : cache mémoire seulement */ }
    return entry;
  }

  const dotIcon = L.divIcon({ className: 'cam-wrap', html: '<div class="cam-dot" title="Radar fixe"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });
  const icon = (speed) => L.divIcon({
    className: 'cam-wrap',
    html: '<div class="cam" title="Radar fixe"><span aria-hidden="true">📷</span>' + (speed && /^\d+$/.test(speed) ? '<b>' + speed + '</b>' : '') + '</div>',
    iconSize: [34, 34], iconAnchor: [17, 17]
  });

  function setStatus(text, ok, count) {
    R.status = { text, ok, count: count || 0, osmDate: R.status.osmDate };
    if (statusCb) statusCb(R.status);
  }

  function render(all, osm) {
    layer.clearLayers();
    let shown = 0, hiddenByLaw = 0;
    // Lisibilité : de loin, petits points (un seul par zone de 22 px) ; de près, icône + limitation
    const z = map.getZoom(), near = z >= 13;
    const view = map.getBounds().pad(0.1);
    const grid = new Set();
    all.forEach(([lat, lon, speed, dir, id]) => {
      if (!legal.has(id)) legal.set(id, R.preciseAllowed(lat, lon));
      if (!legal.get(id)) { hiddenByLaw++; return; }
      shown++;
      if (!view.contains([lat, lon])) return;
      if (!near) {
        const pt = map.project([lat, lon], z);
        const g = Math.round(pt.x / 22) + ':' + Math.round(pt.y / 22);
        if (grid.has(g)) return; grid.add(g);
      }
      L.marker([lat, lon], { icon: near ? icon(speed) : dotIcon, keyboard: false, zIndexOffset: 300 })
        .bindPopup('<div class="cam-pop"><strong>📷 Radar fixe</strong>' + (speed ? '<br>Limitation : ' + U.esc(speed) + ' km/h' : '') +
          '<br><span class="note">Source : OpenStreetMap' + (osm ? ' (données du ' + U.fmtDateTime(Date.parse(osm)) + ')' : '') + ' — peut être incomplet ou obsolète.</span></div>')
        .addTo(layer);
    });
    return { shown, hiddenByLaw };
  }

  async function refresh() {
    if (!map || !layer) return;
    if (!R.enabled()) { layer.clearLayers(); setStatus('Radars fixes masqués.', true); return; }
    if (GPS.settings.get('speedCameraMode') !== 'precise') { layer.clearLayers(); setStatus('Radars : positions précises désactivées dans les réglages (alertes en zones sur l\'itinéraire uniquement).', true); return; }
    if (map.getZoom() < MIN_ZOOM) { layer.clearLayers(); setStatus('Zoomez pour afficher les radars fixes.', true); return; }
    if (running) { running = 'again'; return; }
    running = true;
    const b = map.getBounds();
    const cells = [];
    for (let la = Math.floor(b.getSouth()); la <= Math.floor(b.getNorth()); la += CELL)
      for (let lo = Math.floor(b.getWest()); lo <= Math.floor(b.getEast()); lo += CELL) cells.push([la, lo]);
    try {
      if (cells.length > 12) { setStatus('Zoomez pour afficher les radars fixes.', true); return; }
      setStatus('Chargement des radars fixes…', true);
      const seen = new Set(), all = [];
      let osm = null, failed = 0, done = 0, res = { shown: 0, hiddenByLaw: 0 };
      // Deux zones chargées en parallèle ; affichage dès qu'une zone arrive
      const queue = cells.slice();
      const worker = async () => {
        while (queue.length) {
          const [la, lo] = queue.shift();
          try {
            const cell = await loadCell(la, lo);
            osm = cell.osm || osm;
            cell.items.forEach((it) => { if (!seen.has(it[4])) { seen.add(it[4]); all.push(it); } });
          } catch (e) { failed++; }
          done++;
          res = render(all, osm);
          if (done < cells.length) setStatus('Chargement des radars fixes… (' + done + '/' + cells.length + ' zones)', true, res.shown);
        }
      };
      await Promise.all([worker(), worker()]);
      const shown = res.shown, hiddenByLaw = res.hiddenByLaw, near = map.getZoom() >= 13;
      R.status.osmDate = osm;
      const parts = [shown + ' radar(s) fixe(s) dans la zone' + (near ? '' : ' — zoomez pour voir les limitations')];
      if (hiddenByLaw) parts.push(hiddenByLaw + ' masqué(s) : pays où l\'affichage précis est interdit ou zone frontalière');
      if (failed) parts.push(failed === cells.length ? 'service Overpass indisponible, réessai au prochain déplacement' : 'une partie de la zone n\'a pas pu être chargée');
      setStatus(parts.join(' · ') + '.', failed === 0, shown);
    } finally {
      const again = running === 'again';
      running = false;
      if (again) refresh();
    }
  }

  R.enabled = () => GPS.store.get('layer.cameras', true);
  R.setEnabled = (on) => { GPS.store.set('layer.cameras', !!on); refresh(); };
  R.onStatus = (cb) => { statusCb = cb; cb(R.status); };
  R.refresh = refresh;
  R.attach = function (m) {
    map = m;
    layer = L.layerGroup().addTo(map);
    map.on('moveend', U.debounce(refresh, 700));
    GPS.settings.onChange((k) => { if (k === 'speedCameraMode' || k === '*') { legal.clear(); refresh(); } });
    setTimeout(refresh, 300);
  };

  GPS.radars = R;
})(window.GPS = window.GPS || {});
