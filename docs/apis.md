# Comparatif des services cartographiques (décembre 2026)

| Besoin | Service retenu | Alternatives étudiées | Clé | Limites / conditions |
|---|---|---|---|---|
| Fond de carte | **OpenFreeMap** (tuiles vectorielles OpenMapTiles, styles « liberty » et « bright », thème nuit recoloré dans l'appli) rendues par **MapLibre GL 5** via le pont Leaflet `@maplibre/maplibre-gl-leaflet` | tile.openstreetmap.org (secours sans WebGL, uniquement servi en http), MapTiler, Stadia (clé) | Non | Les tuiles raster tile.openstreetmap.org bloquent les pages ouvertes en double-clic (« Access blocked… tile usage policy ») : elles ne sont plus utilisées par défaut. OpenFreeMap : gratuit, sans clé ni limite annoncée, attribution OpenMapTiles + OSM obligatoire. |
| Bibliothèque carte | **Leaflet 1.9.4** (vendorisé, fonctionne hors CDN et en file://) | MapLibre GL JS (vectoriel, rotation de carte, 3D) | – | Leaflet ne fait pas pivoter la carte : l'orientation du véhicule est représentée par la flèche de position. Migration MapLibre possible en remplaçant `js/map.js`. |
| Itinéraires | **Valhalla** (instance publique FOSSGIS) | OSRM, GraphHopper, OpenRouteService | Non | Instructions en français, péages/autoroutes/ferries évitables, plus court, profil camion (hauteur/poids), alternatives, polygones à éviter. Usage raisonnable, pas de garantie de service. |
| Itinéraires (secours) | **OSRM** (serveur de démo) | – | Non | Pas d'options d'évitement : l'application le signale explicitement quand le secours est utilisé. |
| Matrice de distances (TRAJET) | **Valhalla `sources_to_targets`** | OSRM `table` (secours), GraphHopper Matrix (clé, payant au-delà), ORS Matrix (clé, 3 500 éléments/jour) | Non | 50 points max dans l'application. |
| Voies de présélection | **OSRM** (étiquettes OSM `turn:lanes`), rattachées aux manœuvres Valhalla si position et direction concordent | Valhalla n'expose pas les voies dans ses instructions | Non | Affichées seulement là où OSM les décrit ; sinon rien n'est inventé. |
| Limitations de vitesse | **Valhalla `trace_attributes`** (données OSM `maxspeed`) | TomTom Speed Limits (clé) | Non | Couverture variable : affichée seulement si connue. |
| Géocodage (autocomplétion) | **Photon** (Komoot) | Nominatim (autocomplétion interdite), ORS Geocode, Pelias | Non | Usage équitable. |
| Géocodage (recherche, inverse) | **Nominatim** | – | Non | 1 requête/s maximum (file d'attente intégrée), pas d'autocomplétion. |
| Points d'intérêt, radars fixes | **Overpass API** (+ 3 miroirs) | – | Non | Serveurs publics parfois saturés : l'application affiche alors une erreur explicite. |
| Météo routière | **Open-Meteo** | Météo-France, OpenWeather (clé) | Non | Prévision de modèle (marquée « incertaine »). Usage non commercial gratuit. |
| Trafic temps réel, incidents officiels, retards | **TomTom Traffic** via le backend | HERE Traffic (clé), Waze for Cities (partenariat), DATEX II nationaux (Bison Futé, Verkeerscentrum) | **Oui** (côté serveur) | Non connecté par défaut : aucune donnée de trafic n'est affichée tant que `TOMTOM_API_KEY` n'est pas défini. |

## Changer de fournisseur
- URLs et paramètres : `config/config.js`.
- Calcul d'itinéraire : `js/routing.js` expose `route()`, `matrix()`, `speedLimits()` avec un format normalisé ; ajouter un moteur = écrire une fonction `routeXxx()` qui renvoie ce format.
- Trafic : `server/server.js` (`trafficApi`) — le frontend ne connaît que `/api/traffic/*`.

## Avertisseurs de contrôles de vitesse
- France : signalement précis interdit depuis 2012 → « zones de danger » uniquement.
- Suisse : avertisseurs interdits ; Allemagne : usage par le conducteur interdit → désactivé.
- Belgique, Pays-Bas, Royaume-Uni : radars **fixes** affichables.
- Jamais de radars mobiles ni de position de policiers (pas de source officielle, illégal dans plusieurs pays).
Le plafond est appliqué automatiquement selon le pays du départ de l'itinéraire (`config/config.js > speedCameraLaw`). Tableau indicatif : vérifiez la législation en vigueur.
