/* Météo routière réelle via Open-Meteo (sans clé) : brouillard, neige, verglas, pluie forte, orages, vent. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const W = {};

  const CODES = {
    0: 'Ciel dégagé', 1: 'Peu nuageux', 2: 'Partiellement nuageux', 3: 'Couvert', 45: 'Brouillard', 48: 'Brouillard givrant',
    51: 'Bruine légère', 53: 'Bruine', 55: 'Bruine dense', 56: 'Bruine verglaçante', 57: 'Bruine verglaçante dense',
    61: 'Pluie faible', 63: 'Pluie', 65: 'Pluie forte', 66: 'Pluie verglaçante', 67: 'Pluie verglaçante forte',
    71: 'Neige faible', 73: 'Neige', 75: 'Neige forte', 77: 'Grains de neige', 80: 'Averses', 81: 'Averses', 82: 'Averses violentes',
    85: 'Averses de neige', 86: 'Fortes averses de neige', 95: 'Orage', 96: 'Orage avec grêle', 99: 'Orage avec forte grêle'
  };
  W.label = (c) => CODES[c] || 'Météo';

  W.current = async function (points) {
    const lat = points.map((p) => p[0].toFixed(3)).join(','), lon = points.map((p) => p[1].toFixed(3)).join(',');
    const url = GPS.config.weatherUrl + '?latitude=' + lat + '&longitude=' + lon +
      '&current=temperature_2m,precipitation,weather_code,visibility,wind_gusts_10m,is_day&timezone=auto';
    const d = await U.fetchJSON(url, { timeout: 12000 });
    return (Array.isArray(d) ? d : [d]).map((x) => Object.assign({ time: x.current && x.current.time }, x.current));
  };

  // Évalue un relevé → danger éventuel
  W.hazard = function (c) {
    if (!c) return null;
    const code = c.weather_code, t = c.temperature_2m, vis = c.visibility, gust = c.wind_gusts_10m;
    if ([56, 57, 66, 67].includes(code)) return { kind: 'ice', label: 'Pluie verglaçante — risque de verglas', severity: 3 };
    if (t != null && t <= 1 && (c.precipitation > 0 || [51, 53, 55, 61, 63, 65, 80, 81, 82].includes(code))) return { kind: 'ice', label: 'Précipitations à ' + Math.round(t) + ' °C — risque de verglas', severity: 3 };
    if ([71, 73, 75, 77, 85, 86].includes(code)) return { kind: 'snow', label: W.label(code), severity: code >= 75 ? 3 : 2 };
    if ([45, 48].includes(code) || (vis != null && vis < 400)) return { kind: 'fog', label: (code === 48 ? 'Brouillard givrant' : 'Brouillard') + (vis != null ? ' — visibilité ' + Math.round(vis) + ' m' : ''), severity: vis != null && vis < 150 ? 3 : 2 };
    if ([95, 96, 99].includes(code)) return { kind: 'storm', label: W.label(code), severity: 3 };
    if ([65, 82].includes(code)) return { kind: 'rain', label: W.label(code) + ' — risque d\'aquaplaning', severity: 2 };
    if (gust != null && gust >= 70) return { kind: 'wind', label: 'Rafales à ' + Math.round(gust) + ' km/h', severity: gust >= 90 ? 3 : 2 };
    if (t != null && t <= 0) return { kind: 'cold', label: 'Température négative (' + Math.round(t) + ' °C) — prudence, plaques de verglas possibles', severity: 1 };
    return null;
  };

  // Échantillonne l'itinéraire (≤ 10 points, ~1 tous les 25 km) et renvoie les dangers météo avec leur position
  W.forRoute = async function (route) {
    const total = route.cum[route.cum.length - 1];
    const step = Math.max(15000, total / 9);
    const samples = [];
    let idx = 0;
    for (let d = 0; d <= total; d += step) {
      while (idx < route.cum.length - 1 && route.cum[idx] < d) idx++;
      samples.push({ along: route.cum[idx], point: route.coords[idx] });
    }
    const data = await W.current(samples.map((s) => s.point));
    const out = [];
    data.forEach((c, i) => {
      const h = W.hazard(c);
      if (h) out.push({ id: 'wx-' + i, type: 'weather', category: 'weather', icon: { ice: '🧊', snow: '❄️', fog: '🌫️', storm: '⛈️', rain: '🌧️', wind: '💨', cold: '🥶' }[h.kind], label: h.label, severity: h.severity, lat: samples[i].point[0], lon: samples[i].point[1], along: Math.max(0, samples[i].along - step / 2), source: 'Open-Meteo (prévision actuelle, modèle)', updatedAt: c.time ? new Date(c.time).getTime() || Date.now() : Date.now(), uncertain: true });
    });
    return { hazards: out, samples: data };
  };

  GPS.weather = W;
})(window.GPS = window.GPS || {});
