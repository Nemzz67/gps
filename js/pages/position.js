/* Onglet Position : interrupteur général de la localisation (désactivée par défaut). */
(function (GPS) {
  'use strict';
  const U = GPS.utils;
  const $ = U.$;

  function render() {
    const on = GPS.geo.enabled();
    $('#geo-switch').checked = on;
    $('#geo-state').innerHTML = on
      ? '✅ <strong>Activée</strong> — votre position est utilisée uniquement quand vous le demandez (me localiser, guidage, signalement).'
      : '⛔ <strong>Désactivée</strong> — aucune position n\'est demandée ni utilisée.';
    $('#geo-state').className = 'geo-state ' + (on ? 'is-on' : 'is-off');
  }

  async function permission() {
    const el = $('#geo-perm');
    if (!('geolocation' in navigator)) { el.textContent = 'Ce navigateur ne propose pas la géolocalisation.'; return; }
    if (!window.isSecureContext) { el.textContent = 'Page non sécurisée (ouverte par double-clic ou en http) : le navigateur peut refuser la géolocalisation. Utilisez la version en ligne (https).'; return; }
    try {
      // permissions.query ne déclenche aucune demande
      const st = await navigator.permissions.query({ name: 'geolocation' });
      const txt = () => ({ granted: 'accordée', denied: 'refusée', prompt: 'pas encore demandée' })[st.state] || st.state;
      el.textContent = 'Autorisation du navigateur : ' + txt() + '.';
      st.onchange = () => { el.textContent = 'Autorisation du navigateur : ' + txt() + '.'; };
    } catch (e) { el.textContent = 'Autorisation du navigateur : état non communiqué par ce navigateur.'; }
  }

  GPS.page = {
    init() {
      GPS.map.init('map');
      render(); permission();
      $('#geo-switch').addEventListener('change', async (e) => {
        GPS.geo.setEnabled(e.target.checked);
        render();
        if (e.target.checked) {
          // Première utilisation : le navigateur affiche sa demande maintenant, pas en pleine conduite
          const fix = await GPS.geo.locateOnce({ fly: true });
          if (fix) GPS.ui.toast('Position trouvée (précision ' + Math.round(fix.accuracy) + ' m).', 'ok');
          permission();
        } else {
          GPS.ui.toast('Localisation désactivée.', 'info');
        }
      });
      $('#geo-test').addEventListener('click', async () => {
        const fix = await GPS.geo.locateOnce({ fly: true });
        if (fix) GPS.ui.toast('Position trouvée (précision ' + Math.round(fix.accuracy) + ' m).', 'ok');
      });
    }
  };
})(window.GPS = window.GPS || {});
