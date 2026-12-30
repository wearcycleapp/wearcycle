#!/usr/bin/env node
// Wearcycle visual and functional check (redesign plan v2.2, Phase 2). Runs in Claude's container with Playwright.
// Test-only: never listed in sw.js, never loaded by the app.
//
//   node tools/check.mjs [--worst-case] [--compare <folder> [--exact]] [--baseline <summary.json>] [--strict]
//                        [--out <folder>] [--full-page] [--css-pixels] [--devices a,b] [--views a,b] [--no-axe] [--no-detector]
//                        [--stub-auth] [--base-url <url>] [--no-rest] [--quick] [--no-speed]
//
// Two modes (Phase 15): the full run (the default: everything, before a release, about 35 minutes) and --quick for
// everyday work: the main screens (the four tabs, piece preview, editor, Settings) on phone-390, ipad-820 and win-1366,
// light, English, first screens only, plus the functional flows and the speed check (a few minutes). --devices and --views
// still narrow either mode.
// Speed (Phase 15): the phone profile with Chromium's CPU slowed 4x and a 100-piece closet; times "Wear this", each tab
// switch and opening a sheet: from the tap to the frame painted with its result, and the longest main-thread task after
// the tap; fails above SPEED_BUDGET. --no-speed leaves it out.
// --views takes the views below and the groups signed-out, pages, sheets, layers, camera and share (default: everything).
// What users see (owner, Phase 14 step 0): the first screen of each view as before, then what lies below it: name--full.png
// for a tab or page (scrolled through first, so lazy pictures load), name--2.png, --3... for a sheet that scrolls (--no-rest
// leaves these out). The camera uses Chromium's fake capture device with one still frame written by this script, so it is
// deterministic; the device's default test pattern moves. Share images are the canvas's own 1080x1920 PNG.
// Deterministic: fixed clock (closet.json "now"), stubbed Open-Meteo (fixtures/weather.json), the fixture closet
// (fixtures/closet.json) in place of the Supabase items, wears and settings, animations off, service worker blocked.
// Every request to Supabase except sign-in is answered locally, so a run never writes to a real account.
// Sign-in uses WEARCYCLE_TEST_EMAIL / WEARCYCLE_TEST_PASSWORD from the environment. When Supabase cannot be reached
// (or the variables are unset, or --stub-auth), the sign-in request is answered with a local fake session instead,
// and the summary says so. Screenshots and reports go outside the repository (default: <tmp>/wearcycle-check/),
// except the Phase 4 baseline under docs/design/baseline/, which must be captured with --css-pixels (one pixel per CSS
// pixel, keeps it small); --compare refuses a run whose pixel scale differs from the baseline's.
// --compare uses pixelmatch at threshold 0.1, which hides small color changes (the Phase 5 --warn change was invisible
// to it). --compare <folder> --exact counts every pixel whose color differs at all, per screenshot, and fails on any.
// It needs a "before" captured by this script in the same browser build: Chromium is launched with
// --disable-partial-raster, because with partial raster two runs of unchanged code differed by up to 44 color levels
// on chip and image edges in 6 to 10 of 20 screenshots (measured 2026-10-25, Chromium 1243); without it, 4 repeat
// runs were identical to the pixel. --exact therefore ignores nothing.
// Detector: warnings and advisories are counted separately; only warnings gate (against --baseline). Elements hidden in
// the rendered screens (display: none, which includes [hidden], or visibility: hidden) are removed from the screen
// snapshots before the scan, because nobody sees them.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDeps } from './deps.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(REPO, 'tools', 'fixtures');

/* ---------- options ---------- */
const argv = process.argv.slice(2);
const flag = n => argv.includes('--' + n);
const opt = n => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };
const A = {
  worstCase: flag('worst-case'), compare: opt('compare'), exact: flag('exact'), baseline: opt('baseline'), strict: flag('strict'),
  fullPage: flag('full-page'), cssPixels: flag('css-pixels'), noAxe: flag('no-axe'), noDetector: flag('no-detector'), stubAuth: flag('stub-auth'), noRest: flag('no-rest'),
  baseUrl: opt('base-url'), devices: opt('devices'), views: opt('views'), quick: flag('quick'), noSpeed: flag('no-speed'),
  out: path.resolve(opt('out') || path.join(os.tmpdir(), 'wearcycle-check', flag('worst-case') ? 'worst-case' : 'run')),
};
const inside = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const BASELINE_DIR = path.join(REPO, 'docs', 'design', 'baseline');
if (inside(A.out, REPO) && !inside(A.out, BASELINE_DIR)) {
  console.error('--out must be outside the repository (or under docs/design/baseline for Phase 4).'); process.exit(2);
}
if (A.exact && !A.compare) { console.error('--exact goes with --compare <folder>.'); process.exit(2); }
if (inside(A.out, BASELINE_DIR) && !A.cssPixels) {
  console.error('The committed baseline (docs/design/baseline) is captured with --css-pixels.'); process.exit(2);
}

/* ---------- fixtures and app facts ---------- */
const CLOSET = JSON.parse(readFileSync(path.join(FIX, 'closet.json'), 'utf8'));
const WEATHER = readFileSync(path.join(FIX, 'weather.json'), 'utf8');
const WORST = JSON.parse(readFileSync(path.join(FIX, 'worst-case.json'), 'utf8'));
const NOW = new Date(CLOSET.now);
const CFG_SRC = readFileSync(path.join(REPO, 'config.js'), 'utf8');
const SB_URL = (CFG_SRC.match(/supabaseUrl:\s*'([^']+)'/) || [])[1];
const SB_HOST = SB_URL ? new URL(SB_URL).host : 'invalid.supabase.co';

const DEVICES = [
  { id: 'phone-360', width: 360, height: 800, dpr: 3, touch: true },
  { id: 'phone-390', width: 390, height: 844, dpr: 3, touch: true },
  { id: 'phone-land', width: 844, height: 390, dpr: 3, touch: true }, // the 390x844 phone turned sideways (Phase 7)
  { id: 'ipad-820', width: 820, height: 1180, dpr: 2, touch: true },
  { id: 'ipad-1180', width: 1180, height: 820, dpr: 2, touch: true },
  { id: 'win-1366', width: 1366, height: 768, dpr: 1, touch: false },
  { id: 'win-1920', width: 1920, height: 1080, dpr: 1, touch: false },
];
const DEV = Object.fromEntries(DEVICES.map(d => [d.id, d]));
const VIEWS = ['outfits', 'closet', 'care', 'shop', 'preview', 'editor', 'settings'];
const pickList = (all, s) => s ? all.filter(x => s.split(',').includes(x.id || x)) : all;
if (A.quick) A.noRest = true; // first screens only
const devices = pickList(DEVICES, A.devices || (A.quick ? 'phone-390,ipad-820,win-1366' : undefined)), views = pickList(VIEWS, A.views);
const GROUPS = ['signed-out', 'pages', 'banners', 'sheets', 'layers', 'camera', 'share'];
const groups = A.views ? GROUPS.filter(g => A.views.split(',').includes(g)) : A.quick ? [] : GROUPS;
const THEMES = A.quick ? ['light'] : ['light', 'dark'];
const LANGS = ['en', 'es', 'fr', 'tl', 'hi', 'ja', 'ko'];

/* ---------- results ---------- */
const R = { checks: [], captures: [], console: [], unexpectedHosts: new Set(), writes: [], functions: [], expected404: new Set(), auth: {}, snapHidden: {}, render: {}, compare: null };
// Full raster on every repaint: partial raster reuses earlier tile pixels and made repeat runs differ (see the top).
const CHROMIUM_ARGS = ['--disable-partial-raster'];
function check(name, status, detail) { R.checks.push({ name, status, detail: detail || '' }); console.log(status.padEnd(6) + ' ' + name + (detail ? ': ' + String(detail).split('\n')[0].slice(0, 220) : '')); }
async function step(name, fn) { try { const d = await fn(); check(name, 'PASS', d); } catch (e) { check(name, 'FAIL', e && e.message || String(e)); } }
const assert = (c, m) => { if (!c) throw new Error(m); };

/* ---------- local server ---------- */
function freePort() { return new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }
async function startServer() {
  if (A.baseUrl) return { base: A.baseUrl.replace(/\/$/, ''), stop() {} };
  const port = await freePort();
  const proc = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', REPO], { stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let k = 0; k < 50; k++) { try { const r = await fetch(base + '/index.html'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  return { base, stop() { proc.kill(); } };
}

/* ---------- data per scenario ---------- */
function scenario(name) {
  const base = { items: CLOSET.items, wears: CLOSET.wears, settings: CLOSET.settings, missing: new Set() };
  if (!name) return base;
  const sc = WORST.scenarios[name]; let d = sc.from ? scenario(sc.from) : { ...base };
  d = { ...d, items: (sc.items || d.items).map(i => ({ ...i, body: { ...i.body } })), wears: sc.wears || d.wears, settings: { ...d.settings, ...(sc.settings || {}) }, missing: new Set(d.missing) };
  for (const [id, n] of Object.entries(sc.rename || {})) { const it = d.items.find(i => i.id === id); if (it) it.body.name = n; }
  if (sc.keep) d.items = d.items.filter(i => sc.keep.includes(i.id)); // Phase 10: only these pieces
  for (const [id, f] of Object.entries(sc.patch || {})) { const it = d.items.find(i => i.id === id); if (it) Object.assign(it.body, f); } // a few fields per piece
  if (sc.addWears) d.wears = d.wears.concat(sc.addWears); // logged outfits on top of the base ones
  for (const id of sc.dropThumb || []) { const it = d.items.find(i => i.id === id); if (it) it.body.thumb = ''; }
  for (const id of sc.missingFiles || []) d.missing.add(id);
  if (sc.count) { const src = d.items; d.items = Array.from({ length: sc.count }, (_, k) => { const s = src[k % src.length];
    return { ...s, id: 'wc-' + String(k + 1).padStart(3, '0'), body: { ...s.body, name: s.body.name + ' ' + (k + 1) } }; }); d.wears = []; }
  return d;
}
function userTexts(data) { return data.items.map(i => String(i.body.name || '').trim()).filter(Boolean).concat([CLOSET.user.email, 'Wearcycle', (data.settings.wx || {}).label || '']).filter(Boolean); }

/* ---------- network stubs ---------- */
const json = (route, obj, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
function b64url(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }
function fakeSession(email) {
  const iat = Math.floor(NOW.getTime() / 1000), exp = iat + 365 * 86400;
  const user = { id: CLOSET.user.id, aud: 'authenticated', role: 'authenticated', email, email_confirmed_at: '2026-03-01T12:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-03-01T12:00:00Z', updated_at: '2026-03-01T12:00:00Z' };
  const token = b64url({ alg: 'HS256', typ: 'JWT' }) + '.' + b64url({ sub: user.id, email, role: 'authenticated', aud: 'authenticated', iat, exp }) + '.fixture';
  return { access_token: token, token_type: 'bearer', expires_in: exp - iat, expires_at: exp, refresh_token: 'fixture-refresh', user };
}
function makeRouter(base, data) {
  const baseOrigin = new URL(base).origin;
  return async route => {
    const req = route.request(), u = new URL(req.url()), m = req.method();
    if (u.origin === baseOrigin) return route.continue();
    if (u.host === SB_HOST) {
      const p = u.pathname;
      if (p.startsWith('/auth/v1/')) {
        if (p === '/auth/v1/logout') return route.fulfill({ status: 204, body: '' });
        if (R.auth.mode === 'real') return route.continue();
        if (p === '/auth/v1/token') { let email = CLOSET.user.email; try { email = req.postDataJSON().email || email; } catch {} return json(route, fakeSession(email)); }
        if (p === '/auth/v1/user') return json(route, fakeSession(CLOSET.user.email).user);
        return json(route, {});
      }
      if (p.startsWith('/rest/v1/')) {
        const table = p.slice(9);
        if (m === 'GET' || m === 'HEAD') {
          if (table === 'items') return json(route, data.items.map(i => ({ id: i.id, body: i.body, updated_at: '2026-10-13T12:00:00Z' })));
          if (table === 'wears') return json(route, data.wears);
          if (table === 'settings') { const row = { body: data.settings }; return json(route, /vnd\.pgrst\.object/.test(req.headers()['accept'] || '') ? row : [row]); }
          return json(route, []);
        }
        R.writes.push(m + ' ' + table);
        if (data.writeDelay) await new Promise(r => setTimeout(r, data.writeDelay)); // the speed check's network
        R.writeAt = Date.now();
        if (m === 'POST' && /return=representation/.test(req.headers()['prefer'] || '')) {
          let b = []; try { b = JSON.parse(req.postData() || '[]'); } catch {}
          return json(route, (Array.isArray(b) ? b : [b]).map((r, k) => ({ id: 99000 + k, ...r })), 201);
        }
        return route.fulfill({ status: m === 'POST' ? 201 : 204, body: '' });
      }
      if (p.startsWith('/storage/v1/')) {
        const rest = decodeURIComponent(p.slice('/storage/v1/'.length));
        if (m === 'POST' && rest.startsWith('object/sign/')) return json(route, { signedURL: '/object/sign/' + rest.slice('object/sign/'.length) + '?token=fixture' });
        if (m === 'GET' || m === 'HEAD') {
          const name = path.basename(rest), id = name.replace(/(-cut|-1024)?\.[a-z]+$/, ''), file = path.join(FIX, 'img', name);
          if (!data.missing.has(id) && existsSync(file)) return route.fulfill({ status: 200, contentType: name.endsWith('.webp') ? 'image/webp' : 'image/jpeg', body: readFileSync(file) });
          R.expected404.add(req.url());
          return json(route, { statusCode: '404', error: 'not_found', message: 'Object not found' }, 404);
        }
        R.writes.push(m + ' storage'); return json(route, {});
      }
      if (p.startsWith('/functions/v1/')) { R.functions.push(p); return json(route, { error: 'stubbed by tools/check.mjs' }, 503); }
      return json(route, {}, 404);
    }
    if (u.host === 'api.open-meteo.com') return route.fulfill({ status: 200, contentType: 'application/json', body: WEATHER });
    if (u.host === 'geocoding-api.open-meteo.com' || u.host === 'api.zippopotam.us') return route.fulfill({ status: 404, body: '' });
    R.unexpectedHosts.add(u.host);
    return route.abort('blockedbyclient');
  };
}

/* ---------- browser helpers ---------- */
let PW, AxeBuilder, PNG, pixelmatch;
async function newContext(browser, base, dev, { theme = 'light', lang = 'en', data, storageState, known = true, clock = NOW, locale = CLOSET.locale, installAsk = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: dev.width, height: dev.height }, deviceScaleFactor: dev.dpr, isMobile: dev.touch, hasTouch: dev.touch,
    locale, timezoneId: CLOSET.timezone, colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block', storageState,
  });
  await ctx.clock.setFixedTime(clock);
  await ctx.addInitScript(({ theme, lang, known, installAsk }) => {
    try {
      if (sessionStorage.getItem('wc-check')) return; // only on the first load of the tab, so in-app switches survive a reload
      sessionStorage.setItem('wc-check', '1');
      localStorage.setItem('wearcycle.theme', theme);
      if (lang) localStorage.setItem('wearcycle.lang', lang); else localStorage.removeItem('wearcycle.lang'); // no lang: the phone's language decides
      if (known) localStorage.setItem('wearcycle.known', 'true'); else localStorage.removeItem('wearcycle.known');
      if (installAsk) localStorage.removeItem('wardrobe.installDismissed'); else localStorage.setItem('wardrobe.installDismissed', 'true');
      if (lang && lang !== 'en') localStorage.setItem('wearcycle.i18nDebug', '1'); else localStorage.removeItem('wearcycle.i18nDebug');
    } catch (e) {}
  }, { theme, lang, known, installAsk });
  await ctx.route('**/*', makeRouter(base, data));
  return ctx;
}
function watchConsole(page, where) {
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const loc = msg.location() && msg.location().url;
    if (/Failed to load resource/.test(msg.text()) && loc && R.expected404.has(loc)) return; // a fixture photo that is missing on purpose
    // The offline banner's view takes the browser offline on purpose: loads refused there are expected, listed apart.
    if (/ERR_INTERNET_DISCONNECTED/.test(msg.text()) && /banner-offline$/.test(where())) { (R.offlineLoads = R.offlineLoads || []).push(where() + ' ' + (loc || '').replace(/\?.*$/, '').slice(0, 120)); return; }
    R.console.push({ where: where(), text: msg.text().slice(0, 300) });
  });
  page.on('pageerror', err => R.console.push({ where: where(), text: 'Uncaught: ' + String(err && err.message || err).slice(0, 300) }));
}
async function settle(page) {
  await page.evaluate(async () => {
    const quiet = ms => new Promise(res => { let t; const done = () => { mo.disconnect(); res(); }; const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, ms); });
      mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); t = setTimeout(done, ms); });
    const deadline = performance.now() + 9000;
    await document.fonts.ready;
    // Cut-outs arrive after the first paint: hydrateCuts (app.js) downloads each one and swaps its <img data-cut>
    // from the photo thumbnail to a blob: URL, or marks the piece missing. Wait for every slot to resolve.
    const cutsPending = () => [...document.querySelectorAll('img[data-cut]')].filter(i => !(i.src.startsWith('blob:') && i.complete)
      && !(typeof CUT !== 'undefined' && CUT.missing.has(i.dataset.cut))).length;
    while (cutsPending() && performance.now() < deadline) await new Promise(r => setTimeout(r, 100));
    let sig = '';
    for (let k = 0; k < 12 && performance.now() < deadline; k++) {
      await quiet(250);
      const imgs = [...document.images].filter(i => i.getClientRects().length);
      await Promise.all(imgs.map(i => i.complete ? null : new Promise(r => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); setTimeout(r, 3000); })));
      const now = imgs.map(i => i.currentSrc.slice(0, 64) + i.complete).join('|') + document.body.innerHTML.length;
      if (now === sig) break; sig = now;
    }
    return cutsPending();
  });
}
async function waitApp(page) {
  await page.waitForSelector('#appRoot:not([hidden])', { timeout: 20000 });
  await page.waitForFunction(() => { const f = document.querySelector('#fits'); return f && !/Loading/.test(f.textContent) && (f.querySelector('.fit.hero') || f.querySelector('.empty')); }, null, { timeout: 20000 });
  await settle(page);
}
const sheetOpen = page => page.evaluate(() => !!document.querySelector('#sheetRoot .sheet'));
async function closeSheet(page) { if (!(await sheetOpen(page))) return; await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#sheetRoot').innerHTML, null, { timeout: 5000 }); }
// Settings: the header button with the bottom bar, the rail's last button with the rail (Phase 7).
// An occasion: its tab on wide screens; on phones the day button opens the sheet that has them (v1.83.0).
async function pickOcc(page, occ) { const tab = await page.$('#occChips [data-occ="' + occ + '"]'); if (tab && await tab.isVisible()) return tab.click();
  await page.click('#ctxBtn'); await page.click('#sheetRoot [data-occ="' + occ + '"]'); }
const SETTINGS_BTN = '#rulesBtn:visible, #railSettings:visible';
async function goTab(page, tab) { await closeSheet(page); await page.click('nav.tabs button[data-tab="' + tab + '"]'); await page.waitForSelector('#tab-' + tab + ':not([hidden])');
  // Care fills in "Not getting picked" just after it is drawn (v1.66.1), then the reasons on show (Phase 15): wait for
  // every "Checking" line to go.
  if (tab === 'care') await page.waitForFunction(CARE_FILLED, null, { timeout: 30000 }); }
const CARE_FILLED = () => !document.querySelector('#careBody [role=status], #careBody [data-wait]');
async function openSheetBy(page, selector) { await page.click(selector); await page.waitForSelector('#sheetRoot .sheet', { timeout: 5000 }); }

/* ---------- sign-in ---------- */
async function signIn(browser, base, data) {
  const email = process.env.WEARCYCLE_TEST_EMAIL, pass = process.env.WEARCYCLE_TEST_PASSWORD;
  R.auth = { mode: email && pass && !A.stubAuth ? 'real' : 'stub', reason: !email || !pass ? 'WEARCYCLE_TEST_EMAIL / WEARCYCLE_TEST_PASSWORD not set' : A.stubAuth ? '--stub-auth' : '' };
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = await newContext(browser, base, DEV['phone-390'], { data });
    const page = await ctx.newPage(); let failure = ''; const logged = R.console.length;
    watchConsole(page, () => 'sign-in');
    page.on('requestfailed', r => { if (/\/auth\/v1\/token/.test(r.url())) failure = r.failure() && r.failure().errorText || 'request failed'; });
    await page.goto(base + '/index.html');
    await page.waitForSelector('#g-email, #g-signin', { timeout: 15000 }); // v1.69.0: new visitors land on the welcome page
    if (await page.$('#g-signin')) { await page.click('#g-signin'); await page.waitForSelector('#g-email'); }
    if (await page.$('#g-mode-in')) await page.click('#g-mode-in');
    await page.fill('#g-email', R.auth.mode === 'real' ? email : CLOSET.user.email);
    await page.fill('#g-pass', R.auth.mode === 'real' ? pass : 'fixture-password');
    await page.click('#g-in');
    const ok = await page.waitForSelector('#appRoot:not([hidden])', { timeout: 15000 }).then(() => true, () => false);
    if (ok) {
      await waitApp(page);
      const state = await ctx.storageState();
      for (const o of state.origins) o.localStorage = o.localStorage.filter(kv => !/^wardrobe\.cache\.|^wearcycle\.wx$/.test(kv.name));
      await ctx.close();
      if (R.auth.mode === 'real') R.auth.reason = 'signed in to Supabase; data requests answered from the fixture closet';
      return state;
    }
    const err = (await page.textContent('#g-err').catch(() => '')) || '';
    await ctx.close();
    if (R.auth.mode !== 'real') throw new Error('Stubbed sign-in did not reach the app: ' + err);
    // The failed attempt's own console errors (the refused request) are expected; the reason below records them.
    R.console.splice(logged);
    R.auth = { mode: 'stub', reason: 'real sign-in failed (' + (failure || err.trim() || 'no response') + '); Supabase answered with a local fake session' };
    // Credentials are never printed or saved. The retry signs in as the fixture user, answered locally.
  }
}

