/* Tests de bout en bout dans Chrome (requiert Internet et Google Chrome) : node tests/e2e.test.js
 * - toutes les pages en file:// (double-clic) et via le serveur
 * - onglet TRAJET : saisie réelle de 6 adresses dans l'interface, optimisation, modification, suppression, contraintes
 * - navigation : calcul, alertes, guidage en simulation, géolocalisation (permission + position injectée par le navigateur)
 * - paramètres, responsive, erreurs API (moteur coupé → secours / message), PWA */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const FILE = (p) => 'file://' + path.join(ROOT, p);
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const IGNORE = /tile|ERR_INTERNET|net::ERR_|Failed to load resource|favicon|overpass|429|504|502/i;

let pass = 0;
async function test(name, fn) {
  const t = Date.now();
  try { await fn(); pass++; console.log('  ✓ ' + name + ' (' + ((Date.now() - t) / 1000).toFixed(1) + ' s)'); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); process.exitCode = 1; }
}

async function newPage(browser, errors, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport || { width: 1440, height: 900 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  return page;
}

async function pickSuggestion(page, selector, text) {
  await page.click(selector, { clickCount: 3 });
  await page.type(selector, text, { delay: 15 });
  try {
    await page.waitForSelector('.suggest:not([hidden]) .suggest__item:not(:has(.suggest__kind:empty))', { timeout: 15000 });
    const info = await page.$eval('.suggest:not([hidden]) .suggest__item', (e) => /indisponibles/.test(e.textContent));
    if (info) throw new Error('photon indisponible');
    await page.click('.suggest:not([hidden]) .suggest__item');
  } catch (e) {
    console.log('    (autocomplétion indisponible pour « ' + text + ' » → recherche explicite par Entrée)');
    await page.focus(selector);
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 2500));
  }
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  // Serveur local pour les tests PWA / http
  process.env.PORT = '0';
  process.env.GPS_STORAGE = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gps-e2e-'));
  const { server } = require('../server/server.js');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const HTTP = 'http://127.0.0.1:' + server.address().port + '/';
  console.log('Tests de bout en bout (Chrome)');

  await test('Les 6 pages s\'ouvrent en file:// (double-clic) sans erreur JavaScript', async () => {
    for (const p of ['index.html', 'trajet.html', 'navigation.html', 'alertes.html', 'favoris.html', 'position.html', 'parametres.html']) {
      const errors = [];
      const page = await newPage(browser, errors);
      await page.goto(FILE(p), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.leaflet-tile-pane', { timeout: 10000 });
      const title = await page.$eval('.panel__title', (e) => e.textContent);
      assert.ok(title.length > 2, p + ' sans titre');
      await new Promise((r) => setTimeout(r, 800));
      assert.deepStrictEqual(errors, [], p + ' : ' + errors.join(' | '));
      await page.close();
    }
  });

  await test('Carte : fond vectoriel OpenFreeMap affiché en file://, aucune tuile tile.openstreetmap.org (politique OSM)', async () => {
    const errs = [];
    const pg = await newPage(browser, errs);
    const osm = [], ofm = [];
    pg.on('request', (r) => { const u = r.url(); if (/tile\.openstreetmap\.org/.test(u)) osm.push(u); if (/tiles\.openfreemap\.org/.test(u)) ofm.push(u); });
    for (const theme of ['light', 'dark']) {
      await pg.goto(FILE('index.html'), { waitUntil: 'domcontentloaded' });
      await pg.evaluate((t) => GPS.settings.set('theme', t), theme);
      await pg.reload({ waitUntil: 'domcontentloaded' });
      await pg.waitForFunction(() => document.documentElement.classList.contains('map-ready'), { timeout: 30000 });
      await new Promise((r) => setTimeout(r, 2500));
      // La carte doit avoir rendu des routes et des noms (objets vectoriels visibles à l'écran)
      const colors = await pg.evaluate(() => {
        const gl = GPS.map.glMap();
        const f = gl.queryRenderedFeatures();
        return f.filter((x) => x.sourceLayer === 'transportation').length && f.filter((x) => x.layer.type === 'symbol').length ? f.length : 0;
      });
      assert.ok(colors > 20, 'carte ' + theme + ' vide (' + colors + ' objets rendus)');
    }
    await pg.evaluate(() => GPS.settings.set('theme', 'auto'));
    assert.ok(ofm.length > 5, 'aucune tuile OpenFreeMap chargée');
    assert.deepStrictEqual(osm, [], 'tuiles OSM demandées');
    assert.deepStrictEqual(errs, [], errs.join(' | '));
    await pg.close();
  });

  /* ------------------------- TRAJET ------------------------- */
  const errors = [];
  const page = await newPage(browser, errors);
  const ADDR = ['Grand-Place Bruxelles', 'Atomium', 'Place Flagey', 'Basilique de Koekelberg', 'Parc du Cinquantenaire', 'Place Dumon'];
  await test('TRAJET : saisie réelle de 6 adresses avec l\'autocomplétion (A + B…F)', async () => {
    await page.goto(FILE('trajet.html'), { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { localStorage.clear(); });
    await page.goto(FILE('trajet.html'), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#start-input');
    await pickSuggestion(page, '#start-input', ADDR[0]);
    for (let i = 1; i < 6; i++) {
      const n = await page.$$eval('#tour-list > li', (l) => l.length);
      if (n < i) await page.click('#btn-add');
      await pickSuggestion(page, '#tour-list > li:nth-child(' + i + ') input.input', ADDR[i]);
      await page.waitForFunction((k) => GPS.page._state().tour.stops[k - 1] && GPS.page._state().tour.stops[k - 1].lat != null, { timeout: 10000 }, i);
    }
    const st = await page.evaluate(() => GPS.page._state().tour);
    assert.ok(st.start.lat != null);
    assert.strictEqual(st.stops.filter((s) => s.lat != null).length, 5);
    const letters = await page.$$eval('#tour-list .stop__letter', (l) => l.map((x) => x.textContent));
    assert.deepStrictEqual(letters, ['B', 'C', 'D', 'E', 'F']);
    const markers = await page.$$eval('.pin', (l) => l.length);
    assert.strictEqual(markers, 6);
  });

  let firstOrder;
  await test('TRAJET : « Optimiser mon trajet » → ordre amélioré, comparaison avant/après, tracé sur la carte', async () => {
    await page.click('#btn-optimize');
    await page.waitForSelector('#tour-result .result', { timeout: 60000 });
    const r = await page.evaluate(() => {
      const s = GPS.page._state();
      return {
        initial: document.querySelectorAll('.orders__v')[0].textContent, optimized: document.querySelectorAll('.orders__v')[1].textContent,
        method: document.querySelector('.result__method').textContent, rows: document.querySelectorAll('.cmp tbody tr').length,
        legs: document.querySelectorAll('#legs .leg').length, paths: document.querySelectorAll('.leaflet-overlay-pane path').length,
        badges: Array.from(document.querySelectorAll('.pin__badge')).map((b) => b.textContent),
        before: s.result.before.travelTime, after: s.result.res.travelTime, order: s.result.res.order, nav: document.querySelector('#btn-nav').disabled
      };
    });
    firstOrder = r.order;
    console.log('    ' + r.initial + '  ⇒  ' + r.optimized + '  (' + Math.round(r.before / 60) + ' → ' + Math.round(r.after / 60) + ' min)');
    assert.strictEqual(r.initial, 'A → B → C → D → E → F');
    assert.notStrictEqual(r.optimized, r.initial);
    assert.ok(r.after < r.before);
    assert.ok(/Optimum garanti/.test(r.method));
    assert.strictEqual(r.rows, 4);
    assert.strictEqual(r.legs, 6);
    assert.ok(r.paths >= 2, 'tracé absent');
    assert.deepStrictEqual(r.badges.sort(), ['1', '2', '3', '4', '5']);
    assert.strictEqual(r.nav, false);
    await page.screenshot({ path: path.join(SHOTS, 'trajet-desktop.png') });
  });

  await test('TRAJET : clic sur une étape → la carte se centre dessus', async () => {
    const before = await page.evaluate(() => GPS.map.get().getCenter());
    await page.click('#legs .leg:nth-child(3)');
    await new Promise((r) => setTimeout(r, 1200));
    const after = await page.evaluate(() => { const c = GPS.map.get().getCenter(); const s = GPS.page._state(); const i = s.result.res.order[2]; return { c, p: s.result.pts[i] }; });
    assert.ok(Math.abs(after.c.lat - after.p[0]) < 0.002 && Math.abs(after.c.lng - after.p[1]) < 0.002);
    assert.ok(before.lat !== after.c.lat);
  });

  await test('TRAJET : modification d\'une destination puis suppression → recalcul', async () => {
    await pickSuggestion(page, '#tour-list > li:nth-child(5) input.input', 'Place Meiser');
    await page.waitForFunction(() => /Meiser/.test(GPS.page._state().tour.stops[4].label) && GPS.page._state().tour.stops[4].lat != null, { timeout: 10000 });
    assert.ok(await page.$eval('#tour-result', (e) => /relancez/.test(e.textContent)));
    await page.click('#tour-list > li:nth-child(2) [data-act="del"]');  // supprime C
    const n = await page.$$eval('#tour-list > li', (l) => l.length);
    assert.strictEqual(n, 4);
    await page.click('#btn-optimize');
    await page.waitForSelector('#tour-result .result', { timeout: 60000 });
    const legs = await page.$$eval('#legs .leg', (l) => l.length);
    assert.strictEqual(legs, 5);
  });

  await test('TRAJET : contraintes première et dernière position respectées', async () => {
    // B (1re ligne) doit être dernière, E (4e ligne) première
    await page.click('#tour-list > li:nth-child(1) [data-act="more"]');
    await page.click('#tour-list > li:nth-child(1) input[value="last"]');
    await page.click('#tour-list > li:nth-child(4) [data-act="more"]');
    await page.click('#tour-list > li:nth-child(4) input[value="first"]');
    await page.click('#btn-optimize');
    await page.waitForSelector('#tour-result .result', { timeout: 60000 });
    const order = await page.evaluate(() => GPS.page._state().result.res.order);
    assert.strictEqual(order[1], 4);
    assert.strictEqual(order[order.length - 1], 1);
  });

  await test('TRAJET : « Démarrer la navigation » transmet l\'ordre optimisé à la page navigation', async () => {
    await page.click('#btn-nav');
    await page.waitForSelector('#route-results .rcard', { timeout: 60000 });
    const n = await page.$$eval('#wps .wp', (l) => l.length);
    assert.strictEqual(n, 5);
    await page.screenshot({ path: path.join(SHOTS, 'navigation-from-trajet.png') });
  });
  await test('TRAJET : aucune erreur JavaScript pendant tout le scénario', async () => {
    assert.deepStrictEqual(errors, [], errors.join(' | '));
  });

  /* ------------------------- NAVIGATION ------------------------- */
  await test('Navigation : itinéraire réel + alternatives + instructions + alertes + guidage simulé', async () => {
    const errs = [];
    const p = await newPage(browser, errs);
    await p.goto(FILE('navigation.html?from=50.84671,4.35252,Grand-Place&to=50.8467,4.7005,Louvain'), { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#route-results .rcard', { timeout: 60000 });
    const info = await p.evaluate(() => { const s = GPS.page._state(); return { n: s.routes.length, dist: s.routes[0].distance, man: s.routes[0].maneuvers.length, provider: s.routes[0].provider, steps: document.querySelectorAll('#route-steps li').length, first: s.routes[0].maneuvers[0].instruction }; });
    console.log('    ' + (info.dist / 1000).toFixed(1) + ' km, ' + info.n + ' itinéraire(s), ' + info.man + ' manœuvres — « ' + info.first + ' » (' + info.provider + ')');
    assert.ok(info.dist > 20000 && info.dist < 40000);
    assert.ok(info.steps > 5);
    await p.waitForSelector('#route-alerts .block', { timeout: 60000 });
    await p.click('#sim');
    await p.waitForSelector('#guide:not([hidden])');
    await new Promise((r) => setTimeout(r, 4000));
    const g = await p.evaluate(() => ({ dist: document.querySelector('#g-dist').textContent, instr: document.querySelector('#g-instr').textContent, eta: document.querySelector('#g-eta').textContent, sim: !document.querySelector('#g-sim').hidden, along: GPS.page._state().nav.along }));
    console.log('    Guidage : ' + g.dist + ' — ' + g.instr + ' · arrivée ' + g.eta);
    assert.ok(g.sim, 'la simulation doit être signalée');
    assert.ok(g.along > 0, 'la position simulée doit avancer');
    assert.ok(/\d/.test(g.eta));
    await p.screenshot({ path: path.join(SHOTS, 'guidage-simulation.png') });
    await p.click('#g-stop');
    assert.ok(await p.$eval('#guide', (e) => e.hidden));
    assert.deepStrictEqual(errs, [], errs.join(' | '));
    await p.close();
  });

  await test('Options : « éviter les autoroutes » produit un itinéraire sans autoroute', async () => {
    const p = await newPage(browser, []);
    await p.goto(FILE('navigation.html?from=50.84671,4.35252,Bruxelles&to=51.2194,4.4025,Anvers'), { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#route-results .rcard', { timeout: 60000 });
    const a = await p.evaluate(() => GPS.page._state().routes[0].hasHighway);
    await p.click('#route-opts summary');
    await p.click('input[name="avoidHighways"]');
    await p.click('#calc');
    await p.waitForFunction(() => GPS.page._state().routes[0] && GPS.page._state().routes[0].options.avoidHighways === true, { timeout: 60000 });
    const b = await p.evaluate(() => ({ hw: GPS.page._state().routes[0].hasHighway, d: GPS.page._state().routes[0].duration }));
    assert.strictEqual(a, true);
    assert.strictEqual(b.hw, false);
    await p.close();
  });

  await test('Géolocalisation : jamais demandée pour un itinéraire ; bouton « me localiser » manuel fonctionnel', async () => {
    // 1) Itinéraire et TRAJET : aucune demande de position
    const pg = await newPage(browser, []);
    await pg.evaluateOnNewDocument(() => {
      window.__geoCalls = 0;
      const g = navigator.geolocation;
      g.getCurrentPosition = function () { window.__geoCalls++; };
      g.watchPosition = function () { window.__geoCalls++; return 1; };
    });
    await pg.goto(FILE('navigation.html?to=50.88870,4.33899,Atomium'), { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.strictEqual(await pg.$eval('.wp--start input', (e) => e.value), '', 'le départ doit être vide');
    assert.strictEqual(await pg.$('.wp [data-act="me"]'), null, 'bouton « Ma position » encore présent');
    await pg.goto(FILE('navigation.html?from=50.84671,4.35252,Grand-Place&to=50.88870,4.33899,Atomium'), { waitUntil: 'domcontentloaded' });
    await pg.waitForSelector('#route-results .rcard', { timeout: 60000 });
    await pg.goto(FILE('trajet.html'), { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(await pg.$('#start-me'), null);
    assert.strictEqual(await pg.evaluate(() => window.__geoCalls + (document.querySelector('.modal') ? 100 : 0)), 0, 'position demandée');
    // Localisation désactivée par défaut : bouton « me localiser » masqué, guidage réel refusé sans demande
    await pg.goto(FILE('index.html'), { waitUntil: 'domcontentloaded' });
    assert.strictEqual(await pg.$eval('#btn-locate', (e) => getComputedStyle(e).display), 'none');
    await pg.goto(FILE('navigation.html?from=50.84671,4.35252,Grand-Place&to=50.88870,4.33899,Atomium'), { waitUntil: 'domcontentloaded' });
    await pg.waitForSelector('#go', { timeout: 60000 });
    await pg.$eval('#go', (e) => e.click());
    await new Promise((r) => setTimeout(r, 800));
    assert.ok(!(await pg.evaluate(() => document.documentElement.classList.contains('is-guiding'))), 'guidage lancé sans localisation');
    // Onglet Position : interrupteur coupé par défaut
    await pg.goto(FILE('position.html'), { waitUntil: 'domcontentloaded' });
    assert.strictEqual(await pg.$eval('#geo-switch', (e) => e.checked), false);
    assert.strictEqual(await pg.evaluate(() => window.__geoCalls), 0, 'position demandée');
    await pg.close();
    // 2) Bouton manuel de la carte avec permission accordée
    const ctx = await browser.createBrowserContext();
    await ctx.overridePermissions(HTTP, ['geolocation']);
    const p = await ctx.newPage();
    await p.setGeolocation({ latitude: 50.8503, longitude: 4.3517, accuracy: 10 });
    await p.goto(HTTP + 'index.html', { waitUntil: 'domcontentloaded' });
    // Activation via l'onglet Position (seul endroit où on l'active)
    await p.goto(HTTP + 'position.html', { waitUntil: 'domcontentloaded' });
    await p.$eval('#geo-switch', (e) => e.click());
    await p.waitForFunction(() => GPS.geo.last && Math.abs(GPS.geo.last.lat - 50.8503) < 1e-4, { timeout: 15000 });
    await p.goto(HTTP + 'index.html', { waitUntil: 'domcontentloaded' });
    await p.click('#btn-locate');
    await p.waitForFunction(() => GPS.geo.last && Math.abs(GPS.geo.last.lat - 50.8503) < 1e-4, { timeout: 15000 });
    // Refus de permission → message d'erreur clair
    const ctx2 = await browser.createBrowserContext();
    const p2 = await ctx2.newPage();
    await p2.goto(HTTP + 'index.html', { waitUntil: 'domcontentloaded' });
    await p2.evaluate(() => localStorage.setItem('gps.geo.enabled', 'true'));
    await p2.reload({ waitUntil: 'domcontentloaded' });
    await p2.click('#btn-locate');
    await p2.waitForSelector('.toast--error', { timeout: 20000 });
    const msg = await p2.$eval('.toast--error', (e) => e.textContent);
    assert.ok(/refusée|indisponible|Délai/.test(msg), msg);
    await ctx.close(); await ctx2.close();
  });

  await test('Erreurs API : Valhalla coupé → bascule OSRM signalée ; tous coupés → message d\'erreur', async () => {
    const p = await newPage(browser, []);
    await p.setRequestInterception(true);
    let block = /valhalla1/;
    p.on('request', (r) => (block.test(r.url()) ? r.abort() : r.continue()));
    await p.goto(FILE('navigation.html?from=50.84671,4.35252,A&to=50.88870,4.33899,B'), { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#route-results .rcard', { timeout: 60000 });
    const st = await p.$eval('#route-status', (e) => e.textContent);
    assert.ok(/OSRM|indisponible/.test(st), st);
    block = /valhalla1|project-osrm/;
    await p.click('#calc');
    await p.waitForFunction(() => document.querySelector('#route-status').classList.contains('is-error') && /impossible|injoignable|Délai|Service/.test(document.querySelector('#route-status').textContent), { timeout: 60000 });
    await p.close();
  });

  await test('Signalement communautaire (serveur) : création, affichage, confirmation', async () => {
    const p = await newPage(browser, []);
    await p.goto(HTTP + 'alertes.html?report=50.8466,4.3528', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => GPS.ui.backend.checked && GPS.ui.backend.ok, { timeout: 10000 });
    await p.waitForSelector('#rf .rgrid__btn');
    await p.click('#rf .rgrid__btn[data-cat="works"]');
    await p.type('#rf textarea', 'Voie de droite fermée');
    await p.click('#rf-send');
    await p.waitForSelector('.toast--ok', { timeout: 10000 });
    await p.waitForFunction(() => /Travaux/.test(document.querySelector('#alert-list').textContent), { timeout: 15000 });
    const mode = await p.$eval('#rep-mode', (e) => e.textContent);
    assert.ok(/Partagé/.test(mode));
    await p.close();
  });

  await test('Paramètres : thème sombre et unités persistés après rechargement', async () => {
    const p = await newPage(browser, []);
    await p.goto(FILE('parametres.html'), { waitUntil: 'domcontentloaded' });
    await p.click('input[name="theme"][value="dark"]');
    await p.click('input[name="units"][value="mi"]');
    await p.reload({ waitUntil: 'domcontentloaded' });
    const r = await p.evaluate(() => ({ theme: document.documentElement.dataset.theme, units: GPS.settings.get('units'), d: GPS.utils.fmtDist(16093) }));
    assert.strictEqual(r.theme, 'dark');
    assert.strictEqual(r.units, 'mi');
    assert.strictEqual(r.d, '10 mi');
    await p.screenshot({ path: path.join(SHOTS, 'parametres-sombre.png') });
    await p.evaluate(() => { GPS.settings.set('theme', 'auto'); GPS.settings.set('units', 'km'); });
    await p.close();
  });

  await test('Responsive : pages mobiles (390×844) sans débordement horizontal', async () => {
    const p = await newPage(browser, [], { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    for (const f of ['index.html', 'trajet.html', 'navigation.html', 'alertes.html']) {
      await p.goto(FILE(f), { waitUntil: 'domcontentloaded' });
      await new Promise((r) => setTimeout(r, 1200));
      const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth, nav: getComputedStyle(document.querySelector('.nav')).position, tap: Math.min.apply(null, Array.from(document.querySelectorAll('.nav__item')).filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().height)) }));
      assert.ok(o.sw <= o.w + 1, f + ' déborde : ' + o.sw);
      assert.strictEqual(o.nav, 'fixed');
      assert.ok(o.tap >= 44, 'cibles tactiles trop petites : ' + o.tap);
      await p.screenshot({ path: path.join(SHOTS, 'mobile-' + f.replace('.html', '') + '.png') });
    }
    await p.close();
  });

  await test('PWA : manifeste valide et service worker actif via le serveur', async () => {
    const p = await newPage(browser, []);
    await p.goto(HTTP + 'index.html', { waitUntil: 'domcontentloaded' });
    const ok = await p.evaluate(async () => { const r = await navigator.serviceWorker.ready; const m = await (await fetch('manifest.json')).json(); return { scope: r.scope, icons: m.icons.length, display: m.display }; });
    assert.ok(ok.scope.startsWith('http'));
    assert.strictEqual(ok.display, 'standalone');
    assert.ok(ok.icons >= 3);
    await p.close();
  });

  console.log(`\n${pass} test(s) réussi(s)` + (process.exitCode ? ' — ÉCHECS ci-dessus' : '') + '\nCaptures : ' + SHOTS);
  await browser.close();
  server.close();
  process.exit(process.exitCode || 0);
})();
