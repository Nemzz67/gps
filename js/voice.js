/* Guidage vocal (Web Speech API) et signaux sonores (Web Audio, aucun fichier requis). */
(function (GPS) {
  'use strict';
  const V = { muted: GPS.store.get('muted', false) };
  let audioCtx = null;

  V.supported = () => 'speechSynthesis' in window;

  V.voices = function () {
    if (!V.supported()) return [];
    return speechSynthesis.getVoices().filter((v) => /^fr/i.test(v.lang)).concat(speechSynthesis.getVoices().filter((v) => !/^fr/i.test(v.lang)));
  };

  V.onVoices = function (cb) {
    if (!V.supported()) return cb([]);
    const list = V.voices();
    if (list.length) cb(list);
    speechSynthesis.addEventListener('voiceschanged', () => cb(V.voices()));
  };

  V.say = function (text, opts) {
    opts = opts || {};
    if (!text || V.muted || !GPS.settings.get('voiceEnabled') || !V.supported()) return;
    if (opts.interrupt) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const uri = GPS.settings.get('voiceURI');
    const v = speechSynthesis.getVoices().find((x) => x.voiceURI === uri) || speechSynthesis.getVoices().find((x) => /^fr/i.test(x.lang));
    if (v) u.voice = v;
    u.lang = v ? v.lang : 'fr-FR';
    u.rate = GPS.settings.get('voiceRate') || 1;
    u.volume = Math.max(0, Math.min(1, GPS.settings.get('alertVolume')));
    speechSynthesis.speak(u);
  };

  V.setMuted = function (m) { V.muted = m; GPS.store.set('muted', m); if (m && V.supported()) speechSynthesis.cancel(); };

  // Signal sonore : 'info' (1 bip), 'warn' (2 bips), 'danger' (3 bips aigus), 'speed' (bip grave)
  V.beep = function (kind) {
    if (V.muted || !GPS.settings.get('alertSound')) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const vol = Math.max(0, Math.min(1, GPS.settings.get('alertVolume'))) * 0.35;
      const plan = { info: [[880, 0.12]], warn: [[880, 0.12], [880, 0.12]], danger: [[1320, 0.1], [1320, 0.1], [1320, 0.16]], speed: [[440, 0.25]] }[kind || 'info'];
      let t = audioCtx.currentTime;
      plan.forEach(([f, d]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g).connect(audioCtx.destination);
        o.start(t); o.stop(t + d + 0.02);
        t += d + 0.08;
      });
    } catch (e) { /* audio indisponible */ }
  };

  GPS.voice = V;
})(window.GPS = window.GPS || {});