/* ---------- per-capture measurements ---------- */
// English left in fr/ja: a visible text node the translation layer could not match (I18N.missing, enabled with
// wearcycle.i18nDebug) that reads as English: two or more English function words, or the exact text of a literal in
// the app source. Dates and places the browser formats in French, piece names and the brand are not counted.
const SOURCE = ['app.js', 'logic.js', 'index.html', 'privacy.html', 'whats-new.html'].map(f => readFileSync(path.join(REPO, f), 'utf8')).join('\n');
// Color keys (logic.js COLORS) that are not English words: on screen they must show as their name (owner, 2026-11-07:
// "(lightblue)"). Worked out from COLORS itself, not from COLOR_NAME, so the check also bites on code without that table.
const COLOR_WORDS = ['black', 'white', 'grey', 'navy', 'beige', 'khaki', 'brown', 'denim', 'olive', 'red', 'burgundy', 'pink', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'];
const RAW_COLORS = [...((readFileSync(path.join(REPO, 'logic.js'), 'utf8').match(/const COLORS=\{([\s\S]*?)\};/) || [])[1] || '').matchAll(/(\w+):\{hex/g)].map(m => m[1]).filter(k => !COLOR_WORDS.includes(k));
const RAW_COLOR_RE = RAW_COLORS.length ? new RegExp('\\b(' + RAW_COLORS.join('|') + ')\\b', 'i') : null;
async function pageFacts(page, lang, texts, inSheet) { // inSheet: true for the open sheet, or the selector of a layer
  return page.evaluate(({ lang, texts, inSheet, source, rawColors }) => {
    const root = inSheet && document.querySelector(inSheet === true ? '#sheetRoot .sheet' : inSheet) || document.body;
    // the device's width: on a phone the layout viewport (innerWidth) grows to fit wider content, which hid an overflow (Phase 15)
    const W = Math.min(innerWidth, screen.width || innerWidth), out = { overflowX: document.documentElement.scrollWidth - W, wide: [], truncated: [], userTruncated: [], spilling: [], english: [] };
    const sel = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
    const scroller = el => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p).overflowX; if (s === 'auto' || s === 'scroll') return true; } return false; };
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.checkVisibility || !el.checkVisibility()) continue;
      const r = el.getBoundingClientRect(); if (!r.width) continue;
      if (out.overflowX > 1 && r.right > W + 1 && !scroller(el) && getComputedStyle(el).position !== 'fixed') out.wide.push(sel(el));
      if (!root.contains(el)) continue;
      const hasText = [...el.childNodes].some(n => n.nodeType === 3 && /\S/.test(n.nodeValue));
      if (!hasText || el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0) continue;
      const cs = getComputedStyle(el); if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
      const t = el.textContent.trim(), cut = cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none';
      // A piece name the user typed may end in an ellipsis (listed apart); app text may not, and nothing may spill.
      (cut ? (texts.includes(t) ? out.userTruncated : out.truncated) : out.spilling).push(sel(el) + ' "' + t.slice(0, 60) + '"');
    }
    out.wide = [...new Set(out.wide)].slice(0, 8);
    // A color key shown as text or read out by a screen reader (the person's own names are left out).
    if (rawColors.length) { const re = new RegExp('\\b(' + rawColors.join('|') + ')\\b', 'i'), keys = new Set();
      for (const el of root.querySelectorAll('*')) { if (!el.checkVisibility || !el.checkVisibility() || el.closest('[data-notr],script,style')) continue;
        for (const n of el.childNodes) if (n.nodeType === 3 && re.test(n.nodeValue) && !texts.some(u => n.nodeValue.includes(u))) keys.add('"' + n.nodeValue.trim().slice(0, 50) + '"');
        for (const a of ['aria-label', 'title']) { const v = el.getAttribute(a); if (v && re.test(v) && !texts.some(u => v.includes(u))) keys.add(a + ' "' + v.slice(0, 50) + '"'); } }
      out.colorKeys = [...keys].slice(0, 6); }
    if (lang !== 'en') {
      const miss = window.I18N && I18N.missing; const seen = new Set();
      const FW = /^(the|of|to|with|without|and|or|is|are|was|be|your|you|this|that|it|its|not|from|by|will|can|about|then|each|when|what|how|which|has|have|do|after|before|into|until|only|more)$/i;
      const english = t => { const words = t.toLowerCase().match(/[a-z']+/g) || []; return new Set(words.filter(w => FW.test(w))).size >= 2
        || (t.length >= 4 && ["'" + t + "'", '"' + t + '"', '>' + t + '<', '`' + t + '`'].some(q => source.includes(q))); };
      if (!miss) out.english = ['(translation debug list unavailable)'];
      else {
        const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode())) {
          const el = n.parentElement; if (!el || el.closest('[data-notr],script,style,svg') || !el.checkVisibility()) continue;
          const t = n.nodeValue.trim(); if (!t || !miss.has(t) || seen.has(t)) continue;
          if (texts.some(u => t === u || t.includes(u)) || /^Wearcycle( v[\d.]+)?$/.test(t) || !english(t)) continue;
          seen.add(t);
        }
        out.english = [...seen];
      }
    }
    return out;
  }, { lang, texts, inSheet, source: SOURCE, rawColors: RAW_COLORS });
}
async function axe(page, sheet) {
  let b = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  if (sheet) b = b.include(sheet === true ? '#sheetRoot' : sheet); // a sheet or layer view counts only itself; the tab behind it has its own capture
  const res = await b.analyze();
  return res.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map(n => n.target.join(' ')) }));
}

/* ---------- pictures and "Wear this" (same measure in tools/live-check.mjs) ---------- */
// Pictures in the first screen of the open tab, or of the open sheet when sheet is true (Phase 9): how many are drawn
// larger than their file (one file pixel over more than 1.1 device pixels looks soft; the 256px thumbnails at a large
// size do), and where "Wear this" sits.
const PICTURES = sheet => {
  const dpr = devicePixelRatio, out = { shown: 0, upscaled: 0, worst: 0 };
  for (const i of document.querySelectorAll(sheet ? '#sheetRoot .sheet img' : 'section.tab:not([hidden]) img')) {
    const r = i.getBoundingClientRect(); if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || !i.naturalWidth || !i.checkVisibility() || i.closest('[inert]')) continue; // off screen sideways or on another page
    const cs = getComputedStyle(i), px = v => parseFloat(v) || 0;
    const w = r.width - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    const h = r.height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
    const sx = w / i.naturalWidth, sy = h / i.naturalHeight, fit = cs.objectFit;
    const k = (fit === 'contain' || fit === 'scale-down' ? Math.min(sx, sy) : Math.max(sx, sy)) * dpr;
    out.shown++; if (k > 1.1) out.upscaled++; out.worst = Math.max(out.worst, Math.round(k * 10) / 10);
  }
  const b = document.querySelector('.fit.hero [data-wear]');
  if (b) { const r = b.getBoundingClientRect(), cx = r.left + r.width / 2; // its top and bottom edges must both be uncovered
    const on = y => { const e = y >= 0 && y < innerHeight ? document.elementFromPoint(cx, y) : null; return !!e && b.contains(e); };
    out.wear = { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, visible: r.top >= 0 && r.bottom <= innerHeight && on(r.top + 2) && on(r.bottom - 2) }; }
  return out;
};
// Image bytes over the network: <img> requests and Supabase Storage downloads (photos, cut-outs). Thumbnails are data:
// URLs inside the items rows, so they are not counted here.
function countImageBytes(page) {
  const net = { bytes: 0, files: 0 };
  page.on('requestfinished', req => { let u; try { u = new URL(req.url()); } catch { return; } if (!/^https?:$/.test(u.protocol)) return;
    if (!(req.resourceType() === 'image' || (u.host === SB_HOST && req.method() === 'GET' && u.pathname.startsWith('/storage/v1/object/')))) return;
    req.sizes().then(z => { net.bytes += z.responseBodySize; net.files++; }).catch(() => {}); });
  return net;
}
// "Wear this" at every size in docs/design/SCREENS.md (Chosen direction and Outfits), plus phones turned sideways.
const WEAR_SIZES = [[360, 800, 3, 1, 1], [390, 844, 3, 1, 1], [412, 915, 3, 1, 1], [744, 1133, 2, 1, 1], [820, 1180, 2, 1, 1], [1024, 1366, 2, 1, 1],
  [1133, 744, 2, 1, 1], [1180, 820, 2, 1, 1], [1366, 1024, 1, 0, 1], [1366, 768, 1, 0, 1], [1366, 630, 1, 0, 1], [1536, 864, 1, 0, 1], [1920, 1080, 1, 0, 1],
  [844, 390, 3, 1, 0], [915, 412, 3, 1, 0]]; // width, height, pixel ratio, touch, required
async function wearSizes(browser, base, state, data) {
  R.wearSizes = [];
  for (const [w, h, dpr, touch, req] of WEAR_SIZES) {
    const dev = { id: w + 'x' + h, width: w, height: h, dpr, touch: !!touch };
    const ctx = await newContext(browser, base, dev, { data, storageState: state }); const page = await ctx.newPage();
    watchConsole(page, () => 'wear-' + dev.id);
    try { await page.goto(base + '/index.html'); await waitApp(page);
      const p = await page.evaluate(PICTURES); R.wearSizes.push({ size: dev.id, required: !!req, ...(p.wear || { visible: false, missing: true }), shown: p.shown, upscaled: p.upscaled, worst: p.worst });
    } finally { await ctx.close(); }
  }
}

// Busy morning (owner, 2026-10-26): the fixture clock moved to closet.json "busyMorning", when Halloween and Diwali are
// both within two weeks, the holiday bar is on and the laundry question is due (a piece in the wash since Oct 11).
// "Wear this" must stay fully visible at 390x844 and 1366x630; 360x800 and 820x1180 are reported.
const BUSY_SIZES = [[390, 844, 3, 1, 1], [1366, 630, 1, 0, 1], [360, 800, 3, 1, 0], [820, 1180, 2, 1, 0]];
async function busyMorning(browser, base, state, data) {
  R.busy = []; if (!CLOSET.busyMorning) return;
  for (const [w, h, dpr, touch, req] of BUSY_SIZES) {
    const dev = { id: w + 'x' + h, width: w, height: h, dpr, touch: !!touch };
    const ctx = await newContext(browser, base, dev, { data, storageState: state }); await ctx.clock.setFixedTime(new Date(CLOSET.busyMorning));
    const page = await ctx.newPage(); watchConsole(page, () => 'busy-' + dev.id);
    try { await page.goto(base + '/index.html'); await waitApp(page);
      const s = await page.evaluate(() => ({ holidays: holidaysSoon(14).length, bar: !!holidayNow(), wash: !!washCard() }));
      const p = await page.evaluate(PICTURES);
      R.busy.push({ size: dev.id, required: !!req, busy: s.holidays >= 2 && s.bar && s.wash, state: s, ...(p.wear || { visible: false, missing: true }) });
    } finally { await ctx.close(); }
  }
}

