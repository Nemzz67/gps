/* Signalements communautaires : création, confirmation/invalidation, durée de validité, anti-abus.
 * Mode PARTAGÉ si le backend Node est joignable, sinon mode LOCAL (cet appareil uniquement, clairement indiqué). */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const I = {};
  const CATS = () => GPS.config.reportCategories;

  I.clientId = function () {
    let id = GPS.store.get('clientId');
    if (!id) { id = U.uid(); GPS.store.set('clientId', id); }
    return id;
  };

  I.shared = () => !!(GPS.ui.backend && GPS.ui.backend.ok);
  I.modeLabel = () => (I.shared() ? 'Partagé (serveur GPS)' : 'Local — visible sur cet appareil uniquement');

  function headers() {
    const h = { 'Content-Type': 'application/json', 'X-Client-Id': I.clientId() };
    const tok = GPS.store.get('auth.token');
    if (tok) h.Authorization = 'Bearer ' + tok;
    return h;
  }

  /* ---------- Stockage local (repli) ---------- */
  function localAll() {
    const now = Date.now();
    const list = GPS.store.get('reports.local', []).filter((r) => r.expiresAt > now);
    GPS.store.set('reports.local', list);
    return list;
  }

  // Score de fiabilité : confirmations − invalidations, masqué si trop d'invalidations
  I.reliability = function (r) {
    const c = r.confirms || 0, d = r.denies || 0;
    if (d >= c + 2) return 'invalidé';
    if (c >= 2 && c > d) return 'confirmé';
    return 'non confirmé';
  };

  I.list = async function (bounds) {
    if (I.shared()) {
      const b = bounds ? '?bbox=' + [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].map((v) => v.toFixed(5)).join(',') : '';
      const data = await U.fetchJSON(GPS.config.backendUrl + '/api/reports' + b, { headers: headers(), timeout: 8000 });
      return data.reports.map((r) => Object.assign(r, { mode: 'shared' }));
    }
    return localAll().filter((r) => !bounds || bounds.contains([r.lat, r.lon])).map((r) => Object.assign(r, { mode: 'local' }));
  };

  I.create = async function (rep) {
    const cat = CATS()[rep.category];
    if (!cat) throw new U.ApiError('Catégorie inconnue.');
    if (!(Math.abs(rep.lat) <= 90 && Math.abs(rep.lon) <= 180)) throw new U.ApiError('Position invalide.');
    // Limitation côté client (le serveur applique ses propres limites)
    const recent = GPS.store.get('reports.sentAt', []).filter((t) => Date.now() - t < 3600e3);
    if (recent.length && Date.now() - recent[recent.length - 1] < 30e3) throw new U.ApiError('Patientez 30 secondes entre deux signalements.');
    if (recent.length >= 10) throw new U.ApiError('Limite atteinte : 10 signalements par heure.');
    const body = {
      category: rep.category, lat: +rep.lat.toFixed(6), lon: +rep.lon.toFixed(6),
      severity: Math.max(1, Math.min(3, rep.severity || cat.severity)),
      description: (rep.description || '').slice(0, 280), positionSource: rep.positionSource || 'gps', accuracy: rep.accuracy || null
    };
    let out;
    if (I.shared()) {
      out = await U.fetchJSON(GPS.config.backendUrl + '/api/reports', { method: 'POST', headers: headers(), body: JSON.stringify(body), timeout: 8000 });
      out = out.report;
    } else {
      const now = Date.now();
      out = Object.assign({ id: U.uid(), createdAt: now, expiresAt: now + cat.ttl * 60e3, confirms: 1, denies: 0, author: 'moi', mine: true }, body);
      const list = localAll(); list.push(out); GPS.store.set('reports.local', list);
    }
    recent.push(Date.now()); GPS.store.set('reports.sentAt', recent);
    return out;
  };

  I.vote = async function (id, vote) {
    const voted = GPS.store.get('reports.voted', {});
    if (voted[id]) throw new U.ApiError('Vous avez déjà donné votre avis sur ce signalement.');
    let out;
    if (I.shared()) {
      out = (await U.fetchJSON(GPS.config.backendUrl + '/api/reports/' + encodeURIComponent(id) + '/vote', { method: 'POST', headers: headers(), body: JSON.stringify({ vote }), timeout: 8000 })).report;
    } else {
      const list = localAll();
      out = list.find((r) => r.id === id);
      if (!out) throw new U.ApiError('Signalement expiré.');
      if (vote === 'confirm') { out.confirms++; out.expiresAt = Math.max(out.expiresAt, Date.now() + CATS()[out.category].ttl * 30e3); }
      else out.denies++;
      GPS.store.set('reports.local', list.filter((r) => I.reliability(r) !== 'invalidé'));
    }
    voted[id] = vote; GPS.store.set('reports.voted', voted);
    return out;
  };

  I.popupHtml = function (r) {
    const c = CATS()[r.category] || CATS().other;
    const rel = I.reliability(r);
    const sev = ['', 'Faible', 'Moyen', 'Élevé'][r.severity] || '';
    const voted = GPS.store.get('reports.voted', {})[r.id];
    return '<div class="rep-pop"><div class="rep-pop__head"><span class="rep-pop__icon">' + c.icon + '</span><strong>' + U.esc(c.label) + '</strong>' +
      '<span class="sev sev--' + r.severity + '">' + sev + '</span></div>' +
      (r.description ? '<p>' + U.esc(r.description) + '</p>' : '') +
      '<div class="muted">Signalé ' + U.fmtAgo(r.createdAt) + ' · expire ' + U.fmtClock(r.expiresAt) + '</div>' +
      '<div class="muted">' + (r.confirms || 0) + ' confirmation(s) · ' + (r.denies || 0) + ' invalidation(s) · <em>' + rel + '</em></div>' +
      '<div class="muted">Source : communauté — ' + (r.mode === 'shared' ? 'serveur partagé' : 'local à cet appareil') + (r.positionSource === 'map' ? ' · position choisie sur la carte' : '') + '</div>' +
      (voted ? '<div class="muted">Votre avis : ' + (voted === 'confirm' ? 'toujours présent' : 'n\'est plus là') + '</div>'
        : '<div class="rep-pop__actions"><button class="btn btn--sm btn--ok" data-vote="confirm" data-id="' + U.esc(r.id) + '">Toujours là</button><button class="btn btn--sm btn--ghost" data-vote="deny" data-id="' + U.esc(r.id) + '">Plus là</button></div>') +
      '</div>';
  };

  // Délégation des clics de vote dans les popups
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-vote]');
    if (!b) return;
    b.disabled = true;
    try {
      await I.vote(b.dataset.id, b.dataset.vote);
      GPS.ui.toast('Merci, votre avis est pris en compte.', 'ok');
      document.dispatchEvent(new CustomEvent('gps:reports-changed'));
      const m = GPS.map.get(); m && m.closePopup();
    } catch (err) { GPS.ui.toast(err.message, 'error'); b.disabled = false; }
  });

  /* ---------- Calque carte ---------- */
  let layer = null;
  I.render = async function (bounds) {
    const map = GPS.map.get();
    if (!map) return [];
    if (!layer) layer = L.layerGroup().addTo(map);
    let list = [];
    try { list = await I.list(bounds || map.getBounds().pad(0.3)); }
    catch (e) { console.warn(e); return []; }
    const enabled = GPS.settings.get('alertCategories');
    layer.clearLayers();
    list.filter((r) => enabled[r.category] !== false && I.reliability(r) !== 'invalidé').forEach((r) => {
      const c = CATS()[r.category] || CATS().other;
      L.marker([r.lat, r.lon], { icon: GPS.map.emojiIcon(c.icon, { kind: 'report sev' + r.severity }), title: c.label, zIndexOffset: 500 })
        .bindPopup(I.popupHtml(r)).addTo(layer);
    });
    return list;
  };

  GPS.incidents = I;
})(window.GPS = window.GPS || {});
