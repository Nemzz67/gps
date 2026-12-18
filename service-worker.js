/* GPS — service worker.
 * - Interface (HTML/CSS/JS/icônes) : mise en cache à l'installation, stratégie « stale-while-revalidate ».
 * - Tuiles de carte : uniquement celles déjà consultées, 600 max, 7 jours (pas de téléchargement en masse,
 *   conformément à la politique d'usage des tuiles OpenStreetMap).
 * - Itinéraires, recherche, trafic, signalements, météo : réseau uniquement (jamais de données périmées présentées comme actuelles).
 */
const VERSION = 'gps-v1.5.0';
const SHELL = 'shell-' + VERSION;
const TILES = 'tiles-v1';
const MAX_TILES = 1500;
const TILE_MAX_AGE = 7 * 86400e3;
const ASSETS = [
  './', 'index.html', 'trajet.html', 'navigation.html', 'alertes.html', 'favoris.html', 'parametres.html', 'position.html', 'offline.html', 'manifest.json',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/leaflet-maplibre-gl.js', 'vendor/qrcode.js', 'vendor/images/layers.png', 'vendor/images/layers-2x.png', 'vendor/images/marker-icon.png',
  'config/config.js', 'css/style.css', 'css/map.css', 'css/trajet.css', 'css/navigation.css', 'css/alertes.css', 'css/responsive.css',
  'js/theme-boot.js', 'js/utils.js', 'js/store.js', 'js/app.js', 'js/map.js', 'js/geolocation.js', 'js/search.js', 'js/voice.js', 'js/favorites.js', 'js/routing.js',
  'js/poi.js', 'data/borders.js', 'js/radars.js', 'js/incidents.js', 'js/weather.js', 'js/traffic.js', 'js/alerts.js', 'js/route-optimizer.js', 'js/trajet.js', 'js/navigation.js',
  'js/settings.js', 'js/pages/position.js', 'js/pages/home.js', 'js/pages/alertes.js', 'js/pages/favoris.js',
  'assets/icons/icon.svg', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/icons/maskable-512.png', 'assets/icons/apple-touch-icon.png'
];
const TILE_HOSTS = /tiles\.openfreemap\.org$|(^|\.)tile\.openstreetmap\.org$|tile\.openstreetmap\.fr$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('shell-') && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

async function trimTiles() {
  const c = await caches.open(TILES);
  const keys = await c.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((k) => c.delete(k)));
}

async function tile(req) {
  const c = await caches.open(TILES);
  const hit = await c.match(req);
  if (hit && Date.now() - +(hit.headers.get('x-sw-cached') || 0) < TILE_MAX_AGE) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      const body = await res.clone().blob();
      const headers = new Headers(res.type === 'opaque' ? {} : res.headers);
      headers.set('x-sw-cached', String(Date.now()));
      if (res.type !== 'opaque') { c.put(req, new Response(body, { status: res.status, headers })); trimTiles(); }
    }
    return res;
  } catch (err) {
    if (hit) return hit;
    throw err;
  }
}

async function shell(req) {
  const c = await caches.open(SHELL);
  const hit = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => null);
  if (hit) { net; return hit; }
  const res = await net;
  if (res) return res;
  if (req.mode === 'navigate') return c.match('offline.html');
  return new Response('', { status: 504 });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (TILE_HOSTS.test(url.hostname)) { e.respondWith(tile(req)); return; }
  if (url.origin === location.origin && !url.pathname.startsWith('/api/')) { e.respondWith(shell(req)); return; }
  // Tout le reste (API externes, /api) : réseau direct, pas de cache.
});
