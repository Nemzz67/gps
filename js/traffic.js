/* Trafic temps réel : uniquement si un fournisseur est connecté via le backend (TomTom, clé côté serveur).
 * Sans fournisseur, l'application l'indique et N'AFFICHE AUCUN trafic simulé. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const T = {};
  let flowLayer = null;

  T.available = () => !!(GPS.ui.backend && GPS.ui.backend.ok && GPS.ui.backend.config && GPS.ui.backend.config.traffic);
  T.statusText = () => T.available()
    ? 'Trafic temps réel : connecté (' + GPS.ui.backend.config.trafficProvider + ')'
    : 'Trafic temps réel : non connecté — aucune donnée de trafic n\'est affichée (clé TomTom à configurer côté serveur).';

  T.showFlow = function (on) {
    const map = GPS.map.get();
    if (!map) return;
    if (on && T.available() && !flowLayer) {
      flowLayer = L.tileLayer(GPS.config.backendUrl + '/api/traffic/flow/{z}/{x}/{y}.png', { opacity: 0.75, maxZoom: 18, attribution: 'Trafic &copy; TomTom', zIndex: 5 }).addTo(map);
    } else if (!on && flowLayer) { flowLayer.remove(); flowLayer = null; }
  };

  // Incidents officiels/fournisseur (accidents, bouchons, fermetures, travaux) dans une emprise
  T.incidents = async function (bounds) {
    if (!T.available()) return [];
    const bbox = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].map((v) => v.toFixed(5)).join(',');
    const d = await U.fetchJSON(GPS.config.backendUrl + '/api/traffic/incidents?bbox=' + bbox, { timeout: 12000 });
    return d.incidents || [];
  };

  // Retard dû au trafic sur un itinéraire (TomTom calculateRoute avec trafic)
  T.routeDelay = async function (points) {
    if (!T.available()) return null;
    const d = await U.fetchJSON(GPS.config.backendUrl + '/api/traffic/route', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ points: points.slice(0, 50) }), timeout: 15000
    });
    return d; // {travelTime, trafficDelay, noTrafficTravelTime, length, updatedAt}
  };

  // Couleur d'un incident selon son importance
  T.ICON = { accident: '💥', jam: '🚗', closed: '⛔', works: '🚧', weather: '🌧️', danger: '⚠️', other: '📍' };

  document.addEventListener('gps:backend', () => {
    U.$$('[data-traffic-status]').forEach((el) => { el.textContent = T.statusText(); el.classList.toggle('is-on', T.available()); });
    if (T.available() && GPS.settings.get('showTraffic')) T.showFlow(true);
  });

  GPS.traffic = T;
})(window.GPS = window.GPS || {});
