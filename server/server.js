#!/usr/bin/env node
/* GPS — serveur Node.js sans dépendance.
 *  - sert l'application (nécessaire pour la PWA / le service worker et la géolocalisation hors file://)
 *  - signalements communautaires partagés (validité, votes, anti-abus)
 *  - comptes utilisateurs (scrypt) et synchronisation des favoris/historique
 *  - proxy trafic TomTom : la clé reste côté serveur (variable TOMTOM_API_KEY ou server/.env)
 * Lancement : node server/server.js   (port 8787 par défaut, variable PORT)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const STORE = process.env.GPS_STORAGE || path.join(__dirname, 'storage');
fs.mkdirSync(path.join(STORE, 'sync'), { recursive: true });

/* ---------- Configuration (.env facultatif, jamais servi) ---------- */
(function loadEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
})();
const PORT = +process.env.PORT || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const TOMTOM = process.env.TOMTOM_API_KEY || '';
const VERSION = '1.0.0';

// Doit rester aligné avec config/config.js (durée de validité en minutes)
const CATEGORIES = {
  accident: { ttl: 120, severity: 3 }, jam: { ttl: 60, severity: 2 }, blocked: { ttl: 240, severity: 3 },
  works: { ttl: 2880, severity: 1 }, breakdown: { ttl: 60, severity: 2 }, object: { ttl: 60, severity: 2 },
  danger: { ttl: 120, severity: 2 }, weather: { ttl: 180, severity: 2 }, other: { ttl: 90, severity: 1 }
};

/* ---------- Persistance JSON (écriture atomique) ---------- */
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(STORE, file), 'utf8')); } catch (e) { return fallback; }
}
const pendingWrites = {};
function writeJSON(file, data) {
  clearTimeout(pendingWrites[file]);
  pendingWrites[file] = setTimeout(() => {
    const p = path.join(STORE, file), tmp = p + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, p);
  }, 200);
}

const db = {
  reports: readJSON('reports.json', []),
  users: readJSON('users.json', []),
  sessions: readJSON('sessions.json', {})
};
const SALT = (() => {
  let s = readJSON('secret.json', null);
  if (!s) { s = { salt: crypto.randomBytes(32).toString('hex') }; fs.writeFileSync(path.join(STORE, 'secret.json'), JSON.stringify(s)); }
  return s.salt;
})();
const hashId = (v) => crypto.createHmac('sha256', SALT).update(String(v)).digest('hex').slice(0, 24);

/* ---------- Limitation de débit (fenêtre glissante) ---------- */
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { buckets.set(key, arr); return true; }
  arr.push(now); buckets.set(key, arr);
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > 3600e3) buckets.delete(k); }, 600e3).unref();

/* ---------- Utilitaires HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2', '.md': 'text/plain; charset=utf-8' };
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tiles.openfreemap.org https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.tile.openstreetmap.fr",
  "connect-src 'self' https://valhalla1.openstreetmap.de https://router.project-osrm.org https://photon.komoot.io https://nominatim.openstreetmap.org https://overpass-api.de https://overpass.private.coffee https://overpass.kumi.systems https://maps.mail.ru https://api.open-meteo.com https://tiles.openfreemap.org https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.tile.openstreetmap.fr",
  "media-src 'self'", "worker-src 'self' blob:", "child-src blob:", "manifest-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"
].join('; ');

function secHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

function cors(req, res) {
  const o = req.headers.origin;
  // Autorise l'application ouverte en file:// (origine « null ») et les origines locales
  if (o && (o === 'null' || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o))) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, status, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(body);
}
const fail = (res, status, msg) => send(res, status, { error: msg });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Requête trop volumineuse'), { status: 413 })); req.removeAllListeners('data'); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(Object.assign(new Error('JSON invalide'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const ipOf = (req) => (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const R = 6371008.8;
const dist = (a, b) => { const r = (d) => d * Math.PI / 180; const s = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };

/* ---------- Signalements ---------- */
function purge() {
  const now = Date.now();
  const before = db.reports.length;
  db.reports = db.reports.filter((r) => r.expiresAt > now && !r.invalid);
  if (db.reports.length !== before) writeJSON('reports.json', db.reports);
}
setInterval(purge, 60e3).unref();

