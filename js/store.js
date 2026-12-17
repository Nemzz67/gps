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
    theme: 'auto',              // auto | light | dark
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
    speedCameraMode: 'zone',    // off | zone | precise (plafonné par la loi du pays)
    speedTolerance: 5,          // km/h au-delà de la limite avant alerte
    routeMode: 'fastest',       // fastest | shortest | economic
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
      if (t === 'auto') return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      return t;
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

  GPS.store = store;
  GPS.settings = settings;
})(window.GPS = window.GPS || {});
