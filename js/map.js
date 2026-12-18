/* Carte Leaflet : fonds OSM, marqueurs, tracés, menu contextuel, sélection sur la carte. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const M = {};
  let map = null, base = null, pickHandler = null;

  M.get = () => map;

  M.init = function (id, opts) {
    opts = opts || {};
    const saved = GPS.store.get('lastView');
    const view = opts.view || saved || GPS.config.defaultView;
    map = L.map(id, { zoomControl: false, attributionControl: true, preferCanvas: false, tap: true, maxZoom: 21, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 90 })
      .setView(view.center, view.zoom);
    L.control.zoom({ position: 'bottomright', zoomInTitle: 'Zoom avant', zoomOutTitle: 'Zoom arrière' }).addTo(map);
    L.control.scale({ position: 'bottomleft', imperial: GPS.settings.get('units') === 'mi', metric: GPS.settings.get('units') !== 'mi' }).addTo(map);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    setBase();
    GPS.settings.onChange((k) => { if (k === 'theme' || k === '*') setBase(); });
    if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', setBase);

    if (GPS.radars) GPS.radars.attach(map);
    map.on('moveend', U.debounce(() => {
      const c = map.getCenter();
      GPS.store.set('lastView', { center: [c.lat, c.lng], zoom: map.getZoom() });
    }, 500));

    map.on('click', (e) => {
      if (pickHandler) {
        const h = pickHandler; M.stopPick();
        h([e.latlng.lat, e.latlng.lng]);
      }
    });
    map.on('contextmenu', (e) => { if (!pickHandler) openContext([e.latlng.lat, e.latlng.lng]); });
    buildControls();
    return map;
  };

  M.webgl = (function () {
    try { const c = document.createElement('canvas'); return !!(window.maplibregl && L.maplibreGL && (c.getContext('webgl2') || c.getContext('webgl'))); }
    catch (e) { return false; }
  })();

  /* ---------- Thème nuit lisible : recoloration du style complet (routes claires sur fond sombre) ---------- */
  function parseColor(c) {
    if (typeof c !== 'string') return null;
    let m = c.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      let h = m[1]; if (h.length <= 4) h = h.split('').map((x) => x + x).join('');
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
    m = c.replace(/\s+/g, '').match(/^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/i);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] != null ? +m[4] : 1 };
    m = c.replace(/\s+/g, '').match(/^hsla?\(([\d.]+),([\d.]+)%,([\d.]+)%(?:,([\d.]+))?\)$/i);
    if (m) {
      const h = +m[1] / 360, sat = +m[2] / 100, l = +m[3] / 100;
      const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
      const f = (t) => { t = (t + 1) % 1; return 255 * (t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p); };
      return { r: f(h + 1 / 3), g: f(h), b: f(h - 1 / 3), a: m[4] != null ? +m[4] : 1 };
    }
    return null;
  }
  function mapColors(v, fn) {
    if (typeof v === 'string') { const c = parseColor(v); return c ? fn(c) : v; }
    if (Array.isArray(v)) return v.map((x) => mapColors(x, fn));
    return v;
  }
  const rgba = (r, g, b, a) => 'rgba(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ',' + (+a.toFixed(3)) + ')';
  // Fond : luminosité inversée et compressée vers le sombre, saturation réduite
  const darkFill = (c) => { const l = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255; const t = 14 + (1 - l) * 40; const k = 0.18; return rgba(t + (c.r - 128) * k * 0.3, t + (c.g - 128) * k * 0.3, t + 4 + (c.b - 128) * k * 0.3, c.a); };
  const ROAD = [
    [/motorway/, '#f0a04b'], [/trunk|primary/, '#e8c46a'], [/secondary|tertiary/, '#c9ccd3'],
    [/path|pedestrian|track/, '#4b5260'], [/rail/, '#5a5f69'], [/minor|street|link|service|road_area/, '#8b93a3']
  ];
  function recolorNight(style) {
    style = JSON.parse(JSON.stringify(style));
    style.layers.forEach((l) => {
      const p = l.paint || (l.paint = {});
      const id = l.id;
      if (l.type === 'background') p['background-color'] = '#0f1218';
      else if (/water/.test(id) && (l.type === 'fill' || l.type === 'line')) p[l.type + '-color'] = '#18324d';
      else if (l.type === 'fill-extrusion') { p['fill-extrusion-color'] = '#232831'; }
      else if (/building/.test(id) && l.type === 'fill') { p['fill-color'] = '#1d2129'; if (p['fill-outline-color']) p['fill-outline-color'] = '#2a2f39'; }
      else if (l.type === 'fill') { if (p['fill-color']) p['fill-color'] = mapColors(p['fill-color'], darkFill); if (p['fill-outline-color']) p['fill-outline-color'] = mapColors(p['fill-outline-color'], darkFill); }
      else if (l.type === 'line' && /^(road|bridge|tunnel)_/.test(id)) {
        if (/casing/.test(id)) p['line-color'] = /tunnel/.test(id) ? '#1a1e25' : '#05070a';
        else if (/hatching/.test(id)) p['line-color'] = '#0f1218';
        else { const r = ROAD.find((x) => x[0].test(id)); if (r) p['line-color'] = /tunnel/.test(id) ? mapColors(r[1], (c) => rgba(c.r * 0.6, c.g * 0.6, c.b * 0.6, 1)) : r[1]; }
      } else if (l.type === 'line' && /boundary/.test(id)) p['line-color'] = '#6b6f80';
      else if (l.type === 'line' && p['line-color']) p['line-color'] = mapColors(p['line-color'], darkFill);
      else if (l.type === 'symbol') {
        if (p['text-color']) p['text-color'] = /highway-name/.test(id) ? '#f2f4f8' : mapColors(p['text-color'], (c) => { const l = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255; const t = 255 - l * 120; return rgba(Math.min(255, t + (c.r - c.g) * 0.2), t, Math.min(255, t + (c.b - c.g) * 0.4), c.a); });
        if (p['text-halo-color'] || p['text-color']) { p['text-halo-color'] = 'rgba(8,10,14,0.92)'; p['text-halo-width'] = Math.max(1.4, typeof p['text-halo-width'] === 'number' ? p['text-halo-width'] : 1.4); }
      }
    });
    return style;
  }
  const styleCache = {};
  function styleFor(t) {
    if (!t.recolor) return Promise.resolve(t.style);
    const k = t.style + '|' + t.recolor;
    if (!styleCache[k]) styleCache[k] = fetch(t.style).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(recolorNight)
      .catch((e) => { delete styleCache[k]; throw e; });
    return styleCache[k];
  }

  let baseKey = null;
  function setBase() {
    if (!map) return;
    const T = GPS.config.tiles;
    const theme = GPS.settings.effectiveTheme();
    let style = GPS.store.get('mapStyle', 'auto');
    if (!T[style] && style !== 'auto') style = 'auto';
    const key = style === 'auto' ? (theme === 'dark' ? 'dark' : 'light') : style;
    if (key === baseKey && base) return;
    baseKey = key;
    if (base) { map.removeLayer(base); base = null; }
    const t = T[key];
    if (t.type === 'vector' && M.webgl && t.recolor) {
      styleFor(t).then((st) => { if (baseKey === key && !base) { addVector(st, key); } })
        .catch((e) => { console.warn('Style nuit', e); if (baseKey === key && !base) addVector(T.light.style, key); });
      return;
    }
    if (t.type === 'vector' && M.webgl) { addVector(t.style, key); return; }
    rasterFallback(theme);
  }

  function addVector(styleSrc, key) {
    const T = GPS.config.tiles;
    {
      base = L.maplibreGL({ style: styleSrc, attribution: T.attribution, interactive: false, minZoom: 0, maxZoom: 21 }).addTo(map);
      const gl = base.getMaplibreMap && base.getMaplibreMap();
      if (gl) {
        let warned = false;
        gl.on('error', (e) => {
          console.warn('Fond de carte', e && e.error);
          if (!warned && navigator.onLine) { warned = true; GPS.ui && GPS.ui.toast('Le fond de carte OpenFreeMap répond mal : certaines zones peuvent rester vides.', 'warn'); }
        });
        gl.on('load', () => {
          document.documentElement.classList.add('map-ready');
          // Noms de villes en français quand OpenStreetMap les connaît (« Bruxelles » plutôt que « Brussels »)
          (gl.getStyle().layers || []).forEach((l) => {
            if (l.type === 'symbol' && /^label_/.test(l.id)) {
              try { gl.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:fr'], ['get', 'name:latin'], ['get', 'name']]); } catch (e) { /* couche sans texte */ }
            }
          });
        });
      }
      map.options.maxZoom = 21;
      base.bringToBack && base.bringToBack();
    }
  }

  function rasterFallback(theme) {
    const T = GPS.config.tiles;
    {
      // Secours raster (sans WebGL) : tuiles OSM uniquement si la page est servie en http(s)
      if (location.protocol === 'file:') {
        GPS.ui && GPS.ui.toast('Votre navigateur ne prend pas en charge WebGL : lancez le serveur (npm start) pour afficher la carte de secours.', 'error', { duration: 12000 });
        return;
      }
      const r = T.raster;
      base = L.tileLayer(r.url, { attribution: r.attribution, maxZoom: r.maxZoom, className: theme === 'dark' ? 'tiles-dark' : '' }).addTo(map);
      map.options.maxZoom = 19;
      document.documentElement.classList.add('map-ready');
    }
  }
  M.setStyle = function (style) { GPS.store.set('mapStyle', style); baseKey = null; setBase(); };

  M.glMap = () => (base && base.getMaplibreMap ? base.getMaplibreMap() : null);
  // Après un changement de mise en page, le rendu vectoriel doit aussi être redimensionné
  M.invalidate = () => {
    if (!map) return;
    map.invalidateSize();
    const gl = base && base.getMaplibreMap && base.getMaplibreMap();
    if (gl) { try { base._resizeContainer(); gl.resize(); base._update(); } catch (e) { /* rendu pas encore prêt */ } }
  };

  /* ---------- Contrôles flottants ---------- */
  function buildControls() {
    const box = U.$('#map-tools');
    if (!box) return;
    box.innerHTML =
      '<button class="fab" id="btn-locate" data-needs-geo aria-label="Ma position" title="Ma position">' + icon('locate') + '</button>' +
      '<button class="fab" id="btn-style" aria-label="Fond de carte" title="Fond de carte">' + icon('layers') + '</button>' +
      '<button class="fab" data-theme-toggle aria-label="Thème clair ou sombre" title="Thème clair / sombre">' + icon('theme') + '</button>';
    U.$('#btn-locate').addEventListener('click', () => GPS.geo && GPS.geo.locateOnce({ fly: true }));
    U.$('#btn-style').addEventListener('click', async () => {
      const cur = GPS.store.get('mapStyle', 'auto');
      const v = await GPS.ui.modal({
        title: 'Fond de carte',
        html: ['auto', 'light', 'bright', 'dark'].map((k) =>
          '<label class="radio-row"><input type="radio" name="style" value="' + k + '"' + (k === cur ? ' checked' : '') + '> ' +
          ({ auto: 'Automatique (suit le thème clair / sombre)', light: 'Plan GPS clair', bright: 'Contrasté (routes très visibles)', dark: 'Sombre (conduite de nuit)' })[k] + '</label>').join('') +
          '<p class="note">Cartes vectorielles OpenFreeMap — données OpenStreetMap.</p>',
        buttons: [{ label: 'Annuler', value: null }, { label: 'Appliquer', primary: true, value: (w) => (w.querySelector('input:checked') || {}).value }]
      });
      if (v) M.setStyle(v);
    });
    const themeBtn = U.$('[data-theme-toggle]', box);
    const themeLabel = () => {
      const t = GPS.settings.get('theme'), night = GPS.settings.effectiveTheme() === 'dark';
      const txt = t === 'auto' ? 'Jour / nuit automatique (actuellement ' + (night ? 'nuit' : 'jour') + ')' : t === 'dark' ? 'Nuit' : t === 'light' ? 'Jour' : 'Thème du système';
      themeBtn.title = txt + ' — cliquer pour changer'; themeBtn.setAttribute('aria-label', 'Thème : ' + txt);
      themeBtn.innerHTML = icon(night ? 'moon' : 'sun') + (t === 'auto' ? '<span class="fab__badge">A</span>' : '');
      return txt;
    };
    themeLabel();
    GPS.settings.onChange((k) => { if (k === 'theme' || k === '*') themeLabel(); });
    // Cycle : Auto → Jour → Nuit → Auto
    themeBtn.addEventListener('click', () => {
      const t = GPS.settings.get('theme');
      GPS.settings.set('theme', t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto');
      GPS.ui.toast('Thème : ' + themeLabel(), 'info', { duration: 2200 });
    });
  }

  /* ---------- Icônes ---------- */
  const ICONS = {
    locate: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/></svg>',
    layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 8l10 5 10-5-10-5z"/><path d="m2 13 10 5 10-5"/><path d="m2 17.5 10 5 10-5" opacity=".5"/></svg>',
    sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>',
    moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/></svg>',
    theme: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/></svg>',
    target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>'
  };
  M.icon = (n) => ICONS[n] || '';
  function icon(n) { return ICONS[n]; }

  M.letterIcon = function (text, opts) {
    opts = opts || {};
    const cls = 'pin' + (opts.kind ? ' pin--' + opts.kind : '');
    const badge = opts.badge != null ? '<span class="pin__badge">' + U.esc(opts.badge) + '</span>' : '';
    return L.divIcon({
      className: 'pin-wrap',
      html: '<div class="' + cls + '"><span>' + U.esc(text) + '</span>' + badge + '</div>',
      iconSize: [34, 42], iconAnchor: [17, 40], popupAnchor: [0, -36]
    });
  };

  M.emojiIcon = function (emoji, opts) {
    opts = opts || {};
    return L.divIcon({
      className: 'poi-wrap',
      html: '<div class="poi' + (opts.kind ? ' poi--' + opts.kind : '') + '" style="' + (opts.color ? '--poi:' + opts.color : '') + '">' + emoji + '</div>',
      iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14]
    });
  };

  /* ---------- Tracés d'itinéraire ---------- */
  M.drawRoute = function (coords, opts) {
    opts = opts || {};
    const group = L.layerGroup();
    const casing = L.polyline(coords, { color: opts.casing || '#0a2a66', weight: (opts.weight || 7) + 4, opacity: opts.alt ? 0.35 : 0.9, lineJoin: 'round', interactive: false });
    const line = L.polyline(coords, {
      color: opts.color || (opts.alt ? '#8aa4c8' : '#2f7bff'), weight: opts.weight || 7, opacity: opts.alt ? 0.8 : 1,
      dashArray: opts.dash || null, lineJoin: 'round', className: opts.className || ''
    });
    if (!opts.dash) group.addLayer(casing);
    group.addLayer(line);
    if (opts.onClick) line.on('click', opts.onClick);
    group.addTo(map);
    if (!opts.dash && !opts.alt) M.chevrons(coords, group);
    group.line = line;
    return group;
  };

  /* Flèches de sens régulièrement espacées à l'écran le long d'un tracé (recalculées au zoom / déplacement) */
  M.chevrons = function (coords, group, opts) {
    opts = opts || {};
    const lay = L.layerGroup().addTo(group);
    const spacing = opts.spacing || 90;
    function update() {
      lay.clearLayers();
      if (!coords || coords.length < 2) return;
      const z = map.getZoom();
      const view = map.getPixelBounds().pad(0.15);
      let acc = spacing / 2, prev = map.project(coords[0], z), n = 0;
      for (let i = 1; i < coords.length && n < 350; i++) {
        const cur = map.project(coords[i], z);
        const seg = prev.distanceTo(cur);
        while (acc <= seg && seg > 0) {
          const t = acc / seg;
          const pt = L.point(prev.x + (cur.x - prev.x) * t, prev.y + (cur.y - prev.y) * t);
          if (view.contains(pt)) {
            const ang = Math.atan2(cur.x - prev.x, prev.y - cur.y) * 180 / Math.PI;
            L.marker(map.unproject(pt, z), { icon: L.divIcon({ className: 'chev-wrap', html: '<i class="chev" style="--r:' + ang.toFixed(0) + 'deg"></i>', iconSize: [14, 14], iconAnchor: [7, 7] }), interactive: false, keyboard: false }).addTo(lay);
            n++;
          }
          acc += spacing;
        }
        acc -= seg;
        prev = cur;
      }
    }
    const deb = U.debounce(update, 120);
    map.on('zoomend moveend', deb);
    group.on('remove', () => map.off('zoomend moveend', deb));
    update();
    return lay;
  };

  M.fit = function (latlngs, pad) {
    if (!map || !latlngs || !latlngs.length) return;
    const b = L.latLngBounds(latlngs);
    const panel = U.$('.panel');
    const desktop = window.innerWidth > 900;
    const padTL = desktop && panel ? [panel.offsetWidth + 90, 40] : [30, 30];
    const padBR = desktop ? [40, 40] : [30, Math.min(window.innerHeight * 0.5, (panel ? panel.offsetHeight : 0) + 20)];
    map.fitBounds(b, { paddingTopLeft: padTL, paddingBottomRight: padBR, maxZoom: pad || 16 });
  };

  /* ---------- Sélection d'un point sur la carte ---------- */
  M.pick = function (message) {
    return new Promise((resolve) => {
      M.stopPick();
      pickHandler = resolve;
      document.documentElement.classList.add('is-picking');
      const bar = document.createElement('div');
      bar.className = 'pickbar'; bar.id = 'pickbar';
      bar.innerHTML = '<span>' + U.esc(message || 'Touchez la carte pour choisir un point') + '</span><button class="btn btn--ghost btn--sm">Annuler</button>';
      bar.querySelector('button').addEventListener('click', () => { M.stopPick(); resolve(null); });
      document.body.appendChild(bar);
      if (window.innerWidth <= 900) GPS.ui.setSheet('peek');
    });
  };
  M.stopPick = function () {
    pickHandler = null;
    document.documentElement.classList.remove('is-picking');
    const b = U.$('#pickbar'); if (b) b.remove();
  };

  /* ---------- Menu contextuel (clic droit / appui long) ---------- */
  M.contextActions = [];  // les pages ajoutent leurs actions : {label, run(latlng)}
  function openContext(latlng) {
    const base = [
      { label: 'Itinéraire vers ce point', run: (ll) => { location.href = 'navigation.html?to=' + ll[0].toFixed(6) + ',' + ll[1].toFixed(6); } },
      { label: 'Ajouter à la tournée (TRAJET)', run: (ll) => {
        const t = GPS.store.get('trajet.current', { start: null, stops: [] });
        t.stops.push({ id: U.uid(), label: ll[0].toFixed(5) + ', ' + ll[1].toFixed(5), lat: ll[0], lon: ll[1], source: 'carte' });
        GPS.store.set('trajet.current', t);
        GPS.ui.toast('Point ajouté à la tournée.', 'ok', { action: { label: 'Ouvrir', run: () => { location.href = 'trajet.html'; } } });
      } },
      { label: 'Signaler un événement ici', run: (ll) => { location.href = 'alertes.html?report=' + ll[0].toFixed(6) + ',' + ll[1].toFixed(6); } },
      { label: 'Ajouter aux favoris', run: async (ll) => { GPS.favorites && GPS.favorites.addFromPoint(ll); } }
    ];
    const actions = M.contextActions.concat(base);
    const html = '<div class="ctx"><div class="ctx__coords">' + latlng[0].toFixed(5) + ', ' + latlng[1].toFixed(5) + '</div>' +
      actions.map((a, i) => '<button class="ctx__item" data-i="' + i + '">' + U.esc(a.label) + '</button>').join('') + '</div>';
    const pop = L.popup({ closeButton: true, className: 'ctx-popup' }).setLatLng(latlng).setContent(html).openOn(map);
    setTimeout(() => {
      U.$$('.ctx__item').forEach((b) => b.addEventListener('click', () => { map.closePopup(pop); actions[+b.dataset.i].run(latlng); }));
    }, 0);
  }
  M.openContext = openContext;

  GPS.map = M;
})(window.GPS = window.GPS || {});
