/* Page Favoris : domicile/travail, favoris, tournées, trajets enregistrés, historique. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;
  const F = GPS.favorites;
  let layer = null;

  const del = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
  const go = (p) => 'navigation.html?to=' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6) + ',' + encodeURIComponent(p.label);

  function renderHW() {
    const box = $('#hw');
    box.innerHTML = [['home', '🏠', 'Domicile', F.home()], ['work', '💼', 'Travail', F.work()]].map(([k, ic, name, p]) =>
      '<div class="item" data-k="' + k + '"><span class="item__icon">' + ic + '</span><div class="item__body"><div class="item__title">' + name + '</div>' +
      '<div class="item__sub">' + (p ? U.esc(p.label) : 'Non défini') + '</div>' +
      '<div class="field hw-edit" hidden><input class="input" placeholder="Adresse ' + name.toLowerCase() + '"></div></div>' +
      '<div class="item__actions">' + (p ? '<a class="btn btn--primary btn--sm" href="' + go(p) + '">Y aller</a>' : '') +
      '<button class="btn btn--ghost btn--sm" data-edit>' + (p ? 'Modifier' : 'Définir') + '</button>' + (p ? '<button class="iconbtn iconbtn--danger" data-clear aria-label="Effacer">' + del + '</button>' : '') + '</div></div>').join('');
    U.$$('.item', box).forEach((el) => {
      const k = el.dataset.k;
      const edit = el.querySelector('.hw-edit');
      el.querySelector('[data-edit]').addEventListener('click', (e) => { e.stopPropagation(); edit.hidden = !edit.hidden; if (!edit.hidden) edit.querySelector('input').focus(); });
      const clr = el.querySelector('[data-clear]');
      if (clr) clr.addEventListener('click', () => { (k === 'home' ? F.setHome : F.setWork)(null); renderHW(); draw(); });
      GPS.search.attach(edit.querySelector('input'), { onSelect: (it) => { (k === 'home' ? F.setHome : F.setWork)(it); GPS.ui.toast('Adresse enregistrée.', 'ok'); renderHW(); draw(); } });
    });
  }

  function renderFavs() {
    const list = F.list();
    $('#fav-list').innerHTML = list.length ? list.map((p) =>
      '<div class="item" data-id="' + p.id + '"><span class="item__icon">★</span><div class="item__body"><div class="item__title">' + U.esc(p.name) + '</div><div class="item__sub">' + U.esc(p.label) + '</div></div>' +
      '<div class="item__actions"><a class="btn btn--primary btn--sm" href="' + go(p) + '">Y aller</a><button class="iconbtn" data-rename aria-label="Renommer">✎</button><button class="iconbtn iconbtn--danger" data-del aria-label="Supprimer">' + del + '</button></div></div>').join('')
      : '<p class="empty">Aucun favori. Recherchez une adresse ci-dessus ou faites un clic droit (appui long) sur la carte.</p>';
    U.$$('#fav-list .item').forEach((el) => {
      const id = el.dataset.id;
      el.querySelector('[data-del]').addEventListener('click', () => { F.remove(id); renderFavs(); draw(); });
      el.querySelector('[data-rename]').addEventListener('click', async () => {
        const p = F.list().find((x) => x.id === id);
        const name = await GPS.ui.modal({ title: 'Renommer', html: '<label class="field"><span>Nom</span><input class="input" id="rn" maxlength="80" value="' + U.esc(p.name) + '"></label>', buttons: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', primary: true, value: (w) => w.querySelector('#rn').value.trim() }] });
        if (name) { F.rename(id, name); renderFavs(); }
      });
      el.querySelector('.item__body').addEventListener('click', () => { const p = F.list().find((x) => x.id === id); GPS.map.get().flyTo([p.lat, p.lon], 16); });
    });
  }

  function renderTours() {
    const list = F.tours();
    $('#tour-list').innerHTML = list.length ? list.map((t) =>
      '<div class="item" data-id="' + t.id + '"><span class="item__icon">⇄</span><div class="item__body"><div class="item__title">' + U.esc(t.name) + '</div><div class="item__sub">' + (t.tour.stops || []).length + ' destinations · ' + U.fmtDateTime(t.at) + '</div></div>' +
      '<div class="item__actions"><a class="btn btn--primary btn--sm" href="trajet.html?tour=' + t.id + '">Ouvrir</a><button class="iconbtn iconbtn--danger" data-del aria-label="Supprimer">' + del + '</button></div></div>').join('')
      : '<p class="empty">Aucune tournée. Créez-en une dans l\'onglet TRAJET puis « Enregistrer ».</p>';
    U.$$('#tour-list [data-del]').forEach((b) => b.addEventListener('click', () => { F.removeTour(b.closest('[data-id]').dataset.id); renderTours(); }));
  }

  function routeLabel(r) {
    return U.esc((r.from && r.from.label) || '?') + ' → ' + U.esc((r.to && r.to.label) || '?') + (r.via && r.via.length ? ' (' + r.via.length + ' étape' + (r.via.length > 1 ? 's' : '') + ')' : '');
  }
  function relaunch(r) {
    const from = r.from && r.from.label !== 'Ma position' && r.from.lat != null ? r.from : null;
    return F.routeLink(from, r.to, r.via);
  }

  function renderSaved() {
    const list = F.savedRoutes();
    $('#saved-list').innerHTML = list.length ? list.map((r) =>
      '<div class="item" data-id="' + r.id + '"><span class="item__icon">↗</span><div class="item__body"><div class="item__title">' + routeLabel(r) + '</div><div class="item__sub">' + U.fmtDist(r.distance) + ' · ' + U.fmtDur(r.duration) + ' · ' + U.fmtDateTime(r.at) + '</div></div>' +
      '<div class="item__actions"><a class="btn btn--primary btn--sm" href="' + relaunch(r) + '">Relancer</a><button class="iconbtn iconbtn--danger" data-del aria-label="Supprimer">' + del + '</button></div></div>').join('')
      : '<p class="empty">Aucun trajet enregistré.</p>';
    U.$$('#saved-list [data-del]').forEach((b) => b.addEventListener('click', () => { F.removeRoute(b.closest('[data-id]').dataset.id); renderSaved(); }));
  }

  function renderFreq() {
    const list = F.frequent().slice(0, 8);
    $('#freq-list').innerHTML = list.length ? list.map((p) =>
      '<div class="item"><span class="item__icon">↻</span><div class="item__body"><div class="item__title">' + U.esc(p.label) + '</div><div class="item__sub">' + p.count + ' trajet(s) · dernier ' + U.fmtAgo(p.last) + '</div></div><div class="item__actions"><a class="btn btn--primary btn--sm" href="' + go(p) + '">Y aller</a></div></div>').join('')
      : '<p class="empty">Vos destinations habituelles apparaîtront ici.</p>';
  }

  function renderHistory() {
    const list = F.history();
    $('#hist-list').innerHTML = list.length ? list.slice(0, 50).map((r) =>
      '<div class="item" data-id="' + r.id + '"><span class="item__icon">' + (r.kind === 'tour' ? '⇄' : '🕘') + '</span><div class="item__body"><div class="item__title">' + routeLabel(r) + '</div><div class="item__sub">' + U.fmtDateTime(r.at) + (r.distance ? ' · ' + U.fmtDist(r.distance) + ' · ' + U.fmtDur(r.duration) : '') + '</div></div>' +
      '<div class="item__actions"><a class="btn btn--ghost btn--sm" href="' + relaunch(r) + '">Relancer</a><button class="iconbtn iconbtn--danger" data-del aria-label="Supprimer">' + del + '</button></div></div>').join('')
      : '<p class="empty">Aucun trajet pour l\'instant.</p>';
    U.$$('#hist-list [data-del]').forEach((b) => b.addEventListener('click', () => { F.removeHistory(b.closest('[data-id]').dataset.id); renderHistory(); renderFreq(); }));
  }

  function draw() {
    const map = GPS.map.get();
    if (layer) layer.remove();
    layer = L.featureGroup().addTo(map);
    const add = (p, ic) => L.marker([p.lat, p.lon], { icon: GPS.map.emojiIcon(ic) }).bindPopup(U.esc(p.name || p.label)).addTo(layer);
    if (F.home()) add(F.home(), '🏠');
    if (F.work()) add(F.work(), '💼');
    F.list().forEach((p) => add(p, '★'));
    if (layer.getLayers().length) GPS.map.fit(layer.getLayers().map((m) => m.getLatLng()), 14);
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      renderHW(); renderFavs(); renderTours(); renderSaved(); renderFreq(); renderHistory(); draw();
      GPS.search.attach($('#fav-q'), { onSelect: (it) => { F.add(it) ? GPS.ui.toast('Ajouté aux favoris.', 'ok') : GPS.ui.toast('Déjà dans vos favoris.', 'info'); $('#fav-q').value = ''; renderFavs(); draw(); } });
      $('#clear-history').addEventListener('click', async () => {
        if (await GPS.ui.confirm('Effacer l\'historique ?', 'L\'historique des trajets et les destinations fréquentes seront supprimés de cet appareil.', 'Effacer')) { F.clearHistory(); renderHistory(); renderFreq(); }
      });
    }
  };
})(window.GPS = window.GPS || {});
