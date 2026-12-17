/* Moteur d'alertes sur l'itinéraire : signalements, contrôles de vitesse (selon la loi), météo, trafic.
 * Chaque alerte porte sa source, sa date de mise à jour et un indicateur d'incertitude. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const A = {};

  const BLOCKING = new Set(['blocked', 'closed']);

  // Plafond légal appliqué aux avertissements de contrôle de vitesse
  A.cameraMode = function (country) {
    const law = GPS.config.speedCameraLaw;
    const cap = (country && law[country]) || law.default;
    const want = GPS.settings.get('speedCameraMode');
    const rank = { off: 0, zone: 1, precise: 2 };
    return rank[want] <= rank[cap] ? want : cap;
  };

  // Projette une liste d'éléments {lat,lon} sur l'itinéraire ; garde ceux à moins de maxDist mètres
  function project(route, items, maxDist) {
    const out = [];
    const step = Math.max(1, Math.floor(route.coords.length / 4000));
    items.forEach((it) => {
      const p = [it.lat, it.lon];
      // pré-filtre grossier puis projection fine
      let bi = 0, bd = Infinity;
      for (let i = 0; i < route.coords.length; i += step) { const d = U.haversine(p, route.coords[i]); if (d < bd) { bd = d; bi = i; } }
      if (bd > maxDist + 2000) return;
      const s = U.snapToLine(p, route.coords, route.cum, bi - step * 2, bi + step * 2);
      if (s.dist <= maxDist) out.push(Object.assign({}, it, { along: s.along, offRoute: s.dist }));
    });
    return out;
  }

  function bounds(route) { return L.latLngBounds(route.coords).pad(0.02); }

  async function speedCameras(route, mode) {
    if (mode === 'off') return [];
    const b = bounds(route);
    const q = '[out:json][timeout:25];(node["highway"="speed_camera"](' + [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(4)).join(',') + '););out 500;';
    const data = await GPS.poi.overpass(q);
    const cams = (data.elements || []).map((e) => ({ lat: e.lat, lon: e.lon, maxspeed: e.tags && e.tags.maxspeed }));
    return project(route, cams, 40).map((c, i) => mode === 'precise'
      ? { id: 'cam-' + i, type: 'speedcam', category: 'speedcam', icon: '📷', label: 'Radar fixe' + (c.maxspeed ? ' — ' + c.maxspeed + ' km/h' : ''), severity: 2, lat: c.lat, lon: c.lon, along: c.along, source: 'OpenStreetMap (radars fixes, peut être incomplet ou obsolète)', updatedAt: null, uncertain: true }
      : { id: 'zone-' + i, type: 'speedcam', category: 'speedcam', icon: '⚠️', label: 'Zone de danger — respectez les limitations', severity: 2, along: Math.max(0, c.along - 1500), zoneEnd: c.along + 500, source: 'Zone générale (position précise non communiquée conformément à la loi)', updatedAt: null, uncertain: true, hideMarker: true });
  }

  async function reports(route) {
    const list = await GPS.incidents.list(bounds(route));
    return project(route, list.filter((r) => GPS.incidents.reliability(r) !== 'invalidé'), 80).map((r) => {
      const c = GPS.config.reportCategories[r.category] || GPS.config.reportCategories.other;
      return { id: 'rep-' + r.id, type: 'report', category: r.category, icon: c.icon, label: c.label + (r.description ? ' — ' + r.description : ''), severity: r.severity, lat: r.lat, lon: r.lon, along: r.along, source: 'Communauté (' + GPS.incidents.reliability(r) + ', ' + (r.confirms || 0) + ' confirmation(s))', updatedAt: r.createdAt, uncertain: GPS.incidents.reliability(r) !== 'confirmé', blocking: r.category === 'blocked' };
    });
  }

  async function traffic(route) {
    const inc = await GPS.traffic.incidents(bounds(route));
    return project(route, inc, 60).map((x) => ({
      id: 'tt-' + x.id, type: 'traffic', category: x.category === 'closed' ? 'official' : 'traffic', icon: GPS.traffic.ICON[x.category] || '⚠️',
      label: x.label + (x.delay ? ' — +' + U.fmtDur(x.delay) : ''), severity: x.severity || 2, lat: x.lat, lon: x.lon, along: x.along,
      source: x.source || 'TomTom Traffic', updatedAt: x.updatedAt || Date.now(), uncertain: false, blocking: BLOCKING.has(x.category), delay: x.delay || 0
    }));
  }

  // Rassemble toutes les alertes de l'itinéraire. Chaque source échoue indépendamment.
  A.collect = async function (route, ctx) {
    ctx = ctx || {};
    const enabled = GPS.settings.get('alertCategories');
    const mode = A.cameraMode(ctx.country);
    const status = {};
    const tasks = {
      reports: enabled !== null ? reports(route) : Promise.resolve([]),
      cameras: enabled.speedcam ? speedCameras(route, mode) : Promise.resolve([]),
      weather: enabled.weather ? GPS.weather.forRoute(route).then((w) => w.hazards) : Promise.resolve([]),
      traffic: (enabled.traffic || enabled.official) ? traffic(route) : Promise.resolve([])
    };
    const all = [];
    await Promise.all(Object.keys(tasks).map(async (k) => {
      try { const r = await tasks[k]; status[k] = { ok: true, count: r.length }; r.forEach((x) => all.push(x)); }
      catch (e) { status[k] = { ok: false, error: e.message }; }
    }));
    const filtered = all.filter((a) => enabled[a.category] !== false);
    filtered.sort((a, b) => a.along - b.along);
    return { alerts: filtered, status, cameraMode: mode, country: ctx.country || null, fetchedAt: Date.now() };
  };

  /* ---------- Suivi pendant la navigation ---------- */
  A.tracker = function (alerts, handlers) {
    const announced = new Set(), near = new Set();
    return {
      alerts,
      update(along, speed) {
        const lookahead = Math.max(600, (speed || 15) * 35);
        let next = null;
        for (const a of alerts) {
          const d = a.along - along;
          const end = a.zoneEnd != null ? a.zoneEnd - along : d;
          if (end < -30) continue;
          if (!next) next = Object.assign({ distance: Math.max(0, d) }, a);
          if (d <= lookahead && !announced.has(a.id)) { announced.add(a.id); handlers.onApproach && handlers.onApproach(a, Math.max(0, d)); }
          if (d <= 150 && !near.has(a.id)) { near.add(a.id); handlers.onNear && handlers.onNear(a); }
        }
        return next;
      }
    };
  };

  A.blocking = (list) => list.filter((a) => a.blocking);

  A.describe = function (a, dist) {
    return a.label + (dist != null ? ' dans ' + U.fmtDist(dist) : '');
  };

  GPS.alerts = A;
})(window.GPS = window.GPS || {});