/* ---------- speed (Phase 15) ---------- */
// The phone profile with Chromium's CPU slowed 4x (stands in for a mid-range phone, as in the v1.66.1 probe), a closet of
// 100 pieces (the fixture and 75 copies; the wear log kept) and every write answered locally after 300 ms. Each tap:
// shown = from the tap to the first frame painted with its result (a requestAnimationFrame loop watches for the result,
// then waits for that frame to be painted); task = the longest main-thread task (Long Tasks API) from the tap until the
// result and, for Wear this, until the last write: taps made meanwhile wait for it. Both gate. summary.json also keeps
// the Event Timing duration (inp: input to the next paint after the handlers; under 16 ms nothing is recorded), which
// misses work done a frame later and came back empty on v1.66.0's busy page in one of two runs, so it does not gate.
// Three fresh runs; the median of each figure is gated against SPEED_BUDGET (ms), the worst run is reported.
const SPEED = { rate: 4, pieces: 100, writeDelay: 300, runs: 3 };
// Budgets (ms), Phase 15 step 0, from runs on 2026-11-07 (Chromium build 1243, medians of 3): Wear this shown 106 to 136
// and longest task 86 to 98 on v1.67.1 and v1.66.1, 6,527 and 5,673 on v1.66.0 (the freeze the owner reported); tabs
// 68 to 285; sheets 55 to 169. 500 ms is where web.dev rates responsiveness (INP) poor and about twice the slowest
// measured, so the container's noise does not trip it. Tabs' longest task (Phase 15): Closet, Shop and Outfits 0 to 227 on
// v1.66.1; Care, until Not getting picked is filled in, 2,122 to 2,808 (the 2.3 s lock the owner made a high finding),
// which the background worker removes. How long Care takes to fill in is reported, not gated.
const SPEED_BUDGET = { wear: 500, wearTask: 500, tab: 500, tabTask: 500, sheet: 500 };
// Phase 15: Care's "Not getting picked" comes from a background worker (npworker.js). Its list and reasons must equal the
// page's own (logic.js on the main thread), for the fixture and 100 pieces, as set and then with a dress code, a department
// and a custom palette (logic.js keeps the first two in module state). suggest() ranks a random 3,000 when an occasion has
// more combinations (logic.js, 100 pieces do), so both sides get the same seeded Math.random before each comparison.
// Without a worker, Care must fill in with the same rows (the fixture, which stays under 3,000).
const SEEDED = s => { let a = s >>> 0; Math.random = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
async function workerSame(browser, base, state) {
  const out = [], rowsOf = page => page.evaluate(() => [...document.querySelectorAll('#careBody .crow')].map(r => r.innerText.replace(/\s+/g, ' ').trim()));
  for (const [name, data] of [['fixture', scenario(null)], ['100 pieces', speedData()]]) {
    const ctx = await newContext(browser, base, DEV['phone-390'], { data: { ...data, writeDelay: 0 }, storageState: state });
    const page = await ctx.newPage(); watchConsole(page, () => 'worker'); let withWorker = null;
    try {
      await page.goto(base + '/index.html'); await waitApp(page); await goTab(page, 'care'); withWorker = await rowsOf(page);
      const wk = page.workers()[0]; if (!wk) throw new Error('no worker started');
      const seed = async n => { await wk.evaluate(([f, n]) => { (0, eval)('(' + f + ')')(n); }, [SEEDED.toString(), n]); await page.evaluate(([f, n]) => { window.__seed = () => (0, eval)('(' + f + ')')(n); }, [SEEDED.toString(), n]); };
      for (const v of ['as set', 'suits', 'women', 'custom palette']) {
        await page.evaluate(v => {
          if (v === 'suits') { S.settings.work = { code: 'suits' }; setDressCode(S.settings.work); }
          if (v === 'women') { S.settings.dept = 'women'; setDept('women'); }
          if (v === 'custom palette') { S.settings.palette = 'custom'; S.settings.paletteCustom = ['navy', 'white', 'grey']; } }, v);
        await seed(1);
        const list = await page.evaluate(async () => { const sig = l => l.map(x => x.id + ':' + x.occs.join(',')).join(' '); __seed();
          const mine = sig(notPicked(allItems(), ctxFor, { n: 8 }).map(x => ({ id: x.item.id, occs: x.occs }))), w = await npAsk({ kind: 'list', n: 8 });
          return { same: mine === sig(w.list), n: w.list.length }; });
        await seed(2);
        const why = await page.evaluate(async () => { __seed();
          const pins = allItems().filter(i => isActive(i) && ['top', 'bottom', 'onepiece', 'outerwear', 'shoes'].includes(i.cat))
            .map(i => ({ it: i, occs: effectiveOccasions(i) })).filter(x => !npQuick(x.it, x.occs)).slice(0, 24);
          const mine = pins.map(x => npWhy(x.it, x.occs)), a = await npAsk({ kind: 'why', layer: layerOn(), pins: pins.map(x => ({ id: x.it.id, occ: x.occs[0] })) });
          return { n: pins.length, diff: pins.filter((x, k) => mine[k] !== npText(x.occs, a.why[k].has, a.why[k].neg)).map(x => x.it.id), worker: !NPW.off && !!NPW.w }; });
        out.push({ name, v, list: list.same, n: list.n, reasons: why.n, diff: why.diff, worker: why.worker });
      }
    } catch (e) { out.push({ name, v: 'worker', error: String(e && e.message || e).split('\n')[0] }); }
    await ctx.close().catch(() => {});
    if (name !== 'fixture') continue;
    // the same closet with no Worker: Care fills in on the page, with the same rows
    const c2 = await newContext(browser, base, DEV['phone-390'], { data: { ...data, writeDelay: 0 }, storageState: state });
    try {
      await c2.addInitScript(() => { window.Worker = undefined; });
      const p2 = await c2.newPage(); watchConsole(p2, () => 'worker');
      await p2.goto(base + '/index.html'); await waitApp(p2); await goTab(p2, 'care');
      const without = await rowsOf(p2), off = await p2.evaluate(() => NPW.off);
      // focus stays on the control it was on when Care is drawn again with the answers
      const focus = await p2.evaluate(() => { const vis = () => [...document.querySelectorAll('#careBody [data-edit]')].filter(e => e.offsetParent), l = vis(), b = l[l.length - 1];
        if (!b) return null; b.focus(); if (document.activeElement !== b) return null; npDraw(); const n = vis(); return document.activeElement === n[n.length - 1]; });
      out.push({ name, v: 'no worker', same: JSON.stringify(without) === JSON.stringify(withWorker), off, rows: without.length, focus });
    } catch (e) { out.push({ name, v: 'no worker', error: String(e && e.message || e).split('\n')[0] }); }
    await c2.close().catch(() => {});
  }
  R.workerSame = out;
  const bad = out.filter(x => x.error || (x.v === 'no worker' ? !x.same || !x.off || x.focus !== true : !x.list || x.diff.length || !x.worker));
  const why = x => x.error || (x.v === 'no worker' ? [x.same ? '' : 'rows differ', x.off ? '' : 'worker not off', x.focus === true ? '' : 'focus lost'] : [x.list ? '' : 'list differs', x.diff.length ? 'reasons differ ' + x.diff.slice(0, 3).join(',') : '', x.worker ? '' : 'no worker']).filter(Boolean).join(', ');
  check('Care: the worker\'s Not getting picked equals the page\'s, and Care fills in the same without a worker (Phase 15)', bad.length ? 'FAIL' : 'PASS',
    bad.length ? bad.map(x => x.name + ' ' + x.v + ': ' + why(x)).slice(0, 4).join('; ')
      : out.filter(x => x.v !== 'no worker').map(x => x.name + ' ' + x.v + ' ' + x.n + ' pieces, ' + x.reasons + ' reasons').join('; ') + '; without a worker ' + out.filter(x => x.v === 'no worker').map(x => x.rows + ' rows').join(', ') + ' the same, focus kept');
}
// Phase 15 functional regression: each action that changes data, done with the app's own buttons (sheets opened the way
// "Each sheet opens and closes" does), must change the closet as expected and send a write to Supabase (answered locally).
async function actions(browser, base, state) {
  const out = [], data = { ...scenario(null), writeDelay: 0 };
  const ctx = await newContext(browser, base, DEV['phone-390'], { data, storageState: state }), page = await ctx.newPage(); watchConsole(page, () => 'actions'); page.setDefaultTimeout(6000);
  const ev = (f, a) => page.evaluate(f, a), piece = id => ev(id => { const i = byId(id); return i ? JSON.parse(JSON.stringify(i)) : null; }, id);
  const settle2 = () => page.waitForTimeout(500), closed = () => page.waitForFunction(() => !document.querySelector('#sheetRoot .sheet'), null, { timeout: 8000 });
  const act = async (name, fn, verify, wantWrite = /POST items|PATCH items/) => { const w0 = R.writes.length; let v = { ok: false, detail: '' };
    try { const r = await fn(); await settle2(); v = await verify(r); } catch (e) { const m = String(e && e.message || e).split('\n'); v = { ok: false, detail: m[0] + ' ' + m.filter(l => /intercepts|not visible|not enabled|not stable|waiting for/.test(l)).slice(-2).join(' ').trim() };
      v.sheet = await ev(() => { const r = document.querySelector('#sheetRoot'); return r ? r.innerText.replace(/\s+/g, ' ').slice(0, 300) : ''; }).catch(() => ''); }
    const w = R.writes.slice(w0), wrote = w.some(x => wantWrite.test(x));
    out.push({ name, ok: v.ok && wrote, detail: v.detail + (wrote ? '' : ' (no write: ' + (w.join(', ') || 'none') + ')'), writes: w, sheet: v.sheet }); };
  try {
    await page.goto(base + '/index.html'); await waitApp(page); await goTab(page, 'outfits');
    await act('Wear this', async () => { const n = await ev(() => allLog().length); await page.click('.fit.hero [data-wear]'); await page.waitForSelector('.fit.hero .worn-ok', { timeout: 8000 }); return n; },
      async n => { const m = await ev(() => allLog().length); const t = await ev(() => { const h = document.querySelector('.fit.hero .fit-h.set'); return h ? h.innerText.replace(/\s+/g, ' ') : ''; }); return { ok: m === n + 1 && !!t, detail: 'wears ' + n + ' to ' + m + ', ' + t }; }, /POST wears/);
    await act('What I wore: log two pieces', async () => { const n = await ev(() => allLog().length); await ev(() => openLog()); await page.waitForSelector('#sheetRoot [data-lgit]');
      const ids = await ev(() => [...document.querySelectorAll('#sheetRoot [data-lgit]')].slice(0, 2).map(b => b.dataset.lgit)); for (const id of ids) await page.click(`#sheetRoot [data-lgit="${id}"]`);
      await page.click('#sheetRoot [data-lgsave]'); await closed(); return n; },
      async n => { const m = await ev(() => allLog().length); return { ok: m === n + 1, detail: 'wears ' + n + ' to ' + m }; }, /POST wears/);
    await goTab(page, 'closet');
    const first = await ev(() => { const b = document.querySelector('#closetGrid [data-edit]'); return b && b.dataset.edit; });
    await act('Editor: rename a piece and save', async () => { await page.click(`#closetGrid [data-edit="${first}"]`); await page.waitForSelector('#sheetRoot #f-name');
      await page.fill('#sheetRoot #f-name', 'Renamed by the check'); await page.click('#sheetRoot [data-save]'); await closed(); },
      async () => { const i = await piece(first); return { ok: !!i && i.name === 'Renamed by the check', detail: first + ' is "' + (i && i.name) + '"' }; });
    const cleanId = await ev(f => { const i = allItems().find(i => isActive(i) && !i.dirty && !isEx(i) && i.id !== f); return i && i.id; }, first);
    await act('Editor: In the wash, then save', async () => { await ev(id => openEditor(id), cleanId); await page.waitForSelector('#sheetRoot #f-name'); await ev(() => document.querySelectorAll('#sheetRoot details').forEach(d => { d.open = true; }));
      await page.check('#sheetRoot #f-dirty'); await page.click('#sheetRoot [data-save]'); await closed(); },
      async () => { const i = await piece(cleanId); return { ok: !!i && i.dirty === true, detail: cleanId + ' dirty ' + (i && i.dirty) }; });
    await act('Closet, In the wash: Mark all clean', async () => { await goTab(page, 'closet'); await page.click('[data-cat="laundry"]'); await page.click('[data-act="allClean"]'); },
      async () => { const n = await ev(() => allItems().filter(i => i.dirty && !isEx(i)).length); return { ok: n === 0, detail: n + ' pieces left in the wash' }; });
    await act('Editor: new piece', async () => { const n = await ev(() => allItems().filter(i => !isEx(i)).length); await ev(() => openEditor()); await page.waitForSelector('#sheetRoot #f-name');
      await page.fill('#sheetRoot #f-name', 'New piece by the check'); await page.click('#sheetRoot [data-color]'); await page.click('#sheetRoot [data-save]'); await closed(); return n; },
      async n => { const m = await ev(() => allItems().filter(i => !isEx(i)).length), f = await ev(() => !!allItems().find(i => i.name === 'New piece by the check')); return { ok: m === n + 1 && f, detail: 'pieces ' + n + ' to ' + m }; }, /POST items/);
    const delId = await ev(() => { const i = allItems().find(i => i.name === 'New piece by the check'); return i && i.id; });
    await act('Editor: delete a piece (asks first)', async () => { await ev(id => openEditor(id), delId); await page.click('#sheetRoot [data-del]'); await page.waitForTimeout(200); await page.click('#sheetRoot [data-del]'); await closed(); },
      async () => { const i = await piece(delId); return { ok: !i, detail: delId + (i ? ' still there' : ' removed') }; }, /DELETE items/);
    await goTab(page, 'care');
    const fixId = await ev(() => { const b = document.querySelector('#careBody [data-fixed]'); return b && b.dataset.fixed; });
    await act('Care: repair Fixed', async () => { await page.click(`#careBody [data-fixed="${fixId}"]`); }, async () => { const i = await piece(fixId); return { ok: !!i && !i.repair && /^\d{4}-\d\d-\d\d$/.test(i.fixedOn || ''), detail: fixId + ' repair ' + (i && i.repair) + ', fixedOn ' + (i && i.fixedOn) }; });
    const recId = await ev(() => { const b = document.querySelector('#careBody [data-recycle]'); return b && b.dataset.recycle; });
    await act('Care: Mark recycled', async () => { await page.click(`#careBody [data-recycle="${recId}"]`); }, async () => { const i = await piece(recId); return { ok: !!i && i.status === 'recycled', detail: recId + ' ' + (i && i.status) }; });
    await act('Restore a recycled piece', async () => { const sel = '[data-restore="' + recId + '"]'; const b = await page.$(sel); if (!b) throw new Error('no Restore button on Care'); await b.click(); },
      async () => { const i = await piece(recId); return { ok: !!i && i.status === 'active', detail: recId + ' ' + (i && i.status) }; });
    await goTab(page, 'care');
    await act('Condition check: 5, Save check', async () => { await ev(() => openCheck('fx-11')); await page.click('#sheetRoot [data-ckc="5"]'); await page.click('#sheetRoot [data-cksave]'); await closed(); },
      async () => { const i = await piece('fx-11'); return { ok: !!i && i.cond === 5 && !!i.lastCheck, detail: 'fx-11 condition ' + (i && i.cond) + ', checked ' + (i && i.lastCheck) }; });
    await act('Settings: work dress code', async () => { await ev(() => openSettings()); const c = await ev(() => { const b = [...document.querySelectorAll('#sheetRoot [data-wcode]')].find(b => b.dataset.wcode !== (S.settings.work || {}).code); return b && b.dataset.wcode; });
      await page.click(`#sheetRoot [data-wcode="${c}"]`); await page.waitForTimeout(2500); return c; },
      async c => { const now = await ev(() => (S.settings.work || {}).code); return { ok: now === c, detail: 'work dress code ' + now }; }, /settings/);
  } catch (e) { out.push({ name: 'setup', ok: false, detail: String(e.message).split('\n')[0], writes: [] }); }
  await ctx.close(); R.actions = out;
  const bad = out.filter(x => !x.ok);
  check('Actions that save: done with the app\'s buttons, saved and sent (Phase 15)', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.map(x => x.name + ': ' + x.detail).slice(0, 4).join('; ') : out.length + ' actions: ' + out.map(x => x.name).join(', '));
}
// Phase 15: offline, the header's Settings button ran off the right edge at 360 and 390 (the OFFLINE label took its
// room) and the overflow check did not see it. The header's controls must stay inside the screen with an 8px gutter, in
// every language and status (none, Offline, Syncing), on the phones and on iPad portrait.
async function headerFit(browser, base, state) {
  const bad = [], seen = [];
  for (const dn of ['phone-360', 'phone-390', 'ipad-820']) for (const lang of LANGS) {
    const ctx = await newContext(browser, base, DEV[dn], { lang, data: scenario(null), storageState: state }), page = await ctx.newPage(); watchConsole(page, () => 'header');
    try {
      await page.goto(base + '/index.html'); await waitApp(page);
      for (const st of ['none', 'offline', 'syncing']) {
        const r = await page.evaluate(async st => { S.online = st !== 'offline'; S.fromCache = st === 'syncing'; renderStatus();
          await new Promise(f => requestAnimationFrame(() => setTimeout(f, 50))); // i18n.js translates the new label after this task
          const W = Math.min(innerWidth, screen.width || innerWidth);
          return [...document.querySelectorAll('header.top > *, header.top button')].filter(e => e.offsetParent && getComputedStyle(e).visibility !== 'hidden')
            .map(e => { const b = e.getBoundingClientRect(), t = e.closest('header.top') === e.parentElement; return { e: (e.id ? '#' + e.id : '') + '.' + String(e.className || e.tagName).split(' ')[0], l: Math.round(b.left), r: Math.round(b.right), W, t,
              cut: e.scrollWidth > e.clientWidth + 1 }; })
            .filter((x, k, a) => x.r > x.W - 8 || x.l < 8 || x.cut || (x.t && a.some(y => y !== x && y.t && y.l > x.l && y.l < x.r - 1))); }, st); // off the screen, text cut, or overlapping the next
        if (dn === 'phone-360' && lang === 'fr' && st === 'syncing') await page.screenshot({ path: path.join(A.out, 'screens', 'header-360-fr-syncing.png'), clip: { x: 0, y: 0, width: 360, height: 70 } });
        seen.push(dn + ' ' + lang + ' ' + st); if (r.length) bad.push(dn + ' ' + lang + ' ' + st + ': ' + r.map(x => x.e + ' ' + x.l + '-' + x.r + ' of ' + x.W).join(', '));
      }
    } catch (e) { bad.push(dn + ' ' + lang + ': ' + String(e.message).split('\n')[0]); }
    await ctx.close();
  }
  R.headerFit = { seen: seen.length, bad };
  check('Header: every control inside the screen (8px gutter), with Offline or Syncing showing (Phase 15)', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.length + ': ' + bad.slice(0, 4).join('; ') : seen.length + ' states: 360, 390 and 820, 7 languages');
}
function speedData() {
  const b = scenario(null), extra = Array.from({ length: SPEED.pieces - b.items.length }, (_, k) => { const src = b.items[k % b.items.length];
    return { ...src, id: 'sp-' + String(k + 1).padStart(3, '0'), body: { ...src.body, name: src.body.name + ' ' + (k + 2) } }; });
  return { ...b, items: b.items.concat(extra), writeDelay: SPEED.writeDelay };
}
async function speed(browser, base, state) {
  const data = speedData(); R.speed = [];
  for (let run = 0; run < SPEED.runs; run++) {
    const ctx = await newContext(browser, base, DEV['phone-390'], { data, storageState: state });
    const page = await ctx.newPage(); watchConsole(page, () => 'speed'); const row = {};
    try {
      await page.goto(base + '/index.html'); await waitApp(page);
      // Entries reach an observer only when the page is idle; takeRecords() collects the ones still pending (a page kept
      // busy, as v1.66.0 was, would otherwise lose them).
      await page.evaluate(() => { window.__ev = []; window.__lt = [];
        const ev = l => { for (const e of l) if (e.interactionId) window.__ev.push({ t: e.startTime, d: e.duration }); }, lt = l => { for (const e of l) window.__lt.push({ t: e.startTime, d: e.duration }); };
        window.__obs = [[new PerformanceObserver(l => ev(l.getEntries())), ev], [new PerformanceObserver(l => lt(l.getEntries())), lt]];
        window.__obs[0][0].observe({ type: 'event', durationThreshold: 16 }); window.__obs[1][0].observe({ type: 'longtask' });
        window.__take = () => { for (const [o, f] of window.__obs) f(o.takeRecords()); }; });
      const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: SPEED.rate });
      const tap = async (key, selector, ready, waitWrites, after) => {
        const t = await page.evaluate(src => { const cond = eval(src); window.__shown = null;
          // seen in a frame's animation callbacks: that frame paints next, then this task runs (before tasks the app queues later)
          const loop = () => { if (cond()) setTimeout(() => { window.__shown = performance.now(); }, 0); else requestAnimationFrame(loop); };
          requestAnimationFrame(loop); return performance.now(); }, ready);
        const t0 = Date.now(), w0 = R.writes.length;
        await page.click(selector, { timeout: 60000 });
        await page.waitForFunction(() => window.__shown != null, null, { timeout: 60000, polling: 50 });
        const readyMs = Date.now() - t0;
        let lastWrite = null, fill = null;
        if (after) { await after(); fill = Date.now() - t0; } // Care: until filled in, so its longest task counts
        if (waitWrites) { let n = -1, still = 0; // until no new write for 2 s (each takes 300 ms) and the page is idle, at most 90 s
          while (Date.now() - t0 < 90000) { await page.waitForTimeout(250); if (R.writes.length !== n) { n = R.writes.length; still = 0; } else still += 250;
            if (still >= 2000) { await page.evaluate(() => 1); if (R.writes.length === n) break; } } // the evaluation waits for a busy page
          lastWrite = R.writes.length > w0 ? R.writeAt - t0 : null; }
        await page.waitForTimeout(400); // a last task may still be running
        const m = await page.evaluate(t => { __take(); const ev = __ev.filter(e => e.t >= t - 5), start = ev.length ? Math.min(...ev.map(e => e.t)) : t;
          return { shown: Math.round(__shown - start), inp: Math.round(Math.max(0, ...ev.map(e => e.d))), task: Math.round(Math.max(0, ...__lt.filter(e => e.t >= t - 5).map(e => e.d))) }; }, t);
        row[key] = { shown: m.shown, inp: m.inp, task: m.task, ready: readyMs, ...(after ? { fill } : {}), ...(waitWrites ? { writes: R.writes.length - w0, lastWrite } : {}) };
        await page.evaluate(() => { __ev.length = 0; __lt.length = 0; });
      };
      const shown = id => '() => { const s = document.querySelector("#tab-' + id + '"); return s && !s.hidden; }';
      for (const tab of ['closet', 'care', 'shop', 'outfits']) {
        await tap('tab-' + tab, 'nav.tabs button[data-tab="' + tab + '"]', shown(tab), false,
          tab === 'care' ? () => page.waitForFunction(CARE_FILLED, null, { timeout: 60000, polling: 50 }) : null);
        if (tab === 'care') row['care-fill'] = { ready: row['tab-care'].fill, worker: await page.evaluate(() => typeof NPW === 'undefined' ? null : !NPW.off && !!NPW.w) };
      }
      await page.waitForTimeout(500);
      await tap('sheet-settings', SETTINGS_BTN, '() => !!document.querySelector("#sheetRoot .sheet")'); await closeSheet(page);
      await tap('sheet-piece', '.fit.hero [data-swap]', '() => !!document.querySelector("#sheetRoot .sheet")'); await closeSheet(page);
      await page.waitForTimeout(500);
      await tap('wear', '.fit.hero [data-wear]', '() => !!document.querySelector(".fit.hero .worn-ok")', true);
    } catch (e) { row.error = String(e && e.message || e).split('\n')[0]; }
    finally { await ctx.close(); }
    R.speed.push(row);
  }
}
function speedChecks() {
  if (!R.speed) return;
  const ok = R.speed.filter(r => !r.error), med = a => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
  const fig = (key, f) => med(ok.map(r => r[key] && r[key][f])), worst = (key, f) => Math.max(...ok.map(r => (r[key] && r[key][f]) || 0));
  const ms = v => v == null ? 'n/a' : v < 16 ? '<16 ms' : v + ' ms';
  if (!ok.length) return check('Speed (4x CPU, 100 pieces)', 'FAIL', R.speed.map(r => r.error).join('; '));
  const B = SPEED_BUDGET, gateIf = (v, b) => !b || v == null || v <= b;
  const wear = fig('wear', 'shown'), wearTask = fig('wear', 'task');
  check('Speed: Wear this, shown and longest task until saved (budget ' + B.wear + ' and ' + B.wearTask + ' ms)', gateIf(wear, B.wear) && gateIf(wearTask, B.wearTask) ? 'PASS' : 'FAIL',
    'median ' + ms(wear) + ' and ' + ms(wearTask) + ' (worst ' + ms(worst('wear', 'shown')) + ', ' + ms(worst('wear', 'task')) + '); ' + fig('wear', 'writes') + ' writes, the last after ' + fig('wear', 'lastWrite') + ' ms');
  const line = k => k.replace(/^(tab|sheet)-/, '') + ' ' + ms(fig(k, 'shown')) + ' (task ' + ms(fig(k, 'task')) + ')';
  const tabs = ['closet', 'care', 'shop', 'outfits'].map(t => 'tab-' + t), tabMax = Math.max(...tabs.map(k => fig(k, 'shown') || 0)), taskMax = Math.max(...tabs.map(k => fig(k, 'task') || 0));
  const wk = ok.map(r => r['care-fill'] && r['care-fill'].worker);
  check('Speed: tab switches, shown and longest task, Care until filled in (budget ' + B.tab + ' and ' + B.tabTask + ' ms)', gateIf(tabMax, B.tab) && gateIf(taskMax, B.tabTask) ? 'PASS' : 'FAIL',
    tabs.map(line).join(', ') + '; Care filled in after ' + fig('care-fill', 'ready') + ' ms' + (wk.every(x => x === true) ? ' by the worker' : wk.some(x => x === true) ? ', the worker in ' + wk.filter(x => x).length + ' of ' + wk.length + ' runs' : ''));
  const sh = ['sheet-settings', 'sheet-piece'], shMax = Math.max(...sh.map(k => fig(k, 'shown') || 0));
  check('Speed: opening a sheet, shown (budget ' + B.sheet + ' ms)', gateIf(shMax, B.sheet) ? 'PASS' : 'FAIL', sh.map(line).join(', '));
  if (ok.length < R.speed.length) check('Speed: every run completed', 'FAIL', R.speed.filter(r => r.error).map(r => r.error).join('; '));
}