const publicReport = (r, me) => ({
  id: r.id, category: r.category, lat: r.lat, lon: r.lon, severity: r.severity, description: r.description,
  createdAt: r.createdAt, expiresAt: r.expiresAt, confirms: r.confirms, denies: r.denies, positionSource: r.positionSource,
  mine: me ? r.author === me : false
});

function reliability(r) { return r.denies >= r.confirms + 2 ? 'invalid' : 'ok'; }

async function reportsApi(req, res, url, parts) {
  purge();
  const ip = ipOf(req);
  const client = clean(req.headers['x-client-id'], 64) || 'anon';
  const who = hashId(ip + '|' + client);
  const ipKey = hashId(ip);

  if (req.method === 'GET' && parts.length === 2) {
    let list = db.reports;
    const bbox = (url.searchParams.get('bbox') || '').split(',').map(Number);
    if (bbox.length === 4 && bbox.every((v) => !isNaN(v))) {
      const [w, s, e, n] = bbox;
      list = list.filter((r) => r.lon >= w && r.lon <= e && r.lat >= s && r.lat <= n);
    }
    return send(res, 200, { reports: list.slice(0, 500).map((r) => publicReport(r, who)), serverTime: Date.now() });
  }

  if (req.method === 'POST' && parts.length === 2) {
    const b = await readBody(req, 4096);
    const cat = CATEGORIES[b.category];
    const lat = +b.lat, lon = +b.lon;
    if (!cat) return fail(res, 400, 'Catégorie inconnue.');
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) || (lat === 0 && lon === 0)) return fail(res, 400, 'Position invalide.');
    if (limited('rep30:' + ipKey, 1, 30e3) || limited('rep30c:' + who, 1, 30e3)) return fail(res, 429, 'Patientez 30 secondes entre deux signalements.');
    if (limited('reph:' + ipKey, 10, 3600e3)) return fail(res, 429, 'Limite atteinte : 10 signalements par heure.');
    const severity = Math.max(1, Math.min(3, parseInt(b.severity, 10) || cat.severity));
    const now = Date.now();
    // Doublon : même catégorie à moins de 150 m → compte comme une confirmation
    const dup = db.reports.find((r) => r.category === b.category && dist([r.lat, r.lon], [lat, lon]) < 150);
    if (dup) {
      if (!dup.voters.includes(who) && dup.author !== who) {
        dup.voters.push(who); dup.confirms++;
        dup.expiresAt = Math.min(dup.createdAt + cat.ttl * 2 * 60e3, Math.max(dup.expiresAt, now + cat.ttl * 60e3));
        writeJSON('reports.json', db.reports);
      }
      return send(res, 200, { report: publicReport(dup, who), merged: true });
    }
    const r = {
      id: crypto.randomBytes(9).toString('base64url'), category: b.category, lat: +lat.toFixed(6), lon: +lon.toFixed(6), severity,
      description: clean(b.description, 280), positionSource: b.positionSource === 'map' ? 'map' : 'gps',
      createdAt: now, expiresAt: now + cat.ttl * 60e3, confirms: 1, denies: 0, author: who, voters: [who], invalid: false
    };
    db.reports.push(r);
    if (db.reports.length > 20000) db.reports.splice(0, db.reports.length - 20000);
    writeJSON('reports.json', db.reports);
    return send(res, 201, { report: publicReport(r, who) });
  }

  if (req.method === 'POST' && parts.length === 4 && parts[3] === 'vote') {
    if (limited('vote:' + ipKey, 60, 3600e3)) return fail(res, 429, 'Trop de votes, réessayez plus tard.');
    const r = db.reports.find((x) => x.id === parts[2]);
    if (!r) return fail(res, 404, 'Signalement introuvable ou expiré.');
    const b = await readBody(req, 512);
    if (b.vote !== 'confirm' && b.vote !== 'deny') return fail(res, 400, 'Vote invalide.');
    if (r.voters.includes(who) || r.voters.includes('ip:' + ipKey)) return fail(res, 409, 'Vous avez déjà donné votre avis sur ce signalement.');
    r.voters.push(who, 'ip:' + ipKey);
    const cat = CATEGORIES[r.category];
    if (b.vote === 'confirm') { r.confirms++; r.expiresAt = Math.min(r.createdAt + cat.ttl * 2 * 60e3, Math.max(r.expiresAt, Date.now() + cat.ttl * 30e3)); }
    else { r.denies++; if (reliability(r) === 'invalid') r.invalid = true; }
    writeJSON('reports.json', db.reports);
    return send(res, 200, { report: publicReport(r, who), removed: r.invalid });
  }
  return fail(res, 404, 'Route inconnue.');
}

