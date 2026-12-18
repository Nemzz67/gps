/* Points d'intérêt OpenStreetMap via Overpass (données réelles, possiblement incomplètes). */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const P = {};

  P.CATEGORIES = {
    fuel:        { label: 'Stations-service', icon: '⛽', color: '#e8590c', q: 'nwr["amenity"="fuel"]' },
    charging:    { label: 'Bornes de recharge', icon: '🔌', color: '#0ca678', q: 'nwr["amenity"="charging_station"]' },
    parking:     { label: 'Parkings', icon: '🅿️', color: '#1c7ed6', q: 'nwr["amenity"="parking"]["access"!~"private|no"]' },
    restaurant:  { label: 'Restaurants', icon: '🍽️', color: '#d6336c', q: 'nwr["amenity"~"^(restaurant|fast_food|cafe)$"]' },
    supermarket: { label: 'Supermarchés', icon: '🛒', color: '#7048e8', q: 'nwr["shop"~"^(supermarket|convenience)$"]' },
    shop:        { label: 'Commerces', icon: '🛍️', color: '#ae3ec9', q: 'nwr["shop"]["shop"!~"^(supermarket|convenience|vacant)$"]' },
    hospital:    { label: 'Hôpitaux', icon: '🏥', color: '#e03131', q: 'nwr["amenity"="hospital"]' },
    pharmacy:    { label: 'Pharmacies', icon: '💊', color: '#2f9e44', q: 'nwr["amenity"="pharmacy"]' },
    hotel:       { label: 'Hôtels', icon: '🏨', color: '#5c7cfa', q: 'nwr["tourism"~"^(hotel|motel|guest_house)$"]' },
    garage:      { label: 'Garages', icon: '🔧', color: '#495057', q: 'nwr["shop"~"^(car_repair|tyres)$"]' },
    rest:        { label: 'Aires de repos', icon: '🛑', color: '#868e96', q: 'nwr["highway"~"^(rest_area|services)$"]' },
    speedlimit:  { label: 'Limitations (panneaux)', icon: '⓹', color: '#c92a2a', q: 'node["traffic_sign"~"maxspeed"]', hidden: true }
  };

  // Dernier serveur Overpass qui a répondu, mémorisé 1 h (évite d'attendre un serveur en panne à chaque requête)
  let endpoint = (function () { const e = GPS.store.get('overpass.ep'); return e && Date.now() - e.t < 3600000 ? e.i : 0; })();
  P.overpass = async function (query, signal) {
    const urls = GPS.config.overpassUrls;
    let lastErr;
    for (let k = 0; k < urls.length; k++) {
      const url = urls[(endpoint + k) % urls.length];
      try {
        const last = k === urls.length - 1;
        const res = await U.fetchJSON(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: last ? 30000 : 15000, signal });
        // Overpass peut répondre 200 avec une erreur d'exécution : ne jamais la confondre avec « aucun résultat »
        if (!res || typeof res !== 'object' || !Array.isArray(res.elements)) throw new U.ApiError('Réponse Overpass invalide');
        if (res.remark && /error|timed out|out of memory/i.test(res.remark)) throw new U.ApiError('Overpass : ' + res.remark.slice(0, 120));
        endpoint = (endpoint + k) % urls.length;
        GPS.store.set('overpass.ep', { i: endpoint, t: Date.now() });
        return res;
      } catch (e) {
        if (signal && signal.aborted) throw e;
        lastErr = e;
        if (e.status === 429) await U.sleep(1500);
        if (!e.status && !e.network) e.status = 0;
      }
    }
    // Serveurs saturés : un dernier essai différé sur le serveur principal (comme il le recommande)
    if (!(signal && signal.aborted) && lastErr && [429, 502, 503, 504].includes(lastErr.status)) {
      await U.sleep(4000);
      try {
        const res = await U.fetchJSON(urls[0], { method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 25000, signal });
        if (res && Array.isArray(res.elements)) return res;
      } catch (e) { /* message ci-dessous */ }
    }
    throw new U.ApiError('Service des points d\'intérêt (Overpass) surchargé ou indisponible, réessayez dans un instant');
  };

  function bboxStr(b) { return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(5)).join(','); }

  function toItem(el, cat) {
    const t = el.tags || {};
    const lat = el.lat != null ? el.lat : el.center && el.center.lat;
    const lon = el.lon != null ? el.lon : el.center && el.center.lon;
    if (lat == null) return null;
    const addr = [t['addr:street'] && (t['addr:street'] + (t['addr:housenumber'] ? ' ' + t['addr:housenumber'] : '')), t['addr:city']].filter(Boolean).join(', ');
    return {
      id: el.type + '/' + el.id, cat, lat, lon,
      name: t.name || t.brand || t.operator || P.CATEGORIES[cat].label.replace(/s$/, ''),
      address: addr, hours: t.opening_hours || null, phone: t.phone || t['contact:phone'] || null,
      extra: cat === 'charging' ? [t.capacity && t.capacity + ' points', t['socket:type2'] && 'Type 2', t['socket:type2_combo'] && 'CCS', t['socket:chademo'] && 'CHAdeMO'].filter(Boolean).join(' · ')
        : cat === 'fuel' ? [t['fuel:diesel'] === 'yes' && 'Diesel', t['fuel:octane_95'] === 'yes' && 'SP95', t['fuel:e10'] === 'yes' && 'E10', t['fuel:lpg'] === 'yes' && 'GPL'].filter(Boolean).join(' · ')
        : cat === 'parking' ? [t.fee === 'yes' ? 'Payant' : t.fee === 'no' ? 'Gratuit' : null, t.capacity && t.capacity + ' places'].filter(Boolean).join(' · ') : ''
    };
  }

  // Recherche par catégorie dans une emprise
  P.inBounds = async function (cat, bounds, signal, limit) {
    const c = P.CATEGORIES[cat];
    const q = '[out:json][timeout:20];' + c.q + '(' + bboxStr(bounds) + ');out center ' + (limit || 150) + ';';
    const data = await P.overpass(q, signal);
    return (data.elements || []).map((e) => toItem(e, cat)).filter(Boolean);
  };

  // Recherche à proximité d'un point, triée par distance
  P.nearby = async function (cat, center, radius, signal) {
    const c = P.CATEGORIES[cat];
    const q = '[out:json][timeout:20];' + c.q + '(around:' + (radius || 5000) + ',' + center[0].toFixed(5) + ',' + center[1].toFixed(5) + ');out center 60;';
    const data = await P.overpass(q, signal);
    return (data.elements || []).map((e) => toItem(e, cat)).filter(Boolean)
      .map((x) => Object.assign(x, { dist: U.haversine(center, [x.lat, x.lon]) }))
      .sort((a, b) => a.dist - b.dist);
  };

  P.popupHtml = function (it) {
    const c = P.CATEGORIES[it.cat];
    return '<div class="poi-pop"><div class="poi-pop__cat">' + c.icon + ' ' + U.esc(c.label) + '</div>' +
      '<strong>' + U.esc(it.name) + '</strong>' +
      (it.address ? '<div>' + U.esc(it.address) + '</div>' : '') +
      (it.extra ? '<div class="muted">' + U.esc(it.extra) + '</div>' : '') +
      (it.hours ? '<div class="muted">Horaires : ' + U.esc(it.hours) + '</div>' : '') +
      '<div class="poi-pop__actions"><a class="btn btn--primary btn--sm" href="navigation.html?to=' + it.lat.toFixed(6) + ',' + it.lon.toFixed(6) + ',' + encodeURIComponent(it.name) + '">Y aller</a></div>' +
      '<div class="src">Source : OpenStreetMap</div></div>';
  };

  /* ---------- Calques de POI sur la carte ---------- */
  const layers = {};
  let ctrl = null;
  P.active = () => GPS.store.get('poi.active', []);

  P.toggle = function (cat, on) {
    const act = new Set(P.active());
    if (on == null) on = !act.has(cat);
    if (on) act.add(cat); else act.delete(cat);
    GPS.store.set('poi.active', Array.from(act));
    if (!on && layers[cat]) { layers[cat].remove(); delete layers[cat]; }
    P.refresh();
    return on;
  };

  P.refresh = U.debounce(async function () {
    const map = GPS.map.get();
    if (!map) return;
    const act = P.active();
    const hint = U.$('#poi-hint');
    if (!act.length) { if (hint) hint.hidden = true; return; }
    if (map.getZoom() < 13) {
      if (hint) { hint.hidden = false; hint.textContent = 'Zoomez pour afficher les points d\'intérêt.'; }
      return;
    }
    if (hint) { hint.hidden = false; hint.textContent = 'Chargement des points d\'intérêt…'; }
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    const bounds = map.getBounds().pad(0.1);
    try {
      // une requête combinée pour toutes les catégories actives
      const q = '[out:json][timeout:25];(' + act.map((c) => P.CATEGORIES[c].q + '(' + bboxStr(bounds) + ');').join('') + ');out center 400;';
      const data = await P.overpass(q, ctrl.signal);
      act.forEach((cat) => { if (layers[cat]) layers[cat].clearLayers(); else layers[cat] = L.layerGroup().addTo(map); });
      (data.elements || []).forEach((el) => {
        const cat = classify(el.tags || {}, act);
        if (!cat) return;
        const it = toItem(el, cat);
        if (!it) return;
        L.marker([it.lat, it.lon], { icon: GPS.map.emojiIcon(P.CATEGORIES[cat].icon, { color: P.CATEGORIES[cat].color }), title: it.name })
          .bindPopup(P.popupHtml(it)).addTo(layers[cat]);
      });
      if (hint) hint.hidden = true;
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (hint) { hint.hidden = false; hint.textContent = 'Points d\'intérêt indisponibles (' + e.message + ').'; }
    }
  }, 700);

  function classify(t, act) {
    const tests = {
      fuel: t.amenity === 'fuel', charging: t.amenity === 'charging_station', parking: t.amenity === 'parking',
      restaurant: /^(restaurant|fast_food|cafe)$/.test(t.amenity || ''), supermarket: /^(supermarket|convenience)$/.test(t.shop || ''),
      hospital: t.amenity === 'hospital', pharmacy: t.amenity === 'pharmacy', hotel: /^(hotel|motel|guest_house)$/.test(t.tourism || ''),
      garage: /^(car_repair|tyres)$/.test(t.shop || ''), rest: /^(rest_area|services)$/.test(t.highway || ''),
      shop: !!t.shop && !/^(supermarket|convenience|vacant|car_repair|tyres)$/.test(t.shop)
    };
    return act.find((c) => tests[c]);
  }

  P.bindMap = function () {
    const map = GPS.map.get();
    map.on('moveend', () => P.refresh());
    if (P.active().length) P.refresh();
  };

  GPS.poi = P;
})(window.GPS = window.GPS || {});
