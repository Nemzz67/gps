/* Utilitaires partagés : géométrie, formatage, réseau. */
(function (GPS) {
  'use strict';
  const U = {};
  const R = 6371008.8;
  const rad = (d) => d * Math.PI / 180;

  U.haversine = function (a, b) {
    const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  };

  U.bearing = function (a, b) {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  };

  // Projection d'un point sur un segment (approximation équirectangulaire locale, précise à < 1 % sur quelques km)
  U.projectOnSegment = function (p, a, b) {
    const k = Math.cos(rad(p[0]));
    const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return { point: q, t, dist: U.haversine(p, q) };
  };

  // Distances cumulées le long d'une polyligne
  U.cumulative = function (coords) {
    const out = new Float64Array(coords.length);
    for (let i = 1; i < coords.length; i++) out[i] = out[i - 1] + U.haversine(coords[i - 1], coords[i]);
    return out;
  };

  // Position la plus proche sur la polyligne (fenêtre facultative autour d'un index pour la navigation)
  U.snapToLine = function (p, coords, cum, from, to) {
    from = Math.max(0, from || 0);
    to = Math.min(coords.length - 1, to == null ? coords.length - 1 : to);
    let best = { dist: Infinity, index: from, along: 0, point: coords[from] };
    for (let i = from; i < to; i++) {
      const r = U.projectOnSegment(p, coords[i], coords[i + 1]);
      if (r.dist < best.dist) {
        best = { dist: r.dist, index: i, point: r.point, along: cum[i] + (cum[i + 1] - cum[i]) * r.t };
      }
    }
    return best;
  };

  // Décodage polyline (précision 5 = OSRM/Google, 6 = Valhalla)
  U.decodePolyline = function (str, precision) {
    const factor = Math.pow(10, precision || 5);
    const coords = [];
    let index = 0, lat = 0, lng = 0;
    while (index < str.length) {
      let result = 0, shift = 0, b;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      result = 0; shift = 0;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      coords.push([lat / factor, lng / factor]);
    }
    return coords;
  };

  U.encodePolyline = function (coords, precision) {
    const factor = Math.pow(10, precision || 5);
    let out = '', pLat = 0, pLng = 0;
    const enc = (v) => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
    for (const c of coords) {
      const la = Math.round(c[0] * factor), ln = Math.round(c[1] * factor);
      out += enc(la - pLat) + enc(ln - pLng); pLat = la; pLng = ln;
    }
    return out;
  };

  /* ---------- Formatage ---------- */
  U.units = () => (GPS.settings && GPS.settings.get('units')) || 'km';

  U.fmtDist = function (m, units) {
    units = units || U.units();
    if (m == null || isNaN(m)) return '—';
    if (units === 'mi') {
      const ft = m * 3.28084;
      if (ft < 1000) return Math.round(ft / 50) * 50 + ' ft';
      const mi = Math.round(m / 1609.344 * 10) / 10;
      return (mi < 10 ? mi.toFixed(1) : Math.round(mi)).toString().replace('.', ',') + ' mi';
    }
    if (m < 1000) return (m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50) + ' m';
    const km = Math.round(m / 100) / 10;
    return (km < 10 ? km.toFixed(1) : Math.round(km)).toString().replace('.', ',') + ' km';
  };

  U.fmtSpeed = function (kmh, units) {
    units = units || U.units();
    if (kmh == null) return '—';
    return units === 'mi' ? Math.round(kmh / 1.609344) : Math.round(kmh);
  };

  U.fmtDur = function (s) {
    if (s == null || isNaN(s)) return '—';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    if (h === 0) return (m || (s > 0 ? 1 : 0)) + ' min';
    return h + ' h ' + String(m === 60 ? 0 : m).padStart(2, '0');
  };

  U.fmtClock = function (date) {
    return new Date(date).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' });
  };

  U.fmtDateTime = function (date) {
    return new Date(date).toLocaleString('fr-BE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  U.fmtAgo = function (date) {
    const s = (Date.now() - new Date(date).getTime()) / 1000;
    if (s < 60) return "à l'instant";
    if (s < 3600) return 'il y a ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'il y a ' + Math.round(s / 3600) + ' h';
    return 'il y a ' + Math.round(s / 86400) + ' j';
  };

  U.letter = function (i) {
    let s = '';
    i += 1;
    while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
    return s;
  };

  U.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  };

  U.debounce = function (fn, ms) {
    let t;
    return function () { const a = arguments, self = this; clearTimeout(t); t = setTimeout(() => fn.apply(self, a), ms); };
  };

  U.throttle = function (fn, ms) {
    let last = 0, t;
    return function () {
      const a = arguments, now = Date.now();
      if (now - last >= ms) { last = now; fn.apply(this, a); }
      else { clearTimeout(t); t = setTimeout(() => { last = Date.now(); fn.apply(this, a); }, ms - (now - last)); }
    };
  };

  U.uid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  };

  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  U.parseLatLon = function (text) {
    const m = String(text).trim().match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
    if (!m) return null;
    const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.'));
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return [lat, lon];
  };

  /* ---------- Réseau ---------- */
  class ApiError extends Error {
    constructor(message, info) { super(message); this.name = 'ApiError'; Object.assign(this, info || {}); }
  }
  U.ApiError = ApiError;

  U.fetchJSON = async function (url, opts) {
    opts = opts || {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 20000);
    if (opts.signal) opts.signal.addEventListener('abort', () => ctrl.abort());
    let res;
    try {
      res = await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    } catch (e) {
      clearTimeout(timer);
      if (opts.signal && opts.signal.aborted) throw e;
      throw new ApiError(navigator.onLine === false ? 'Hors connexion' : (e.name === 'AbortError' ? 'Délai dépassé' : 'Service injoignable'), { network: true, url });
    }
    clearTimeout(timer);
    let body = null;
    const text = await res.text();
    try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; }
    if (!res.ok) {
      const msg = (body && (body.error || body.message)) || ('Erreur HTTP ' + res.status);
      throw new ApiError(typeof msg === 'string' ? msg : 'Erreur HTTP ' + res.status, { status: res.status, body, url });
    }
    return body;
  };

  // File d'attente : respecte un intervalle minimal entre requêtes vers un même service (ex. Nominatim 1 req/s)
  U.rateQueue = function (minInterval) {
    let chain = Promise.resolve(), last = 0;
    return function (task) {
      const run = chain.then(async () => {
        const wait = last + minInterval - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        last = Date.now();
        return task();
      });
      chain = run.catch(() => {});
      return run;
    };
  };

  U.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  GPS.utils = U;
})(window.GPS = window.GPS || {});
