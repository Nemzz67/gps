# GPS — navigation, alertes et optimisation de tournées

Application web GPS en **HTML5 / CSS3 / JavaScript natif** (aucun framework), avec un backend **Node.js sans dépendance**.
Données réelles uniquement : aucune position, aucun radar, aucun accident ni embouteillage inventé.

## Lancer l'application

**Option 1 — double-clic** : ouvrez `index.html`. Tout fonctionne (carte, recherche, itinéraires, TRAJET, alertes),
avec deux limites : signalements en mode *local* (visibles sur cet appareil uniquement) et pas d'installation PWA.
Certains navigateurs refusent aussi la géolocalisation en `file://`.

**Option 2 — serveur (recommandé)** :
```bash
cd /home/eren/Bureau/AGENCE/GPS
npm start            # → http://localhost:8787
```
Active : signalements partagés, comptes + synchronisation, PWA installable (hors ligne partiel), géolocalisation fiable.

**Trafic temps réel (facultatif)** : copiez `server/.env.example` en `server/.env`, renseignez `TOMTOM_API_KEY`
(compte gratuit sur developer.tomtom.com), relancez `npm start`. La clé reste sur le serveur.

Sur smartphone : servez l'application en HTTPS (géolocalisation et installation l'exigent hors `localhost`),
par exemple derrière un reverse-proxy (Caddy/Nginx) ou un tunnel.



## Nouveautés v1.4

- **Onglet Position** : interrupteur « Utiliser ma position », **désactivé par défaut**. Tant qu'il est coupé, l'application n'appelle jamais l'API de géolocalisation (aucune demande du navigateur) ; les commandes qui en dépendent sont masquées et le guidage réel est refusé (la démo reste disponible).

## Nouveautés v1.3

- **Thème jour / nuit automatique** : bascule selon la hauteur réelle du soleil à l'endroit affiché sur la carte (aucune position demandée). Bouton ☀/🌙 sur la carte : Auto → Jour → Nuit.
- **Radars fixes sur toute la carte** (zoom ≥ 10) : OpenStreetMap via Overpass, cache 24 h. Affichés uniquement dans les pays où la loi l'autorise (BE, NL, GB, IE) et à plus de 3 km d'un pays où c'est interdit (frontières Natural Earth, `data/borders.js`). Pas de radars mobiles ni de position de la police.
- **Position jamais demandée** pour calculer un itinéraire ou une tournée : le départ se saisit. Elle n'est demandée que pour le guidage réel (suivre la voiture) ou le bouton « me localiser ».
- **Mode « Meilleur (rapide + court) »** par défaut : calcule le plus rapide (et ses alternatives) ET le plus court, puis classe avec 1 km = 30 s ; les badges indiquent le meilleur choix, le plus rapide et le plus court. Les variantes ne respectant pas les options (sans autoroute, sans péage…) sont écartées.
- **TRAJET** : optimum garanti (méthode exacte) jusqu'à 16 destinations.
- Flèches de sens le long de l'itinéraire, zoom jusqu'à 21, sections « À proximité » et « Afficher sur la carte » repliables (flèche).

## Installer sur un téléphone (QR code)

L'application est publiée sur **https://nemzz67.github.io/gps/** (GitHub Pages, dépôt `Nemzz67/gps`).

1. Scanner le QR code `docs/qr-installation.png` (également affiché dans **Réglages → Installer sur votre téléphone**).
2. Android / Chrome : menu ⋮ → *Installer l'application*. iPhone / Safari : Partager → *Sur l'écran d'accueil*.
3. Ouvrir l'icône GPS et autoriser la localisation.

Sur GitHub Pages il n'y a pas de serveur Node : signalements en mode local (sur le téléphone), pas de comptes ni de trafic TomTom.
Pour mettre à jour la version en ligne : `git add -A && git commit -m "…" && git push` (publication automatique en ~1 min).

## Pages
| Page | Rôle |
|---|---|
| `index.html` | Carte, recherche d'adresses/villes/codes postaux, POI à proximité, calques, météo |
| `trajet.html` | **TRAJET** : tournée multi-adresses, optimisation automatique de l'ordre de passage |
| `navigation.html` | Itinéraire A→B (+ étapes), options, alternatives, alertes, guidage vocal pas à pas |
| `alertes.html` | Événements autour de soi, signalement communautaire, règles radars |
| `favoris.html` | Domicile, travail, favoris, tournées, trajets enregistrés, fréquents, historique |
| `parametres.html` | Thème, voix, volume, alertes, unités, itinéraire, véhicule, compte, données |

