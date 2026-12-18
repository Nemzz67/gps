/* Géolocalisation : uniquement après consentement explicite. Aucune position n'est inventée. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const G = { last: null, watching: false };
  let watchId = null, marker = null, accCircle = null, listeners = [], lastFix = null;

  const ERR = {
    1: 'Autorisation de localisation refusée. Autorisez-la dans les réglages du navigateur.',
    2: 'Position indisponible (signal GPS ou réseau absent).',
    3: 'Délai de localisation dépassé.'
  };

  G.supported = () => 'geolocation' in navigator;

  /* Interrupteur général « Utiliser ma position » (onglet Position), DÉSACTIVÉ par défaut.
   * Tant qu'il est coupé, l'application n'appelle jamais l'API de géolocalisation : le navigateur ne demande rien. */
  G.enabled = () => GPS.store.get('geo.enabled') === true;
  G.setEnabled = function (on) {
    GPS.store.set('geo.enabled', !!on);
    if (!on) G.stop();
    document.documentElement.classList.toggle('geo-off', !on);
    document.dispatchEvent(new CustomEvent('gps:geo', { detail: { enabled: !!on } }));
  };
  document.documentElement.classList.toggle('geo-off', !G.enabled());
  async function ensureConsent() {
    if (G.enabled()) return true;
    GPS.ui.toast('Localisation désactivée. Activez-la dans l\'onglet Position si vous le souhaitez.', 'info', { duration: 6000, action: { label: 'Onglet Position', run: () => { location.href = 'position.html'; } } });
    return false;
  }
  G.revokeConsent = () => G.setEnabled(false);

  function toFix(pos) {
    const c = pos.coords;
    return {
      lat: c.latitude, lon: c.longitude, accuracy: c.accuracy,
      heading: (c.heading != null && !isNaN(c.heading)) ? c.heading : null,
      speed: (c.speed != null && !isNaN(c.speed)) ? c.speed : null,   // m/s
      time: pos.timestamp || Date.now(), simulated: !!pos.simulated
    };
  }

  // Cap calculé si le capteur n'en fournit pas
  function enrich(fix) {
    if (lastFix && fix.heading == null) {
      const d = U.haversine([lastFix.lat, lastFix.lon], [fix.lat, fix.lon]);
      if (d > 4) fix.heading = U.bearing([lastFix.lat, lastFix.lon], [fix.lat, fix.lon]);
      else fix.heading = lastFix.heading;
    }
    if (lastFix && fix.speed == null) {
      const dt = (fix.time - lastFix.time) / 1000;
      if (dt > 0.5) fix.speed = U.haversine([lastFix.lat, lastFix.lon], [fix.lat, fix.lon]) / dt;
    }
    lastFix = fix;
    return fix;
  }

  G.drawMarker = function (fix) {
    const map = GPS.map.get();
    if (!map) return;
    const ll = [fix.lat, fix.lon];
    const rot = fix.heading != null ? fix.heading : 0;
    const html = '<div class="me' + (fix.heading != null ? ' me--heading' : '') + (fix.simulated ? ' me--sim' : '') + '" style="--rot:' + rot + 'deg"><div class="me__arrow"></div><div class="me__dot"></div></div>';
    if (!marker) {
      marker = L.marker(ll, { icon: L.divIcon({ className: 'me-wrap', html, iconSize: [44, 44], iconAnchor: [22, 22] }), zIndexOffset: 1000, keyboard: false, interactive: false }).addTo(map);
      accCircle = L.circle(ll, { radius: fix.accuracy || 0, className: 'acc-circle', interactive: false }).addTo(map);
    } else {
      marker.setLatLng(ll);
      const el = marker.getElement();
      if (el) {
        const me = el.querySelector('.me');
        me.style.setProperty('--rot', rot + 'deg');
        me.classList.toggle('me--heading', fix.heading != null);
        me.classList.toggle('me--sim', !!fix.simulated);
      }
      accCircle.setLatLng(ll).setRadius(fix.accuracy || 0);
    }
  };

  G.locateOnce = async function (opts) {
    opts = opts || {};
    if (!G.supported()) { GPS.ui.toast('La géolocalisation n\'est pas prise en charge par ce navigateur.', 'error'); return null; }
    if (!(await ensureConsent())) return null;
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition((pos) => {
        const fix = enrich(toFix(pos));
        G.last = fix;
        G.drawMarker(fix);
        if (opts.fly) GPS.map.get().flyTo([fix.lat, fix.lon], Math.max(GPS.map.get().getZoom(), 15), { duration: 0.8 });
        resolve(fix);
      }, (err) => {
        let msg = ERR[err.code] || err.message;
        if (!window.isSecureContext) msg += ' (contexte non sécurisé : ouvrez l\'application via http://localhost ou https)';
        GPS.ui.toast(msg, 'error');
        resolve(null);
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
    });
  };

  G.watch = async function (cb) {
    if (cb) listeners.push(cb);
    if (G.watching) return true;
    if (!G.supported() || !(await ensureConsent())) return false;
    G.watching = true;
    watchId = navigator.geolocation.watchPosition((pos) => {
      const fix = enrich(toFix(pos));
      G.last = fix;
      G.drawMarker(fix);
      listeners.forEach((fn) => fn(fix));
    }, (err) => {
      GPS.ui.toast(ERR[err.code] || err.message, err.code === 1 ? 'error' : 'warn');
      if (err.code === 1) G.stop();
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 1000 });
    return true;
  };

  // Injection de positions par le mode démonstration (clairement signalé comme simulation)
  G.inject = function (fix) {
    fix.simulated = true;
    fix = enrich(fix);
    G.last = fix;
    G.drawMarker(fix);
    listeners.forEach((fn) => fn(fix));
  };

  // Abonnement sans démarrer le capteur (utilisé par la simulation)
  G.listen = function (cb) { if (!listeners.includes(cb)) listeners.push(cb); };

  G.off = function (cb) { listeners = listeners.filter((f) => f !== cb); };

  G.stop = function () {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; G.watching = false; listeners = [];
  };

  GPS.geo = G;
})(window.GPS = window.GPS || {});