/* ---------- views ---------- */
async function openView(page, view) {
  if (['outfits', 'closet', 'care', 'shop'].includes(view)) { await goTab(page, view); return true; }
  if (view === 'preview') { await goTab(page, 'outfits'); const s = await page.$('.fit.hero [data-swap][data-slot="top"]') || await page.$('.fit.hero [data-swap]'); if (!s) return false; await s.click(); await page.waitForSelector('#sheetRoot .sheet'); return true; }
  if (view === 'editor') { await goTab(page, 'closet'); const c = await page.$('#closetGrid [data-edit]'); if (!c) return false; await c.click(); await page.waitForSelector('#sheetRoot .sheet'); return true; }
  if (view === 'settings') { await goTab(page, 'outfits'); await openSheetBy(page, SETTINGS_BTN); return true; }
  return false;
}
async function captureSet(browser, base, state, { dev, theme, lang, data, tag, snapshots, runAxe }) {
  const ctx = await newContext(browser, base, dev, { theme, lang, data, storageState: state });
  const page = await ctx.newPage(); let where = tag;
  watchConsole(page, () => where);
  const net = countImageBytes(page);
  await page.goto(base + '/index.html'); await waitApp(page);
  const texts = userTexts(data);
  let seen = { bytes: 0, files: 0 };
  for (const view of views) {
    where = tag + '-' + view;
    const cap = { name: where, device: dev.id, theme, lang, view };
    try {
      if (!(await openView(page, view))) { cap.na = true; R.captures.push(cap); continue; }
      await page.evaluate(() => window.scrollTo(0, 0));
      const pending = await settle(page); if (pending) cap.cutsPending = pending; // screenshot may differ between runs
      const file = path.join(A.out, 'screens', where + '.png');
      await page.screenshot({ path: file, fullPage: A.fullPage, scale: A.cssPixels ? 'css' : 'device', animations: 'disabled', caret: 'hide' });
      const inSheet = ['preview', 'editor', 'settings'].includes(view);
      Object.assign(cap, await pageFacts(page, lang, texts, inSheet));
      cap.pictures = await page.evaluate(PICTURES, inSheet); delete cap.pictures.wear;
      cap.img = { kb: Math.round((net.bytes - seen.bytes) / 1024), files: net.files - seen.files }; seen = { ...net }; // the first view includes the app opening
      if (runAxe && !A.noAxe) cap.axe = await axe(page, inSheet);
      if (snapshots) await snapshot(page, view);
    } catch (e) { cap.error = String(e && e.message || e).split('\n')[0]; }
    R.captures.push(cap);
  }
  // Below the first screen, in a second pass: scrolling through loads pictures and moves layers, which changed later first
  // screens by up to 17 levels when it ran between them (16 of 112, measured against a run without it).
  for (const view of views) {
    where = tag + '-' + view; const cap = R.captures.find(c => c.name === where);
    if (!cap || cap.na || cap.error) continue;
    try { await openView(page, view); await page.evaluate(() => window.scrollTo(0, 0)); await settle(page);
      cap.rest = await captureRest(page, where, ['preview', 'editor', 'settings'].includes(view) ? 'sheet' : 'page');
    } catch (e) { cap.error = 'below the first screen: ' + String(e && e.message || e).split('\n')[0]; }
  }
  await ctx.close();
}

// Static copy for the detector: scripts removed, blob: images (cut-outs) inlined as data URLs, hidden elements removed
// (only what is on screen counts).
async function snapshot(page, view) {
  const { html, hidden } = await page.evaluate(() => {
    const live = [...document.images], d = document.documentElement.cloneNode(true), copies = [...d.querySelectorAll('img')];
    live.forEach((im, k) => { if (!im.currentSrc.startsWith('blob:') || !im.naturalWidth || !copies[k]) return;
      const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); copies[k].src = c.toDataURL('image/webp'); });
    // Hidden: display none (styles.css makes [hidden] display:none !important), or visibility hidden with nothing
    // visible inside. The copy has the same document order as the page, so index k matches. Parts of an SVG are
    // left alone (they are drawn through their svg); a removed element takes its descendants with it.
    const liveEls = [...document.body.querySelectorAll('*')], copyEls = [...d.querySelector('body').querySelectorAll('*')];
    let hidden = 0;
    liveEls.forEach((el, k) => {
      const c = copyEls[k]; if (!c || el.ownerSVGElement || !d.contains(c)) return;
      const cs = getComputedStyle(el), invisible = cs.visibility === 'hidden' || cs.visibility === 'collapse';
      if (cs.display === 'none' || (invisible && ![...el.querySelectorAll('*')].some(x => getComputedStyle(x).visibility === 'visible'))) { c.remove(); hidden++; }
    });
    d.querySelectorAll('script').forEach(s => s.remove()); return { html: '<!doctype html>\n' + d.outerHTML, hidden }; });
  writeFileSync(path.join(A.out, 'snapshots', view + '.html'), html);
  R.snapHidden[view] = hidden;
}

/* ---------- the rest of what users see (owner, Phase 14 step 0) ---------- */
const PROPER_NAMES = ['Supabase, Inc.', 'Cloudflare, Inc.', 'Google (Gmail)', 'Open-Meteo', 'Open-Meteo.com', 'Zippopotam.us', 'wearcycle.app@gmail.com']; // not English left to translate
const shotOpts = () => ({ scale: A.cssPixels ? 'css' : 'device', animations: 'disabled', caret: 'hide' });
// Below the first screen: the page once, whole (scrolled through first, so pictures that load near the screen are there);
// a sheet, which scrolls on its own, one screen at a time (88px overlap, so a line cut by the sticky buttons shows whole).
async function captureRest(page, where, kind) {
  if (A.noRest || A.fullPage) return 0;
  const file = s => path.join(A.out, 'screens', where + '--' + s + '.png');
  if (kind === 'sheet') {
    let n = 1;
    while (n < 12) {
      const moved = await page.evaluate(() => { const s = document.querySelector('#sheetRoot .sheet'); if (!s || s.scrollTop + s.clientHeight >= s.scrollHeight - 1) return false; s.scrollTop += s.clientHeight - 88; return true; });
      if (!moved) break;
      n++; await settle(page); await page.screenshot({ path: file(n), ...shotOpts() });
    }
    await page.evaluate(() => { const s = document.querySelector('#sheetRoot .sheet'); if (s) s.scrollTop = 0; });
    return n - 1;
  }
  const h = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  if (h <= 1) return 0;
  await page.evaluate(async () => { const end = document.documentElement.scrollHeight; for (let y = 0; y < end; y += Math.round(innerHeight * .8)) { scrollTo(0, y); await new Promise(r => setTimeout(r, 60)); } });
  await settle(page); await page.evaluate(() => scrollTo(0, 0)); await settle(page);
  await page.screenshot({ path: file('full'), fullPage: true, ...shotOpts() });
  return 1;
}
async function capturedView(page, cap, { where, lang, texts, inSheet, rest, runAxe, snap }) {
  const pending = await settle(page); if (pending) cap.cutsPending = pending;
  await page.screenshot({ path: path.join(A.out, 'screens', where + '.png'), fullPage: A.fullPage, ...shotOpts() });
  Object.assign(cap, await pageFacts(page, lang, texts, inSheet));
  cap.english = (cap.english || []).filter(t => !PROPER_NAMES.includes(t));
  if (inSheet === true) { cap.pictures = await page.evaluate(PICTURES, true); delete cap.pictures.wear; }
  if (runAxe && !A.noAxe) cap.axe = await axe(page, inSheet);
  if (snap) await snapshot(page, cap.view);
  cap.rest = rest ? await captureRest(page, where, rest) : 0;
}
// Each sheet the app can open that the views above do not capture: [view, tab first, expression that opens it, shown only if].
const SHEET_VIEWS = [
  ['language', 'outfits', 'openLangs()'], ['reminders', 'outfits', 'openReminders()'], ['adjust', 'outfits', 'openAdjust()'],
  ['dressing-for', 'outfits', 'openCtx()', '!!document.querySelector("#ctxBtn")?.checkVisibility()'],
  ['diary', 'outfits', 'DI=null,openDiary()'], ['month-recap', 'outfits', 'openRecap(2026,9)'], ['weather', 'outfits', 'openWxSheet()'], ['what-i-wore', 'outfits', 'openLog()'],
  ['add-clothes', 'closet', 'openAddMenu()'], ['new-item', 'closet', 'openEditor()'], ['stats', 'closet', 'openStats()'],
  ['duplicates', 'closet', '(S.dups=[{a:byId("fx-01"),b:byId("fx-02"),h:2,c:3}],openDups())'],
  ['what-is-this', 'closet', 'QD.it=null,openQuick(["fx-03"])'],
  ['condition-check', 'care', 'openCheck("fx-11")'], ['decide', 'care', 'openDecide("fx-02")'],
  ['share-list', 'shop', 'openWishlist()'], ['saved-idea', 'shop', 'openIdea("idea-1")'],
  ['have-one', 'shop', '(()=>{const k=S.settings.style.pick[0],e=styleEss(k,allItems().filter(isActive)).find(x=>!x.have);openEss(k,e.label);})()'],
  ['your-style', 'outfits', 'openStyles()'], ['style-palette', 'outfits', 'openPalettes()'], ['custom-palette', 'outfits', 'openPaletteCustom()'],
  ['inspiration', 'outfits', 'openInspo()'],
  ['inspiration-result', 'outfits', 'INSPO={look:{label:"Smart casual Friday",base:["classic"],pieces:["Navy blazer","White oxford shirt","Khaki chinos","Brown loafers","Silk pocket square"],colors:["navy","white","khaki"],summary:"A relaxed blazer look for the end of the week."},saved:null},openInspoResult()'],
  ['help', 'outfits', 'openHelp()'], ['delete-data', 'outfits', 'openWipe()'], ['change-password', 'outfits', 'askNewPassword(true)'], ['new-password', 'outfits', 'askNewPassword(false)'],
  ['consent', 'outfits', '(S.settings.consent=null,localStorage.removeItem("wearcycle.consent"),privacyCheck())'],
];
// The still frame for Chromium's fake camera: a dark garment on a light floor (a bright frame, so the app adds no "dark photo" toast).
function fakeCameraArgs() {
  const W = 1280, H = 960, y = Buffer.alloc(W * H, 226), u = Buffer.alloc(W * H / 4, 122), v = Buffer.alloc(W * H / 4, 134);
  const garment = (x, yy) => { const nx = x / W - .5, ny = yy / H; return (ny > .22 && ny < .82 && Math.abs(nx) < .17) || (ny > .22 && ny < .45 && Math.abs(nx) < .31 && (ny - .22) > (Math.abs(nx) - .17) * .4); };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (garment(i, j)) y[j * W + i] = 58;
  for (let j = 0; j < H / 2; j++) for (let i = 0; i < W / 2; i++) if (garment(i * 2, j * 2)) { u[j * W / 2 + i] = 146; v[j * W / 2 + i] = 118; }
  const file = path.join(A.out, 'fake-camera.y4m');
  writeFileSync(file, Buffer.concat([Buffer.from('YUV4MPEG2 W' + W + ' H' + H + ' F30:1 Ip A1:1 C420\nFRAME\n'), y, u, v]));
  return ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + file];
}
// Sheets that open one particular piece or saved idea: not applicable to an empty closet.
const SHEETS_NEED_ITEMS = ['duplicates', 'what-is-this', 'condition-check', 'decide', 'saved-idea', 'share-list']; // share-list: Shop has no list to share
async function captureAdded(browser, camBrowser, base, state, { dev, theme, lang, tag, runAxe, snapshots, only, longNames, sheetData }) {
  const on = g => groups.includes(g) && (!only || only.includes(g));
  const texts0 = userTexts(scenario(null));
  const record = async (page, setWhere, view, inSheet, rest, open, texts = texts0, snap = snapshots) => {
    const where = tag + '-' + view, cap = { name: where, device: dev.id, theme, lang, view }; setWhere(where);
    try {
      if ((await open()) === false) { cap.na = true; R.captures.push(cap); return; }
      await capturedView(page, cap, { where, lang, texts, inSheet, rest, runAxe, snap });
    } catch (e) { cap.error = String(e && e.message || e).split('\n')[0]; }
    R.captures.push(cap);
  };
  const session = async (b, opts, run) => {
    const ctx = await newContext(b, base, dev, { theme, lang, ...opts }); const page = await ctx.newPage(); let w = tag;
    watchConsole(page, () => w); try { await run(page, x => { w = x; }); } finally { await ctx.close(); }
  };
  if (on('signed-out')) await session(browser, { data: scenario(null), known: false }, async (page, sw) => {
    await page.goto(base + '/index.html'); await page.waitForSelector('#g-signin', { timeout: 15000 });
    await record(page, sw, 'welcome', null, 'page', () => {}); // v1.69.0: the welcome page, then its example switched to Formal
    await record(page, sw, 'welcome-formal', null, 'page', () => page.click('[data-wex="formal"]'));
    await record(page, sw, 'signup', null, 'page', async () => { await page.click('[data-welcome="up"]'); await page.waitForSelector('#g-email'); });
    await record(page, sw, 'signin', null, 'page', () => page.click('#g-mode-in'));
    await record(page, sw, 'signin-error', null, 'page', () => page.click('#g-in'));
    await record(page, sw, 'reset', null, 'page', () => page.click('#g-forgot'));
  });
  if (on('pages')) await session(browser, { data: scenario(null) }, async (page, sw) => {
    for (const [view, file] of [['privacy', 'privacy.html'], ['whats-new', 'whats-new.html']])
      await record(page, sw, view, null, 'page', async () => { await page.goto(base + '/' + file); await page.waitForLoadState('load'); });
  });
  if (on('banners')) { // Phase 15 step 0: the notices above Outfits, one at a time
    const data = scenario(null), texts = userTexts(data);
    const banner = (view, opts, raise) => session(browser, { data, storageState: state, ...opts }, async (page, sw) => {
      await page.goto(base + '/index.html'); await waitApp(page); let wear = null;
      await record(page, sw, view, null, null, async () => { await goTab(page, 'outfits'); await raise(page); await page.waitForSelector('#banner .banner', { timeout: 5000 });
        await page.evaluate(() => window.scrollTo(0, 0)); await settle(page); wear = (await page.evaluate(PICTURES)).wear || null; }, texts);
      const cap = R.captures[R.captures.length - 1]; if (cap && cap.name === tag + '-' + view) cap.wear = wear; });
    await banner('banner-offline', {}, page => page.context().setOffline(true));
    // Shown when the phone's language is one the app offers and nobody chose a language yet: an English app on a French phone.
    if (lang === 'en') await banner('banner-language', { lang: null, locale: 'fr-CA' }, () => {});
    // The install prompt stays off Outfits, where it pushed Wear this under the tab bar (Phase 15): seen there, then on Closet.
    await session(browser, { data, storageState: state, installAsk: true }, async (page, sw) => {
      await page.goto(base + '/index.html'); await waitApp(page); await goTab(page, 'outfits');
      await page.evaluate(() => { const e = new Event('beforeinstallprompt', { cancelable: true });
        e.prompt = () => Promise.resolve(); e.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(e); });
      await page.waitForTimeout(300); const onOutfits = await page.evaluate(() => !!document.querySelector('#banner [data-act=install]'));
      await record(page, sw, 'banner-install', null, null, async () => { await goTab(page, 'closet'); await page.waitForSelector('#banner [data-act=install]', { timeout: 5000 });
        await page.evaluate(() => window.scrollTo(0, 0)); await settle(page); }, texts);
      (R.installBanner = R.installBanner || []).push({ view: tag, onOutfits, onCloset: true }); });
  }
  if (on('sheets') || on('layers')) {
    const data = scenario(sheetData || 'sheets');
    if (longNames) for (const [id, n] of Object.entries(WORST.scenarios.long.rename || {})) { const it = data.items.find(i => i.id === id); if (it) it.body.name = n; }
    const texts = userTexts(data);
    await session(browser, { data, storageState: state, clock: new Date(CLOSET.busyMorning) }, async (page, sw) => {
      await page.goto(base + '/index.html'); await waitApp(page);
      if (on('sheets')) for (const [view, tab, expr, cond] of SHEET_VIEWS) {
        if (!data.items.length && SHEETS_NEED_ITEMS.includes(view)) { R.captures.push({ name: tag + '-sheet-' + view, device: dev.id, theme, lang, view: 'sheet-' + view, na: true }); continue; }
        await record(page, sw, 'sheet-' + view, true, 'sheet', async () => {
          await closeSheet(page); await goTab(page, tab); await page.evaluate(() => window.scrollTo(0, 0));
          if (cond && !(await page.evaluate(cond))) return false;
          await page.evaluate('void (' + expr + ')'); await page.waitForSelector('#sheetRoot .sheet', { timeout: 5000 });
        }, texts);
      }
      await closeSheet(page);
      // Shop sections (v1.73.0): each section's details, a page of its own on phones and beside the list from 700x600.
      if (on('sheets')) { for (const id of ['buy', 'occ', 'coming', 'style', 'ideas']) await record(page, sw, 'shop-' + id, null, 'page', async () => {
        await goTab(page, 'shop'); const ok = await page.evaluate(i => openShopSec(i), id); await page.evaluate(() => window.scrollTo(0, 0)); return ok; }, texts);
        await page.evaluate(() => openShopSec(null)); }
      if (on('layers')) {
        const shut = async () => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#viewRoot').innerHTML, null, { timeout: 5000 }); };
        await goTab(page, 'closet');
        await record(page, sw, 'viewer-photo', '#viewRoot', null, async () => { await page.evaluate(() => { openViewer('fx-01'); }); await page.waitForFunction(() => { const i = document.querySelector('#vImg'); return i && i.complete && i.naturalWidth; }, null, { timeout: 8000 }); }, texts);
        await record(page, sw, 'viewer-cut', '#viewRoot', null, async () => { await page.click('#viewRoot [data-vmode="cut"]'); await page.waitForFunction(() => { const i = document.querySelector('#vImg'); return i && i.classList.contains('cut') && i.complete && i.naturalWidth; }, null, { timeout: 8000 }); }, texts);
        await shut();
        await record(page, sw, 'job', '#jobRoot', null, async () => { await page.evaluate(() => job('Adding 12 of 40 · Reading the photo · Making the cut-out · Saving to your closet', 30)); }, texts);
        await page.evaluate(() => job(''));
        await record(page, sw, 'toast', '#toastRoot', null, async () => { await page.evaluate(() => toast('Done. Open any piece in Closet to add more details, like dress level and condition.', 0)); }, texts);
        await page.evaluate(() => { document.querySelector('#toastRoot').innerHTML = ''; });
      }
    });
  }
  if (on('camera') && camBrowser) await session(camBrowser, { data: scenario(null), storageState: state }, async (page, sw) => {
    await page.goto(base + '/index.html'); await waitApp(page);
    const live = async () => {
      await page.waitForFunction(() => { const v = document.querySelector('#camVideo'); return v && v.videoWidth > 0 && v.currentTime > 0; }, null, { timeout: 10000 });
      await page.waitForFunction(() => { const c = typeof CAM !== 'undefined' && CAM; return c && (c.torchOk || c.torchMaybe); }, null, { timeout: 3000 }).catch(() => {}); // the flashlight button appears after the track is asked
    };
    await record(page, sw, 'camera-tips', '#camRoot', null, async () => { await page.evaluate(() => { openCamera('batch'); }); await page.waitForSelector('#camRoot .camtips'); });
    await record(page, sw, 'camera-live', '#camRoot', null, async () => { await page.click('#camRoot [data-cam="tipsok"]'); await live(); });
    await record(page, sw, 'camera-photo-taken', '#camRoot', null, async () => { await page.click('#camRoot [data-cam="shoot"]'); await page.waitForSelector('#camRoot .camdone.ready'); });
    await record(page, sw, 'camera-delete-question', '#camRoot', null, async () => { await page.click('#camRoot [data-cam="cancel"]'); await page.waitForSelector('#camRoot .camask'); });
    await page.click('#camRoot [data-cam="discard"]'); await page.waitForFunction(() => !document.querySelector('#camRoot').innerHTML);
    await record(page, sw, 'camera-one-piece', '#camRoot', null, async () => { await page.evaluate(() => { openCamera('single'); }); await page.waitForSelector('#camVideo'); await live(); });
    await record(page, sw, 'camera-blocked', '#camRoot', null, async () => { await page.evaluate(() => { stopStream(); cameraFallback('Camera access is blocked. Allow it in Chrome: tap the icon left of the address, then Permissions, then Camera.'); }); });
    await page.evaluate(() => closeCamera([]));
  });
}
// The share image in every language and occasion: the canvas's PNG (saved for every language, with and without cut-outs,
// on the first occasion, and for French and Hindi on every occasion) and every text it draws, measured against the canvas.
// Phase 15: every text on a 1080px share picture is 36px or more (12px where it is seen 360px wide) and 4.5:1 or more
// against what is behind it, measured from the PNG: in the text's box the most common color is the background and the
// one farthest from it in luminance the text (stems at 36px have pixels fully inside the glyph). Piece names are in ink.
const SHARE_MIN_PX = 36, SHARE_INK = '#1b2433';
const relLum = (r, g, b) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
function textContrast(png, t) {
  const x0 = Math.max(0, t.l), x1 = Math.min(png.width, t.r), y0 = Math.max(0, t.t), y1 = Math.min(png.height, t.b), seen = new Map();
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * png.width + x) * 4, k = (png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2]; seen.set(k, (seen.get(k) || 0) + 1); }
  if (!seen.size) return null; const L = k => relLum(k >> 16 & 255, k >> 8 & 255, k & 255);
  const bg = [...seen].sort((a, b) => b[1] - a[1])[0][0], lb = L(bg); let lt = lb;
  for (const k of seen.keys()) { const l = L(k); if (Math.abs(l - lb) > Math.abs(lt - lb)) lt = l; }
  return Math.round((Math.max(lb, lt) + 0.05) / (Math.min(lb, lt) + 0.05) * 10) / 10;
}
// The lines of piece names among the texts drawn (a kind label is left out: "Top" can be part of "Low-Top").
const nameLines = (drawn, names, kinds) => drawn.filter(t => { const s = t.s.replace(/[…-]$/, '').trim(); return s && !kinds.includes(t.s) && names.some(n => n.includes(s)); });
async function sharePieces(page) { return page.evaluate(() => { const f = S.fits[S.sel], o = f && hydrate(f.ids); return !o ? null : {
  names: [o.outer, o.top, o.under, o.bottom, o.onepiece, o.shoes, ...(o.acc || [])].filter(Boolean).map(it => String(isEx(it) ? I18N.tr(it.name) : it.name).trim().replace(/\s+/g, ' ')),
  kinds: ['Layer', 'Underneath', 'Top, worn open', ...Object.values(CAT).map(c => c.label)].map(x => I18N.tr(x)) }; }); }