/* ---------- Comptes ---------- */
const scrypt = (pw, salt) => new Promise((ok, ko) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? ko(e) : ok(k.toString('hex')))));
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');

function userFromReq(req) {
  const m = (req.headers.authorization || '').match(/^Bearer ([A-Za-z0-9_-]{20,})$/);
  if (!m) return null;
  const s = db.sessions[tokenHash(m[1])];
  if (!s || s.expires < Date.now()) return null;
  return db.users.find((u) => u.id === s.userId) || null;
}

async function authApi(req, res, parts) {
  const ip = ipOf(req);
  const action = parts[2];
  if (action === 'logout') {
    const m = (req.headers.authorization || '').match(/^Bearer (.+)$/);
    if (m) { delete db.sessions[tokenHash(m[1])]; writeJSON('sessions.json', db.sessions); }
    return send(res, 200, { ok: true });
  }
  if (req.method !== 'POST' || (action !== 'login' && action !== 'register')) return fail(res, 404, 'Route inconnue.');
  const b = await readBody(req, 2048);
  const email = clean(b.email, 254).toLowerCase();
  const pw = String(b.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail(res, 400, 'E-mail invalide.');
  if (pw.length < 10 || pw.length > 200) return fail(res, 400, 'Le mot de passe doit contenir entre 10 et 200 caractères.');
  if (limited('auth:' + hashId(ip), 10, 900e3) || limited('authm:' + email, 5, 900e3)) return fail(res, 429, 'Trop de tentatives, réessayez dans 15 minutes.');
  let user = db.users.find((u) => u.email === email);
  if (action === 'register') {
    if (user) return fail(res, 409, 'Un compte existe déjà avec cet e-mail.');
    const salt = crypto.randomBytes(16).toString('hex');
    user = { id: crypto.randomUUID(), email, salt, hash: await scrypt(pw, salt), createdAt: Date.now() };
    db.users.push(user); writeJSON('users.json', db.users);
  } else {
    const fake = '0'.repeat(32);
    const h = await scrypt(pw, user ? user.salt : fake);
    if (!user || !crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(user.hash, 'hex'))) return fail(res, 401, 'E-mail ou mot de passe incorrect.');
  }
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions[tokenHash(token)] = { userId: user.id, expires: Date.now() + 30 * 86400e3 };
  for (const [k, s] of Object.entries(db.sessions)) if (s.expires < Date.now()) delete db.sessions[k];
  writeJSON('sessions.json', db.sessions);
  return send(res, 200, { token, user: { id: user.id, email: user.email } });
}

