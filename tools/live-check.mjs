#!/usr/bin/env node
// Wearcycle live check: the deployed site with the test account's real data. Runs in GitHub Actions
// (.github/workflows/live-check.yml), because Claude's container cannot reach Supabase, Cloudflare or Open-Meteo and
// GitHub's runners can. tools/check.mjs stays the deterministic check (fixed clock, fixture closet, screenshots);
// this one answers "does the real thing work": the deployed files, the security headers, sign-in, real data,
// photos, weather, the service worker and the claude Edge Function.
//
//   WEARCYCLE_TEST_EMAIL=... WEARCYCLE_TEST_PASSWORD=... node tools/live-check.mjs --base-url https://preview.wearcycle.pages.dev
//     [--wait <seconds>]       how long to wait for Cloudflare to serve this checkout (default 600)
//     [--no-claude]            call the Edge Function with an unknown task instead: free, and still checks that it is
//                              deployed, accepts the sign-in, answers CORS and has its Anthropic key
//     [--engines chromium,webkit]
//     [--store-copies]         let the app store the 1024px photo copies it makes (v1.62.1): only the upload of
//                              "<photo>-1024.jpg" into the account's own folder and an items update that adds nothing
//                              but "med" to a piece; started by hand (workflow_dispatch, store_copies), never on a push
//
// Read-only: the test account's data is never changed (except with --store-copies, above). Every write to Supabase (tables, storage, auth, functions) is
// blocked and reported, except one Edge Function request: task "graphic" with a 224 x 224 JPEG (64 image tokens, at
// most 120 output tokens; under $0.002 at Claude Sonnet 5.5 list prices of $2 and $10 per million tokens, October
// 2026). It adds 1 to the account's daily "graphic" count (limit 80). The task "delete_account" is never sent.
// The repository is public, so its Actions logs are too: only counts and pass/fail are printed. No screenshots,
// piece names, email address or URL query strings (signed photo URLs carry tokens).
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDeps } from './deps.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = (opt('base-url') || '').replace(/\/$/, '');
if (!/^https?:\/\/[^/]+$/.test(BASE)) { console.error('Usage: node tools/live-check.mjs --base-url https://host'); process.exit(2); }
const WAIT_MS = Number(opt('wait') || 600) * 1000;
const ENGINES = (opt('engines') || 'chromium,webkit').split(',');
const TASK = argv.includes('--no-claude') ? 'ping' : 'graphic'; // the only tasks this script ever sends
const STORE_COPIES = argv.includes('--store-copies');
const EMAIL = process.env.WEARCYCLE_TEST_EMAIL || '', PASS = process.env.WEARCYCLE_TEST_PASSWORD || '';

const read = f => readFileSync(path.join(REPO, f));
const CFG = read('config.js').toString();
const SB_URL = (CFG.match(/supabaseUrl:\s*'([^']+)'/) || [])[1], SB_KEY = (CFG.match(/supabaseKey:\s*'([^']+)'/) || [])[1];
const SB_HOST = new URL(SB_URL).host;
const APP_VERSION = (read('app.js').toString().match(/const APP_VERSION='([^']+)'/) || [])[1];