async function captureShare(browser, base, state) {
  R.share = []; R.shareSent = [];
  const withCut = scenario(null), noCut = { ...withCut, items: withCut.items.map(i => { const body = { ...i.body }; delete body.cut; return { ...i, body }; }) };
  const long = scenario('long'), dev = DEV['win-1366'], enDrawn = {};
  for (const lang of LANGS) for (const [variant, data] of [['cutouts', withCut], ['no-cutouts', noCut], ['long-names', long]]) {
    console.log('share ' + lang + ' ' + variant);
    const ctx = await newContext(browser, base, dev, { lang, data, storageState: state }); const page = await ctx.newPage();
    watchConsole(page, () => 'share-' + lang + '-' + variant);
    try {
      await page.goto(base + '/index.html'); await waitApp(page);
      await page.evaluate(() => { const P = CanvasRenderingContext2D.prototype, o = P.fillText; window.__drawn = [];
        const di = P.drawImage; window.__pics = [];
        P.drawImage = function (im, x, y, w, h) { if (w && im.naturalWidth > 0 && this.canvas.width === 1080) window.__pics.push(Math.round(Math.max(w / im.naturalWidth, h / im.naturalHeight) * 10) / 10); return di.apply(this, arguments); };
        P.fillText = function (s, x, y, m) { const r = this.measureText(s), w = r.width, l = this.textAlign === 'center' ? x - w / 2 : this.textAlign === 'right' || this.textAlign === 'end' ? x - w : x;
          window.__drawn.push({ s: String(s), left: Math.round(l), right: Math.round(l + w), W: this.canvas.width, y: Math.round(y - r.actualBoundingBoxAscent), b: Math.round(y + r.actualBoundingBoxDescent),
            px: parseFloat((this.font.match(/(\d+(?:\.\d+)?)px/) || [])[1]) || 0, color: String(this.fillStyle) }); return o.call(this, s, x, y, m); }; });
      const occs = await page.evaluate(() => OCCASIONS.map(o => o.id));
      const first = await page.evaluate(() => S.occ);
      // What the phone's share menu receives (headless Chromium has none, so the images below come through the download):
      // the picture and its title only, no message (owner, 2026-11-07: WhatsApp drew "Picked with Wearcycle" over the picture).
      if (variant === 'cutouts' && first) R.shareSent.push({ lang, ...await page.evaluate(async () => { let got = null; const had = Object.getOwnPropertyNames(navigator);
        navigator.canShare = () => true; navigator.share = async d => { got = d; };
        try { await shareOutfit(); } finally { if (!had.includes('canShare')) delete navigator.canShare; if (!had.includes('share')) delete navigator.share; }
        return got ? { keys: Object.keys(got).sort(), title: got.title, files: [...(got.files || [])].map(f => f.type + ' ' + f.name) } : { keys: [], files: [] }; }) });
      for (const occ of [first, ...occs.filter(o => o !== first)]) {
        const name = lang + '-' + occ + '-' + variant, row = { name, lang, occ, variant, over: [] };
        try {
          await pickOcc(page, occ); await settle(page);
          if (!(await page.evaluate(() => !!S.fits[S.sel]))) { row.na = true; continue; }
          await page.evaluate(() => { window.__drawn.length = 0; window.__pics.length = 0; }); const pieces = await sharePieces(page);
          const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.evaluate(() => { shareOutfit(); })]);
          const keep = occ === first || (variant !== 'no-cutouts' && ['fr', 'hi'].includes(lang)), png = PNG.sync.read(readFileSync(await dl.path()));
          if (keep) { row.file = 'share-' + name + '.png'; await dl.saveAs(path.join(A.out, 'screens', row.file)); } else await dl.delete();
          const drawn = await page.evaluate(() => window.__drawn);
          row.minPx = Math.min(...drawn.filter(t => t.W === 1080).map(t => t.px)); row.small = drawn.filter(t => t.W === 1080 && t.px < SHARE_MIN_PX).map(t => t.s.slice(0, 30) + ' ' + t.px + 'px');
          row.contrast = drawn.filter(t => t.W === 1080).map(t => ({ s: t.s, c: textContrast(png, { l: t.left, r: t.right, t: t.y, b: t.b }) })).filter(x => x.c != null);
          row.lowContrast = row.contrast.filter(x => x.c < 4.5).map(x => x.s.slice(0, 30) + ' ' + x.c); row.mark = (row.contrast.find(x => x.s === 'WEARCYCLE') || {}).c; delete row.contrast;
          row.notInk = pieces ? nameLines(drawn, pieces.names, pieces.kinds).filter(t => t.color !== SHARE_INK).map(t => t.s + ' ' + t.color) : [];
          row.over = drawn.filter(t => t.right > t.W || t.left < 0).map(t => ({ s: t.s, by: Math.max(t.right - t.W, -t.left) }));
          row.rawColor = RAW_COLOR_RE ? drawn.filter(t => RAW_COLOR_RE.test(t.s)).map(t => t.s) : [];
          row.pics = await page.evaluate(() => window.__pics);
          row.top = Math.min(...drawn.map(t => t.y)); // social apps draw their controls over about the top 14% (269px of 1920)
          // Text that stays English in another language: the same string as in the English image of this occasion and closet
          // (piece names are the person's; the wordmark and names, whole or wrapped, are left out).
          const key = occ + '|' + variant, own = data.items.map(i => String(i.body.name || '').trim().replace(/\s+/g, ' ')); if (lang === 'en') enDrawn[key] = drawn.map(t => t.s);
          else { const dict = lang === 'en' ? '' : readFileSync(path.join(REPO, 'i18n', lang + '.js'), 'utf8').toLowerCase(); // a word the dictionary keeps the same ("Formal" in Spanish) is translated
            row.english = [...new Set(drawn.map(t => t.s))].filter(t => (enDrawn[key] || []).includes(t) && /[A-Za-z]{3}/.test(t) && t !== 'WEARCYCLE' && !own.some(n => n.includes(t.replace(/[…-]$/, ''))) && !dict.includes(': "' + t.toLowerCase() + '"')); }
        } catch (e) { row.error = String(e && e.message || e).split('\n')[0]; }
        finally { if (!row.na) R.share.push(row); }
      }
    } finally { await ctx.close(); }
  }
  // The wish-list picture (Shop > Share my list > Include a picture of the list, v1.58.8), drawn by wishCard with the
  // Shop list of the "sheets" closet, in every language (Phase 15 step 0).
  R.wishPic = [];
  for (const lang of LANGS) {
    const row = { lang }, ctx = await newContext(browser, base, dev, { lang, data: scenario('sheets'), storageState: state, clock: new Date(CLOSET.busyMorning) }), page = await ctx.newPage();
    watchConsole(page, () => 'wish-picture-' + lang);
    try {
      await page.goto(base + '/index.html'); await waitApp(page); await goTab(page, 'shop');
      await page.evaluate(() => { openWishlist(); }); await page.waitForSelector('#sheetRoot .sheet', { timeout: 5000 });
      const r = await page.evaluate(async () => { const P = CanvasRenderingContext2D.prototype, f = P.fillText, drawn = [];
        P.fillText = function (s, x, y, m) { const w = this.measureText(s).width, l = this.textAlign === 'center' ? x - w / 2 : this.textAlign === 'right' || this.textAlign === 'end' ? x - w : x;
          drawn.push({ s: String(s), l: Math.round(l), r: Math.round(l + w), W: this.canvas.width, px: parseFloat((this.font.match(/(\d+(?:\.\d+)?)px/) || [])[1]) || 0 }); return f.call(this, s, x, y, m); };
        document.querySelectorAll('#sheetRoot .wlsize input').forEach(i => { if (!i.value) i.value = 'M'; }); // a size is required per ticked piece
        const t = wishlistText(); if (!t) return { error: 'no list text: ' + (document.querySelector('#wl-err') || {}).textContent }; const b = await wishCard(); P.fillText = f; if (!b) return { error: 'no picture' };
        const u = new Uint8Array(await b.arrayBuffer()); let bin = ''; for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
        const im = await createImageBitmap(b); return { b64: btoa(bin), w: im.width, h: im.height, drawn }; });
      if (r.error) row.error = r.error;
      else { row.file = 'wishlist-' + lang + '.png'; writeFileSync(path.join(A.out, 'screens', row.file), Buffer.from(r.b64, 'base64'));
        row.size = r.w + 'x' + r.h; row.lines = r.drawn.length; row.over = r.drawn.filter(t => t.r > t.W || t.l < 0).map(t => t.s.slice(0, 40)); row.minPx = Math.min(...r.drawn.map(t => t.px)); }
    } catch (e) { row.error = String(e && e.message || e).split('\n')[0]; }
    finally { await ctx.close(); }
    R.wishPic.push(row);
  }
}

// break-ui for the share image (--worst-case): outfits the fixture does not rank, drawn with the app's own shareImage,
// because the picture has no scrolling to hide behind. Each must stay inside the picture and keep its pictures a usable size.
const SHARE_SHAPES = {
  'one-piece': "({onepiece:{...byId('fx-01'),cat:'onepiece',name:'Robe longue en lin lavé à manches courtes et ceinture nouée, coupe évasée',cut:''},shoes:byId('fx-18'),acc:[]})",
  'single-piece': "({top:byId('fx-03'),acc:[]})",
  'four-main-six-small': "({outer:{...byId('fx-15'),name:'Manteau de laine bouilli à double boutonnage, doublure satinée, col montant'},top:{...byId('fx-01'),name:'हल्के नीले रंग की सूती शर्ट, लंबी आस्तीन, ऑफ़िस और त्योहारों के लिए'},under:byId('fx-06'),bottom:{...byId('fx-10'),name:'Pantalon chino bleu marine en sergé de coton stretch, coupe droite ajustée'},shoes:{...byId('fx-18'),name:'Chaussures de ville en cuir noir à bout fleuri'},acc:['fx-22','fx-23','fx-24','fx-25','fx-19'].map(byId)})",
  'hard-names': "({top:{...byId('fx-03'),name:'Pneumonoultramicroscopicsilicovolcanoconiosisextraordinairementlong'},bottom:{...byId('fx-10'),name:'👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻👩🏽‍💻'},shoes:{...byId('fx-18'),name:'日本語の長い名前の白いレザースニーカーとても長い名前のスニーカーです本当に長い'},acc:[{...byId('fx-22'),name:''},{...byId('fx-23'),name:'J'}]})",
  // The owner's shared picture, 2026-11-07 (WhatsApp screenshot): 4 main pieces and 6 small ones, his names.
  'owner-2026-11-07': "({outer:{...byId('fx-15'),name:'Hooded Wool Duffle Coat'},top:{...byId('fx-01'),name:'Blue Plaid Flannel Shirt'},under:{...byId('fx-06'),name:'True Classic white round neck t-shirt'},bottom:{...byId('fx-10'),name:'Blue Straight Jeans'},shoes:{...byId('fx-18'),name:'White Low-Top Sneakers'},acc:[{...byId('fx-22'),name:'Black Leather Belt'},{...byId('fx-23'),name:'Silver Chronograph Watch'},{...byId('fx-24'),name:'Black Sling Bag'},{...byId('fx-25'),name:'Grey Pom Beanie'},{...byId('fx-19'),name:'Black Wool Scarf'}]})",
  // His second picture, 2026-11-07 (after v1.66.3): "Grey / Quarter-Zip / Rates…" and "(lightblue)". His piece names (the
  // quarter-zip's full name confirmed by the owner afterwards); the tee is light blue, the only accent color.
  'owner-2026-11-07b': "({outer:{...byId('fx-15'),name:'Hooded Wool Duffle Coat',colors:['brown']},top:{...byId('fx-01'),name:'Grey Quarter-Zip Rates Sweatshirt',colors:['grey']},under:{...byId('fx-06'),name:'Blue Crew Neck Tee',colors:['lightblue']},bottom:{...byId('fx-10'),name:'Blue Straight Jeans',colors:['denim']},shoes:{...byId('fx-18'),name:'White Low-Top Sneakers'},acc:[{...byId('fx-22'),name:'Black Leather Belt'},{...byId('fx-23'),name:'Silver Chronograph Watch'},{...byId('fx-24'),name:'Black Sling Bag'},{...byId('fx-25'),name:'Grey Pom Beanie'},{...byId('fx-19'),name:'Black Wool Scarf'}]})",
  'missing-files': "({top:{...byId('fx-01'),id:'gone-1',cut:'gone-1-cut.webp',photo:'gone-1.jpg',med:'gone-1-1024.jpg',thumb:''},bottom:{...byId('fx-10'),id:'gone-2',cut:'',photo:'gone-2.jpg',med:'gone-2-1024.jpg'},acc:[]})",
};
async function shareWorst(browser, base, state) {
  R.shareWorst = []; const dev = DEV['win-1366'], data = scenario(null); data.missing = new Set(['gone-1', 'gone-2']);
  for (const lang of ['en', 'fr', 'hi', 'ja']) {
    const ctx = await newContext(browser, base, dev, { lang, data, storageState: state }); const page = await ctx.newPage();
    watchConsole(page, () => 'share-worst-' + lang);
    try {
      await page.goto(base + '/index.html'); await waitApp(page);
      await page.evaluate(() => { const P = CanvasRenderingContext2D.prototype, f = P.fillText, d = P.drawImage; window.__t = []; window.__p = [];
        P.fillText = function (s, x, y, m) { const r = this.measureText(s); window.__t.push({ s: String(s), l: Math.round(x), r: Math.round(x + r.width), y: Math.round(y), W: this.canvas.width,
          t: Math.round(y - r.actualBoundingBoxAscent), b: Math.round(y + r.actualBoundingBoxDescent), px: parseFloat((this.font.match(/(\d+(?:\.\d+)?)px/) || [])[1]) || 0, color: String(this.fillStyle) }); return f.call(this, s, x, y, m); };
        P.drawImage = function (im, x, y, w, h) { if (w && this.canvas.width === 1080) { window.__p.push(Math.round(Math.max(w, h))); window.__boxes.push([Math.round(y), Math.round(y + h)]); } return d.apply(this, arguments); };
        window.__boxes = []; window.__cells = []; const rr = P.roundRect; P.roundRect = function (x, y, w, h) { if (this.canvas.width === 1080) window.__cells.push([Math.round(y), Math.round(y + h)]); return rr.apply(this, arguments); };
        // Where the outfit sits in its area, and every break inside a word (only scripts without spaces may break without a hyphen).
        const kit = window.shareKit; window.shareKit = async function (g, o, top, bottom) { window.__cells.length = 0; const end = await kit.apply(this, arguments); window.__area = { top, bottom, start: Math.min(...window.__cells.map(c => c[0])), end }; return end; };
        const sl = window.shareLines; window.__splits = []; window.__inword = []; window.shareLines = function (g, text) { const out = sl.apply(this, arguments), src = String(text).trim().replace(/\s+/g, ' ');
          let pos = 0; out.slice(0, -1).forEach(l => { let s = l.replace(/…$/, ''), hy = s.endsWith('-'); const at = src.indexOf(s, pos); if (at < 0 && hy) { s = s.slice(0, -1); } const i = src.indexOf(s, pos); if (i < 0) return; pos = i + s.length;
            if (src[pos] && src[pos] !== ' ' && !hy && !/-$/.test(s) && /\p{L}\p{M}*$/u.test(s) && /^\p{L}/u.test(src.slice(pos)) && !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s.slice(-1) + src[pos])) window.__splits.push(s.slice(-10) + '|' + src.slice(pos, pos + 6));
            // any break inside a word, with a hyphen or not ("Chrono- / graph"), outside scripts without spaces (Phase 15)
            if (src[pos] && src[pos] !== ' ' && !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s.slice(-1) + src[pos])) window.__inword.push(s.slice(-10) + (hy ? '' : '|') + src.slice(pos, pos + 6)); if (src[pos] === ' ') pos++; }); return out; }; });
      for (const [shape, expr] of Object.entries(SHARE_SHAPES)) {
        const name = lang + '-' + shape, row = { name };
        try {
          const b64 = await page.evaluate('(async () => { window.__t.length = 0; window.__p.length = 0; window.__boxes.length = 0; window.__splits.length = 0; window.__inword.length = 0; const o = ' + expr + ';'
            + ' window.__names = [o.outer, o.top, o.under, o.bottom, o.onepiece, o.shoes, ...(o.acc || [])].filter(Boolean).map(it => String(isEx(it) ? I18N.tr(it.name) : it.name).trim().replace(/\\s+/g, " "));'
            + ' window.__kinds = ["Layer", "Underneath", "Top, worn open", ...Object.values(CAT).map(c => c.label)].map(x => I18N.tr(x));'
            + ' const blob = await shareImage(o); const u = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); })()');
          const buf = Buffer.from(b64, 'base64'), png = PNG.sync.read(buf); writeFileSync(path.join(A.out, 'screens', 'share-wc-' + name + '.png'), buf);
          const m = await page.evaluate(() => ({ t: window.__t, p: window.__p, b: window.__boxes, a: window.__area, splits: window.__splits, inword: window.__inword, names: window.__names, kinds: window.__kinds }));
          row.above = m.a.start - m.a.top; row.below = m.a.bottom - m.a.end; row.midWord = m.splits; row.inWord = m.inword;
          const big = m.t.filter(t => t.W === 1080); row.minPx = Math.min(...big.map(t => t.px)); row.small = big.filter(t => t.px < SHARE_MIN_PX).map(t => t.s.slice(0, 30) + ' ' + t.px + 'px');
          row.lowContrast = big.map(t => ({ s: t.s, c: textContrast(png, t) })).filter(x => x.c != null && x.c < 4.5).map(x => x.s.slice(0, 30) + ' ' + x.c);
          row.notInk = nameLines(big, m.names, m.kinds).filter(t => t.color !== SHARE_INK).map(t => t.s + ' ' + t.color);
          row.off = m.t.filter(t => t.r > t.W || t.l < 0).map(t => t.s.slice(0, 40)); row.low = m.t.filter(t => t.y > 1660 && t.s !== 'WEARCYCLE').map(t => t.s.slice(0, 40));
          // Lines on one baseline must not run into each other (a kind or name wider than its column).
          row.overlap = m.t.flatMap((a, i) => m.t.slice(i + 1).filter(b => Math.abs(a.y - b.y) < 10 && a.l < b.r && b.l < a.r).map(b => a.s.slice(0, 24) + ' / ' + b.s.slice(0, 24)));
          row.minPic = Math.min(...m.p.filter(h => h !== 72)); // the larger side of each drawn picture; the logo is 72px
          row.cut = m.t.filter(t => t.s.endsWith('…')).map(t => t.s); row.rawColor = RAW_COLOR_RE ? m.t.filter(t => RAW_COLOR_RE.test(t.s)).map(t => t.s) : [];
          row.lightBlue = /\blight blue\b/.test(m.t.map(t => t.s).join(' '));
        } catch (e) { row.error = String(e && e.message || e).split('\n')[0]; }
        R.shareWorst.push(row);
      }
    } finally { await ctx.close(); }
  }
  // A failure must not leave "Preparing the image…" on screen.
  const ctx = await newContext(browser, base, dev, { data, storageState: state }); const page = await ctx.newPage();
  try { await page.goto(base + '/index.html'); await waitApp(page);
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = function () { throw new Error('tainted'); }; shareOutfit(); });
    await page.waitForFunction(() => !/Preparing/.test(document.querySelector('#toastRoot').textContent) && document.querySelector('#toastRoot').textContent.trim(), null, { timeout: 15000 }).catch(() => {});
    R.shareFail = await page.evaluate(() => document.querySelector('#toastRoot').textContent.trim());
  } finally { await ctx.close(); }
}

