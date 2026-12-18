/* Coque de l'application : navigation, thème, notifications, modales, panneau mobile, PWA. */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const ui = {};

  /* ---------- Notifications (toasts) ---------- */
  ui.toast = function (message, type, opts) {
    opts = opts || {};
    const box = U.$('#toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast toast--' + (type || 'info');
    t.setAttribute('role', type === 'error' ? 'alert' : 'status');
    t.innerHTML = '<span class="toast__msg">' + U.esc(message) + '</span>';
    if (opts.action) {
      const b = document.createElement('button');
      b.className = 'toast__action';
      b.textContent = opts.action.label;
      b.addEventListener('click', () => { opts.action.run(); close(); });
      t.appendChild(b);
    }
    const x = document.createElement('button');
    x.className = 'toast__close'; x.setAttribute('aria-label', 'Fermer'); x.textContent = '×';
    x.addEventListener('click', close);
    t.appendChild(x);
    box.appendChild(t);
    requestAnimationFrame(() => t.classList.add('is-in'));
    const timer = setTimeout(close, opts.duration || (type === 'error' ? 7000 : 4000));
    function close() { clearTimeout(timer); t.classList.remove('is-in'); setTimeout(() => t.remove(), 250); }
    return close;
  };

  /* ---------- Modale accessible ---------- */
  ui.modal = function (opts) {
    return new Promise((resolve) => {
      const prev = document.activeElement;
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML =
        '<div class="modal__backdrop" data-close></div>' +
        '<div class="modal__card" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<h2 id="modal-title" class="modal__title">' + U.esc(opts.title) + '</h2>' +
        '<div class="modal__body">' + (opts.html || '<p>' + U.esc(opts.text || '') + '</p>') + '</div>' +
        '<div class="modal__actions"></div></div>';
      const actions = wrap.querySelector('.modal__actions');
      (opts.buttons || [{ label: 'OK', value: true, primary: true }]).forEach((b) => {
        const btn = document.createElement('button');
        btn.className = 'btn ' + (b.primary ? 'btn--primary' : b.danger ? 'btn--danger' : 'btn--ghost');
        btn.textContent = b.label;
        btn.addEventListener('click', () => done(typeof b.value === 'function' ? b.value(wrap) : b.value));
        actions.appendChild(btn);
      });
      function onKey(e) {
        if (e.key === 'Escape') done(null);
        if (e.key === 'Tab') {
          const f = U.$$('button, input, select, textarea, [tabindex]:not([tabindex="-1"])', wrap.querySelector('.modal__card'));
          if (!f.length) return;
          if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
        }
      }
      function done(v) {
        document.removeEventListener('keydown', onKey);
        wrap.remove();
        if (prev && prev.focus) prev.focus();
        resolve(v);
      }
      wrap.querySelector('[data-close]').addEventListener('click', () => done(null));
      document.addEventListener('keydown', onKey);
      document.body.appendChild(wrap);
      const first = wrap.querySelector('input, select, textarea') || wrap.querySelector('.btn--primary') || wrap.querySelector('button');
      if (first) first.focus();
      if (opts.onOpen) opts.onOpen(wrap);
    });
  };

  ui.confirm = (title, text, okLabel) => ui.modal({
    title, text, buttons: [{ label: 'Annuler', value: false }, { label: okLabel || 'Confirmer', value: true, primary: true }]
  });

  /* ---------- Panneau latéral / feuille mobile ---------- */
  ui.setSheet = function (state) {
    const panel = U.$('.panel');
    if (!panel) return;
    panel.dataset.sheet = state; // peek | half | full
    setTimeout(() => GPS.map && GPS.map.invalidate && GPS.map.invalidate(), 260);
  };

  function initSheet() {
    const panel = U.$('.panel');
    const handle = U.$('.panel__handle');
    if (!panel || !handle) return;
    if (!panel.dataset.sheet) panel.dataset.sheet = 'half';
    const order = ['peek', 'half', 'full'];
    handle.addEventListener('click', () => {
      const i = order.indexOf(panel.dataset.sheet);
      ui.setSheet(order[(i + 1) % order.length]);
    });
    // Glissement vertical
    let y0 = null;
    handle.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
    handle.addEventListener('touchend', (e) => {
      if (y0 == null) return;
      const dy = e.changedTouches[0].clientY - y0; y0 = null;
      const i = order.indexOf(panel.dataset.sheet);
      if (dy < -40) ui.setSheet(order[Math.min(2, i + 1)]);
      else if (dy > 40) ui.setSheet(order[Math.max(0, i - 1)]);
    });
  }

  /* ---------- Statut des services ---------- */
  ui.backend = { ok: false, config: null, checked: false };
  ui.checkBackend = async function () {
    if (!GPS.config.backendUrl) {
      ui.backend = { ok: false, config: null, checked: true, static: true };
      document.dispatchEvent(new CustomEvent('gps:backend', { detail: ui.backend }));
      return ui.backend;
    }
    try {
      const cfg = await U.fetchJSON(GPS.config.backendUrl + '/api/config', { timeout: 2500 });
      ui.backend = { ok: true, config: cfg, checked: true };
    } catch (e) {
      ui.backend = { ok: false, config: null, checked: true };
    }
    document.dispatchEvent(new CustomEvent('gps:backend', { detail: ui.backend }));
    return ui.backend;
  };

  function initOnline() {
    const badge = U.$('#net-status');
    const update = () => {
      document.documentElement.classList.toggle('is-offline', !navigator.onLine);
      if (badge) badge.hidden = navigator.onLine;
      if (!navigator.onLine) ui.toast('Hors connexion : la carte et les calculs d\'itinéraire nécessitent Internet.', 'warn');
    };
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    if (!navigator.onLine) update();
  }

  /* ---------- Bouton jour / nuit (carte + panneau) : un seul réglage pour toute l'application ---------- */
  function themeText() {
    const t = GPS.settings.get('theme'), night = GPS.settings.effectiveTheme() === 'dark';
    return t === 'auto' ? 'Jour / nuit automatique (actuellement ' + (night ? 'nuit' : 'jour') + ')' : t === 'dark' ? 'Nuit' : t === 'light' ? 'Jour' : 'Thème du système';
  }
  ui.refreshThemeButtons = function () {
    const t = GPS.settings.get('theme'), night = GPS.settings.effectiveTheme() === 'dark';
    const ic = GPS.map && GPS.map.icon ? GPS.map.icon(night ? 'moon' : 'sun') : (night ? '🌙' : '☀');
    U.$$('[data-theme-toggle]').forEach((b) => {
      b.title = themeText() + ' — cliquer pour changer';
      b.setAttribute('aria-label', 'Thème : ' + themeText());
      b.innerHTML = ic + (t === 'auto' ? '<span class="fab__badge">A</span>' : '');
    });
  };
  function initThemeButtons() {
    document.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-theme-toggle]');
      if (!b) return;
      const t = GPS.settings.get('theme');
      // Cycle : Auto → Jour → Nuit → Auto
      GPS.settings.set('theme', t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto');
      ui.toast('Thème : ' + themeText(), 'info', { duration: 2200 });
    });
    GPS.settings.onChange((k) => { if (k === 'theme' || k === '*') ui.refreshThemeButtons(); });
    ui.refreshThemeButtons();
  }

  /* ---------- Sections repliables (petite flèche), état mémorisé ---------- */
  function initFolds() {
    U.$$('[data-fold]').forEach((sec) => {
      const key = 'fold.' + sec.dataset.fold;
      const btn = sec.querySelector('.fold__btn');
      const set = (open) => { sec.classList.toggle('is-folded', !open); btn.setAttribute('aria-expanded', String(open)); };
      set(GPS.store.get(key, true));
      btn.addEventListener('click', () => { const open = sec.classList.contains('is-folded'); set(open); GPS.store.set(key, open); });
    });
  }

  /* ---------- PWA ---------- */
  let deferredPrompt = null;
  function initPWA() {
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      const swUrl = new URL('service-worker.js', location.href).href;
      navigator.serviceWorker.register(swUrl).then((reg) => {
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          nw && nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              ui.toast('Nouvelle version disponible.', 'info', { duration: 10000, action: { label: 'Mettre à jour', run: () => { nw.postMessage('skipWaiting'); location.reload(); } } });
            }
          });
        });
      }).catch((e) => console.warn('Service worker non enregistré', e));
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      U.$$('[data-install]').forEach((b) => { b.hidden = false; });
      document.dispatchEvent(new Event('gps:installable'));
    });
    // Délégation : les boutons peuvent être créés après le chargement (page Paramètres)
    document.addEventListener('click', async (e) => {
      const b = e.target.closest && e.target.closest('[data-install]');
      if (!b || !deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      U.$$('[data-install]').forEach((x) => { x.hidden = true; });
    });
    ui.canInstall = () => !!deferredPrompt;
  }

  /* ---------- Écran actif pendant la navigation ---------- */
  let wakeLock = null;
  ui.keepAwake = async function (on) {
    try {
      if (on && 'wakeLock' in navigator && GPS.settings.get('keepAwake')) wakeLock = await navigator.wakeLock.request('screen');
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* non supporté */ }
  };

  function initNav() {
    const page = document.body.dataset.page;
    U.$$('.nav a').forEach((a) => {
      if (a.dataset.page === page) a.setAttribute('aria-current', 'page');
    });
    U.$$('[data-theme-toggle]').forEach((b) => b.addEventListener('click', () => {
      const next = GPS.settings.effectiveTheme() === 'dark' ? 'light' : 'dark';
      GPS.settings.set('theme', next);
      GPS.settings.applyTheme();
    }));
  }

  ui.init = function () {
    initNav();
    initSheet();
    initOnline();
    initPWA();
    initFolds();
    initThemeButtons();
    GPS.settings.onChange((k) => { if (k === 'theme' || k === '*') GPS.settings.applyTheme(); });
    ui.checkBackend();
    if (location.protocol === 'file:') document.documentElement.classList.add('is-file');
  };

  // Manifeste PWA : uniquement en http(s) (en file:// le navigateur le refuse et pollue la console)
  if (/^https?:$/.test(location.protocol) && !document.querySelector('link[rel="manifest"]')) {
    const l = document.createElement('link'); l.rel = 'manifest'; l.href = 'manifest.json'; document.head.appendChild(l);
  }

  GPS.ui = ui;
  document.addEventListener('DOMContentLoaded', () => {
    ui.init();
    if (GPS.page && typeof GPS.page.init === 'function') {
      try { GPS.page.init(); }
      catch (e) { console.error(e); ui.toast('Erreur au chargement de la page : ' + e.message, 'error'); }
    }
  });
})(window.GPS = window.GPS || {});
