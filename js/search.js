/* Recherche d'adresses : Photon (autocomplétion) + Nominatim (recherche validée, géocodage inverse).
 * Respect des règles d'usage : pas d'autocomplétion sur Nominatim, 1 requête/s max sur Nominatim. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const S = {};
  const nominatimQueue = U.rateQueue(GPS.config.geocoding.nominatimMinIntervalMs);
  const cache = new Map();

  function label(p) {
    const parts = [];
    const line1 = p.name && p.name !== p.street ? p.name : null;
    const street = p.street ? (p.street + (p.housenumber ? ' ' + p.housenumber : '')) : null;
    if (line1) parts.push(line1);
    if (street) parts.push(street);
    const city = [p.postcode, p.city || p.town || p.village || p.locality || (p.type === 'city' ? null : p.county)].filter(Boolean).join(' ');
    if (city && city !== line1) parts.push(city);
    if (p.country && parts.length < 2) parts.push(p.country);
    return parts.join(', ') || p.name || 'Lieu sans nom';
  }

  function kindOf(p) {
    const v = p.osm_value, k = p.osm_key;
    if (k === 'place') return v === 'city' || v === 'town' || v === 'village' ? 'Ville' : 'Lieu';
    if (k === 'highway') return 'Rue';
    if (p.type === 'house') return 'Adresse';
    if (p.type === 'street') return 'Rue';
    if (p.type === 'postcode') return 'Code postal';
    if (k === 'amenity' || k === 'shop' || k === 'tourism') return 'Point d\'intérêt';
    return '';
  }

  // Autocomplétion Photon (biais vers la zone visible)
  S.suggest = async function (q, opts) {
    opts = opts || {};
    const ll = U.parseLatLon(q);
    if (ll) return [{ label: 'Coordonnées ' + ll[0].toFixed(5) + ', ' + ll[1].toFixed(5), lat: ll[0], lon: ll[1], kind: 'GPS', source: 'coordonnées' }];
    const map = GPS.map.get();
    const c = opts.near || (map ? [map.getCenter().lat, map.getCenter().lng] : null);
    let url = GPS.config.geocoding.photonUrl + '/api/?limit=7&lang=fr&q=' + encodeURIComponent(q);
    if (c) url += '&lat=' + c[0].toFixed(4) + '&lon=' + c[1].toFixed(4) + '&location_bias_scale=0.3';
    const key = url;
    if (cache.has(key)) return cache.get(key);
    let data;
    try { data = await U.fetchJSON(url, { timeout: 8000, signal: opts.signal }); }
    catch (e) {
      if (opts.signal && opts.signal.aborted) throw e;
      await U.sleep(900); // un nouvel essai (erreur passagère du service)
      data = await U.fetchJSON(url, { timeout: 8000, signal: opts.signal });
    }
    const out = (data.features || []).map((f) => ({
      label: label(f.properties), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
      kind: kindOf(f.properties), country: (f.properties.countrycode || '').toLowerCase(), source: 'photon'
    }));
    cache.set(key, out);
    return out;
  };

  // Recherche validée (Entrée) via Nominatim
  S.geocode = function (q) {
    const ll = U.parseLatLon(q);
    if (ll) return Promise.resolve([{ label: q, lat: ll[0], lon: ll[1], source: 'coordonnées' }]);
    return nominatimQueue(async () => {
      const url = GPS.config.geocoding.nominatimUrl + '/search?format=jsonv2&addressdetails=1&limit=5&accept-language=fr&q=' + encodeURIComponent(q);
      const data = await U.fetchJSON(url, { timeout: 10000 });
      return (data || []).map((r) => ({
        label: r.display_name.split(', ').slice(0, 4).join(', '), lat: +r.lat, lon: +r.lon,
        kind: r.type, country: r.address && r.address.country_code, source: 'nominatim'
      }));
    });
  };

  // Géocodage d'un texte : Photon d'abord (rapide), Nominatim en secours
  S.resolve = async function (q) {
    try { const r = await S.suggest(q); if (r.length) return r[0]; } catch (e) { /* secours */ }
    const r = await S.geocode(q);
    if (!r.length) throw new U.ApiError('Adresse introuvable : « ' + q + ' »');
    return r[0];
  };

  S.reverse = function (lat, lon) {
    const key = 'rev:' + lat.toFixed(5) + ',' + lon.toFixed(5);
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    return nominatimQueue(async () => {
      const url = GPS.config.geocoding.nominatimUrl + '/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=fr&lat=' + lat + '&lon=' + lon;
      const r = await U.fetchJSON(url, { timeout: 10000 });
      const a = (r && r.address) || {};
      const out = {
        label: [a.road ? a.road + (a.house_number ? ' ' + a.house_number : '') : (r.name || ''), [a.postcode, a.city || a.town || a.village || a.municipality].filter(Boolean).join(' ')].filter(Boolean).join(', ') || (r && r.display_name) || (lat.toFixed(5) + ', ' + lon.toFixed(5)),
        country: a.country_code || null, lat, lon, source: 'nominatim'
      };
      cache.set(key, out);
      return out;
    });
  };

  /* ---------- Champ de recherche accessible (combobox) ---------- */
  let seq = 0;
  S.attach = function (input, opts) {
    opts = opts || {};
    const id = 'sugg-' + (++seq);
    const list = document.createElement('ul');
    list.className = 'suggest'; list.id = id; list.setAttribute('role', 'listbox'); list.hidden = true;
    input.parentNode.appendChild(list);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', id);
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('autocomplete', 'off');
    let items = [], active = -1, ctrl = null;

    function favMatches(q) {
      if (!GPS.favorites) return [];
      const ql = q.toLowerCase();
      return GPS.favorites.allPlaces().filter((p) => !q || (p.name + ' ' + p.label).toLowerCase().includes(ql)).slice(0, 4)
        .map((p) => Object.assign({}, p, { kind: p.icon || '★', fav: true, label: p.name && p.name !== p.label ? p.name + ' — ' + p.label : p.label }));
    }

    function render() {
      list.innerHTML = items.map((it, i) =>
        '<li role="option" id="' + id + '-' + i + '" class="suggest__item' + (i === active ? ' is-active' : '') + '" aria-selected="' + (i === active) + '" data-i="' + i + '">' +
        '<span class="suggest__kind">' + U.esc(it.kind || '') + '</span><span class="suggest__label">' + U.esc(it.label) + '</span></li>').join('');
      list.hidden = !items.length;
      input.setAttribute('aria-expanded', String(!!items.length));
      if (active >= 0) input.setAttribute('aria-activedescendant', id + '-' + active); else input.removeAttribute('aria-activedescendant');
    }

    function choose(it) {
      if (it.info) return;
      items = []; render();
      input.value = it.label;
      if (opts.onSelect) opts.onSelect(it);
    }

    const run = U.debounce(async () => {
      const q = input.value.trim();
      if (q.length < 3) { items = favMatches(q); active = -1; render(); return; }
      if (ctrl) ctrl.abort();
      ctrl = new AbortController();
      input.classList.add('is-loading');
      try {
        const res = await S.suggest(q, { signal: ctrl.signal });
        items = favMatches(q).concat(res).slice(0, 8);
        active = -1; render();
      } catch (e) {
        if (e.name !== 'AbortError') {
          items = [{ label: 'Suggestions indisponibles — appuyez sur Entrée pour rechercher', kind: 'Info', info: true }]; render();
        }
      } finally { input.classList.remove('is-loading'); }
    }, 300);

    input.addEventListener('input', () => { if (opts.onInput) opts.onInput(input.value); run(); });
    input.addEventListener('focus', () => { if (!input.value) { items = favMatches(''); render(); } });
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); active = (active + 1) % items.length; render(); }
      else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
      else if (e.key === 'Escape') { items = []; render(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (active >= 0 && items[active]) return choose(items[active]);
        if (items.length && !items[0].fav && !items[0].info) return choose(items[0]);
        const q = input.value.trim();
        if (!q) return;
        try { const r = await S.geocode(q); if (r.length) choose(r[0]); else GPS.ui.toast('Aucun résultat pour « ' + q + ' »', 'warn'); }
        catch (err) { GPS.ui.toast('Recherche impossible : ' + err.message, 'error'); }
      }
    });
    list.addEventListener('mousedown', (e) => {
      const li = e.target.closest('[data-i]');
      if (li) { e.preventDefault(); choose(items[+li.dataset.i]); }
    });
    input.addEventListener('blur', () => setTimeout(() => { items = []; render(); }, 150));
    return { clear() { input.value = ''; items = []; render(); } };
  };

  GPS.search = S;
})(window.GPS = window.GPS || {});