## Onglet TRAJET — comment l'ordre est calculé
1. Géocodage de chaque adresse (Photon / Nominatim) ou point choisi sur la carte.
2. **Matrice des temps et distances de conduite réels** entre toutes les adresses (Valhalla), avec les options choisies (péages, autoroutes).
3. Optimisation :
   - **Méthode exacte** (Held-Karp) jusqu'à 16 destinations libres sans créneau horaire → *optimum garanti* pour cette matrice ;
   - **Énumération complète** jusqu'à 8 destinations avec créneaux/priorités → *optimum garanti* ;
   - au-delà : **plus proche voisin + insertion + 2-opt + Or-opt + recherche locale itérée** → *meilleure solution trouvée* (l'application l'indique, l'optimum n'est pas garanti).
4. Affichage : ordre initial / nouvel ordre, distance, temps de conduite, durée totale, carburant estimé, gains et pourcentage, étapes cliquables, marqueurs lettre + numéro de passage, tracé.

Contraintes par adresse (bouton ⋯) : toujours en 1er, toujours en dernier, arrivée après/avant (créneau), durée de visite, priorité. Options : rapide / court / économique, éviter péages / autoroutes, retour au départ, heure de départ.

## Tests
```bash
npm test             # optimiseur (7 tests) + backend (12 tests)
npm run test:live    # scénario TRAJET réel : 6 adresses de Bruxelles (Internet requis)
npm run test:e2e     # 16 tests dans Chrome : file://, TRAJET via l'interface, navigation, géoloc, erreurs API, mobile, PWA
```
Captures produites dans `tests/screenshots/`.

## Architecture
```
config/config.js      fournisseurs, lois radars, catégories de signalement
js/utils.js           géométrie, formatage, réseau, file d'attente 1 req/s
js/store.js           localStorage + préférences
js/app.js             coque : notifications, modales, panneau mobile, PWA, statut serveur
js/map.js             carte Leaflet, marqueurs, tracés, menu contextuel, sélection sur carte
js/geolocation.js     consentement, suivi, cap, vitesse
js/search.js          autocomplétion accessible (combobox)
js/routing.js         abstraction moteurs (Valhalla/OSRM) : route, matrix, speedLimits
js/route-optimizer.js optimiseur de tournée (utilisable dans Node)
js/trajet.js          onglet TRAJET
js/navigation.js      planification + guidage + recalcul + simulation signalée
js/alerts.js          alertes sur l'itinéraire (signalements, radars légaux, météo, trafic)
js/incidents.js       signalements communautaires (partagés ou locaux)
js/poi.js, weather.js, traffic.js, voice.js, favorites.js, settings.js, pages/*.js
server/server.js      API + fichiers statiques + sécurité
tools/build-pages.js  génère les 6 pages HTML depuis un gabarit commun (tools/partials)
```

## Limites connues
- Services publics gratuits (Valhalla FOSSGIS, OSRM démo, Photon, Nominatim, Overpass, OpenFreeMap) : pas de garantie de disponibilité, à remplacer par des instances auto-hébergées ou payantes pour un usage public intensif. Le 17/12/2026, Overpass (POI, radars fixes) était saturé : l'application affiche alors une erreur.
- Sans clé TomTom : pas de trafic temps réel ni d'incidents officiels (l'application l'affiche).
- Les temps de la tournée TRAJET sont sans trafic.
- Hors ligne : seule l'interface et les tuiles déjà vues (1500 max) sont en cache ; recherche et itinéraires nécessitent Internet.
- Leaflet ne fait pas pivoter la carte (la flèche de position indique le cap).
- Guidage en arrière-plan / écran verrouillé : limité par les navigateurs (une application native serait nécessaire).
- Données de limitation de vitesse et voies de présélection : OSM, couverture inégale (affichées seulement quand elles existent).
- La carte nécessite WebGL (tous les navigateurs récents). Sans WebGL, une carte raster de secours n'est disponible que via `npm start`.