/* ---------- functional flows (phone-390, light, English) ---------- */
async function flows(browser, base, state, data) {
  const ctx = await newContext(browser, base, DEV['phone-390'], { data, storageState: state });
  const page = await ctx.newPage(); let where = 'flows';
  watchConsole(page, () => where);
  await page.goto(base + '/index.html'); await waitApp(page);

  { // Definition of done (UI_REVIEW.md): a gate like axe, compared with the baseline rather than failing the tooling.
    where = 'flows-wear-this';
    const r = await page.evaluate(() => { const b = document.querySelector('.fit.hero [data-wear]'); if (!b) return { missing: true };
      const x = b.getBoundingClientRect(), cx = x.left + x.width / 2; // top and bottom edges both uncovered (the bar sits over the page)
      const on = y => { const e = y >= 0 && y < innerHeight ? document.elementFromPoint(cx, y) : null; return !!e && b.contains(e); };
      return { top: Math.round(x.top), bottom: Math.round(x.bottom), vh: innerHeight, onTop: on(x.top + 2) && on(x.bottom - 2) }; });
    R.wearThis = { visible: !r.missing && r.bottom <= r.vh && r.top >= 0 && r.onTop,
      detail: r.missing ? 'no "Wear this" button on Outfits' : 'button at ' + r.top + '-' + r.bottom + 'px, viewport ' + r.vh + 'px' + (r.onTop ? '' : ', covered or off screen') };
  }
  await step('Every tab opens', async () => {
    for (const t of ['closet', 'care', 'shop', 'outfits']) {
      where = 'flows-tab-' + t; await goTab(page, t);
      const ok = await page.evaluate(t => document.querySelector('nav.tabs button[data-tab="' + t + '"]').getAttribute('aria-current') === 'page'
        && [...document.querySelectorAll('section.tab')].every(s => s.hidden === (s.id !== 'tab-' + t)), t);
      assert(ok, t + ' did not become the only visible tab');
    }
    return 'outfits, closet, care, shop';
  });
  await step('Occasion change re-renders the outfits', async () => {
    where = 'flows-occasion';
    const before = await page.evaluate(() => ({ occ: S.occ, shown: (document.querySelector('#occChips [aria-pressed="true"]') || document.querySelector('#ctxBtn .co')).textContent.trim(), pieces: [...document.querySelectorAll('.fit.hero [data-swap]')].map(b => b.getAttribute('aria-label')).join('|') }));
    const target = before.occ === 'out' ? 'work' : 'out';
    await pickOcc(page, target); await settle(page);
    const after = await page.evaluate(() => ({ occ: S.occ, shown: (document.querySelector('#occChips [aria-pressed="true"]') || document.querySelector('#ctxBtn .co')).textContent.trim(), pieces: [...document.querySelectorAll('.fit.hero [data-swap]')].map(b => b.getAttribute('aria-label')).join('|') }));
    assert(after.occ === target && after.shown !== before.shown, 'occasion "' + target + '" not shown as chosen: ' + after.shown);
    assert(after.pieces && after.pieces !== before.pieces, 'hero outfit unchanged after switching ' + before.occ + ' to ' + target);
    await pickOcc(page, before.occ); await settle(page);
    return before.occ + ' to ' + target + ' and back';
  });
  await step('Piece preview, Swap and Back to suggestion', async () => {
    where = 'flows-swap'; await goTab(page, 'outfits');
    await page.click('.fit.hero [data-swap][data-slot="top"]'); await page.waitForSelector('#sheetRoot .sheet');
    const name1 = (await page.textContent('#sheetRoot .sheet h3')).trim();
    await page.click('#sheetRoot [data-pstep="1"]'); await page.waitForTimeout(150); await settle(page);
    const name2 = (await page.textContent('#sheetRoot .sheet h3')).trim();
    assert(name2 && name2 !== name1, 'Swap kept "' + name1 + '"');
    // v1.81.0: browsing only previews; "Use this piece" applies it, Undo takes it back
    await closeSheet(page);
    assert(!(await page.$('.fit.hero [data-revert]')), 'closing the preview changed the outfit');
    const use = async () => { await page.click('.fit.hero [data-swap][data-slot="top"]'); await page.waitForSelector('#sheetRoot .sheet');
      assert(await page.$eval('#sheetRoot [data-puse]', b => b.disabled), '"Use this piece" is on before browsing');
      await page.click('#sheetRoot [data-pstep="1"]'); await page.waitForTimeout(150); await page.click('#sheetRoot [data-puse]'); await settle(page); };
    await use(); assert(await page.$('.fit.hero [data-revert]'), 'no "Back to suggestion" after a swap');
    await page.click('#toastRoot [data-undo]'); await settle(page);
    assert(!(await page.$('.fit.hero [data-revert]')), 'Undo did not restore the outfit');
    await use();
    await page.click('.fit.hero [data-revert]'); await settle(page);
    assert(!(await page.$('.fit.hero [data-revert]')), '"Back to suggestion" did not restore the outfit');
    return '"' + name1 + '" swapped for "' + name2 + '", then restored';
  });
  const SHEET_A11Y = [];
  await step('Each sheet opens and closes', async () => {
    const SHEETS = [
      ['Settings', null, SETTINGS_BTN], ['Adjust', 'outfits', '.fit.hero [data-act="adjust"]'], ['Outfit diary', 'outfits', '[data-act="diary"]'],
      ['Weather', 'day', '[data-wx="edit"]:visible'], ['What I wore', 'adjust', '[data-act="logOther"]'], ['Piece preview', 'outfits', '.fit.hero [data-swap]'],
      ['Item editor', 'closet', '#closetGrid [data-edit]'], ['Closet stats', 'closet', '[data-act="stats"]'], ['Add clothes', 'closet', '#addBtn'],
      ['Your style', 'settings', '[data-act="styles"]'], ['How Wearcycle decides', 'settings', '[data-act="help"]'], ['Style palette', 'adjust', '[data-act="palettes"]'],
    ];
    const done = [];
    for (const [label, where_, sel] of SHEETS) {
      where = 'flows-sheet-' + label;
      await closeSheet(page);
      if (where_ === 'settings') await openSheetBy(page, SETTINGS_BTN);
      else if (where_ === 'adjust') { await goTab(page, 'outfits'); await openSheetBy(page, '.fit.hero [data-act="adjust"]'); }
      else if (where_ === 'day') { await goTab(page, 'outfits'); if (await page.$('#ctxBtn:visible')) await openSheetBy(page, '#ctxBtn'); }
      else if (where_) await goTab(page, where_);
      const el = await page.$(sel); assert(el, label + ': control ' + sel + ' not found');
      await el.click(); await page.waitForSelector('#sheetRoot .sheet', { timeout: 5000 });
      // Phase 12: every sheet is a named dialog that takes focus, keeps the page behind inert, has 16px fields (iOS Safari
      // zooms into smaller ones) and a 44px close button; Escape gives focus back outside the sheet.
      const f = await page.evaluate(() => { const d = document.querySelector('#sheetRoot [role=dialog]'), id = d && d.getAttribute('aria-labelledby');
        const name = id && document.getElementById(id) ? document.getElementById(id).textContent.trim() : '';
        const fields = [...d.querySelectorAll('input,select,textarea')].filter(e => e.checkVisibility && e.checkVisibility() && !['checkbox', 'radio', 'hidden', 'file', 'range'].includes(e.type));
        const x = d.querySelector('[data-close]'), xr = x && x.getBoundingClientRect();
        return { name, focus: d.contains(document.activeElement), inert: !!document.querySelector('#appRoot')?.inert,
          small: fields.filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.id || e.type), close: xr ? Math.round(Math.min(xr.width, xr.height)) : 0 }; });
      const bad = [!f.name && 'no name', !f.focus && 'focus outside', !f.inert && 'page behind not inert', f.small.length && 'fields under 16px: ' + f.small.join(' '), f.close < 44 && 'close button ' + f.close + 'px'].filter(Boolean);
      await closeSheet(page);
      const back = await page.evaluate(() => document.activeElement !== document.body && !document.activeElement.closest('#sheetRoot'));
      if (!back) bad.push('focus not returned after Escape');
      if (bad.length) SHEET_A11Y.push(label + ': ' + bad.join(', '));
      done.push(label);
    }
    await openSheetBy(page, SETTINGS_BTN);
    const x = await page.$('#sheetRoot [data-close]'); assert(x, 'Settings has no close button');
    await x.click(); await page.waitForFunction(() => !document.querySelector('#sheetRoot').innerHTML);
    return done.length + ' sheets (Escape), plus the close button';
  });
  check('Sheets: named, focus inside, 16px fields, 44px close, focus back after Escape (Phase 12)', SHEET_A11Y.length ? 'FAIL' : 'PASS', SHEET_A11Y.length ? SHEET_A11Y.slice(0, 4).join('; ') : '12 sheets');
  // Phase 13: the zoom viewer opened from the keyboard takes focus, keeps the page behind inert, has 44px controls and a
  // readable Photo / Cut-out switch, and gives focus back on Escape; a toast shows above it; the job bar never cuts its text.
  await step('Layers: zoom viewer, toast above it, job bar text (Phase 13)', async () => {
    where = 'flows-layers'; await closeSheet(page); await goTab(page, 'care');
    const pic = await page.$('#careBody .cpic.zoomable'); assert(pic, 'no zoomable picture in Care');
    await pic.focus(); await page.keyboard.press('Enter'); await page.waitForSelector('#viewRoot .viewer', { timeout: 5000 }); await page.waitForTimeout(300);
    const v = await page.evaluate(() => { const r = document.querySelector('#viewRoot'), small = [...r.querySelectorAll('button,input')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.height < 44; }).map(e => e.getAttribute('aria-label') || e.textContent.trim());
      const lum = c => { const m = c.match(/[\d.]+/g).map(Number).slice(0, 3).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * m[0] + .7152 * m[1] + .0722 * m[2]; };
      const bgOf = e => { let n = e; while (n) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; n = n.parentElement; } return 'rgb(255,255,255)'; };
      const seg = [...r.querySelectorAll('[data-vmode]')].map(b => { const a = lum(getComputedStyle(b).color), c = lum(bgOf(b)); return (Math.max(a, c) + .05) / (Math.min(a, c) + .05); });
      return { focus: r.contains(document.activeElement), inert: !!document.querySelector('#appRoot').inert, small, seg: seg.length ? Math.min(...seg) : null }; });
    await page.evaluate(() => toast('Layer check')); await page.waitForTimeout(250);
    const toastOn = await page.evaluate(() => { const t = document.querySelector('#toastRoot .toast'); if (!t) return false; const b = t.getBoundingClientRect(); return t.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); });
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    const back = await page.evaluate(() => !document.querySelector('#viewRoot').innerHTML && !!document.activeElement.closest('.cpic') && !document.querySelector('#appRoot').inert);
    if (v.seg == null) { // the switch shows only for a piece with both a photo and a cut-out: open one of those
      await page.evaluate(() => { const it = allItems().find(i => i.photo && i.cut); if (it) openViewer(it.id); }); await page.waitForTimeout(500);
      v.seg = await page.evaluate(() => { const r = document.querySelector('#viewRoot'); const lum = c => { const m = c.match(/[\d.]+/g).map(Number).slice(0, 3).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * m[0] + .7152 * m[1] + .0722 * m[2]; };
        const bgOf = e => { let n = e; while (n) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; n = n.parentElement; } return 'rgb(255,255,255)'; };
        const seg = [...r.querySelectorAll('[data-vmode]')].map(b => { const a = lum(getComputedStyle(b).color), c = lum(bgOf(b)); return (Math.max(a, c) + .05) / (Math.min(a, c) + .05); });
        return seg.length ? Math.min(...seg) : null; });
      await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    await page.evaluate(() => { document.querySelector('#toastRoot').innerHTML = ''; job('Adding 12 of 40 · Reading the photo · Making the cut-out · Saving to your closet', 30); }); await page.waitForTimeout(150);
    const jobCut = await page.evaluate(() => { const t = document.querySelector('.jobbar .jt'); return t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1; });
    await page.evaluate(() => job(''));
    const bad = [!v.focus && 'viewer focus outside', !v.inert && 'page behind the viewer not inert', v.small.length && 'viewer controls under 44px: ' + v.small.join(', '), v.seg != null && v.seg < 4.5 && 'Photo / Cut-out ' + v.seg.toFixed(2) + ':1',
      !toastOn && 'toast hidden under the viewer', !back && 'focus not back on the picture after Escape', jobCut && 'job bar text cut'].filter(Boolean);
    assert(!bad.length, bad.join('; '));
    return 'viewer focus, inert page, 44px controls, switch ' + (v.seg ? v.seg.toFixed(1) + ':1' : 'n/a') + ', toast above, focus back; job text whole';
  });
  await step('Theme switches (Settings, Appearance)', async () => {
    where = 'flows-theme'; await closeSheet(page); await openSheetBy(page, SETTINGS_BTN);
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.click('[data-theme-set="dark"]'); await page.waitForTimeout(50);
    const dark = await bg(); assert(dark === 'rgb(18, 22, 30)', 'dark background is ' + dark);
    await page.click('[data-theme-set="light"]'); await page.waitForTimeout(50);
    const light = await bg(); assert(light === 'rgb(246, 244, 241)', 'light background is ' + light);
    await closeSheet(page); return 'dark ' + dark + ', light ' + light;
  });
  await step('Language switches (Settings, Language)', async () => {
    where = 'flows-language'; await closeSheet(page); await openSheetBy(page, SETTINGS_BTN);
    await Promise.all([page.waitForEvent('load'), page.selectOption('#langSel', 'fr')]); await waitApp(page);
    const fr = await page.evaluate(() => ({ lang: document.documentElement.lang, tab: document.querySelector('nav.tabs button[data-tab="outfits"]').textContent.trim() }));
    assert(fr.lang === 'fr' && fr.tab !== 'Outfits', 'French not applied (' + JSON.stringify(fr) + ')');
    await openSheetBy(page, SETTINGS_BTN);
    await Promise.all([page.waitForEvent('load'), page.selectOption('#langSel', 'en')]); await waitApp(page);
    const en = await page.evaluate(() => document.querySelector('nav.tabs button[data-tab="outfits"]').textContent.trim());
    assert(en === 'Outfits', 'English not restored (' + en + ')');
    return 'fr "' + fr.tab + '", back to en';
  });
  await ctx.close();
}

