/* Stockage local (localStorage) + préférences utilisateur. */
(function (GPS) {
  'use strict';
  const PREFIX = 'gps.';

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(PREFIX + key);
        return v == null ? fallback : JSON.parse(v);
      } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; }
      catch (e) { console.warn('Stockage impossible', e); return false; }
    },
    remove(key) { localStorage.removeItem(PREFIX + key); },
    keys() { return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)); },
    exportAll() { const o = {}; store.keys().forEach((k) => { o[k] = store.get(k); }); return o; },
    importAll(obj) { Object.keys(obj || {}).forEach((k) => store.set(k, obj[k])); },
    clearAll() { store.keys().forEach((k) => store.remove(k)); }
  };

  const DEFAULTS = {
    theme: 'auto',              // auto (jour/nuit selon le soleil) | light | dark | system
    units: 'km',                // km | mi
    voiceEnabled: true,
    voiceURI: '',
    voiceRate: 1,
    alertVolume: 0.7,
    alertSound: true,
    alertCategories: {
      accident: true, jam: true, blocked: true, works: true, breakdown: true, object: true,
      danger: true, weather: true, other: true, speedcam: true, speedlimit: true, traffic: true, official: true
    },
    speedCameraMode: 'precise',    // off | zone | precise (plafonné par la loi du pays)
    speedTolerance: 5,          // km/h au-delà de la limite avant alerte
    routeMode: 'best',       // fastest | shortest | economic
    avoidTolls: false,
    avoidHighways: false,
    avoidFerries: false,
    preferHighways: false,
    vehicleType: 'car',         // car | van | truck
    vehicleHeight: 2.0, vehicleWidth: 1.9, vehicleWeight: 1.8, vehicleLength: 4.8,
    fuelConsumption: 6.5,       // L/100 km
    fuelPrice: 1.75,            // €/L
    showTraffic: true,
    autoReroute: true,
    northUp: false,
    keepAwake: true
  };

  const listeners = [];
  const settings = {
    DEFAULTS,
    all() { return Object.assign({}, DEFAULTS, store.get('settings', {})); },
    get(key) { const s = settings.all(); return s[key]; },
    set(key, value) {
      const s = store.get('settings', {});
      s[key] = value;
      store.set('settings', s);
      listeners.forEach((fn) => fn(key, value));
    },
    reset() { store.set('settings', {}); listeners.forEach((fn) => fn('*')); },
    onChange(fn) { listeners.push(fn); },
    effectiveTheme() {
      const t = settings.get('theme');
      if (t === 'system') return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      if (t === 'auto') return settings.isNight() ? 'dark' : 'light';
      return t;
    },
    /* Jour / nuit selon la hauteur réelle du soleil à l'endroit affiché sur la carte (sans demander la position).
       Formules NOAA simplifiées, précision ~1 min. Nuit = soleil sous -3° (crépuscule civil entamé). */
    sunElevation(lat, lon, date) {
      const d = date || new Date();
      const rad = Math.PI / 180;
      const jd = d.getTime() / 86400000 + 2440587.5, n = jd - 2451545.0;
      const L = (280.460 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * rad;
      const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
      const eps = (23.439 - 0.0000004 * n) * rad;
      const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
      const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
      const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
      const ha = ((gmst * 15 + lon) * rad) - ra;
      return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
    },
    isNight() {
      const v = store.get('lastView');
      const c = v && v.center ? v.center : [50.8466, 4.3528];
      return settings.sunElevation(c[0], c[1]) < -3;
    },
    applyTheme() {
      document.documentElement.dataset.theme = settings.effectiveTheme();
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = settings.effectiveTheme() === 'dark' ? '#0b1320' : '#f4f6f9';
    },
    routeOptions() {
      const s = settings.all();
      return {
        mode: s.routeMode, avoidTolls: s.avoidTolls, avoidHighways: s.avoidHighways,
        avoidFerries: s.avoidFerries, preferHighways: s.preferHighways,
        vehicle: { type: s.vehicleType, height: s.vehicleHeight, width: s.vehicleWidth, weight: s.vehicleWeight, length: s.vehicleLength }
      };
    }
  };

  // Thème appliqué au plus tôt pour éviter un flash
  settings.applyTheme();
  if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => settings.applyTheme());
  // Autre onglet ouvert : le thème changé ailleurs s'applique ici aussi
  window.addEventListener('storage', (e) => {
    if (e.key === 'gps.settings') { settings.applyTheme(); listeners.forEach((fn) => fn('theme', settings.get('theme'))); }
  });
  // Bascule jour/nuit automatique : contrôle chaque minute, prévient la carte si le thème change
  let lastTheme = settings.effectiveTheme();
  setInterval(() => {
    const t = settings.effectiveTheme();
    if (t !== lastTheme) { lastTheme = t; settings.applyTheme(); listeners.forEach((fn) => fn('theme', settings.get('theme'))); }
  }, 60000);

  GPS.store = store;
  GPS.settings = settings;
})(window.GPS = window.GPS || {});