/* ---------- results (public log: counts and pass/fail only) ---------- */
const results = [];
const strip = s => String(s).replace(/(https?:\/\/[^\s"'<>)]+)/g, u => u.split(/[?#]/)[0]).replace(/\s+/g, ' ').slice(0, 240);
function check(name, status, detail) { results.push({ name, status, detail: strip(detail || '') }); console.log(status.padEnd(6) + ' ' + name + (detail ? ': ' + strip(detail) : '')); }
async function step(name, fn) {
  try { const r = await fn(); if (r && typeof r === 'object') check(name, r.status, r.detail); else check(name, 'PASS', r); }
  catch (e) { check(name, 'FAIL', (e && e.message || String(e)).split('\n')[0]); }
}
const settle1 = p => p.then(v => v, () => undefined); // a lost race must not become an unhandled rejection

/* ---------- 1. Cloudflare serves this checkout ---------- */
const sha = b => createHash('sha256').update(b).digest('hex');
function shellFiles() {
  const sw = read('sw.js').toString();
  return [...(sw.match(/const SHELL = \[([\s\S]*?)\];/) || [, ''])[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
}
async function servedHash(file) {
  const r = await fetch(BASE + '/' + (file === 'index.html' ? '' : file) + '?live=' + Date.now(), { cache: 'no-store' });
  return r.ok ? sha(Buffer.from(await r.arrayBuffer())) : 'HTTP ' + r.status;
}
async function waitForDeploy() {
  const files = shellFiles(), want = Object.fromEntries(files.map(f => [f, sha(read(f))]));
  const t0 = Date.now(); let wrong = files;
  while (true) {
    wrong = [];
    for (const f of files) { let h; try { h = await servedHash(f); } catch (e) { h = 'error'; } if (h !== want[f]) wrong.push(f); }
    if (!wrong.length) return files.length + ' app files identical to this commit after ' + Math.round((Date.now() - t0) / 1000) + ' s';
    if (Date.now() - t0 > WAIT_MS) throw new Error(wrong.length + ' of ' + files.length + ' files still differ after ' + WAIT_MS / 1000 + ' s: ' + wrong.slice(0, 5).join(', '));
    await new Promise(r => setTimeout(r, 10000));
  }
}

/* ---------- 2. security headers, as written in _headers ---------- */
function headerRules(reqPath) {
  const rules = []; let cur = null;
  for (const line of read('_headers').toString().split('\n')) {
    const t = line.trim(); if (!t || t.startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { path: t, set: {}, unset: [] }; rules.push(cur); continue; }
    if (t.startsWith('!')) cur.unset.push(t.slice(1).trim().toLowerCase());
    else { const i = t.indexOf(':'); cur.set[t.slice(0, i).trim().toLowerCase()] = t.slice(i + 1).trim(); }
  }
  const applies = p => p === reqPath || (p.endsWith('*') && reqPath.startsWith(p.slice(0, -1)));
  const set = {}, unset = new Set();
  for (const r of rules.filter(r => applies(r.path))) { Object.assign(set, r.set); r.unset.forEach(h => unset.add(h)); }
  return { set, unset };
}
async function headersCheck() {
  const res = await fetch(BASE + '/', { cache: 'no-store', redirect: 'manual' });
  const { set, unset } = headerRules('/'), bad = [];
  for (const [h, v] of Object.entries(set)) { const got = res.headers.get(h); if ((got || '').replace(/\s+/g, ' ') !== v.replace(/\s+/g, ' ')) bad.push(h + (got ? ' differs' : ' missing')); }
  for (const h of unset) if (res.headers.has(h)) bad.push(h + ' present');
  if (bad.length) throw new Error(bad.join('; '));
  return Object.keys(set).length + ' headers as in _headers, ' + unset.size + ' removed';
}
// The standalone pages (v1.58.5): Cloudflare Pages redirects /x.html to /x, so the _headers rules must cover the address
// that is finally served. Checks each page in French: 200, ?lang kept through the redirect, the CSP as written in _headers
// for that address, and the page's translation file reachable.
async function pagesCheck() {
  const out = [];
  for (const page of ['whats-new.html', 'privacy.html']) {
    const res = await fetch(BASE + '/' + page + '?lang=fr', { cache: 'no-store' });
    const final = new URL(res.url);
    if (!res.ok) throw new Error(page + ': HTTP ' + res.status);
    if (final.searchParams.get('lang') !== 'fr') throw new Error(page + ': ?lang lost on the way to ' + final.pathname);
    const want = headerRules(final.pathname).set['content-security-policy'];
    const got = res.headers.get('content-security-policy');
    if (!want) throw new Error(page + ': _headers has no Content-Security-Policy for ' + final.pathname);
    if ((got || '').replace(/\s+/g, ' ') !== want.replace(/\s+/g, ' ')) throw new Error(page + ': CSP ' + (got ? 'differs' : 'missing') + ' at ' + final.pathname);
    const html = await res.text(); if (!html.includes('page.js')) throw new Error(page + ': page.js not in the page');
    out.push(page + ' -> ' + final.pathname);
  }
  const dict = await fetch(BASE + '/i18n/pages-fr.js', { cache: 'no-store' });
  if (!dict.ok) throw new Error('i18n/pages-fr.js: HTTP ' + dict.status);
  return out.join(', ') + ', CSP as in _headers, fr texts reachable';
}
// Hosts the page may contact: the ones the Content-Security-Policy allows (connect-src and img-src).
function cspHosts() {
  const csp = headerRules('/').set['content-security-policy'] || '';
  const hosts = new Set([new URL(BASE).host]);
  for (const d of csp.split(';')) { const [name, ...src] = d.trim().split(/\s+/); if (name === 'connect-src' || name === 'img-src') src.filter(s => /^https:\/\//.test(s)).forEach(s => hosts.add(s.replace(/^https:\/\//, '').replace(/\/.*$/, ''))); }
  return hosts;
}

/* ---------- 3. browsers ---------- */
const DEVICES = {
  chromium: [{ id: 'phone-390', width: 390, height: 844, dpr: 3, touch: true }, { id: 'win-1366', width: 1366, height: 768, dpr: 1, touch: false }],
  webkit: [{ id: 'ipad-820', width: 820, height: 1180, dpr: 2, touch: true }],
};
const fnGate = { open: false };
const taskOf = req => { try { return JSON.parse(req.postData() || '{}').task; } catch { return undefined; } };
const shortPath = p => p.split('/').slice(0, 4).join('/'); // drops ids and file names
const allowedHosts = cspHosts();

// A context whose page can read but never write: anything else sent to Supabase is aborted and listed.
async function guardedContext(browser, dev, { storageState, serviceWorkers = 'block' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: dev.width, height: dev.height }, deviceScaleFactor: dev.dpr, isMobile: dev.touch, hasTouch: dev.touch,
    locale: 'en-CA', timezoneId: 'America/Toronto', serviceWorkers, storageState });
  const log = { blocked: [], unexpected: new Set(), failed: [], console: [], csp: [], items: null, bodies: new Map(), copies: { held: 0, stored: 0, pieces: 0, status: [] }, aborted: new Set(), photos: null, http: [] };
  await ctx.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), m = req.method();
    if (u.host !== SB_HOST) return route.continue();
    const p = u.pathname, task = p === '/functions/v1/claude' && m === 'POST' ? taskOf(req) : undefined;
    // The app's own copy of a photo (v1.62.1): held back on ordinary runs and counted, not a failure.
    const copy = m === 'POST' && /^\/storage\/v1\/object\/photos\/[^/]+\/[^/]+-1024\.jpg$/.test(p);
    if (copy && !STORE_COPIES) { log.copies.held++; log.aborted.add(req); return route.abort('blockedbyclient'); }
    if (copy && STORE_COPIES && ownFolder(log, p)) { log.copies.stored++; const resp = await route.fetch(); log.copies.status.push('upload ' + resp.status()); return route.fulfill({ response: resp }); }
    if (STORE_COPIES && m === 'PATCH' && p === '/rest/v1/items' && onlyAddsMed(log, u, req)) { log.copies.pieces++; const resp = await route.fetch(); let n = '?'; try { n = JSON.parse((await resp.body()).toString()).length; } catch {} log.copies.status.push('update ' + resp.status() + '/' + n); return route.fulfill({ response: resp }); }
    if (STORE_COPIES && m === 'GET' && p === '/rest/v1/items') { // remember each piece as read, to compare updates with
      const resp = await route.fetch(); try { const j = JSON.parse((await resp.body()).toString()), qid = (u.searchParams.get('id') || '').replace(/^eq\./, '');
        for (const row of Array.isArray(j) ? j : j ? [j] : []) { const id = row.id || qid; if (id && row.body) log.bodies.set(id, row.body); } } catch {}
      return route.fulfill({ response: resp }); }
    const ok = m === 'GET' || m === 'HEAD' || m === 'OPTIONS'
      || (m === 'POST' && p === '/auth/v1/token') // sign-in and token refresh
      || (m === 'POST' && p.startsWith('/storage/v1/object/sign/')) // signed photo URLs, nothing stored
      || (fnGate.open && task === TASK && task !== 'delete_account');
    if (ok) return route.continue();
    log.blocked.push(m + ' ' + shortPath(p) + (task ? ' (task ' + task + ')' : ''));
    log.aborted.add(req); return route.abort('blockedbyclient');
  });
  ctx.on('request', r => { const u = r.url(); if (/^https?:/.test(u) && !allowedHosts.has(new URL(u).host)) log.unexpected.add(new URL(u).host); });
  ctx.on('requestfailed', r => { const t = (r.failure() || {}).errorText || ''; if (log.aborted.has(r)) return; // aborted by this guard: listed above, or a held-back copy
    if (!/ABORTED|BLOCKED_BY_CLIENT|cancel/i.test(t)) log.failed.push(r.method() + ' ' + new URL(r.url()).host + shortPath(new URL(r.url()).pathname) + ' ' + t); });
  // Which request answered with an error status (host and the first path segments only: logs are public). Added 2026-11-22
  // after two runs failed on unexplained "429 Too Many Requests" console errors.
  ctx.on('response', r => { try { if (r.status() >= 400) { const u = new URL(r.url()); log.http.push(r.status() + ' ' + r.request().method() + ' ' + u.host + shortPath(u.pathname)); } } catch {} });
  ctx.on('response', async r => { try { const u = new URL(r.url()); if (u.host === SB_HOST && u.pathname === '/rest/v1/items' && r.request().method() === 'GET' && log.items === null) { const j = await r.json(); if (Array.isArray(j)) { log.items = j.length; const ph = j.filter(r => r.body && r.body.photo); log.photos = { photos: ph.length, copies: ph.filter(r => r.body.med).length, cutNoCopy: ph.filter(r => !r.body.med && r.body.cut).length }; } } } catch {} });
  ctx.on('page', page => {
    page.on('console', m => { if (m.type() !== 'error') return; const t = m.text(); if (/Content.Security.Policy|Refused to (load|connect|execute|apply|frame)/i.test(t)) log.csp.push(t); else if (!/BLOCKED_BY_CLIENT/i.test(t)) log.console.push(t); });
    page.on('pageerror', e => log.console.push(String(e && e.message || e)));
  });
  return { ctx, log };
}
// --store-copies: the upload goes into the folder of the account's own photos, and an items update changes nothing but
// "med" (pointing at that piece's "<photo>-1024.jpg") compared with the piece as the app read it from the server.
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
function ownFolder(log, p) { const dir = decodeURIComponent(p).split('/')[5]; return [...log.bodies.values()].some(b => typeof b.photo === 'string' && b.photo.split('/')[0] === dir); }
function onlyAddsMed(log, u, req) {
  try { const id = (u.searchParams.get('id') || '').replace(/^eq\./, ''), was = log.bodies.get(id), next = (JSON.parse(req.postData() || '{}') || {}).body;
    if (!was || !next || typeof next.med !== 'string' || next.med !== String(was.photo).replace(/\.[a-z0-9]+$/i, '') + '-1024.jpg') return false;
    const a = { ...was }, b = { ...next }; delete a.med; delete b.med; return canon(a) === canon(b); } catch { return false; }
}
// Open-Meteo (free, no key, shared by GitHub's runners) answered 429 and timed out on 2026-11-22 while every other check
// passed; the app then shows the last forecast or none, as designed. Its errors are listed as a REVIEW (wxTrouble), not a failure.
const OM = /open-meteo\.com/;
const wxTrouble = log => [...(log.http || []).filter(h => OM.test(h)), ...log.failed.filter(f => OM.test(f))];
const logProblems = log => { const om = wxTrouble(log).length; const con = om ? log.console.filter(c => !/Failed to load resource: (net::ERR_TIMED_OUT|net::ERR_CONNECTION|the server responded with a status of (429|5\d\d))/.test(c)) : log.console;
  return [...(con.length ? (log.http || []).filter(h => !OM.test(h)) : []).map(h => 'HTTP ' + h), // listed only to explain console errors ...log.blocked.map(b => 'write blocked: ' + b), ...[...log.unexpected].map(h => 'host outside the CSP: ' + h),
  ...log.failed.filter(f => !OM.test(f)).map(f => 'request failed: ' + f), ...log.csp.map(c => 'CSP: ' + c), ...con.map(c => 'console: ' + c)]; };

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.evaluate(async () => {
    const deadline = performance.now() + 10000;
    await document.fonts.ready;
    const pending = () => [...document.images].filter(i => i.getClientRects().length && i.currentSrc && !i.complete).length
      + [...document.querySelectorAll('img[data-cut]')].filter(i => !(i.src.startsWith('blob:') && i.complete) && !(typeof CUT !== 'undefined' && CUT.missing.has(i.dataset.cut))).length;
    while (pending() && performance.now() < deadline) await new Promise(r => setTimeout(r, 150));
  });
}
// Pictures the app replaces with a sharper copy (img[data-pick], Phase 9: when the picture comes near the screen and
// is drawn larger than its file) arrive after a download that settle() does not wait for (networkidle was already
// reached at load), and the app may not have asked yet when settle() returns. Waits until every such picture on screen
// is drawn within 1.1x of its file, is a cut-out, or belongs to a piece with no larger file (no full photo, or an
// example), up to 20 s; returns the milliseconds waited, or -1 when some were still soft at the deadline.
async function sharpened(page, sheet) {
  const t0 = Date.now();
  const ok = await page.waitForFunction(sheet => [...document.querySelectorAll((sheet ? '#sheetRoot .sheet' : 'section.tab:not([hidden])') + ' img[data-pick]')].every(i => {
    const r = i.getBoundingClientRect(); if (!r.width || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return true;
    if (!i.complete || !i.naturalWidth) return false;
    const it = typeof byId === 'function' ? byId(i.dataset.pick) : null;
    if (i.classList.contains('cut') || !it || !it.photo || (typeof isEx === 'function' && isEx(it))) return true;
    const cs = getComputedStyle(i), k = (cs.objectFit === 'cover' ? Math.max(r.width / i.naturalWidth, r.height / i.naturalHeight) : Math.min(r.width / i.naturalWidth, r.height / i.naturalHeight)) * devicePixelRatio;
    return k <= 1.1; }), sheet, { timeout: 20000, polling: 250 }).then(() => true, () => false);
  return ok ? Date.now() - t0 : -1;
}
async function waitApp(page) {
  await page.waitForSelector('#appRoot:not([hidden])', { timeout: 30000 });
  await page.waitForFunction(() => { const f = document.querySelector('#fits'); return f && !/Loading/.test(f.textContent) && (f.querySelector('.fit.hero') || f.querySelector('.empty')); }, null, { timeout: 30000 });
  await settle(page);
}
const sheetOpen = page => page.evaluate(() => !!document.querySelector('#sheetRoot .sheet'));
async function closeSheet(page) { if (!(await sheetOpen(page))) return; await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#sheetRoot').innerHTML, null, { timeout: 5000 }); }
// Settings: the header button with the bottom bar, the rail's last button with the rail (Phase 7).
const SETTINGS_BTN = '#rulesBtn:visible, #railSettings:visible';
async function goTab(page, tab) { await closeSheet(page); await page.click('nav.tabs button[data-tab="' + tab + '"]'); await page.waitForSelector('#tab-' + tab + ':not([hidden])');
  // Care fills in "Not getting picked" just after it is drawn (v1.66.1): wait for its "Checking" line to go.
  // Care fills in "Not getting picked", then its reasons, from a background worker (Phase 15)
  if (tab === 'care') await page.waitForFunction(() => !document.querySelector('#careBody [role=status], #careBody [data-wait]'), null, { timeout: 30000 }); await settle(page); }
async function openSheet(page, sel, label) { const el = await page.$(sel); if (!el) return label + ' (no control)'; await el.click(); await page.waitForSelector('#sheetRoot .sheet', { timeout: 8000 }); await closeSheet(page); return label; }
const brokenImages = page => page.evaluate(() => { const imgs = [...document.images].filter(i => i.getClientRects().length && i.getAttribute('src'));
  return { shown: imgs.length, broken: imgs.filter(i => i.complete && !i.naturalWidth).length }; });

// Pictures in the first screen of the open tab, or of the open sheet when sheet is true: how many are drawn larger than
// their file (one file pixel over more than 1.1 device pixels looks soft), and where "Wear this" sits. Same measure as
// tools/check.mjs.
const PICTURES = sheet => {
  const dpr = devicePixelRatio, out = { shown: 0, upscaled: 0, worst: 0 };
  for (const i of document.querySelectorAll(sheet ? '#sheetRoot .sheet img' : 'section.tab:not([hidden]) img')) {
    const r = i.getBoundingClientRect(); if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || !i.naturalWidth || !i.checkVisibility() || i.closest('[inert]')) continue; // off screen sideways or on another page
    const cs = getComputedStyle(i), px = v => parseFloat(v) || 0;
    const w = r.width - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderLeftWidth) - px(cs.borderRightWidth);
    const h = r.height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
    const sx = w / i.naturalWidth, sy = h / i.naturalHeight, fit = cs.objectFit;
    const k = (fit === 'contain' || fit === 'scale-down' ? Math.min(sx, sy) : Math.max(sx, sy)) * dpr;
    out.shown++; if (k > 1.1) { out.upscaled++; (out.soft = out.soft || []).push((i.classList.contains('cut') ? 'cut-out ' : i.currentSrc.startsWith('data:') ? 'thumbnail ' : 'photo ') + Math.max(i.naturalWidth, i.naturalHeight) + 'px'
      + (i.dataset.pick && typeof byId === 'function' ? (it => it ? ' [' + (it.photo ? 'full photo' : 'no full photo') + (it.box ? ', box' : '') + (it.cut ? ', cut-out' : '') + ', ' + (i.dataset.sharp ? 'sharper copy asked' : 'not asked') + ']' : '')(byId(i.dataset.pick)) : '')); }
    out.worst = Math.max(out.worst, Math.round(k * 10) / 10);
  }
  const b = document.querySelector('.fit.hero [data-wear]');
  if (b) { const r = b.getBoundingClientRect(), cx = r.left + r.width / 2; // its top and bottom edges must both be uncovered
    const on = y => { const e = y >= 0 && y < innerHeight ? document.elementFromPoint(cx, y) : null; return !!e && b.contains(e); };
    out.wear = { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, visible: r.top >= 0 && r.bottom <= innerHeight && on(r.top + 2) && on(r.bottom - 2) }; }
  return out;
};
// Image bytes over the network: <img> requests and Supabase Storage downloads (photos, cut-outs); thumbnails are data:
// URLs inside the items rows and are not counted. Bytes only, so the public log stays free of names and URLs.
function countImageBytes(page) {
  const net = { bytes: 0, files: 0 };
  page.on('requestfinished', req => { let u; try { u = new URL(req.url()); } catch { return; } if (!/^https?:$/.test(u.protocol)) return;
    if (!(req.resourceType() === 'image' || (u.host === SB_HOST && req.method() === 'GET' && u.pathname.startsWith('/storage/v1/object/')))) return;
    req.sizes().then(z => { net.bytes += z.responseBodySize; net.files++; }).catch(() => {}); });
  return net;
}
const kb = n => Math.round(n / 1024) + ' KB';

async function signIn(browser) {
  const { ctx, log } = await guardedContext(browser, DEVICES.chromium[0]);
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.waitForSelector('#g-email, #g-signin', { timeout: 30000 }); // v1.69.0: new visitors land on the welcome page
  if (await page.$('#g-signin')) { await page.click('#g-signin'); await page.waitForSelector('#g-email'); }
  if (await page.$('#g-mode-in')) await page.click('#g-mode-in');
  await page.waitForSelector('#g-in');
  await page.fill('#g-email', EMAIL); await page.fill('#g-pass', PASS); await page.click('#g-in');
  const r = await Promise.race([settle1(page.waitForSelector('#appRoot:not([hidden])', { timeout: 30000 }).then(() => 'ok')),
    settle1(page.waitForFunction(() => ((document.querySelector('#g-err') || {}).textContent || '').trim(), null, { timeout: 30000 }).then(() => 'err'))]);
  if (r !== 'ok') { const msg = r === 'err' ? await page.textContent('#g-err') : 'no answer in 30 s'; await ctx.close(); throw new Error('refused: ' + msg); }
  await waitApp(page);
  const state = await ctx.storageState(), items = log.items;
  await ctx.close();
  return { state, items, problems: logProblems(log) };
}

async function deviceChecks(browser, engine, dev, state) {
  const tag = engine + ' ' + dev.id + ': ';
  const { ctx, log } = await guardedContext(browser, dev, { storageState: state });
  const page = await ctx.newPage(); let imgs = { shown: 0, broken: 0 }; const net = countImageBytes(page), perTab = {};
  try {
    await step(tag + 'app opens signed in', async () => { await page.goto(BASE + '/'); await waitApp(page);
      if (await sheetOpen(page)) { const h = (await page.textContent('#sheetRoot h3').catch(() => '')) || 'a sheet'; await closeSheet(page).catch(() => {}); return { status: 'REVIEW', detail: 'opened with "' + h.trim().slice(0, 40) + '" on top' }; }
      return log.items === null ? 'items not read' : log.items + ' items read from Supabase'; });
    await step(tag + 'outfits', async () => {
      // Reads the outfit screen. Tapping an occasion chip only changes this browser's local storage, never Supabase.
      const read = () => page.evaluate(() => { const e = document.querySelector('#fits .empty'); return { hero: !!document.querySelector('.fit.hero'), wear: !!document.querySelector('.fit.hero [data-wear]'), pieces: document.querySelectorAll('.fit.hero [data-swap]').length, empty: !!e, why: ((e || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200), occ: S.occ }; });
      const ok = r => r.hero && r.wear && r.pieces;
      const first = await read();
      if (ok(first)) return 'outfit with ' + first.pieces + ' pieces and "Wear this" (' + first.occ + ')';
      if (!first.empty) throw new Error('no outfit and no empty state');
      // The default occasion has nothing to build from in this closet: try the other occasions so outfit building is still tested on real data.
      const ids = await page.evaluate(() => OCCASIONS.map(o => o.id).filter(o => o !== S.occ));
      for (const id of ids) {
        const tab = await page.$('#occChips [data-occ="' + id + '"]'); // phones: in the sheet the day button opens (v1.83.0)
        if (tab && await tab.isVisible()) await tab.click(); else { await page.click('#ctxBtn'); await page.click('#sheetRoot [data-occ="' + id + '"]'); }
        await page.waitForFunction(() => { const f = document.querySelector('#fits'); return f && (f.querySelector('.fit.hero') || f.querySelector('.empty')); }, null, { timeout: 15000 });
        const r = await read();
        if (ok(r)) return 'outfit with ' + r.pieces + ' pieces and "Wear this" on ' + r.occ + '; ' + first.occ + ' showed the empty state (' + first.why + ')';
      }
      return { status: 'REVIEW', detail: 'empty state on every occasion: ' + first.why }; });
    await step(tag + 'outfits: pictures and "Wear this"', async () => { await settle(page); const p = await page.evaluate(PICTURES);
      perTab.outfits = { bytes: net.bytes, files: net.files }; // everything up to here: opening the app on Outfits
      const d = 'first screen ' + p.shown + ' pictures, ' + p.upscaled + ' drawn larger than their file' + (p.upscaled ? ' (up to ' + p.worst + 'x)' : '') + '; "Wear this" '
        + (p.wear ? (p.wear.visible ? 'visible' : 'not visible') + ' at ' + p.wear.top + '-' + p.wear.bottom + ' of ' + p.wear.vh + 'px' : 'not shown');
      return { status: p.wear && !p.wear.visible ? 'REVIEW' : 'PASS', detail: d }; });
    await step(tag + 'weather (Open-Meteo)', async () => { const l = await page.evaluate(() => { const c = document.querySelector('#ctxBtn'); if (c && c.checkVisibility()) return (c.querySelector('.cw') || {}).textContent || null; const w = document.querySelector('#wx [data-wx="edit"]'); return w && w.getAttribute('aria-label'); }).catch(() => null);
      if (l && /\d.*\u00b0/.test(l)) return 'forecast shown';
      const om = wxTrouble(log); return { status: 'REVIEW', detail: om.length ? 'Open-Meteo did not answer: ' + om.slice(0, 2).join(' | ') : l ? 'no forecast in the label' : 'no forecast (weather off or no location for this account)' }; });
    await step(tag + 'every tab opens', async () => { for (const t of ['outfits', 'closet', 'care', 'shop']) { const b0 = net.bytes, f0 = net.files; await goTab(page, t); await sharpened(page);
      const b = await brokenImages(page); imgs.shown += b.shown; imgs.broken += b.broken; if (t !== 'outfits') perTab[t] = { bytes: net.bytes - b0, files: net.files - f0 }; } return 'outfits, closet, care, shop'; });
    await step(tag + 'Care: Not getting picked from the background worker (Phase 15)', async () => { const w = await page.evaluate(() => typeof NPW === 'undefined' ? 'none' : NPW.off ? 'off' : NPW.w ? 'on' : 'not started');
      const rows = await page.evaluate(() => document.querySelectorAll('#careBody .crow').length);
      return { status: w === 'on' ? 'PASS' : w === 'none' ? 'PASS' : 'REVIEW', detail: w === 'none' ? 'before Phase 15 (no worker in this version)' : 'worker ' + w + ', Care filled in, ' + rows + ' rows' }; });
    await step(tag + 'image bytes per screen (first open)', async () => ['outfits', 'closet', 'care', 'shop'].filter(t => perTab[t])
      .map(t => t + (t === 'outfits' ? ' ' : ' +') + kb(perTab[t].bytes) + ' in ' + perTab[t].files + ' files').join(', '));
    // Phase 9: Closet and the item editor on real pictures (the fixture's files are small, so only real data shows
    // whether a picture is drawn larger than its file). Counts and sizes only.
    await step(tag + 'closet and item editor: pictures', async () => {
      const pl = p => p.shown + ' pictures, ' + p.upscaled + ' drawn larger than their file' + (p.upscaled ? ' (up to ' + p.worst + 'x: ' + p.soft.join(', ') + ')' : ''); // kind and file size only, no names
      await goTab(page, 'closet'); await settle(page); const wc = await sharpened(page); const c = await page.evaluate(PICTURES, false), y = await page.evaluate(() => Math.round(scrollY));
      const b0 = net.bytes, f0 = net.files; await page.click('#closetGrid [data-edit]'); await page.waitForSelector('#sheetRoot .sheet'); await settle(page);
      const we = await sharpened(page, true); const e = await page.evaluate(PICTURES, true); const eb = { bytes: net.bytes - b0, files: net.files - f0 }; await closeSheet(page);
      const w = ms => ms < 0 ? 'still soft after 20 s' : 'sharper copies in ' + (ms / 1000).toFixed(1) + ' s';
      return 'closet first screen (scrolled ' + y + 'px; ' + w(wc) + ') ' + pl(c) + '; editor (' + w(we) + ') ' + pl(e) + ', +' + kb(eb.bytes) + ' in ' + eb.files + ' files'; });
    await step(tag + 'photo copies (1024px, v1.62.1)', async () => { const c = log.copies;
      const had = log.photos ? log.photos.copies + ' of ' + log.photos.photos + ' pieces with a photo had a stored copy at app open'
        + (log.photos.photos > log.photos.copies ? ' (of the ' + (log.photos.photos - log.photos.copies) + ' without, ' + log.photos.cutNoCopy + ' have a cut-out, which the app shows instead)' : '') + '; ' : '';
      const tally = a => Object.entries(a.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {})).map(([k, v]) => k + ' x' + v).join(', ');
      if (STORE_COPIES) return had + c.stored + ' uploaded, ' + c.pieces + ' pieces updated (store-copies run; ' + (tally(c.status) || 'no responses') + ')';
      return had + (c.held ? c.held + ' uploads held back (read-only run; a store_copies run stores them)' : 'no upload attempted'); });
    await step(tag + 'photos and cut-outs load', async () => { if (imgs.broken) throw new Error(imgs.broken + ' of ' + imgs.shown + ' images broken'); return imgs.shown + ' images, none broken'; });
    await step(tag + 'sheets open and close', async () => {
      const done = [];
      await goTab(page, 'outfits'); done.push(await openSheet(page, '.fit.hero [data-swap]', 'piece preview'));
      await goTab(page, 'closet'); done.push(await openSheet(page, '#closetGrid [data-edit]', 'item editor'));
      done.push(await openSheet(page, SETTINGS_BTN, 'settings'));
      return done.join(', '); });
    // Phase 14: the share image on real data. A picture from another address would taint the canvas and the image would fail.
    await step(tag + 'share image', async () => { await goTab(page, 'outfits'); 
      const has = await page.evaluate(() => !!S.fits[S.sel]); if (!has) return { status: 'REVIEW', detail: 'no outfit on this occasion' };
      const dlp = page.waitForEvent('download', { timeout: 40000 });
      await page.evaluate(() => { const P = CanvasRenderingContext2D.prototype, o = P.fillText; window.__over = 0; window.__shareTop = 9999; P.fillText = function (s, x, y, m) { const r = this.measureText(s); if (x + r.width > this.canvas.width || x < 0) window.__over++; window.__shareTop = Math.min(window.__shareTop, y - r.actualBoundingBoxAscent); return o.call(this, s, x, y, m); }; shareOutfit(); });
      const dl = await dlp; const file = await dl.path(); const bytes = file ? readFileSync(file) : Buffer.alloc(0); await dl.delete().catch(() => {});
      const f = await page.evaluate(() => ({ over: window.__over, top: Math.round(window.__shareTop) }));
      const png = bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47, W = png ? bytes.readUInt32BE(16) : 0, H = png ? bytes.readUInt32BE(20) : 0;
      if (!png || W !== 1080 || H !== 1920) throw new Error('not a 1080x1920 PNG: ' + W + 'x' + H + ', ' + bytes.length + ' bytes');
      if (f.over) throw new Error(f.over + ' lines off the picture'); if (f.top < 269) throw new Error('text starts at ' + f.top + 'px');
      return Math.round(bytes.length / 1024) + ' KB PNG, 1080x1920, text from ' + f.top + 'px, none off the picture'; });
    await step(tag + 'no horizontal overflow', async () => { for (const t of ['outfits', 'closet', 'care', 'shop']) { await goTab(page, t);
      const o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (o > 1) throw new Error(t + ' is ' + o + 'px too wide'); } return 'four tabs'; });
    if (engine === 'chromium' && dev.id === 'phone-390') await claudeCheck(page);
  } finally {
    const p = logProblems(log);
    check(tag + 'no blocked writes, CSP violations, failed requests or console errors', p.length ? 'FAIL' : 'PASS', p.length ? p.length + ': ' + p.slice(0, 3).join(' | ') : '');
    await ctx.close();
  }
}

/* ---------- 4. the claude Edge Function, called from the page (so CORS and the CSP are exercised too) ---------- */
async function claudeCheck(page) {
  await step('Edge Function claude (' + (TASK === 'graphic' ? 'one graphic request' : 'free ping, --no-claude') + ')', async () => {
    fnGate.open = true;
    try {
      const r = await page.evaluate(async ({ url, key, task, img }) => {
        const k = Object.keys(localStorage).find(k => /^sb-.+-auth-token$/.test(k));
        const s = k ? JSON.parse(localStorage.getItem(k)) : null, token = s && (s.access_token || (s.currentSession || {}).access_token);
        if (!token) return { error: 'no session token in the page' };
        const body = { task };
        if (task === 'graphic') {
          const bmp = await createImageBitmap(await (await fetch(img)).blob());
          const c = document.createElement('canvas'); c.width = 224; c.height = 224; c.getContext('2d').drawImage(bmp, 0, 0, 224, 224);
          body.image = c.toDataURL('image/jpeg', 0.85).split(',')[1];
        }
        const res = await fetch(url + '/functions/v1/claude', { method: 'POST', headers: { Authorization: 'Bearer ' + token, apikey: key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let j = null; try { j = await res.json(); } catch {}
        return { status: res.status, error: j && j.error, graphic: j && j.result ? j.result.graphic : undefined, usage: j && j.usage };
      }, { url: SB_URL, key: SB_KEY, task: TASK, img: BASE + '/tools/fixtures/img/fx-01.jpg' });
      if (r.error && !r.status) throw new Error(r.error);
      if (TASK === 'ping') { if (r.status === 400 && r.error === 'unknown_task') return 'deployed, sign-in accepted, CORS answered, Anthropic key set'; throw new Error('HTTP ' + r.status + ' ' + (r.error || '')); }
      if (r.status !== 200 || typeof r.graphic !== 'boolean') throw new Error('HTTP ' + r.status + ' ' + (r.error || 'no graphic answer'));
      const u = r.usage || {}, cost = ((u.input_tokens || 0) * 2 + (u.output_tokens || 0) * 10) / 1e6;
      return 'answered (' + (u.input_tokens || '?') + ' input and ' + (u.output_tokens || '?') + ' output tokens, about $' + cost.toFixed(4) + ' at Sonnet 5.5 prices)';
    } finally { fnGate.open = false; }
  });
}

/* ---------- main ---------- */
async function main() {
  console.log('Wearcycle live check: ' + BASE + ' at ' + (process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 12) : 'a local checkout') + ', app ' + APP_VERSION);
  let deployed = false;
  await step('Cloudflare serves this commit', async () => { const d = await waitForDeploy(); deployed = true; return d; });
  if (!deployed) return finish();
  await step('Security headers on /', headersCheck);
  await step('Standalone pages: language link, security headers, translated', pagesCheck);
  const { playwright: PW } = await loadDeps(['playwright']);
  const browsers = {};
  try {
    for (const e of ENGINES) browsers[e] = await PW[e].launch();
    const chrome = browsers.chromium || Object.values(browsers)[0];
    { // signed out: the sign-in screen, the version and the service worker (offline shell)
      const { ctx, log } = await guardedContext(chrome, DEVICES.chromium[0], { serviceWorkers: 'allow' });
      const page = await ctx.newPage();
      await step('Signed out: sign-in screen and version', async () => { await page.goto(BASE + '/'); await page.waitForSelector('#g-email, #g-signin', { timeout: 30000 });
        const txt = await page.textContent('#gate'); if (!txt.includes('Wearcycle v' + APP_VERSION)) throw new Error('version label is not v' + APP_VERSION); return 'v' + APP_VERSION; });
      await step('Service worker installs and controls the page', async () => {
        const state = await page.evaluate(() => Promise.race([
          navigator.serviceWorker.ready.then(r => r.active.state === 'activated' ? 'activated'
            : new Promise(res => r.active.addEventListener('statechange', e => { if (e.target.state === 'activated' || e.target.state === 'redundant') res(e.target.state); }))),
          new Promise(r => setTimeout(() => r('timeout'), 20000))]));
        if (state !== 'activated') throw new Error('state ' + state);
        await page.reload(); await page.waitForSelector('#g-email, #g-signin', { timeout: 30000 });
        if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) throw new Error('no controller after reload');
        return 'activated, controls the page after reload'; });
      // v1.58.6: the standalone pages must open while the service worker controls the site (it once followed
      // Cloudflare's /x.html -> /x redirect itself and Chrome failed the page load with ERR_FAILED).
      await step('What\'s new and privacy open with the service worker in control', async () => {
        const out = [];
        for (const [path, want] of [['/whats-new.html?lang=fr', 'Nouveautés'], ['/privacy.html?lang=fr', 'confidentialité']]) {
          const tab = await ctx.newPage();
          try {
            const res = await tab.goto(BASE + path, { waitUntil: 'load', timeout: 30000 });
            if (!res || !res.ok()) throw new Error(path + ': HTTP ' + (res && res.status()));
            const h1 = await tab.evaluate(() => (document.querySelector('h1') || {}).textContent || '');
            if (!h1.includes(want)) throw new Error(path + ': heading "' + h1 + '"');
            out.push(path.split('?')[0] + ' -> ' + new URL(tab.url()).pathname);
          } finally { await tab.close(); }
        }
        return out.join(', ') + ', both in French'; });
      const p = logProblems(log); check('Signed out: no CSP violations, failed requests or console errors', p.length ? 'FAIL' : 'PASS', p.length ? p.slice(0, 3).join(' | ') : '');
      await ctx.close();
    }
    if (!EMAIL || !PASS) { check('Sign in with the test account', 'FAIL', 'repository secrets WEARCYCLE_TEST_EMAIL and WEARCYCLE_TEST_PASSWORD are not set'); return finish(); }
    let state = null;
    await step('Sign in with the test account', async () => { const s = await signIn(chrome); state = s.state; if (s.problems.length) return { status: 'FAIL', detail: s.problems.slice(0, 3).join(' | ') }; return 'signed in' + (s.items === null ? '' : ', ' + s.items + ' items'); });
    if (!state) return finish();
    for (const e of ENGINES) for (const dev of DEVICES[e] || []) await deviceChecks(browsers[e], e, dev, state);
  } finally { for (const b of Object.values(browsers)) await b.close().catch(() => {}); }
  finish();
}

function finish() {
  const n = s => results.filter(r => r.status === s).length;
  const line = n('FAIL') ? 'FAIL' : 'PASS';
  console.log('\n' + line + ': ' + n('PASS') + ' passed, ' + n('FAIL') + ' failed, ' + n('REVIEW') + ' to review.');
  const esc = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  if (process.env.GITHUB_ACTIONS) {
    results.filter(r => r.status === 'FAIL').slice(0, 10).forEach(r => console.log('::error title=Live check::' + esc(r.name + (r.detail ? ': ' + r.detail : ''))));
    // GitHub keeps 4,096 characters of an annotation: whole lines in parts of at most 3,900 (at most 10 notices a step)
    const parts = [[]]; for (const t of results.map(r => r.status + ' ' + r.name + (r.detail ? ': ' + r.detail : ''))) {
      const cur = parts[parts.length - 1]; if (cur.length && esc(cur.concat(t).join('\n')).length > 3900) parts.push([t]); else cur.push(t); }
    parts.slice(0, 9).forEach((p, k) => console.log('::notice title=Live check ' + line + (parts.length > 1 ? ' (' + (k + 1) + ' of ' + parts.length + ')' : '') + '::' + esc(p.join('\n'))));
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['## Live check: ' + line, '', BASE + ', app ' + APP_VERSION, '',
    '| Status | Check | Detail |', '| --- | --- | --- |', ...results.map(r => '| ' + r.status + ' | ' + r.name + ' | ' + r.detail.replace(/\|/g, '/') + ' |'), ''].join('\n'));
  process.exitCode = n('FAIL') ? 1 : 0;
}

main().catch(e => { check('Live check ran to the end', 'FAIL', e && e.message || String(e)); finish(); });