/* ---------- static checks ---------- */
function versionCheck() {
  const app = (readFileSync(path.join(REPO, 'app.js'), 'utf8').match(/const APP_VERSION='([^']+)'/) || [])[1];
  const sw = readFileSync(path.join(REPO, 'sw.js'), 'utf8'); const v = (sw.match(/const VERSION = 'wearcycle-v([^']+)'/) || [])[1];
  const shell = [...(sw.match(/const SHELL = \[([\s\S]*?)\];/) || [, ''])[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
  const missing = shell.filter(f => !existsSync(path.join(REPO, f)));
  if (!app || !v || app !== v) return check('APP_VERSION equals the sw.js VERSION', 'FAIL', 'app.js ' + app + ', sw.js ' + v);
  check('APP_VERSION equals the sw.js VERSION', 'PASS', app);
  check('sw.js is non-empty and every shell file exists', missing.length || !shell.length ? 'FAIL' : 'PASS', missing.length ? 'missing: ' + missing.join(', ') : shell.length + ' files');
}
// Colors outside styles.css (DESIGN.md, the Colors Outside CSS Rule): every copy must equal the tokens.
function colorsCheck() {
  const css = readFileSync(path.join(REPO, 'styles.css'), 'utf8'), rd = f => readFileSync(path.join(REPO, f), 'utf8');
  const block = sel => { const i = css.indexOf(sel); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)); };
  const tok = (b, n) => (b.match(new RegExp('--' + n + ':\\s*(#[0-9a-fA-F]{3,8})')) || [])[1]?.toLowerCase();
  const L = block(':root{'), D = block(':root[data-theme="dark"]'), bad = [];
  const want = (where, got, exp) => { if (String(got).toLowerCase() !== String(exp).toLowerCase()) bad.push(where + ' ' + got + ', tokens ' + exp); };
  if (!tok(L, 'bg') || !tok(D, 'bg')) bad.push('tokens not found in styles.css');
  const metas = f => [...rd(f).matchAll(/name="theme-color" content="(#[0-9a-fA-F]+)" media="\(prefers-color-scheme: (light|dark)\)"/g)].map(m => [m[2], m[1]]);
  for (const f of ['index.html', 'privacy.html', 'whats-new.html']) { const m = metas(f); if (m.length !== 2) bad.push(f + ': ' + m.length + ' theme-color metas');
    for (const [k, v] of m) want(f + ' meta ' + k, v, tok(k === 'light' ? L : D, 'bg')); }
  for (const f of ['theme.js', 'app.js']) { const m = rd(f).match(/dark'?\?'(#[0-9a-fA-F]{6})':'(#[0-9a-fA-F]{6})'/); if (!m) bad.push(f + ': theme colors not found'); else { want(f + ' dark', m[1], tok(D, 'bg')); want(f + ' light', m[2], tok(L, 'bg')); } }
  const man = JSON.parse(rd('manifest.webmanifest')); want('manifest theme_color', man.theme_color, tok(L, 'ink')); want('manifest background_color', man.background_color, tok(L, 'ink'));
  for (const f of ['privacy.html', 'whats-new.html']) { const s = rd(f), lt = s.slice(s.indexOf(':root{'), s.indexOf('}', s.indexOf(':root{'))), dk = s.slice(s.indexOf(':root[data-theme="dark"]{'), s.indexOf('}', s.indexOf(':root[data-theme="dark"]{')));
    for (const n of ['bg', 'ink', 'muted', 'line']) { want(f + ' --' + n, tok(lt, n), tok(L, n)); want(f + ' dark --' + n, tok(dk, n), tok(D, n)); } }
  const sh = (rd('app.js').match(/const SHARE=\{([^}]*)\}/) || [])[1] || ''; const val = n => (sh.match(new RegExp('\\b' + n + ":'(#[0-9a-fA-F]{6})'")) || [])[1];
  for (const [k, n, b] of [['bg', 'bg', L], ['ink', 'ink', L], ['muted', 'muted', L], ['onInk', 'bg', L], ['mutedOnInk', 'muted', D], ['c1', 'canvas-1', L], ['c2', 'canvas-2', L]]) want('share image ' + k, val(k), tok(b, n));
  check('Colors outside styles.css match the tokens', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.slice(0, 5).join('; ') : "theme-color metas (3 pages), theme.js, app.js, manifest, privacy and What's new, share image");
}
// Detector warnings on added views reviewed one by one in Phase 15 (owner: "Mark the 11 warnings reviewed"); a warning
// that matches no line here still goes to review.
const DETECTOR_REVIEWED = [
  // 9 sheets: the detector reads the bottom padding calc(20px + env(safe-area-inset-bottom)) as 0; copies with a plain 20px
  // gave no warning (Adjust, Condition check, Diary, Help, Inspiration, Inspiration result, Language, Reminders, What I wore)
  { rule: 'cramped-padding', file: /^sheet-[a-z-]+\.html$/, snippet: /"sheet": children flush against bg on bottom/ },
  // grouped lists: each row is 48px with its text centred (14px inset), touching the box's border by design
  { rule: 'cramped-padding', file: /^sheet-language\.html$/, snippet: /"langlist": children flush/ },
  { rule: 'cramped-padding', file: /^sheet-share-list\.html$/, snippet: /"wlmeas": children flush/ },
  // Shop section pages (v1.73.0): the 44px Back button sits beside the section title in one row, not above it (measured
  // 2026-11-26 at 360 and 390px in fr, en and ja: button top 188px, title top 200px, the button left of the title).
  // The detector's static copy has no layout, so it reads the button before the h3 as an icon tile above it.
  { rule: 'icon-tile-stack', file: /^shop-(buy|occ|coming|style|ideas)\.html$/, snippet: /^44x44px icon tile above h3 "/ },
];
function detector() {
  const run = targets => {
    const r = spawnSync('npx', ['--yes', 'impeccable@4.5.2', 'detect', '--json', ...targets], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20,
      env: { ...process.env, DO_NOT_TRACK: '1', IMPECCABLE_NO_TELEMETRY: '1', IMPECCABLE_NO_UPDATE_CHECK: '1' } });
    if (r.status !== 0 && r.status !== 2) throw new Error('detector exit ' + r.status + ': ' + (r.stderr || '').slice(0, 200));
    return JSON.parse(r.stdout || '[]');
  };
  // Warnings and advisories are kept apart: only warnings gate a release (an advisory has advisory: true).
  const sum = list => {
    const rules = only => { const by = {}; for (const f of list) if (!!f.advisory === only) by[f.antipattern] = (by[f.antipattern] || 0) + 1; return by; };
    return { warnings: list.filter(f => !f.advisory).length, advisories: list.filter(f => f.advisory).length,
      warningsByRule: rules(false), advisoriesByRule: rules(true),
      findings: list.map(({ antipattern, severity, advisory, file, line, snippet }) =>
        ({ antipattern, severity, advisory: !!advisory, file: (f => path.relative(f.startsWith(A.out) ? A.out : REPO, f))(path.resolve(REPO, file || '')), line, snippet: String(snippet || '').slice(0, 200) })) }; };
  const res = {};
  // The unrendered shell: its [hidden] marks the state before the app runs (the sign-in gate and the app are both
  // hidden there, and one of them always shows), so nothing is removed from it.
  res.static = sum(run(['index.html', 'styles.css']));
  const snapDir = path.join(A.out, 'snapshots'), snaps = existsSync(snapDir) ? readdirSync(snapDir).filter(f => f.endsWith('.html')).map(f => path.join(snapDir, f)) : [];
  if (snaps.length) {
    res.snapshots = sum(run(snaps)); // the HTML only: styles.css is linked from it, not scanned twice
    res.snapshots.hiddenElementsExcluded = { ...R.snapHidden }; // per view: hidden elements removed before the scan
  }
  writeFileSync(path.join(A.out, 'detector.json'), JSON.stringify(res, null, 1));
  return res;
}
async function compareTo(folder) {
  const shots = path.join(A.out, 'screens'), base = path.resolve(folder), diffDir = path.join(A.out, 'diff'); mkdirSync(diffDir, { recursive: true });
  const baseShots = existsSync(path.join(base, 'screens')) ? path.join(base, 'screens') : base;
  const baseSummary = path.join(base, 'summary.json');
  const name = 'Pixel diff' + (A.exact ? ' (exact)' : '') + ' against ' + folder;
  R.compare = { folder, mode: A.exact ? 'exact' : 'pixelmatch 0.1', rows: [] };
  if (existsSync(baseSummary)) { // screenshots at different scales differ in size everywhere: say why instead
    const bs = JSON.parse(readFileSync(baseSummary, 'utf8')), o = bs.options || {};
    const diff = ['cssPixels', 'fullPage'].filter(k => !!o[k] !== !!A[k]);
    if (diff.length) {
      check(name, 'FAIL', 'capture options differ from the baseline: ' + diff.map(k => '--' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()) + (o[k] ? ' (baseline has it)' : ' (baseline lacks it)')).join(', '));
      return [];
    }
    if (A.exact) { // same browser build and raster mode, or anti-aliasing noise shows up as changes
      const r = bs.render || {}, why = [];
      if (r.browser !== R.render.browser) why.push('browser ' + (r.browser || 'not recorded') + ' vs ' + R.render.browser);
      if (JSON.stringify(r.args || null) !== JSON.stringify(R.render.args)) why.push('launch flags ' + JSON.stringify(r.args || 'not recorded') + ' vs ' + JSON.stringify(R.render.args));
      if (why.length) { check(name, 'FAIL', 'the before run was captured differently (' + why.join('; ') + '): capture a new before with this script'); return []; }
    }
  } else if (A.exact) { check(name, 'FAIL', 'no summary.json in ' + folder + ': --exact needs a before captured by this script'); return []; }
  const rows = R.compare.rows; let changed = 0, missing = 0;
  for (const f of readdirSync(shots).filter(f => f.endsWith('.png')).sort()) {
    const bf = path.join(baseShots, f); if (!existsSync(bf)) { missing++; rows.push({ file: f, note: 'not in the before run' }); continue; }
    const a = PNG.sync.read(readFileSync(path.join(shots, f))), b = PNG.sync.read(readFileSync(bf));
    if (a.width !== b.width || a.height !== b.height) { changed++; rows.push({ file: f, note: 'size ' + a.width + 'x' + a.height + ' vs ' + b.width + 'x' + b.height }); continue; }
    const d = new PNG({ width: a.width, height: a.height });
    if (!A.exact) {
      const n = pixelmatch(a.data, b.data, d.data, a.width, a.height, { threshold: 0.1 });
      if (n) { changed++; rows.push({ file: f, pixels: n }); writeFileSync(path.join(diffDir, f), PNG.sync.write(d)); }
      continue;
    }
    // exact: every pixel whose color differs; the mask shows them red over a faded copy of this run
    let n = 0, max = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const dl = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3]));
      if (dl) { n++; max = Math.max(max, dl); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        d.data[i] = 255; d.data[i + 1] = 0; d.data[i + 2] = 0; d.data[i + 3] = 255; }
      else { const g = Math.round(255 - (255 - (a.data[i] * .3 + a.data[i + 1] * .59 + a.data[i + 2] * .11)) * .15); d.data[i] = d.data[i + 1] = d.data[i + 2] = g; d.data[i + 3] = 255; }
    }
    if (n) { changed++; rows.push({ file: f, pixels: n, maxDelta: max, box: [x0, y0, x1, y1] }); writeFileSync(path.join(diffDir, f), PNG.sync.write(d)); }
  }
  const line = r => r.file + ': ' + (r.note || r.pixels + ' px' + (r.maxDelta ? ' (up to ' + r.maxDelta + ' levels, box ' + r.box.join(',') + ')' : ''));
  check(name, changed || missing ? 'FAIL' : 'PASS', changed || missing ? changed + ' changed, ' + missing + ' new: ' + rows.slice(0, 6).map(line).join('; ') + (rows.length > 6 ? '; ... (summary.md lists all)' : '') : 'all screenshots identical');
  return rows;
}

/* ---------- quality gates ---------- */
function totals(keep = () => true) {
  const caps = R.captures.filter(c => !c.na && !c.error && keep(c));
  return {
    axeSerious: caps.reduce((n, c) => n + (c.axe || []).reduce((m, v) => m + v.nodes, 0), 0),
    englishLeft: caps.reduce((n, c) => n + (c.english || []).length, 0),
    textOverflow: caps.reduce((n, c) => n + c.spilling.length + c.truncated.length, 0),
    userNamesCut: caps.reduce((n, c) => n + (c.userTruncated || []).length, 0),
  };
}
function gate(name, value, baseValue, strictZero, note) {
  if (baseValue != null) return check(name, value <= baseValue ? 'PASS' : 'FAIL', value + ' (baseline ' + baseValue + ')' + (note || ''));
  if (strictZero && A.strict) return check(name, value === 0 ? 'PASS' : 'FAIL', String(value));
  check(name, value === 0 ? 'PASS' : 'REVIEW', value + (value ? ' (no baseline yet: recorded for Phase 4)' : ''));
}

