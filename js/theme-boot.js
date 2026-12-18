/* Chargé dans <head>, avant l'affichage : applique tout de suite le thème jour/nuit à toute la page
 * (évite le flash blanc à chaque changement d'onglet). La logique complète reste dans store.js. */
(function () {
  'use strict';
  function get(k) { try { return JSON.parse(localStorage.getItem('gps.' + k)); } catch (e) { return null; } }
  function sunElev(lat, lon) {
    var rad = Math.PI / 180, n = Date.now() / 86400000 + 2440587.5 - 2451545.0;
    var L = (280.460 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * rad;
    var lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, eps = (23.439 - 0.0000004 * n) * rad;
    var dec = Math.asin(Math.sin(eps) * Math.sin(lam)), ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
    var ha = (((18.697374558 + 24.06570982441908 * n) % 24) * 15 + lon) * rad - ra;
    return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
  }
  var s = get('settings') || {}, t = s.theme || 'auto', dark;
  if (t === 'dark') dark = true;
  else if (t === 'light') dark = false;
  else if (t === 'system') dark = !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  else { var v = get('lastView'), c = v && v.center ? v.center : [50.8466, 4.3528]; dark = sunElev(c[0], c[1]) < -3; }
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = dark ? '#0b1320' : '#f4f6f9';
})();
