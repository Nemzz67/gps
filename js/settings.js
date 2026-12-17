/* Page Paramètres : préférences, voix, alertes, véhicule, compte, données. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;
  const S = GPS.settings;

  const ALERT_LABELS = {
    accident: 'Accidents', jam: 'Embouteillages', blocked: 'Routes bloquées', works: 'Travaux', breakdown: 'Véhicules en panne',
    object: 'Objets sur la chaussée', danger: 'Dangers', weather: 'Météo dangereuse', other: 'Autres incidents',
    speedcam: 'Contrôles de vitesse', speedlimit: 'Limitations de vitesse', traffic: 'Trafic (fournisseur)', official: 'Fermetures officielles'
  };

  function fill() {
    const f = $('#settings');
    const all = S.all();
    U.$$('input, select', f).forEach((el) => {
      if (!el.name || !(el.name in all)) return;
      const v = all[el.name];
      if (el.type === 'radio') el.checked = String(v) === el.value;
      else if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v;
    });
    $('#alert-cats').innerHTML = Object.keys(ALERT_LABELS).map((k) => '<label><input type="checkbox" data-cat="' + k + '"' + (all.alertCategories[k] !== false ? ' checked' : '') + '> ' + ALERT_LABELS[k] + '</label>').join('');
    outputs();
  }

  function outputs() {
    $('#rate-out').textContent = '×' + (+S.get('voiceRate')).toFixed(2).replace('.', ',');
    $('#vol-out').textContent = Math.round(S.get('alertVolume') * 100) + ' %';
  }

  function bind() {
    const f = $('#settings');
    f.addEventListener('change', (e) => {
      const el = e.target;
      if (el.dataset.cat) {
        const cats = Object.assign({}, S.get('alertCategories'));
        cats[el.dataset.cat] = el.checked;
        S.set('alertCategories', cats);
      } else if (el.name) {
        let v = el.type === 'checkbox' ? el.checked : el.value;
        if (el.type === 'number' || el.type === 'range') {
          v = parseFloat(v);
          if (isNaN(v)) return;
          if (el.min !== '') v = Math.max(+el.min, v);
          if (el.max !== '') v = Math.min(+el.max, v);
          el.value = v;
        }
        S.set(el.name, v);
        if (el.name === 'preferHighways' && v) { S.set('avoidHighways', false); f.avoidHighways.checked = false; }
        if (el.name === 'avoidHighways' && v) { S.set('preferHighways', false); f.preferHighways.checked = false; }
      }
      outputs();
      saved();
    });
    f.addEventListener('input', (e) => { if (e.target.type === 'range') { S.set(e.target.name, parseFloat(e.target.value)); outputs(); } });
    f.addEventListener('submit', (e) => e.preventDefault());
  }

  const saved = U.debounce(() => GPS.ui.toast('Paramètres enregistrés.', 'ok', { duration: 1500 }), 600);

  function voices() {
    const sel = $('#voice-select');
    if (!GPS.voice.supported()) { sel.disabled = true; sel.innerHTML = '<option>Synthèse vocale non disponible sur ce navigateur</option>'; return; }
    GPS.voice.onVoices((list) => {
      const cur = S.get('voiceURI');
      sel.innerHTML = '<option value="">Voix française par défaut</option>' + list.map((v) => '<option value="' + U.esc(v.voiceURI) + '"' + (v.voiceURI === cur ? ' selected' : '') + '>' + U.esc(v.name + ' (' + v.lang + ')') + '</option>').join('');
    });
    $('#test-voice').addEventListener('click', () => {
      GPS.voice.beep('warn');
      setTimeout(() => GPS.voice.say('Dans 300 mètres, au rond-point, prenez la deuxième sortie.', { interrupt: true }), 500);
    });
  }

  /* ---------- Compte (backend) ---------- */
  async function api(path, body) {
    const h = { 'Content-Type': 'application/json' };
    const tok = GPS.store.get('auth.token');
    if (tok) h.Authorization = 'Bearer ' + tok;
    return U.fetchJSON(GPS.config.backendUrl + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined, timeout: 10000 });
  }

  function account() {
    const box = $('#account');
    if (!GPS.ui.backend.ok) {
      box.innerHTML = '<p class="note">Le serveur GPS n\'est pas lancé : vos données restent sur cet appareil. Lancez <code>npm start</code> dans le dossier du projet pour activer les comptes, la synchronisation et les signalements partagés.</p>';
      return;
    }
    const user = GPS.store.get('auth.user');
    if (user) {
      box.innerHTML = '<p>Connecté : <strong>' + U.esc(user.email) + '</strong></p><div class="tour__row"><button class="btn btn--ghost btn--sm" id="sync-push">Envoyer mes données</button><button class="btn btn--ghost btn--sm" id="sync-pull">Récupérer mes données</button><button class="btn btn--ghost btn--sm btn--danger-text" id="logout">Déconnexion</button></div>';
      $('#logout').addEventListener('click', async () => { try { await api('/api/auth/logout', {}); } catch (e) { /* */ } GPS.store.remove('auth.token'); GPS.store.remove('auth.user'); account(); });
      $('#sync-push').addEventListener('click', async () => {
        const data = {}; ['settings', 'fav.home', 'fav.work', 'fav.places', 'history', 'frequent', 'savedRoutes', 'tours'].forEach((k) => { data[k] = GPS.store.get(k); });
        try { await api('/api/sync', { data }); GPS.ui.toast('Données synchronisées sur le serveur.', 'ok'); } catch (e) { GPS.ui.toast(e.message, 'error'); }
      });
      $('#sync-pull').addEventListener('click', async () => {
        try { const r = await api('/api/sync'); if (r.data) { GPS.store.importAll(r.data); GPS.ui.toast('Données récupérées.', 'ok'); fill(); } else GPS.ui.toast('Aucune donnée sur le serveur.', 'info'); } catch (e) { GPS.ui.toast(e.message, 'error'); }
      });
      return;
    }
    box.innerHTML = '<form id="auth" class="auth"><label class="field"><span>E-mail</span><input class="input" type="email" name="email" required autocomplete="email"></label>' +
      '<label class="field"><span>Mot de passe (10 caractères min.)</span><input class="input" type="password" name="password" required minlength="10" autocomplete="current-password"></label>' +
      '<div class="tour__row"><button class="btn btn--primary btn--sm" value="login">Se connecter</button><button class="btn btn--ghost btn--sm" value="register">Créer un compte</button></div>' +
      '<p class="note">Mots de passe hachés (scrypt) côté serveur ; aucune donnée n\'est envoyée sans votre action.</p></form>';
    $('#auth').addEventListener('submit', async (e) => {
      e.preventDefault();
      const action = (e.submitter && e.submitter.value) || 'login';
      const f = e.target;
      try {
        const r = await api('/api/auth/' + action, { email: f.email.value.trim(), password: f.password.value });
        GPS.store.set('auth.token', r.token); GPS.store.set('auth.user', r.user);
        GPS.ui.toast(action === 'register' ? 'Compte créé.' : 'Connecté.', 'ok');
        account();
      } catch (err) { GPS.ui.toast(err.message, 'error'); }
    });
  }

  function services() {
    const b = GPS.ui.backend;
    const rows = [
      ['Itinéraires', 'Valhalla (FOSSGIS) — principal ; OSRM démo — secours', true],
      ['Recherche', 'Photon + Nominatim (OpenStreetMap)', true],
      ['Points d\'intérêt', 'Overpass API (OpenStreetMap)', true],
      ['Météo', 'Open-Meteo', true],
      ['Serveur GPS (signalements partagés, comptes)', b.ok ? 'connecté (' + GPS.config.backendUrl + ')' : b.static ? 'aucun sur cet hébergement — mode local' : 'non lancé — mode local', b.ok],
      ['Trafic temps réel', b.ok && b.config && b.config.traffic ? 'TomTom (clé côté serveur)' : 'non connecté — aucune donnée de trafic affichée', !!(b.ok && b.config && b.config.traffic)],
      ['Synthèse vocale', GPS.voice.supported() ? 'disponible' : 'indisponible', GPS.voice.supported()],
      ['Géolocalisation', 'geolocation' in navigator ? (window.isSecureContext ? 'disponible' : 'contexte non sécurisé : utilisez http://localhost') : 'indisponible', 'geolocation' in navigator && window.isSecureContext],
      ['Mode hors ligne (PWA)', 'serviceWorker' in navigator && /^https?:$/.test(location.protocol) ? 'actif (interface en cache)' : 'inactif (ouvrir via le serveur)', /^https?:$/.test(location.protocol)]
    ];
    $('#svc').innerHTML = rows.map(([k, v, ok]) => '<li class="' + (ok ? 'ok' : 'ko') + '"><strong>' + k + '</strong> : ' + U.esc(v) + '</li>').join('');
  }

  function data() {
    const gc = $('#geo-consent');
    gc.checked = GPS.store.get('geoConsent') === true;
    gc.addEventListener('change', () => { if (gc.checked) GPS.store.set('geoConsent', true); else GPS.geo.revokeConsent(); });
    $('#export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ app: 'GPS', version: GPS.config.version, exportedAt: new Date().toISOString(), data: GPS.store.exportAll() }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'gps-donnees-' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#import').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const j = JSON.parse(await file.text());
        if (!j || j.app !== 'GPS' || typeof j.data !== 'object') throw new Error('Fichier non reconnu.');
        GPS.store.importAll(j.data); GPS.ui.toast('Données importées.', 'ok'); fill();
      } catch (err) { GPS.ui.toast('Import impossible : ' + err.message, 'error'); }
    });
    $('#wipe').addEventListener('click', async () => {
      if (await GPS.ui.confirm('Tout effacer ?', 'Favoris, historique, tournées, paramètres et signalements locaux seront supprimés de cet appareil.', 'Tout effacer')) { GPS.store.clearAll(); location.reload(); }
    });
    $('#reset-settings').addEventListener('click', async () => {
      if (await GPS.ui.confirm('Réinitialiser les paramètres ?', 'Vos favoris et votre historique sont conservés.', 'Réinitialiser')) { S.reset(); fill(); }
    });
  }

  /* ---------- Installation sur téléphone : QR code vers l'adresse HTTPS publique ---------- */
  function installUrl() {
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    if (location.protocol === 'https:' && !local) return new URL('./', location.href).href;
    return GPS.config.publicUrl || '';
  }
  function qrSvg(text) {
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    return qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true, alt: 'QR code vers ' + text });
  }
  function installBox() {
    const box = U.$('#install-box');
    if (!box) return;
    const url = installUrl();
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (standalone) { box.innerHTML = '<p class="note">✅ L\'application est installée et ouverte comme une application.</p>'; return; }
    if (!url) {
      box.innerHTML = '<p class="note">Pour l\'installer sur un téléphone, l\'application doit être publiée à une adresse <strong>HTTPS</strong> (les téléphones refusent l\'installation et le GPS sur une adresse locale non sécurisée). ' +
        'Indiquez cette adresse dans <code>config/config.js</code> → <code>publicUrl</code> : le QR code apparaîtra ici.</p>';
      return;
    }
    box.innerHTML =
      '<div class="install">' +
        '<div class="install__qr">' + qrSvg(url) + '</div>' +
        '<div class="install__txt">' +
          '<p><strong>1.</strong> Scannez ce QR code avec l\'appareil photo du téléphone.</p>' +
          '<p><strong>2. Android (Chrome)</strong> : menu ⋮ → <em>Installer l\'application</em> (ou le bandeau « Installer »).</p>' +
          '<p><strong>2. iPhone (Safari)</strong> : bouton Partager <span aria-hidden="true">⬆︎</span> → <em>Sur l\'écran d\'accueil</em>.</p>' +
          '<p><strong>3.</strong> Ouvrez l\'icône GPS et autorisez la localisation.</p>' +
          '<p class="install__url"><a href="' + U.esc(url) + '" target="_blank" rel="noopener">' + U.esc(url) + '</a> <button type="button" class="btn btn--ghost btn--sm" id="install-copy">Copier</button></p>' +
          '<button type="button" class="btn btn--primary" data-install hidden>Installer sur cet appareil</button>' +
        '</div>' +
      '</div>';
    if (GPS.ui.canInstall && GPS.ui.canInstall()) U.$$('[data-install]').forEach((b) => { b.hidden = false; });
    U.$('#install-copy').onclick = () => navigator.clipboard && navigator.clipboard.writeText(url).then(() => GPS.ui.toast('Adresse copiée.', 'ok'));
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      fill(); bind(); voices(); data(); services(); account(); installBox();
      document.addEventListener('gps:backend', () => { services(); account(); });
    }
  };
})(window.GPS = window.GPS || {});