async function syncApi(req, res) {
  const user = userFromReq(req);
  if (!user) return fail(res, 401, 'Connexion requise.');
  const file = path.join(STORE, 'sync', user.id.replace(/[^a-f0-9-]/g, '') + '.json');
  if (req.method === 'GET') {
    try { return send(res, 200, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { return send(res, 200, { data: null }); }
  }
  const b = await readBody(req, 600 * 1024);
  if (!b.data || typeof b.data !== 'object') return fail(res, 400, 'Données invalides.');
  const allowed = ['settings', 'fav.home', 'fav.work', 'fav.places', 'history', 'frequent', 'savedRoutes', 'tours'];
  const data = {};
  allowed.forEach((k) => { if (k in b.data) data[k] = b.data[k]; });
  fs.writeFileSync(file, JSON.stringify({ data, updatedAt: Date.now() }));
  return send(res, 200, { ok: true });
}

/* ---------- Trafic (TomTom, clé côté serveur) ---------- */
const ICON_CAT = { 1: ['accident', 'Accident', 3], 2: ['weather', 'Brouillard', 2], 3: ['danger', 'Conditions dangereuses', 2], 4: ['weather', 'Pluie', 1], 5: ['weather', 'Verglas', 3], 6: ['jam', 'Embouteillage', 2], 7: ['works', 'Voie fermée', 2], 8: ['closed', 'Route fermée', 3], 9: ['works', 'Travaux', 1], 10: ['weather', 'Vent', 2], 11: ['weather', 'Inondation', 3], 14: ['danger', 'Véhicule en panne', 2] };
const trafficCache = new Map();

async function tomtomJSON(url, opts) {
  const r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(12000) }, opts || {}));
  if (!r.ok) throw Object.assign(new Error('TomTom HTTP ' + r.status), { status: 502 });
  return r.json();
}

