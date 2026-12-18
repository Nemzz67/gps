#!/usr/bin/env node
/* Génère les pages HTML à partir d'un gabarit commun : node tools/build-pages.js
 * Les pages produites sont statiques et s'ouvrent aussi par double-clic (scripts classiques, pas de modules). */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const V = '1.5.0';

const NAV = [
  { page: 'carte', href: 'index.html', label: 'Carte', icon: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>' },
  { page: 'navigation', href: 'navigation.html', label: 'Navigation', icon: '<path d="M12 2 4 21l8-4 8 4-8-19z"/>' },
  { page: 'trajet', href: 'trajet.html', label: 'TRAJET', icon: '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="12" cy="19" r="2"/><path d="M7 6h10M6 8l5 9M18 8l-5 9"/>', strong: true },
  { page: 'alertes', href: 'alertes.html', label: 'Alertes', icon: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17v.5"/>' },
  { page: 'favoris', href: 'favoris.html', label: 'Favoris', icon: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3z"/>' },
  { page: 'position', href: 'position.html', label: 'Position', icon: '<path d="M12 21s-7-6.1-7-11.5a7 7 0 0 1 14 0C19 14.9 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>' },
  { page: 'parametres', href: 'parametres.html', label: 'Réglages', icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>' }
];

const COMMON_JS = ['vendor/leaflet.js', 'vendor/maplibre-gl.js', 'vendor/leaflet-maplibre-gl.js', 'config/config.js', 'js/utils.js', 'js/store.js', 'js/app.js', 'js/map.js', 'js/geolocation.js',
  'js/search.js', 'js/voice.js', 'js/favorites.js', 'js/routing.js', 'js/poi.js', 'data/borders.js', 'js/radars.js', 'js/incidents.js', 'js/weather.js', 'js/traffic.js', 'js/alerts.js'];

function page(p) {
  const nav = NAV.map((n) => `<a href="${n.href}" data-page="${n.page}" class="nav__item${n.strong ? ' nav__item--strong' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${n.icon}</svg><span>${n.label}</span></a>`).join('\n      ');
  const css = ['vendor/leaflet.css', 'vendor/maplibre-gl.css', 'css/style.css', 'css/map.css'].concat(p.css || [], ['css/responsive.css']);
  const js = COMMON_JS.concat(p.js || []);
  return `<!DOCTYPE html>
<html lang="fr" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${p.title} — GPS</title>
  <meta name="description" content="${p.description}">
  <meta name="theme-color" content="#f4f6f9">
  <meta name="color-scheme" content="light dark">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <link rel="icon" href="assets/icons/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="assets/icons/apple-touch-icon.png">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <script src="js/theme-boot.js?v=${V}"></script>
  ${css.map((c) => `<link rel="stylesheet" href="${c}?v=${V}">`).join('\n  ')}
</head>
<body data-page="${p.page}">
  <a class="skip" href="#panel">Aller au contenu</a>
  <div class="app">
    <nav class="nav" aria-label="Navigation principale">
      <a class="brand" href="index.html" aria-label="GPS — accueil">
        <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" class="brand__bg"/><path d="M16 6 8.5 25l7.5-4 7.5 4L16 6z" class="brand__arrow"/></svg>
      </a>
      ${nav}
      <span class="nav__spacer"></span>
      <button class="nav__item nav__install" data-install hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg><span>Installer</span></button>
    </nav>

    <section class="panel" id="panel" data-sheet="${p.sheet || 'half'}" aria-label="${p.title}">
      <button class="panel__handle" aria-label="Agrandir ou réduire le panneau"><span></span></button>
      <button type="button" class="theme-btn" data-theme-toggle aria-label="Thème jour / nuit"></button>
      <div class="panel__scroll">
${p.panel}
      </div>
    </section>

    <main class="mapwrap">
      <div id="map" class="map" role="application" aria-label="Carte interactive"></div>
      <div class="map-tools" id="map-tools"></div>
      <div class="map-hint" id="poi-hint" hidden></div>
      <div class="net-status" id="net-status" hidden>Hors connexion</div>
${p.overlay || ''}
    </main>
  </div>
  <div class="toasts" id="toasts" aria-live="polite"></div>
  <noscript><div class="noscript">GPS nécessite JavaScript.</div></noscript>
  ${js.map((s) => `<script src="${s}?v=${V}"></script>`).join('\n  ')}
</body>
</html>
`;
}

const read = (f) => fs.readFileSync(path.join(__dirname, 'partials', f), 'utf8');

const PAGES = [
  { file: 'index.html', page: 'carte', title: 'Carte', description: 'Carte interactive, recherche d\'adresses et points d\'intérêt.', panel: read('carte.html'), js: ['js/pages/home.js'] },
  { file: 'navigation.html', page: 'navigation', title: 'Navigation', description: 'Itinéraires, guidage vocal et alertes routières.', panel: read('navigation.html'), overlay: read('guide-overlay.html'), css: ['css/navigation.css', 'css/alertes.css'], js: ['js/navigation.js'] },
  { file: 'trajet.html', page: 'trajet', title: 'TRAJET', description: 'Optimisation automatique de l\'ordre de passage d\'une tournée.', panel: read('trajet.html'), css: ['css/trajet.css'], js: ['js/route-optimizer.js', 'js/trajet.js'], sheet: 'full' },
  { file: 'alertes.html', page: 'alertes', title: 'Alertes', description: 'Alertes routières, dangers et signalements communautaires.', panel: read('alertes.html'), css: ['css/alertes.css'], js: ['js/pages/alertes.js'] },
  { file: 'favoris.html', page: 'favoris', title: 'Favoris', description: 'Domicile, travail, favoris, historique et tournées enregistrées.', panel: read('favoris.html'), js: ['js/pages/favoris.js'], sheet: 'full' },
  { file: 'position.html', page: 'position', title: 'Position', description: 'Activer ou non l\'utilisation de votre position (désactivée par défaut).', panel: read('position.html'), js: ['js/pages/position.js'], sheet: 'full' },
  { file: 'parametres.html', page: 'parametres', title: 'Paramètres', description: 'Thème, voix, alertes, unités et préférences d\'itinéraire.', panel: read('parametres.html'), js: ['vendor/qrcode.js', 'js/settings.js'], sheet: 'full' }
];

PAGES.forEach((p) => { fs.writeFileSync(path.join(ROOT, p.file), page(p)); console.log('✓ ' + p.file); });
