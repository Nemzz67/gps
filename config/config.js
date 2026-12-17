/* GPS — configuration des fournisseurs.
 * Changer de fournisseur = modifier ce fichier, pas le code des modules.
 * Aucune clé privée ici : les services à clé (TomTom trafic) passent par le backend Node (server/).
 */
window.GPS = window.GPS || {};

GPS.config = {
  appName: 'GPS',
  version: '1.0.0',

  // Adresse HTTPS publique où l'application est publiée (utilisée pour le QR code d'installation sur téléphone).
  // Laisser vide tant qu'elle n'est pas publiée. Si la page est déjà ouverte en HTTPS, son adresse est utilisée.
  publicUrl: 'https://nemzz67.github.io/gps/',

  // Backend Node (signalements partagés, comptes, proxy trafic). Si la page est servie par le
  // backend, on l'utilise ; sinon (double-clic, file://) on essaie le port local par défaut.
  // Sur un hébergement statique (GitHub Pages), il n'y a pas de serveur : mode local, sans requête inutile.
  backendUrl: /\.github\.io$/.test(location.hostname) ? null
    : (location.protocol === 'http:' || location.protocol === 'https:')
      ? location.origin
      : 'http://localhost:8787',

  routing: {
    primary: 'valhalla',               // 'valhalla' | 'osrm'
    valhallaUrl: 'https://valhalla1.openstreetmap.de',  // instance publique FOSSGIS (usage raisonnable)
    osrmUrl: 'https://router.project-osrm.org',          // serveur de démo OSRM (secours, sans options d'évitement)
    maxRouteLocations: 20,             // au-delà, l'itinéraire est calculé par tronçons
    maxMatrixLocations: 50,            // limite de la tournée (départ inclus)
    timeoutMs: 25000
  },

  geocoding: {
    photonUrl: 'https://photon.komoot.io',               // autocomplétion (autorisée par Photon)
    nominatimUrl: 'https://nominatim.openstreetmap.org', // recherche validée + géocodage inverse, 1 req/s max
    nominatimMinIntervalMs: 1100
  },

  overpassUrls: [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ],

  weatherUrl: 'https://api.open-meteo.com/v1/forecast',

  /* Fonds de carte.
   * Vectoriels OpenFreeMap (gratuit, sans clé, usage autorisé y compris en file://) rendus par MapLibre GL.
   * Les tuiles raster tile.openstreetmap.org NE sont PAS utilisées par défaut : leur politique d'usage bloque
   * les pages ouvertes par double-clic (pas d'en-tête Referer) et les applications à fort trafic. */
  tiles: {
    light:  { type: 'vector', style: 'https://tiles.openfreemap.org/styles/liberty', label: 'Plan GPS (clair)' },
    bright: { type: 'vector', style: 'https://tiles.openfreemap.org/styles/bright', label: 'Contrasté' },
    dark:   { type: 'vector', style: 'https://tiles.openfreemap.org/styles/liberty', recolor: 'night', label: 'Nuit (contrasté)' },
    attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Données &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a>',
    // Secours raster si WebGL est indisponible (uniquement via le serveur http, qui envoie un Referer)
    raster: { type: 'raster', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>' }
  },

  defaultView: { center: [50.8466, 4.3528], zoom: 13 },

  /* Avertissements de contrôle de vitesse : plafond légal par pays (code ISO2).
   * 'off'     = aucune information de contrôle (avertisseurs interdits)
   * 'zone'    = zones de danger générales seulement (pas de position exacte)
   * 'precise' = position des radars FIXES issue d'OpenStreetMap
   * Jamais de radars mobiles ni de contrôles de police : aucune source officielle fiable.
   * Vérifiez la législation locale ; ce tableau est indicatif (décembre 2026). */
  speedCameraLaw: {
    fr: 'zone',    // France : signalement précis interdit (décret 2012-3), zones de danger autorisées
    ch: 'off',     // Suisse : avertisseurs interdits (LCR art. 98a)
    de: 'off',     // Allemagne : usage par le conducteur interdit (StVO §23 1c)
    at: 'zone', lu: 'zone', it: 'zone', es: 'zone', pt: 'zone',
    be: 'precise', nl: 'precise', gb: 'precise', ie: 'precise',
    default: 'zone'
  },

  // Communauté : validité (minutes) par catégorie de signalement — doit rester alignée avec server/server.js
  reportCategories: {
    accident:   { label: 'Accident',               icon: '💥', ttl: 120,  severity: 3 },
    jam:        { label: 'Embouteillage',          icon: '🚗', ttl: 60,   severity: 2 },
    blocked:    { label: 'Route bloquée',          icon: '⛔', ttl: 240,  severity: 3 },
    works:      { label: 'Travaux',                icon: '🚧', ttl: 2880, severity: 1 },
    breakdown:  { label: 'Véhicule en panne',      icon: '🛻', ttl: 60,   severity: 2 },
    object:     { label: 'Objet sur la chaussée',  icon: '📦', ttl: 60,   severity: 2 },
    danger:     { label: 'Danger sur la route',    icon: '⚠️', ttl: 120,  severity: 2 },
    weather:    { label: 'Météo difficile',        icon: '🌧️', ttl: 180,  severity: 2 },
    other:      { label: 'Autre incident',         icon: '📍', ttl: 90,   severity: 1 }
  }
};