async function trafficApi(req, res, url, parts) {
  if (!TOMTOM) return fail(res, 503, 'Aucun fournisseur de trafic configuré (TOMTOM_API_KEY).');
  const ipKey = hashId(ipOf(req));
  if (parts[2] === 'flow') {
    const [z, x, yPng] = parts.slice(3);
    const y = (yPng || '').replace(/\.png$/, '');
    if (![z, x, y].every((v) => /^\d{1,7}$/.test(v)) || +z > 22) return fail(res, 400, 'Tuile invalide.');
    if (limited('flow:' + ipKey, 600, 60e3)) return fail(res, 429, 'Trop de requêtes.');
    const r = await fetch(`https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?key=${TOMTOM}&tileSize=256`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return fail(res, 502, 'Tuile trafic indisponible.');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=60' });
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  if (parts[2] === 'incidents') {
    const bbox = (url.searchParams.get('bbox') || '').split(',').map(Number);
    if (bbox.length !== 4 || bbox.some(isNaN)) return fail(res, 400, 'bbox invalide.');
    const [w, s, e, n] = bbox;
    const area = (e - w) * 111 * Math.cos(((s + n) / 2) * Math.PI / 180) * (n - s) * 111;
    if (area > 10000) return send(res, 200, { incidents: [], note: 'Zone trop grande (> 10 000 km²) : zoomez.' });
    if (limited('inc:' + ipKey, 120, 60e3)) return fail(res, 429, 'Trop de requêtes.');
    const key = bbox.map((v) => v.toFixed(2)).join(',');
    const c = trafficCache.get(key);
    if (c && Date.now() - c.at < 60e3) return send(res, 200, c.data);
    const fields = '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description},startTime,from,to,delay,roadNumbers,lastReportTime}}}';
    const d = await tomtomJSON(`https://api.tomtom.com/traffic/services/5/incidentDetails?key=${TOMTOM}&bbox=${w},${s},${e},${n}&fields=${encodeURIComponent(fields)}&language=fr-FR&timeValidityFilter=present`);
    const incidents = (d.incidents || []).map((it) => {
      const p = it.properties || {};
      const coords = it.geometry.type === 'Point' ? it.geometry.coordinates : it.geometry.coordinates[0];
      const [cat, label, sev] = ICON_CAT[p.iconCategory] || ['other', 'Incident', 1];
      const desc = (p.events || []).map((ev) => ev.description).filter(Boolean).join(', ');
      return { id: p.id, category: cat, label: desc || label, lat: coords[1], lon: coords[0], severity: Math.max(sev, p.magnitudeOfDelay >= 3 ? 3 : p.magnitudeOfDelay === 2 ? 2 : 1), delay: p.delay || 0, from: p.from, to: p.to, roads: p.roadNumbers, updatedAt: p.lastReportTime ? Date.parse(p.lastReportTime) : Date.now(), source: 'TomTom Traffic' };
    });
    const data = { incidents, updatedAt: Date.now() };
    trafficCache.set(key, { at: Date.now(), data });
    if (trafficCache.size > 500) trafficCache.delete(trafficCache.keys().next().value);
    return send(res, 200, data);
  }
  if (parts[2] === 'route' && req.method === 'POST') {
    if (limited('troute:' + ipKey, 30, 60e3)) return fail(res, 429, 'Trop de requêtes.');
    const b = await readBody(req, 64 * 1024);
    const pts = (b.points || []).filter((p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && isFinite(v))).slice(0, 100);
    if (pts.length < 2) return fail(res, 400, 'Points invalides.');
    const a = pts[0], z = pts[pts.length - 1];
    const d = await tomtomJSON(`https://api.tomtom.com/routing/1/calculateRoute/${a[0]},${a[1]}:${z[0]},${z[1]}/json?key=${TOMTOM}&traffic=true&computeTravelTimeFor=all&routeType=fastest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ supportingPoints: pts.map((p) => ({ latitude: p[0], longitude: p[1] })) })
    });
    const s = d.routes && d.routes[0] && d.routes[0].summary;
    if (!s) return fail(res, 502, 'Réponse trafic inattendue.');
    return send(res, 200, { travelTime: s.travelTimeInSeconds, trafficDelay: s.trafficDelayInSeconds, noTrafficTravelTime: s.noTrafficTravelTimeInSeconds, length: s.lengthInMeters, updatedAt: Date.now(), source: 'TomTom Routing' });
  }
  return fail(res, 404, 'Route inconnue.');
}

/* ---------- Fichiers statiques ---------- */
const BLOCKED = /^\/(server|tests|tools|node_modules|docs\/private|\.)|\/\.|\.env$|package(-lock)?\.json$|skills-lock\.json$/;
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  if (BLOCKED.test(p)) return fail(res, 404, 'Introuvable.');
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep)) return fail(res, 403, 'Interdit.');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><title>Introuvable</title><p>Page introuvable. <a href="/">Retour à la carte</a></p>');
    }
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size };
    if (ext === '.html') { headers['Content-Security-Policy'] = CSP; headers['Cache-Control'] = 'no-cache'; }
    else if (p === '/service-worker.js') { headers['Cache-Control'] = 'no-cache'; headers['Service-Worker-Allowed'] = '/'; }
    else headers['Cache-Control'] = url.search ? 'public, max-age=604800, immutable' : 'public, max-age=3600';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------- Routeur ---------- */
const server = http.createServer(async (req, res) => {
  secHeaders(res);
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (parts[0] === 'api') {
      cors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (limited('api:' + hashId(ipOf(req)), 600, 60e3)) return fail(res, 429, 'Trop de requêtes.');
      if (parts[1] === 'config') return send(res, 200, { version: VERSION, traffic: !!TOMTOM, trafficProvider: TOMTOM ? 'TomTom' : null, reports: true, accounts: true, categories: CATEGORIES });
      if (parts[1] === 'health') return send(res, 200, { ok: true, reports: db.reports.length, uptime: process.uptime() });
      if (parts[1] === 'reports') return await reportsApi(req, res, url, parts);
      if (parts[1] === 'auth') return await authApi(req, res, parts);
      if (parts[1] === 'sync') return await syncApi(req, res);
      if (parts[1] === 'traffic') return await trafficApi(req, res, url, parts);
      return fail(res, 404, 'Route inconnue.');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Méthode non autorisée.');
    return serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Erreur interne.');
    if (!e.status) console.error(e);
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`GPS — serveur prêt : http://localhost:${PORT}`);
    console.log(`Trafic temps réel : ${TOMTOM ? 'TomTom connecté' : 'non configuré (définir TOMTOM_API_KEY dans server/.env)'}`);
  });
  const flush = () => { Object.keys(pendingWrites).forEach((f) => clearTimeout(pendingWrites[f])); fs.writeFileSync(path.join(STORE, 'reports.json'), JSON.stringify(db.reports)); fs.writeFileSync(path.join(STORE, 'users.json'), JSON.stringify(db.users)); fs.writeFileSync(path.join(STORE, 'sessions.json'), JSON.stringify(db.sessions)); process.exit(0); };
  process.on('SIGINT', flush); process.on('SIGTERM', flush);
}

module.exports = { server, db };
