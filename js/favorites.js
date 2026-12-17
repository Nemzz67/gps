/* Favoris, domicile/travail, historique des trajets, destinations fréquentes, tournées sauvegardées. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const st = GPS.store;
  const F = {};

  F.home = () => st.get('fav.home', null);
  F.work = () => st.get('fav.work', null);
  F.setHome = (p) => st.set('fav.home', p && { label: p.label, lat: p.lat, lon: p.lon });
  F.setWork = (p) => st.set('fav.work', p && { label: p.label, lat: p.lat, lon: p.lon });

  F.list = () => st.get('fav.places', []);
  F.add = function (p, name) {
    const list = F.list();
    if (list.some((x) => Math.abs(x.lat - p.lat) < 1e-5 && Math.abs(x.lon - p.lon) < 1e-5)) return false;
    list.unshift({ id: U.uid(), name: name || p.name || p.label, label: p.label, lat: p.lat, lon: p.lon, createdAt: Date.now() });
    st.set('fav.places', list);
    return true;
  };
  F.remove = (id) => st.set('fav.places', F.list().filter((x) => x.id !== id));
  F.rename = (id, name) => st.set('fav.places', F.list().map((x) => (x.id === id ? Object.assign(x, { name }) : x)));

  F.addFromPoint = async function (ll) {
    let label = ll[0].toFixed(5) + ', ' + ll[1].toFixed(5);
    try { label = (await GPS.search.reverse(ll[0], ll[1])).label; } catch (e) { /* garde les coordonnées */ }
    const name = await GPS.ui.modal({
      title: 'Ajouter aux favoris',
      html: '<label class="field"><span>Nom</span><input id="fav-name" class="input" value="' + U.esc(label) + '" maxlength="80"></label><p class="muted">' + U.esc(label) + '</p>',
      buttons: [{ label: 'Annuler', value: null }, { label: 'Ajouter', primary: true, value: (w) => w.querySelector('#fav-name').value.trim() || label }]
    });
    if (!name) return;
    F.add({ label, lat: ll[0], lon: ll[1] }, name);
    GPS.ui.toast('Ajouté aux favoris.', 'ok');
  };

  // Tous les lieux enregistrés (pour l'autocomplétion)
  F.allPlaces = function () {
    const out = [];
    const h = F.home(), w = F.work();
    if (h) out.push(Object.assign({ name: 'Domicile', icon: '🏠' }, h));
    if (w) out.push(Object.assign({ name: 'Travail', icon: '💼' }, w));
    F.list().forEach((p) => out.push(Object.assign({ icon: '★' }, p)));
    F.frequent().slice(0, 3).forEach((p) => { if (!out.some((o) => o.label === p.label)) out.push(Object.assign({ icon: '↻', name: p.label }, p)); });
    return out;
  };

  /* ---------- Historique ---------- */
  F.history = () => st.get('history', []);
  F.addHistory = function (entry) {
    // entry: {from:{label,lat,lon}, to:{...}, via:[...], distance, duration, options, kind:'route'|'tour'}
    const h = F.history();
    h.unshift(Object.assign({ id: U.uid(), at: Date.now() }, entry));
    st.set('history', h.slice(0, 100));
    // Destinations fréquentes
    if (entry.to) {
      const freq = st.get('frequent', {});
      const k = entry.to.lat.toFixed(4) + ',' + entry.to.lon.toFixed(4);
      freq[k] = { label: entry.to.label, lat: entry.to.lat, lon: entry.to.lon, count: ((freq[k] && freq[k].count) || 0) + 1, last: Date.now() };
      st.set('frequent', freq);
    }
  };
  F.removeHistory = (id) => st.set('history', F.history().filter((x) => x.id !== id));
  F.clearHistory = () => { st.set('history', []); st.set('frequent', {}); };
  F.frequent = () => Object.values(st.get('frequent', {})).sort((a, b) => b.count - a.count || b.last - a.last);

  /* ---------- Itinéraires et tournées sauvegardés ---------- */
  F.savedRoutes = () => st.get('savedRoutes', []);
  F.saveRoute = function (r) {
    const list = F.savedRoutes();
    list.unshift(Object.assign({ id: U.uid(), at: Date.now() }, r));
    st.set('savedRoutes', list.slice(0, 50));
  };
  F.removeRoute = (id) => st.set('savedRoutes', F.savedRoutes().filter((x) => x.id !== id));

  F.tours = () => st.get('tours', []);
  F.saveTour = function (name, tour) {
    const list = F.tours();
    list.unshift({ id: U.uid(), name, at: Date.now(), tour: JSON.parse(JSON.stringify(tour)) });
    st.set('tours', list.slice(0, 50));
  };
  F.removeTour = (id) => st.set('tours', F.tours().filter((x) => x.id !== id));

  // Lien pour relancer un itinéraire dans la page navigation
  F.routeLink = function (from, to, via) {
    const enc = (p) => p.lat.toFixed(6) + ',' + p.lon.toFixed(6) + (p.label ? ',' + encodeURIComponent(p.label) : '');
    let q = '?to=' + enc(to);
    if (from) q += '&from=' + enc(from);
    (via || []).forEach((v) => { q += '&via=' + enc(v); });
    return 'navigation.html' + q;
  };

  GPS.favorites = F;
})(window.GPS = window.GPS || {});
