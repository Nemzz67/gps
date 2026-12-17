/* Calcul d'itinéraires — couche d'abstraction des moteurs (Valhalla principal, OSRM en secours).
 * Toutes les fonctions renvoient un format normalisé, indépendant du fournisseur. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const C = () => GPS.config.routing;
  const R = {};

  /* ===================== Valhalla ===================== */
  function costing(opts) {
    opts = opts || {};
    const v = opts.vehicle || {};
    const truck = v.type === 'truck' || v.type === 'van';
    const name = truck ? 'truck' : 'auto';
    const o = {
      use_tolls: opts.avoidTolls ? 0 : 0.5,
      use_highways: opts.avoidHighways ? 0 : (opts.preferHighways ? 1 : 0.5),
      use_ferry: opts.avoidFerries ? 0 : 0.5,
      shortest: opts.mode === 'shortest'
    };
    if (opts.mode === 'economic') { o.use_highways = opts.avoidHighways ? 0 : 0.3; o.use_tolls = 0; }
    if (truck) Object.assign(o, { height: +v.height || 2.5, width: +v.width || 2.1, weight: +v.weight || 3.5, length: +v.length || 7 });
    return { costing: name, costing_options: { [name]: o } };
  }

  async function valhalla(endpoint, body, signal) {
    // POST sans en-tête Content-Type explicite = requête « simple » (pas de pré-vol CORS)
    return U.fetchJSON(C().valhallaUrl + '/' + endpoint, { method: 'POST', body: JSON.stringify(body), timeout: C().timeoutMs, signal });
  }

  function excludeRings(avoid) {
    // avoid: [{lat, lon, radius}] → petits carrés autour des points à éviter (routes bloquées)
    return (avoid || []).map((a) => {
      const r = (a.radius || 60) / 111320, rl = r / Math.cos(a.lat * Math.PI / 180);
      return [[a.lon - rl, a.lat - r], [a.lon + rl, a.lat - r], [a.lon + rl, a.lat + r], [a.lon - rl, a.lat + r], [a.lon - rl, a.lat - r]];
    });
  }

  function normValhallaTrip(trip, opts) {
    const coords = [], maneuvers = [], legs = [];
    trip.legs.forEach((leg, li) => {
      const offset = coords.length;
      const shape = U.decodePolyline(leg.shape, 6);
      shape.forEach((c) => coords.push(c));
      leg.maneuvers.forEach((m) => {
        maneuvers.push({
          type: valhallaType(m.type),
          raw: m.type,
          instruction: m.instruction,
          verbalAlert: m.verbal_transition_alert_instruction || m.verbal_succinct_transition_instruction || m.instruction,
          verbalPre: m.verbal_pre_transition_instruction || m.instruction,
          verbalPost: m.verbal_post_transition_instruction || '',
          streets: m.street_names || m.begin_street_names || [],
          exit: m.sign && m.sign.exit_number_elements ? m.sign.exit_number_elements.map((e) => e.text).join('/') : null,
          toward: m.sign && m.sign.exit_toward_elements ? m.sign.exit_toward_elements.map((e) => e.text).join(', ') : null,
          branch: m.sign && m.sign.exit_branch_elements ? m.sign.exit_branch_elements.map((e) => e.text).join(' / ') : null,
          exitName: m.sign && m.sign.exit_name_elements ? m.sign.exit_name_elements.map((e) => e.text).join(', ') : null,
          beginStreets: m.begin_street_names || null,
          roundaboutExit: m.roundabout_exit_count || null,
          distance: m.length * 1000, duration: m.time,
          shapeIndex: offset + m.begin_shape_index, leg: li,
          toll: !!m.toll, highway: !!m.highway, ferry: m.travel_type === 'ferry' || m.type === 28
        });
      });
      legs.push({ distance: leg.summary.length * 1000, duration: leg.summary.time, shape: leg.shape });
    });
    const s = trip.summary;
    return {
      provider: 'Valhalla (FOSSGIS / OpenStreetMap)', providerKey: 'valhalla',
      distance: s.length * 1000, duration: s.time,
      coords, cum: U.cumulative(coords), maneuvers, legs,
      hasToll: !!s.has_toll, hasHighway: !!s.has_highway, hasFerry: !!s.has_ferry,
      options: opts, computedAt: Date.now(), warnings: []
    };
  }

  function valhallaType(t) {
    const map = {
      1: 'depart', 2: 'depart', 3: 'depart', 4: 'arrive', 5: 'arrive', 6: 'arrive',
      7: 'straight', 8: 'straight', 9: 'slight-right', 10: 'right', 11: 'sharp-right', 12: 'uturn', 13: 'uturn',
      14: 'sharp-left', 15: 'left', 16: 'slight-left', 17: 'straight', 18: 'ramp-right', 19: 'ramp-left',
      20: 'exit-right', 21: 'exit-left', 22: 'straight', 23: 'keep-right', 24: 'keep-left', 25: 'merge',
      26: 'roundabout', 27: 'roundabout-exit', 28: 'ferry', 29: 'ferry', 36: 'arrive', 37: 'merge', 38: 'merge'
    };
    return map[t] || 'straight';
  }

  async function routeValhalla(points, opts, signal) {
    const body = Object.assign({
      locations: points.map((p, i) => ({ lat: p[0], lon: p[1], type: (i === 0 || i === points.length - 1) ? 'break' : 'break' })),
      language: 'fr-FR', units: 'kilometers', directions_options: { language: 'fr-FR', units: 'kilometers' }
    }, costing(opts));
    if (opts.avoid && opts.avoid.length) body.exclude_polygons = excludeRings(opts.avoid);
    if (opts.alternatives && points.length === 2) body.alternates = 2;
    if (opts.heading != null) body.locations[0].heading = Math.round(opts.heading), body.locations[0].heading_tolerance = 60;
    const data = await valhalla('route', body, signal);
    const main = normValhallaTrip(data.trip, opts);
    main.alternatives = (data.alternates || []).map((a) => normValhallaTrip(a.trip, opts));
    return main;
  }

  /* ===================== OSRM (secours) ===================== */
  const DIR = { left: 'à gauche', right: 'à droite', 'slight left': 'légèrement à gauche', 'slight right': 'légèrement à droite', 'sharp left': 'franchement à gauche', 'sharp right': 'franchement à droite', straight: 'tout droit', uturn: 'demi-tour' };
  function osrmText(step) {
    const m = step.maneuver, name = step.name || step.ref || '';
    const on = name ? ' sur ' + name : '';
    const dir = DIR[m.modifier] || '';
    switch (m.type) {
      case 'depart': return 'Partez' + on + '.';
      case 'arrive': return 'Vous êtes arrivé à destination.';
      case 'roundabout': case 'rotary': return 'Au rond-point, prenez la ' + (m.exit ? m.exit + (m.exit === 1 ? 're' : 'e') + ' sortie' : 'sortie') + on + '.';
      case 'exit roundabout': case 'exit rotary': return 'Quittez le rond-point' + on + '.';
      case 'off ramp': return 'Prenez la sortie ' + dir + on + '.';
      case 'on ramp': return 'Prenez la bretelle ' + dir + on + '.';
      case 'merge': return 'Insérez-vous ' + dir + on + '.';
      case 'fork': return 'Restez ' + dir + on + '.';
      case 'continue': case 'new name': return 'Continuez ' + (dir && dir !== 'tout droit' ? dir : 'tout droit') + on + '.';
      case 'end of road': return 'Au bout de la route, tournez ' + dir + on + '.';
      default: return m.modifier === 'uturn' ? 'Faites demi-tour' + on + '.' : (dir ? 'Tournez ' + dir + on + '.' : 'Continuez' + on + '.');
    }
  }
  function osrmType(m) {
    if (m.type === 'depart') return 'depart';
    if (m.type === 'arrive') return 'arrive';
    if (/roundabout|rotary/.test(m.type)) return 'roundabout';
    if (m.type === 'off ramp') return m.modifier && m.modifier.includes('left') ? 'exit-left' : 'exit-right';
    return ({ left: 'left', right: 'right', 'slight left': 'slight-left', 'slight right': 'slight-right', 'sharp left': 'sharp-left', 'sharp right': 'sharp-right', uturn: 'uturn' })[m.modifier] || 'straight';
  }

  async function routeOSRM(points, opts, signal) {
    const unsupported = opts.avoidTolls || opts.avoidHighways || opts.avoidFerries || opts.mode === 'shortest' || (opts.avoid && opts.avoid.length) || (opts.vehicle && opts.vehicle.type !== 'car');
    const url = C().osrmUrl + '/route/v1/driving/' + points.map((p) => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';') +
      '?overview=full&geometries=polyline6&steps=true&alternatives=' + (opts.alternatives && points.length === 2 ? 'true' : 'false');
    const data = await U.fetchJSON(url, { timeout: C().timeoutMs, signal });
    if (data.code !== 'Ok') throw new U.ApiError(data.message || 'OSRM : ' + data.code);
    return Object.assign(normOSRM(data.routes[0], opts, unsupported), { alternatives: data.routes.slice(1).map((r) => normOSRM(r, opts, unsupported)) });
  }
  function normOSRM(r, opts, unsupported) {
    const coords = U.decodePolyline(r.geometry, 6);
    const cum = U.cumulative(coords);
    const maneuvers = [];
    // index de forme : point de la polyligne le plus proche de chaque manœuvre (recherche croissante)
    let cursor = 0;
    r.legs.forEach((leg, li) => leg.steps.forEach((st) => {
      const loc = [st.maneuver.location[1], st.maneuver.location[0]];
      let best = cursor, bd = Infinity;
      for (let i = cursor; i < Math.min(coords.length, cursor + 4000); i++) { const d = U.haversine(loc, coords[i]); if (d < bd) { bd = d; best = i; } if (bd < 1) break; }
      cursor = best;
      const text = osrmText(st);
      maneuvers.push({ type: osrmType(st.maneuver), instruction: text, verbalAlert: text, verbalPre: text, verbalPost: '', streets: st.name ? [st.name] : [], roundaboutExit: st.maneuver.exit || null, distance: st.distance, duration: st.duration, shapeIndex: best, leg: li });
    }));
    const warnings = ['Moteur de secours OSRM (démo) : instructions simplifiées.'];
    if (unsupported) warnings.push('Options d\'évitement (péages, autoroutes, ferries, véhicule, plus court) NON appliquées par le moteur de secours.');
    return { provider: 'OSRM (serveur de démonstration)', providerKey: 'osrm', distance: r.distance, duration: r.duration, coords, cum, maneuvers, legs: r.legs.map((l) => ({ distance: l.distance, duration: l.duration })), options: opts, computedAt: Date.now(), warnings };
  }

  /* ===================== API publique ===================== */
  // Itinéraire passant par tous les points (dans l'ordre). Au-delà de la limite du moteur, calcul par tronçons.
  R.route = async function (points, opts, signal) {
    opts = opts || {};
    if (!points || points.length < 2) throw new U.ApiError('Au moins deux points sont nécessaires.');
    const max = C().maxRouteLocations;
    if (points.length > max) {
      const parts = [];
      for (let i = 0; i < points.length - 1; i += max - 1) parts.push(points.slice(i, i + max));
      const results = [];
      for (const p of parts) results.push(await R.route(p, Object.assign({}, opts, { alternatives: false }), signal));
      return mergeRoutes(results);
    }
    if (C().primary === 'valhalla') {
      try { return await routeValhalla(points, opts, signal); }
      catch (e) {
        if (signal && signal.aborted) throw e;
        if (e.status === 400 && e.body && e.body.error_code) {
          // Erreur métier (pas de route possible) : on la remonte telle quelle
          throw new U.ApiError(frenchValhallaError(e.body), { status: 400 });
        }
        console.warn('Valhalla indisponible, bascule OSRM', e);
        const r = await routeOSRM(points, opts, signal);
        r.warnings.unshift('Valhalla indisponible (' + e.message + ').');
        return r;
      }
    }
    return routeOSRM(points, opts, signal);
  };

  function frenchValhallaError(b) {
    const map = { 171: 'Aucun itinéraire trouvé entre ces points.', 442: 'Aucun itinéraire trouvé entre ces points.', 170: 'Un des points est trop éloigné d\'une route.', 154: 'Distance trop grande pour ce service.', 150: 'Trop de points pour ce service.' };
    return map[b.error_code] || ('Calcul impossible : ' + (b.error || 'erreur inconnue'));
  }

  function mergeRoutes(rs) {
    const coords = [], maneuvers = [], legs = [];
    let dist = 0, dur = 0;
    rs.forEach((r, k) => {
      const off = coords.length;
      r.coords.forEach((c) => coords.push(c));
      r.maneuvers.forEach((m) => {
        if (k < rs.length - 1 && m.type === 'arrive' && m.leg === r.legs.length - 1) return;
        maneuvers.push(Object.assign({}, m, { shapeIndex: m.shapeIndex + off, leg: m.leg + legs.length }));
      });
      r.legs.forEach((l) => legs.push(l));
      dist += r.distance; dur += r.duration;
    });
    const f = rs[0];
    return Object.assign({}, f, { coords, cum: U.cumulative(coords), maneuvers, legs, distance: dist, duration: dur, alternatives: [], hasToll: rs.some((r) => r.hasToll), hasHighway: rs.some((r) => r.hasHighway), hasFerry: rs.some((r) => r.hasFerry), warnings: [...new Set(rs.flatMap((r) => r.warnings))] });
  }

  // Matrice des durées (s) et distances (m) routières réelles
  R.matrix = async function (points, opts, signal) {
    opts = opts || {};
    if (points.length > C().maxMatrixLocations) throw new U.ApiError('Trop de points (' + points.length + ') : maximum ' + C().maxMatrixLocations + '.');
    const n = points.length;
    try {
      const locs = points.map((p) => ({ lat: p[0], lon: p[1] }));
      const data = await valhalla('sources_to_targets', Object.assign({ sources: locs, targets: locs, units: 'kilometers' }, costing(opts)), signal);
      const durations = [], distances = [];
      for (let i = 0; i < n; i++) {
        durations.push(new Array(n)); distances.push(new Array(n));
        for (let j = 0; j < n; j++) {
          const cell = data.sources_to_targets[i][j];
          durations[i][j] = cell && cell.time != null ? cell.time : Infinity;
          distances[i][j] = cell && cell.distance != null ? cell.distance * 1000 : Infinity;
        }
      }
      return { durations, distances, provider: 'Valhalla', exact: true, warnings: [] };
    } catch (e) {
      if (signal && signal.aborted) throw e;
      console.warn('Matrice Valhalla indisponible, bascule OSRM', e);
      const url = C().osrmUrl + '/table/v1/driving/' + points.map((p) => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';') + '?annotations=duration,distance';
      const d = await U.fetchJSON(url, { timeout: C().timeoutMs, signal });
      if (d.code !== 'Ok') throw new U.ApiError('Matrice impossible : ' + (d.message || d.code));
      const fix = (m) => m.map((row) => row.map((v) => (v == null ? Infinity : v)));
      const warnings = ['Matrice calculée par OSRM (secours) : options d\'évitement non appliquées.'];
      return { durations: fix(d.durations), distances: fix(d.distances), provider: 'OSRM', exact: true, warnings };
    }
  };

  // Limitations de vitesse le long de l'itinéraire (données OSM via Valhalla). 0 = inconnue.
  R.speedLimits = async function (route) {
    const limits = new Int16Array(route.coords.length);
    if (route.providerKey !== 'valhalla') return { limits, available: false };
    let offset = 0, found = false;
    for (const leg of route.legs) {
      const n = U.decodePolyline(leg.shape, 6).length;
      if (n > 1 && n < 8000) {
        try {
          const data = await valhalla('trace_attributes', {
            encoded_polyline: leg.shape, shape_match: 'edge_walk', costing: 'auto',
            filters: { attributes: ['edge.speed_limit', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' }
          });
          (data.edges || []).forEach((e) => {
            const sl = typeof e.speed_limit === 'number' ? e.speed_limit : 0;
            if (sl > 0 && sl < 200) {
              found = true;
              for (let i = e.begin_shape_index; i <= e.end_shape_index && offset + i < limits.length; i++) limits[offset + i] = sl;
            }
          });
        } catch (e) { console.warn('Limitations de vitesse indisponibles pour un tronçon', e); }
      }
      offset += n;
    }
    return { limits, available: found };
  };

  /* Voies de circulation (flèches de présélection) aux carrefours.
   * Valhalla ne les fournit pas dans ses instructions : on lit les voies OSM (turn:lanes) exposées par OSRM
   * et on ne les rattache à une manœuvre que si la position ET la direction concordent. */
  const DIRS = { left: -90, 'sharp left': -135, 'slight left': -45, straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180, merge_to_left: -30, merge_to_right: 30, none: 0 };
  const TYPE_ANGLE = { left: -90, 'sharp-left': -135, 'slight-left': -45, 'keep-left': -20, 'exit-left': -45, 'ramp-left': -45, straight: 0, right: 90, 'sharp-right': 135, 'slight-right': 45, 'keep-right': 20, 'exit-right': 45, 'ramp-right': 45, uturn: 180 };
  R.lanes = async function (route, points) {
    if (!points || points.length < 2 || points.length > 25) return 0;
    const url = C().osrmUrl + '/route/v1/driving/' + points.map((p) => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';') + '?overview=false&steps=true';
    const d = await U.fetchJSON(url, { timeout: 20000 });
    if (d.code !== 'Ok') return 0;
    const inter = [];
    d.routes[0].legs.forEach((leg) => leg.steps.forEach((st) => st.intersections.forEach((it) => {
      if (it.lanes && it.lanes.length > 1) inter.push({ loc: [it.location[1], it.location[0]], lanes: it.lanes.map((l) => ({ ind: l.indications, valid: !!l.valid })) });
    })));
    let n = 0;
    route.maneuvers.forEach((m) => {
      const want = TYPE_ANGLE[m.type];
      if (want == null || m.type === 'depart' || m.type === 'arrive') return;
      const at = route.cum[Math.min(m.shapeIndex, route.cum.length - 1)];
      // carrefour avec voies situé entre 300 m avant la manœuvre et la manœuvre elle-même, le long de l'itinéraire
      let best = null;
      inter.forEach((it) => {
        const s = U.snapToLine(it.loc, route.coords, route.cum, Math.max(0, m.shapeIndex - 80), m.shapeIndex + 2);
        if (s.dist > 15) return;
        const before = at - s.along;
        if (before < -20 || before > 300) return;
        if (!best || before < best.before) best = { before, it };
      });
      if (!best) return;
      const valid = best.it.lanes.filter((l) => l.valid);
      if (!valid.length || valid.length === best.it.lanes.length) return;
      // Cohérence : au moins une voie conseillée doit aller dans le sens de la manœuvre (± 60°)
      const ok = valid.some((l) => l.ind.some((i) => DIRS[i] != null && Math.abs(DIRS[i] - want) <= 60));
      if (!ok) return;
      m.lanes = best.it.lanes; n++;
    });
    return n;
  };

  // Coût carburant estimé (affiché comme estimation)
  R.fuelCost = function (meters) {
    const s = GPS.settings.all();
    return (meters / 1000) * (s.fuelConsumption / 100) * s.fuelPrice;
  };

  GPS.routing = R;
})(window.GPS = window.GPS || {});