/* ---------- main ---------- */
async function main() {
  rmSync(A.out, { recursive: true, force: true });
  mkdirSync(path.join(A.out, 'screens'), { recursive: true }); mkdirSync(path.join(A.out, 'snapshots'), { recursive: true });
  for (const f of ['styles.css', 'fonts', 'icons']) cpSync(path.join(REPO, f), path.join(A.out, 'snapshots', f), { recursive: true }); // assets the snapshots link to
  ({ playwright: PW, '@axe-core/playwright': AxeBuilder, pngjs: PNG, pixelmatch } = await loadDeps());
  AxeBuilder = AxeBuilder.default || AxeBuilder.AxeBuilder || AxeBuilder; PNG = PNG.PNG || PNG; pixelmatch = pixelmatch.default || pixelmatch;
  const started = Date.now();
  console.log('Wearcycle check' + (A.worstCase ? ' (worst case)' : '') + '. Output: ' + A.out);
  versionCheck(); colorsCheck();
  const server = await startServer();
  let browser;
  try { browser = await PW.chromium.launch({ args: CHROMIUM_ARGS }); } catch (e) { server.stop(); throw e; } // else the local server keeps the run alive
  let camBrowser = null; // only the camera views run with the fake capture device, so the other screenshots keep their launch flags
  if (groups.includes('camera') && !A.worstCase) camBrowser = await PW.chromium.launch({ args: [...CHROMIUM_ARGS, ...fakeCameraArgs()] });
  R.render = { browser: 'chromium ' + browser.version(), args: CHROMIUM_ARGS };
  try {
    const data = scenario(null);
    const state = await signIn(browser, server.base, data);
    check('Sign-in', 'PASS', R.auth.mode + ': ' + R.auth.reason);
    if (!A.worstCase) {
      await flows(browser, server.base, state, data);
      await workerSame(browser, server.base, state);
      await headerFit(browser, server.base, state);
      await actions(browser, server.base, state);
      if (!A.noSpeed) await speed(browser, server.base, state);
      if (views.includes('outfits') && !A.quick) { await wearSizes(browser, server.base, state, data); await busyMorning(browser, server.base, state, data); }
      const sets = [];
      for (const dev of devices) for (const theme of THEMES) sets.push({ dev, theme, lang: 'en' });
      if (devices.includes(DEV['phone-360'])) for (const lang of ['fr', 'ja']) sets.push({ dev: DEV['phone-360'], theme: 'light', lang });
      for (const s of sets) {
        const tag = s.dev.id + '-' + s.theme + '-' + s.lang;
        console.log('capture ' + tag);
        await captureSet(browser, server.base, state, { ...s, data, tag, runAxe: true, snapshots: s.dev.id === 'phone-390' && s.theme === 'light' });
        await captureAdded(browser, camBrowser, server.base, state, { ...s, tag, runAxe: true, snapshots: s.dev.id === 'phone-390' && s.theme === 'light' });
      }
      if (groups.includes('share')) await captureShare(browser, server.base, state);
    } else {
      if (groups.includes('share')) await shareWorst(browser, server.base, state);
      const plan = [['long', ['en', 'fr']], ['empty', ['en']], ['many', ['en']], ['care', ['en', 'fr']], ['calm', ['en']]];
      for (const [name, langs] of plan) {
        const d = scenario(name);
        for (const dev of devices.filter(d_ => ['phone-360', 'win-1366'].includes(d_.id))) for (const lang of langs) {
          const tag = 'wc-' + name + '-' + dev.id + '-' + lang; console.log('capture ' + tag);
          await captureSet(browser, server.base, state, { dev, theme: 'light', lang, data: d, tag, runAxe: false, snapshots: false });
          if (name === 'long') await captureAdded(browser, null, server.base, state, { dev, theme: 'light', lang, tag, runAxe: false, snapshots: false, only: ['sheets', 'layers'], longNames: true });
          if (name === 'empty') await captureAdded(browser, null, server.base, state, { dev, theme: 'light', lang, tag, runAxe: false, snapshots: false, only: ['sheets'], sheetData: 'empty' }); // Phase 15 step 0
        }
      }
    }
  } finally { await browser.close(); if (camBrowser) await camBrowser.close(); server.stop(); }

  const caps = R.captures.filter(c => !c.na);
  const errs = caps.filter(c => c.error);
  check('Every view captured', errs.length ? 'FAIL' : 'PASS', errs.length ? errs.map(c => c.name + ': ' + c.error).slice(0, 4).join('; ') : caps.length + ' screenshots' + (R.captures.length - caps.length ? ', ' + (R.captures.length - caps.length) + ' not applicable' : ''));
  const unsettled = caps.filter(c => c.cutsPending);
  check('Cut-outs loaded before each screenshot', unsettled.length ? 'REVIEW' : 'PASS', unsettled.length ? unsettled.map(c => c.name + ' (' + c.cutsPending + ')').slice(0, 5).join('; ') + ': these screenshots may differ between runs' : 'all views');
  const wide = caps.filter(c => c.overflowX > 1);
  check('No horizontal overflow', wide.length ? 'FAIL' : 'PASS', wide.length ? wide.map(c => c.name + ' +' + c.overflowX + 'px ' + c.wide.slice(0, 2).join(' ')).slice(0, 5).join('; ') : 'all views');
  check('No console errors', R.console.length ? 'FAIL' : 'PASS', R.console.length ? R.console.slice(0, 4).map(c => c.where + ': ' + c.text).join(' | ') : '');
  check('Network stays local (Supabase, Open-Meteo stubbed)', R.unexpectedHosts.size ? 'FAIL' : 'PASS', R.unexpectedHosts.size ? 'blocked: ' + [...R.unexpectedHosts].join(', ') : R.writes.length + ' writes and ' + R.functions.length + ' function calls answered locally');
  speedChecks();
  if (R.installBanner) { const bad = R.installBanner.filter(x => x.onOutfits);
    check('Install prompt: on Closet, not above the outfit', bad.length ? 'FAIL' : 'PASS', bad.length ? 'on Outfits in ' + bad.map(x => x.view).slice(0, 4).join(', ') : R.installBanner.length + ' views'); }
  if (R.offlineLoads) check('Offline banner: loads refused while offline (expected)', 'INFO', R.offlineLoads.length + ': ' + [...new Set(R.offlineLoads.map(x => x.split(' ').slice(1).join(' ')))].slice(0, 4).join(', '));
  { const b = caps.filter(c => /^banner-/.test(c.view) && c.wear && ['phone-360', 'phone-390'].includes(c.device)), hid = b.filter(c => !c.wear.visible);
    // Gates since Phase 15, which moved the install prompt (found by this check) off Outfits.
    if (b.length) check('Banners on Outfits: Wear this still in the first screen on phones', hid.length ? 'FAIL' : 'PASS', hid.length ? hid.map(c => c.name + ' ' + c.wear.top + '-' + c.wear.bottom + ' of ' + c.wear.vh).slice(0, 4).join('; ') : b.length + ' views'); }
  let base = null, baseDevices = null;
  if (A.baseline) { const bs = JSON.parse(readFileSync(path.resolve(A.baseline), 'utf8')); base = bs.totals || null; baseDevices = new Set((bs.captures || []).map(c => c.device)); }
  const T = totals();
  // Gate against the baseline only on the devices it has: a device added later (phone-land, Phase 7) has nothing to
  // compare with. The summary keeps the totals over every device.
  const later = baseDevices ? [...new Set(R.captures.map(c => c.device))].filter(d => !baseDevices.has(d)) : [];
  // The views added in Phase 14 step 0 have their own lines below: the baseline does not have them.
  const oldView = c => VIEWS.includes(c.view), T0 = totals(oldView), TA = totals(c => !oldView(c));
  const G = later.length ? totals(c => oldView(c) && baseDevices.has(c.device)) : T0;
  const gnote = k => later.length ? '; ' + later.join(', ') + ' not in the baseline, all devices ' + T0[k] : '';
  if (!A.worstCase) {
    T.wearThisVisible = R.wearThis ? R.wearThis.visible : null;
    if (R.wearThis) {
      // Required since Phase 8 (v1.53.0): Outfits is built for it (docs/design/SCREENS.md, Outfits).
      check('"Wear this" visible at 390x844 without scrolling', R.wearThis.visible ? 'PASS' : 'FAIL', R.wearThis.detail);
    }
    if (!A.noAxe) gate('axe-core: no serious or critical issues', G.axeSerious, base && base.axeSerious, true, gnote('axeSerious'));
    gate('No English left in French and Japanese', G.englishLeft, base && base.englishLeft, true, gnote('englishLeft'));
  }
  gate('No app text cut off or spilling (all languages)', G.textOverflow, base && base.textOverflow, false, gnote('textOverflow'));
  { const all = R.captures.filter(c => !c.na && !c.error), raw = all.filter(c => (c.colorKeys || []).length);
    check('Color names shown as words, not keys (' + RAW_COLORS.join(', ') + ')', raw.length ? 'FAIL' : 'PASS', raw.length ? raw.length + ' views: ' + raw.slice(0, 4).map(c => c.view + ' ' + c.colorKeys[0]).join('; ') : all.length + ' views'); }
  if (R.captures.some(c => !oldView(c))) { // no baseline for these: anything found shows as REVIEW, with where in summary.md
    const where = f => [...new Set(caps.filter(c => !oldView(c) && f(c)).map(c => c.view))].slice(0, 8).join(', ');
    if (!A.noAxe && !A.worstCase) gate('Added views: axe-core, serious or critical nodes', TA.axeSerious, null, false, '');
    if (!A.noAxe && !A.worstCase && TA.axeSerious) check('Added views with axe-core findings', 'INFO', where(c => (c.axe || []).length));
    if (!A.worstCase) gate('Added views: English left in French and Japanese', TA.englishLeft, null, false, '');
    if (TA.englishLeft) check('Added views with English left', 'INFO', where(c => (c.english || []).length));
    gate('Added views: app text cut off or spilling', TA.textOverflow, null, false, '');
    if (TA.textOverflow) check('Added views with text cut or spilling', 'INFO', where(c => (c.spilling || []).length + (c.truncated || []).length));
    check('Added views', 'INFO', caps.filter(c => !oldView(c)).length + ' first screens; below the first screen, all views: ' + caps.reduce((n, c) => n + (c.rest || 0), 0) + ' more');
  }
  if (R.shareWorst) {
    const bad = R.shareWorst.filter(x => x.error || x.off.length || x.low.length || x.overlap.length || x.minPic < 70);
    check('Share image, worst case: stays inside the picture, no overlapping lines, pictures at least 70px', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.slice(0, 4).map(x => x.name + ' ' + (x.error || JSON.stringify({ off: x.off, low: x.low, overlap: x.overlap, minPic: x.minPic }))).join('; ') : R.shareWorst.length + ' images; smallest picture ' + Math.min(...R.shareWorst.map(x => x.minPic)) + 'px');
    const split = R.shareWorst.filter(x => (x.midWord || []).length), off = R.shareWorst.filter(x => Math.abs(x.above - x.below) > 2 && x.below > 2);
    check('Share image, worst case: a word broken inside has a hyphen (scripts with spaces)', split.length ? 'FAIL' : 'PASS', split.length ? split.slice(0, 4).map(x => x.name + ' ' + x.midWord.slice(0, 2).join(', ')).join('; ') : '');
    check('Share image, worst case: room left over is shared above and below the outfit', off.length ? 'FAIL' : 'PASS', off.length ? off.slice(0, 4).map(x => x.name + ' above ' + x.above + ', below ' + x.below).join('; ') : 'largest band ' + Math.max(...R.shareWorst.map(x => Math.max(x.above, x.below))) + 'px');
    { const own = R.shareWorst.filter(x => /^[a-z]+-owner-/.test(x.name)), cut = own.filter(x => (x.cut || []).length || (x.inWord || []).length);
      check("Share image, worst case: the owner's outfits keep every name whole (4 lines), no word broken inside (Phase 15)", cut.length || !own.length ? 'FAIL' : 'PASS', cut.length ? cut.slice(0, 4).map(x => x.name + ' ' + JSON.stringify((x.cut || []).concat(x.inWord || []).slice(0, 3))).join('; ') : own.length + ' images'); }
    { const raw = R.shareWorst.filter(x => (x.rawColor || []).length), lb = R.shareWorst.find(x => x.name === 'en-owner-2026-11-07b');
      check('Share image, worst case: color names as words ("light blue")', raw.length || !lb || !lb.lightBlue ? 'FAIL' : 'PASS', raw.length ? raw.slice(0, 4).map(x => x.name + ' "' + x.rawColor[0] + '"').join('; ') : lb && lb.lightBlue ? 'en-owner-2026-11-07b says light blue' : 'en-owner-2026-11-07b: light blue not drawn'); }
    check('Share image: a failure says so', R.shareFail === 'Could not make the image.' ? 'PASS' : 'FAIL', R.shareFail);
  }
  { const rows = (R.share || []).concat(R.shareWorst || []).filter(x => x.minPx != null && isFinite(x.minPx)), wish = (R.wishPic || []).filter(x => x.minPx != null);
    if (rows.length || wish.length) { // Phase 15: the owner's 12px rule and his picture's names in grey
      const small = rows.filter(x => x.small.length), wsmall = wish.filter(x => x.minPx < SHARE_MIN_PX), low = rows.filter(x => x.lowContrast.length), grey = rows.filter(x => x.notInk.length);
      check('Share pictures: every text ' + SHARE_MIN_PX + 'px or more of 1080 (12px seen 360px wide)', small.length || wsmall.length ? 'FAIL' : 'PASS', small.length || wsmall.length ? small.slice(0, 3).map(x => x.name + ' ' + x.small.slice(0, 2).join(', ')).concat(wsmall.map(x => 'wish list ' + x.lang + ' ' + x.minPx + 'px')).slice(0, 4).join('; ')
        : rows.length + ' outfit pictures from ' + Math.min(...rows.map(x => x.minPx)) + 'px' + (wish.length ? ', ' + wish.length + ' wish-list pictures from ' + Math.min(...wish.map(x => x.minPx)) + 'px' : ''));
      const marks = rows.map(x => x.mark).filter(x => x != null);
      check('Share pictures: text 4.5:1 or more against what is behind it, from the pixels', low.length ? 'FAIL' : 'PASS', low.length ? low.slice(0, 4).map(x => x.name + ' ' + x.lowContrast.slice(0, 2).join(', ')).join('; ') : rows.length + ' pictures' + (marks.length ? '; the wordmark ' + Math.min(...marks) + ':1 or more' : ''));
      check('Share pictures: piece names in ink', grey.length ? 'FAIL' : 'PASS', grey.length ? grey.slice(0, 4).map(x => x.name + ' ' + x.notInk.slice(0, 2).join(', ')).join('; ') : rows.length + ' pictures'); } }
  if (R.wishPic) { const bad = R.wishPic.filter(x => x.error || (x.over || []).length);
    check('Wish-list picture: drawn in every language, text inside', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.map(x => x.lang + ' ' + (x.error || 'off the picture: ' + x.over.slice(0, 2).join(' / '))).join('; ') : R.wishPic.length + ' pictures ' + R.wishPic[0].size + ', ' + R.wishPic.map(x => x.lines).join('/') + ' lines; smallest text ' + Math.min(...R.wishPic.map(x => x.minPx)) + 'px of ' + R.wishPic[0].size.split('x')[0]); }
  if (R.shareSent) {
    const bad = R.shareSent.filter(x => x.keys.join() !== 'files,title' || x.files.length !== 1 || !/^image\/png wearcycle-outfit\.png$/.test(x.files[0]) || !x.title);
    check('Share image: the share menu gets the picture and its title, no message', bad.length || !R.shareSent.length ? 'FAIL' : 'PASS', bad.length ? bad.map(x => x.lang + ' ' + JSON.stringify({ keys: x.keys, title: x.title, files: x.files })).slice(0, 4).join('; ') : R.shareSent.length + ' languages: ' + R.shareSent.map(x => x.lang + ' "' + x.title + '"').join(', '));
  }
  if (R.share) {
    const over = R.share.filter(x => x.over.length), saved = R.share.filter(x => x.file);
    check('Share image: drawn in every language and occasion', R.share.some(x => x.error) ? 'FAIL' : 'PASS', R.share.length + ' images, ' + saved.length + ' saved; ' + R.share.filter(x => x.error).map(x => x.name + ' ' + x.error).slice(0, 3).join('; '));
    { const pics = R.share.flatMap(x => x.pics || []), top = Math.min(...R.share.map(x => x.top ?? 9999));
      check('Share image: pictures and first line', 'INFO', pics.length + ' pictures, ' + pics.filter(k => k > 1.1).length + ' drawn larger than 1.1x their file (up to ' + Math.max(0, ...pics) + 'x); highest text starts at ' + top + 'px (social apps cover about the top 269px)'); }
    { const eng = R.share.filter(x => (x.english || []).length); check('Share image: no English left in other languages', eng.length ? 'REVIEW' : 'PASS', eng.length ? eng.length + ': ' + eng.slice(0, 4).map(x => x.name + ' "' + x.english[0].slice(0, 40) + '"').join('; ') : 'every kind, occasion and palette line translated');
      const high = R.share.filter(x => x.top < 269); check('Share image: text starts below the area social apps cover (269px)', high.length ? 'FAIL' : 'PASS', high.length ? high.length + ' images, highest ' + Math.min(...high.map(x => x.top)) + 'px' : ''); }
    { const raw = R.share.filter(x => (x.rawColor || []).length); check('Share image: color names as words, not keys', raw.length ? 'FAIL' : 'PASS', raw.length ? raw.length + ' images: ' + raw.slice(0, 4).map(x => x.name + ' "' + x.rawColor[0] + '"').join('; ') : R.share.length + ' images'); }
    check('Share image: all text inside the picture', over.length ? 'FAIL' : 'PASS', over.length ? over.length + ' of ' + R.share.length + ': ' + over.slice(0, 4).map(x => x.name + ' "' + x.over[0].s.slice(0, 40) + '" +' + x.over[0].by + 'px').join('; ') : R.share.length + ' images');
  }
  check('Piece names cut with an ellipsis', 'INFO', T.userNamesCut + ' (user-typed names may be truncated; listed per view in summary.json)');
  if (R.wearSizes) {
    const req = R.wearSizes.filter(x => x.required), miss = req.filter(x => !x.visible), at = x => x.missing ? 'no button' : x.top + '-' + x.bottom + ' of ' + x.vh;
    T.wearThisSizes = req.length - miss.length + ' of ' + req.length;
    check('"Wear this" visible without scrolling at the ' + req.length + ' sizes in SCREENS.md', miss.length ? 'FAIL' : 'PASS',
      T.wearThisSizes + (miss.length ? '; not at ' + miss.map(x => x.size + ' (' + at(x) + ')').join(', ') : ''));
    check('"Wear this" on phones turned sideways', 'INFO', R.wearSizes.filter(x => !x.required).map(x => x.size + ' ' + (x.visible ? 'visible (' + at(x) + ')' : at(x))).join('; '));
  }
  if (R.busy && R.busy.length) {
    const at = x => x.missing ? 'no button' : (x.visible ? 'visible ' : 'not visible ') + x.top + '-' + x.bottom + ' of ' + x.vh;
    const off = R.busy.filter(x => !x.busy), req = R.busy.filter(x => x.required), miss = req.filter(x => !x.visible);
    check('Busy morning reached (two holidays, the holiday bar, a laundry reminder)', off.length ? 'FAIL' : 'PASS',
      off.length ? off.map(x => x.size + ' ' + JSON.stringify(x.state)).join('; ') : R.busy.length + ' sizes at ' + CLOSET.busyMorning);
    check('"Wear this" visible on a busy morning at ' + req.map(x => x.size).join(' and '), miss.length || off.length ? 'FAIL' : 'PASS', req.map(x => x.size + ' ' + at(x)).join('; '));
    check('"Wear this" on a busy morning, other sizes', 'INFO', R.busy.filter(x => !x.required).map(x => x.size + ' ' + at(x)).join('; '));
  }
  const first = caps.filter(c => c.theme === 'light' && c.lang === 'en');
  const picLine = c => c.device + ' ' + c.pictures.upscaled + ' of ' + c.pictures.shown + (c.pictures.upscaled ? ' (up to ' + c.pictures.worst + 'x)' : '');
  const pics = first.filter(c => c.view === 'outfits' && c.pictures);
  if (pics.length) check('Outfits: pictures drawn larger than their file (first screen)', 'INFO', pics.map(picLine).join('; '));
  for (const v of ['closet', 'preview', 'editor']) { const pv = first.filter(c => c.view === v && c.pictures); // Phase 9: Closet and the garment sheets
    if (pv.length) check(v[0].toUpperCase() + v.slice(1) + ': pictures drawn larger than their file (first screen)', 'INFO', pv.map(picLine).join('; ')); }
  const devs = [...new Set(first.filter(c => c.img).map(c => c.device))];
  if (devs.length) check('Image bytes per screen (fixture images, first open)', 'INFO', devs.map(d => d + ' ' + ['outfits', 'closet', 'care', 'shop'].map(v => { const c = first.find(x => x.device === d && x.view === v && x.img); return c ? v + ' ' + c.img.kb + ' KB/' + c.img.files : ''; }).filter(Boolean).join(', ')).join('; '));
  let det = null;
  if (!A.noDetector && !A.worstCase) {
    try { det = detector(); const snap = det.snapshots || { warnings: 0, advisories: 0, hiddenElementsExcluded: {} };
      const addedW = (snap.findings || []).filter(f => !f.advisory && !VIEWS.includes(path.basename(f.file || '', '.html')));
      T.detectorWarningsAdded = addedW.length; // the added views' snapshots: their own line, the baseline does not have them
      T.detectorWarnings = det.static.warnings + snap.warnings - addedW.length; T.detectorAdvisories = det.static.advisories + snap.advisories;
      T.detectorHiddenExcluded = Object.values(snap.hiddenElementsExcluded || {}).reduce((a, b) => a + b, 0);
      const w = T.detectorWarnings + ' (index.html + styles.css ' + det.static.warnings + (det.snapshots ? ', screen snapshots ' + (snap.warnings - addedW.length) : '') + ')';
      const seenOk = f => DETECTOR_REVIEWED.some(x => x.rule === f.antipattern && x.file.test(path.basename(f.file || '')) && x.snippet.test(f.snippet || '')), newW = addedW.filter(f => !seenOk(f));
      if (R.captures.some(c => !VIEWS.includes(c.view))) check('Added views: detector warnings', newW.length ? 'REVIEW' : 'PASS', newW.length + (newW.length ? ': ' + [...new Set(newW.map(f => f.antipattern + ' ' + path.basename(f.file, '.html')))].slice(0, 6).join(', ') : '')
        + (addedW.length - newW.length ? ' new; ' + (addedW.length - newW.length) + ' reviewed in Phase 15 as false positives (DETECTOR_REVIEWED)' : ''));
      if (base && base.detectorWarnings != null) check('Detector warnings (npx impeccable@4.5.2 detect)', T.detectorWarnings <= base.detectorWarnings ? 'PASS' : 'FAIL', w + ' (baseline ' + base.detectorWarnings + '). Rules: detector.json');
      else check('Detector warnings (npx impeccable@4.5.2 detect)', T.detectorWarnings ? 'REVIEW' : 'PASS', w + (T.detectorWarnings ? ' (no baseline yet: recorded for Phase 4)' : '') + '. Rules: detector.json');
      check('Detector advisories (recorded, not gated)', 'INFO', T.detectorAdvisories + ' (index.html + styles.css ' + det.static.advisories + (det.snapshots ? ', screen snapshots ' + snap.advisories + '; ' + T.detectorHiddenExcluded + ' hidden elements left out of the snapshots' : '') + ')');
    } catch (e) { check('Detector warnings (npx impeccable@4.5.2 detect)', 'FAIL', e.message); }
  }
  if (A.compare) await compareTo(A.compare);

  const summary = { when: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), options: { ...A, out: undefined }, fixedClock: CLOSET.now,
    auth: R.auth, render: R.render, totals: T, speed: R.speed, speedBudget: SPEED_BUDGET, actions: R.actions, workerSame: R.workerSame, headerFit: R.headerFit, installBanner: R.installBanner, share: R.share, shareSent: R.shareSent, shareWorst: R.shareWorst, checks: R.checks, compare: R.compare, wearSizes: R.wearSizes, busyMorning: R.busy, console: R.console, writesAnsweredLocally: R.writes, functionsAnsweredLocally: R.functions,
    detector: det && Object.fromEntries(Object.entries(det).map(([k, v]) => [k, { ...v, findings: undefined }])), captures: R.captures };
  writeFileSync(path.join(A.out, 'summary.json'), JSON.stringify(summary, null, 1));
  const md = ['# Wearcycle check' + (A.worstCase ? ' (worst case)' : ''), '', 'Fixed clock ' + CLOSET.now + '. Auth: ' + R.auth.mode + ' (' + R.auth.reason + '). ' + summary.seconds + ' s.', '',
    '| Status | Check | Detail |', '| --- | --- | --- |', ...R.checks.map(c => '| ' + c.status + ' | ' + c.name + ' | ' + String(c.detail).replace(/\|/g, '/').slice(0, 300) + ' |'), '',
    '## Per view', '', '| View | Overflow | App text cut | Spilling | Names cut | English left | axe serious |', '| --- | --- | --- | --- | --- | --- | --- |',
    ...caps.map(c => '| ' + c.name + ' | ' + (c.overflowX > 1 ? '+' + c.overflowX + 'px' : '') + ' | ' + (c.truncated || []).length + ' | ' + (c.spilling || []).length + ' | ' + (c.userTruncated || []).length + ' | ' + (c.english || []).length + ' | ' + (c.axe ? c.axe.reduce((m, v) => m + v.nodes, 0) : '') + ' |')];
  if (R.compare && R.compare.rows.length) md.push('', '## Pixel diff (' + R.compare.mode + ') against ' + R.compare.folder, '', 'Masks: ' + path.join(A.out, 'diff'), '',
    '| Screenshot | Changed pixels | Largest change (levels) | Box x0,y0,x1,y1 |', '| --- | --- | --- | --- |',
    ...R.compare.rows.map(r => '| ' + r.file + ' | ' + (r.note || r.pixels) + ' | ' + (r.maxDelta || '') + ' | ' + (r.box ? r.box.join(',') : '') + ' |'));
  md.push('', 'Rendered with ' + (R.render.browser || '?') + ' ' + (R.render.args || []).join(' ') + '.');
  writeFileSync(path.join(A.out, 'summary.md'), md.join('\n') + '\n');
  const fails = R.checks.filter(c => c.status === 'FAIL').length, reviews = R.checks.filter(c => c.status === 'REVIEW').length;
  console.log('\n' + (fails ? 'FAIL' : 'PASS') + ': ' + R.checks.filter(c => c.status === 'PASS').length + ' passed, ' + fails + ' failed, ' + reviews + ' to review. Report: ' + path.join(A.out, 'summary.md'));
  process.exitCode = fails ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
