// ZeroOS web UI: core helpers, sign-in, setup, the sidebar and pages.
'use strict';
const $ = (s, p) => (p || document).querySelector(s);
const $$ = (s, p) => [...(p || document).querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const S = { user: null, apps: [], attention: [], system: null, sharedCount: 0, hostname: '', version: '' };
const can = (p) => !!S.user && S.user.perms.includes(p);
const isPhone = () => window.innerWidth <= 760;

async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  else if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.body = '{}'; }
  let res;
  try { res = await fetch(path, opt); } catch (e) { throw new Error("Can't reach ZeroOS. Check that the mini PC is on."); }
  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (res.status === 401 && S.user) { S.user = null; boot(); }
  if (!res.ok) { const err = new Error((data && data.error) || 'Something went wrong.'); err.data = data; err.status = res.status; throw err; }
  return data;
}
const GET = (p) => api('GET', p), POST = (p, b) => api('POST', p, b), PUT = (p, b) => api('PUT', p, b), DEL = (p) => api('DELETE', p);

function toast(msg, bad) {
  const t = el(`<div class="toast ${bad ? 'bad' : ''}">${esc(msg)}</div>`);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), bad ? 6000 : 3500);
}
const oops = (e) => toast(e.message, true);

// busy(button, promiseFn): disables the button while the work runs.
async function busy(btn, fn) {
  if (btn.disabled) return;
  const old = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>';
  try { return await fn(); } catch (e) { oops(e); } finally { btn.disabled = false; btn.innerHTML = old; }
}

const SVG = {
  logo: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  store: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0"/></svg>',
  gear: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>',
  search: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  bell: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>',
  min: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/></svg>',
  max: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>',
  x: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  back: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  fwd: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  home: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  tab: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  folder: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
};
const COLORS = ['#0E6E8C', '#6D28D9', '#1D4ED8', '#0F766E', '#0369A1', '#A16207', '#BE185D', '#B91C1C', '#7C3AED', '#C2410C', '#15803D', '#475569'];
function colorOf(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
// App icon: the catalog's logo, with a coloured letter underneath if it has none.
function icon(storeId, name, size) {
  const st = `--c:${colorOf(name)}${size ? `;--s:${size}` : ''}`;
  const img = storeId && storeId !== 'custom' ? `<img src="/api/icons/${encodeURIComponent(storeId)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<span class="ic" style="${st}"><b>${esc((name || '?')[0].toUpperCase())}</b>${img}</span>`;
}
const sysIcon = (svg, color, size) => `<span class="ic" style="--c:${color}${size ? `;--s:${size}` : ''}">${svg}</span>`;
const fmtBytes = (n) => { if (!n) return '0 GB'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return (n >= 100 || i < 3 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i]; };
const fmtTime = (ts) => ts ? new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
const pct = (a, b) => b ? Math.min(100, Math.round(100 * a / b)) : 0;

// --- overlays: dialogs, menus --------------------------------------------------
function dialog(html, opt = {}) {
  const scrim = el(`<div class="scrim"><div class="dlg ${opt.wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`);
  const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey, true); if (opt.onClose) opt.onClose(); };
  const onKey = (e) => { if (e.key === 'Escape' && !opt.sticky && $('#layer').lastElementChild === scrim) { e.stopPropagation(); close(); } };
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim && !opt.sticky) close(); });
  document.addEventListener('keydown', onKey, true);
  $('#layer').append(scrim);
  const first = $('input:not([type=hidden]),select,textarea,button.pri', scrim); if (first) setTimeout(() => first.focus(), 30);
  $$('[data-close]', scrim).forEach((b) => b.onclick = close);
  return { el: $('.dlg', scrim), close };
}
function confirmDlg(title, text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const d = dialog(`<h2>${esc(title)}</h2><p style="color:var(--ink2)">${text}</p><div class="foot"><button class="btn" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'pri'}" data-yes>${esc(okLabel)}</button></div>`, { onClose: () => { if (!done) resolve(false); } });
    $('[data-no]', d.el).onclick = () => d.close();
    $('[data-yes]', d.el).onclick = () => { done = true; d.close(); resolve(true); };
  });
}
function menu(x, y, items) {
  closeMenu();
  const m = el(`<div class="menu" role="menu"></div>`);
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.append(el('<hr>')); continue; }
    const b = el(`<button role="menuitem" ${it.danger ? 'style="color:var(--bad)"' : ''}>${it.bold ? `<strong>${esc(it.label)}</strong>` : esc(it.label)}${it.right ? `<span class="r">${esc(it.right)}</span>` : ''}</button>`);
    b.onclick = () => { closeMenu(); it.run(); };
    m.append(b);
  }
  $('#layer').append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', escMenu, true); }, 0);
  const f = $('button', m); if (f) f.focus();
}
function outside(e) { if (!e.target.closest('.menu')) closeMenu(); }
function escMenu(e) { if (e.key === 'Escape') closeMenu(); }
function closeMenu() { $$('#layer .menu').forEach((m) => m.remove()); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', escMenu, true); }


// --- boot: setup, sign-in or the main screen -------------------------------------
async function boot() {
  clearInterval(boot.timer);
  $('#layer').innerHTML = '';
  let st;
  try { st = await GET('/api/state'); } catch (e) { $('#root').innerHTML = `<div class="gate"><div class="card"><h2>Can't reach ZeroOS</h2><p class="muted">${esc(e.message)}</p><button class="btn pri" onclick="boot()">Try again</button></div></div>`; return; }
  S.hostname = st.hostname; S.version = st.version;
  if (!st.setupDone) return showSetup(1);
  if (!st.user) return showLogin();
  S.user = st.user;
  if (localStorage.getItem('zeroos-setup') === 'more') return showSetup(3);
  showShell();
}
const brandHTML = () => `<span class="mark">0</span><span>ZeroOS</span>`;

function showLogin() {
  $('#root').innerHTML = `<div class="gate">
    <form class="card" autocomplete="on" aria-label="Sign in">
      <div class="brand" style="padding:0">${brandHTML()}</div>
      <div><h1 style="font-size:1.75em">Sign in</h1><p class="muted">${esc(S.hostname)}</p></div>
      <label class="f">User name<input type="text" name="u" autocomplete="username" required></label>
      <label class="f">Password<input type="password" name="p" autocomplete="current-password" required></label>
      <label class="f hide" data-code>Code from your authenticator app<input type="text" name="c" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="6 digits"></label>
      <label class="check"><input type="checkbox" name="r">Keep me signed in on this device</label>
      <div class="note bad hide" role="alert"></div>
      <button class="btn pri" type="submit" style="min-height:3.1em;font-size:1em">Sign in</button>
      <p class="muted" style="text-align:center">Forgot your password? Ask the person who runs this server.</p>
    </form></div>`;
  const f = $('form'); f.u.focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const note = $('.note', f); note.classList.add('hide');
    await busy($('button[type=submit]', f), async () => {
      try {
        const r = await POST('/api/login', { username: f.u.value, password: f.p.value, code: f.c.value, remember: f.r.checked });
        S.user = r.user; showShell();
      } catch (err) {
        if (err.data && err.data.needCode) { $('[data-code]', f).classList.remove('hide'); f.c.focus(); }
        note.textContent = err.message; note.classList.remove('hide');
      }
    });
  };
}

// First-run setup: code → account → NAS → sharing → done.
function showSetup(step, ctx = {}) {
  const steps = ['Setup code', 'Your account', 'Your NAS', 'Sharing online', 'First apps'];
  const nav = steps.map((s, i) => `<div class="step ${i + 1 < step ? 'done' : i + 1 === step ? 'now' : ''}" ${i + 1 === step ? 'aria-current="step"' : ''}><span class="n">${i + 1 < step ? '✓' : i + 1}</span>${s}</div>`).join('');
  $('#root').innerHTML = `<div class="setup"><nav aria-label="Setup steps"><strong style="font-family:var(--head);font-size:1.3em;margin-bottom:1em">Set up ZeroOS</strong>${nav}</nav><main class="main"></main></div>`;
  const main = $('.setup .main');
  const head = (title, text, optional) => `<div class="col" style="gap:.45em"><span class="muted">Step ${step} of ${steps.length}${optional ? ' · you can skip this' : ''}</span><h1>${title}</h1><p class="muted" style="font-size:1.02em">${text}</p></div>`;
  if (step === 1) {
    main.innerHTML = `${head('Enter the setup code', 'The code was shown in the terminal when ZeroOS was installed. It makes sure nobody else on your network can claim this server.')}
      <form class="col"><label class="f">Setup code<input type="text" name="code" autocomplete="off" autocapitalize="characters" style="font-size:1.3rem;letter-spacing:.2em;max-width:11em" required></label>
      <p class="muted">Lost it? Run <code>sudo zeroos setup-code</code> on the mini PC.</p><div class="note bad hide" role="alert"></div>
      <div class="row"><span class="grow"></span><button class="btn pri" type="submit">Continue</button></div></form>`;
    const f = $('form', main); f.code.focus();
    f.onsubmit = async (e) => { e.preventDefault(); const n = $('.note', f); n.classList.add('hide');
      await busy($('button', f), async () => { try { const r = await POST('/api/setup/code', { code: f.code.value }); showSetup(2, { ticket: r.ticket }); } catch (err) { n.textContent = err.message; n.classList.remove('hide'); } }); };
  } else if (step === 2) {
    main.innerHTML = `${head('Create your account', "You'll be the owner: the one account that can always do everything.")}
      <form class="col"><label class="f">User name<input type="text" name="u" autocomplete="username" required></label>
      <label class="f">Password<input type="password" name="p" autocomplete="new-password" minlength="8" required></label>
      <label class="f">Password again<input type="password" name="p2" autocomplete="new-password" required></label>
      <div class="note bad hide" role="alert"></div><div class="row"><span class="grow"></span><button class="btn pri" type="submit">Continue</button></div></form>`;
    const f = $('form', main); f.u.focus();
    f.onsubmit = async (e) => { e.preventDefault(); const n = $('.note', f); n.classList.add('hide');
      if (f.p.value !== f.p2.value) { n.textContent = "The two passwords don't match."; n.classList.remove('hide'); return; }
      await busy($('button', f), async () => { try { const r = await POST('/api/setup/owner', { ticket: ctx.ticket, username: f.u.value, password: f.p.value }); S.user = r.user; localStorage.setItem('zeroos-setup', 'more'); showSetup(3); } catch (err) { n.textContent = err.message; n.classList.remove('hide'); } }); };
  } else if (step === 3) {
    main.innerHTML = `${head('Connect your NAS', 'Apps keep their own data on this mini PC. Your NAS gives them room for big things like films, photos and backups.', true)}<div data-nas></div>
      <div class="row"><span class="grow"></span><button class="btn" data-skip>Skip for now</button><button class="btn pri" data-next>Continue</button></div>`;
    nasFlow($('[data-nas]', main));
    $('[data-skip]', main).onclick = $('[data-next]', main).onclick = () => showSetup(4);
  } else if (step === 4) {
    main.innerHTML = `${head('Sharing online', 'Link a free playit.gg account to reach apps and game servers from outside your home, with no router setup.', true)}<div data-pl></div>
      <div class="row"><button class="btn" data-back>Back</button><span class="grow"></span><button class="btn" data-skip>Skip for now</button><button class="btn pri" data-next>Continue</button></div>`;
    playitLinkBox($('[data-pl]', main));
    $('[data-back]', main).onclick = () => showSetup(3);
    $('[data-skip]', main).onclick = $('[data-next]', main).onclick = () => showSetup(5);
  } else {
    main.innerHTML = `${head("You're ready", 'ZeroOS is set up. Get your first apps from the Store.')}
      <div class="row"><span class="grow"></span><button class="btn" data-home>Go to Home</button><button class="btn pri" data-go>Open the Store</button></div>`;
    const done = (to) => { localStorage.removeItem('zeroos-setup'); location.hash = to; showShell(); };
    $('[data-go]', main).onclick = () => done('#/store');
    $('[data-home]', main).onclick = () => done('#/');
  }
}

// --- the main screen: sidebar + one page -------------------------------------------
// A page works like the windows did before: it says what it shows (watch) and is
// drawn again when that changes. WINS holds the one page on screen.
const WINS = new Map();
const NAV = () => [
  ['home', 'Home', true], ['apps', 'Apps', true], ['store', 'Store', can('apps.install') || can('apps.custom')],
  ['sharing', 'Sharing online', true], ['storage', 'Storage', true], ['backups', 'Backups', can('backups.manage')],
  ['users', 'Users', can('users.manage')], ['system', 'System', can('system.view')],
];
function showShell() {
  WINS.clear();
  $('#root').innerHTML = `<div class="shell">
    <aside class="side" aria-label="ZeroOS">
      <a class="brand" href="#/">${brandHTML()}</a>
      <nav aria-label="Main" class="col" style="gap:.2em" data-nav></nav>
      <button class="me" data-me aria-label="Your account"><span class="av">${esc(S.user.username[0].toUpperCase())}</span><span><span class="nm">${esc(S.user.username)}</span><span class="muted">${esc(S.user.isOwner ? 'Owner' : S.user.role || 'Member')}</span></span></button>
    </aside>
    <div class="grow" style="min-width:0">
      <div class="topbar"><button class="iconbtn" data-menu aria-label="Menu"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button><h1 data-ttl></h1><button class="av" style="width:2.4em;height:2.4em;border:0;cursor:pointer" data-me2 aria-label="Your account">${esc(S.user.username[0].toUpperCase())}</button></div>
      <main class="main" id="page" tabindex="-1"></main>
    </div></div>`;
  const shell = $('.shell');
  $('[data-menu]').onclick = () => shell.classList.toggle('menu-open');
  shell.addEventListener('click', (e) => { if (shell.classList.contains('menu-open') && (e.target === shell || e.target.closest('.nav,.brand'))) shell.classList.remove('menu-open'); });
  const meMenu = (e) => { const r = e.currentTarget.getBoundingClientRect(); menu(Math.min(r.left, innerWidth - 240), r.top > innerHeight / 2 ? r.top - 150 : r.bottom + 6, [
    { label: 'Profile and password', run: () => go('#/profile') },
    { label: 'Activity', run: () => go('#/activity') }, '-',
    { label: 'Sign out', run: async () => { await POST('/api/logout').catch(() => 0); S.user = null; location.hash = ''; boot(); } }]); };
  $('[data-me]').onclick = meMenu; $('[data-me2]').onclick = meMenu;
  window.onhashchange = route;
  $('#page').innerHTML = '<div class="row" style="padding:2em 0"><span class="spinner dark"></span><span class="muted">Loading…</span></div>';
  // Pages show the apps, the attention list and the mini PC, so they are drawn once those are known.
  refresh().finally(() => { if ($('#page')) route(); });
  boot.timer = setInterval(refresh, 5000);
}
function drawNav() {
  const box = $('[data-nav]'); if (!box) return;
  const cur = (location.hash.slice(2).split(/[/?]/)[0]) || 'home';
  const n = S.attention.length;
  const h = NAV().filter((x) => x[2]).map(([k, l]) => `<a class="nav ${cur === k ? 'on' : ''}" href="#/${k === 'home' ? '' : k}" ${cur === k ? 'aria-current="page"' : ''}>${l}${k === 'home' && n ? `<span class="n" aria-label="${n} things need you">${n}</span>` : ''}</a>`).join('');
  if (box.dataset.h !== h) { box.dataset.h = h; box.innerHTML = h; }
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

// route draws the page for the address in the address bar.
function route() {
  if (!S.user || !$('#page')) return;
  closeMenu();
  $('.shell').classList.remove('menu-open');
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').map(decodeURIComponent);
  const [a, b, c] = parts;
  const page = $('#page');
  for (const w of WINS.values()) if (w.onClose) w.onClose();
  WINS.clear();
  page.innerHTML = '';
  const w = { key: location.hash || '#/', body: page, el: page, title: '' };
  WINS.set(w.key, w);
  const show = {
    '': () => homePage(w), home: () => homePage(w),
    apps: () => b ? appPage(w, b, c || 'overview') : appsPage(w),
    store: () => storePage(w, b),
    sharing: () => settingsPage(w, 'sharing'), storage: () => settingsPage(w, 'space'), backups: () => settingsPage(w, 'backups'),
    users: () => settingsPage(w, 'users'), system: () => settingsPage(w, 'system'), activity: () => settingsPage(w, 'activity'), profile: () => settingsPage(w, 'profile'),
  }[a || ''];
  (show || (() => homePage(w)))();
  drawNav();
  window.scrollTo(0, 0);
}
function setTitle(w, t) { w.title = t; const tt = $('[data-ttl]'); if (tt) tt.textContent = t; document.title = t + ' · ZeroOS'; }

// Kept names from the window days, so every part keeps working.
function openStore(showApp) { go(typeof showApp === 'string' ? '#/store/' + encodeURIComponent(showApp) : '#/store'); }
function openAppSettings(id, tab) { go('#/apps/' + encodeURIComponent(id) + (tab && tab !== 'overview' ? '/' + tab : '')); }
function openSettings(section) { go('#/' + ({ space: 'storage' }[section] || section || 'system')); }
function closeWin(key) { const id = key.replace(/^app(set)?:/, ''); if (location.hash.startsWith('#/apps/' + encodeURIComponent(id))) go('#/apps'); }

async function refresh() {
  if (!S.user || !$('#page')) return;
  try { const d = await GET('/api/desktop'); S.apps = d.apps; S.attention = d.attention; S.system = d.system || null; S.sharedCount = d.sharedCount; } catch (e) { return; }
  newVersionCheck(S.system && S.system.version);
  drawNav(); liveTick();
}

// After an update of ZeroOS, a page that was already open still runs the old version.
// With nothing open it reloads itself; otherwise it offers to, so nothing you have open is lost.
function newVersionCheck(v) {
  if (!v) return;
  if (!S.version) { S.version = v; return; }
  if (v === S.version || $('#newver')) return;
  if (!$('#layer').children.length && !document.activeElement.closest?.('form')) { location.reload(); return; }
  const t = el(`<div class="toast" id="newver" role="status" style="pointer-events:auto">ZeroOS was updated to ${esc(v)}. <button class="link" style="color:#fff;text-decoration:underline">Reload to use it</button></div>`);
  $('button', t).onclick = () => location.reload();
  $('#toasts').append(t);
}

// --- keeping the page current -------------------------------------------------------------
// The page says what it shows (w.watch: addresses to ask, or functions), and is drawn again
// when an answer changes. Never while you are busy in it: typing, a half-filled form,
// or an open dialog or menu.
const appsSig = () => JSON.stringify(S.apps.map((a) => [a.id, a.storeId, a.state, a.name, a.shared, a.update, a.address, a.net]));
function winBusy(w) {
  if ($('#layer').children.length) return true;
  const ae = document.activeElement;
  if (ae && w.el.contains(ae) && !ae.hasAttribute('data-keep') && // data-keep: lives through a redraw (the Store's search box)
     (ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(ae.type)))) return true;
  for (const i of $$('form input,form textarea,form select', w.body)) {
    if (i.hasAttribute('data-keep')) continue;
    if (i.type === 'checkbox' || i.type === 'radio') { if (i.checked !== i.defaultChecked) return true; }
    else if (i.tagName === 'SELECT') { if ([...i.options].some((o) => o.selected !== o.defaultSelected)) return true; }
    else if (i.value !== i.defaultValue) return true;
  }
  return false;
}
async function liveCheck(w) {
  if (!w.watch || w.liveRun) return;
  w.liveRun = true;
  try {
    const deps = w.watch(); if (!deps) return;
    const key = deps.map((d) => typeof d === 'string' ? d : d.url || 'fn').join('|');
    const parts = await Promise.all(deps.map((d) => typeof d === 'function' ? d() : GET(d.url || d).then((v) => JSON.stringify(d.pick ? d.pick(v) : v), () => 'gone')));
    if (!WINS.has(w.key) || WINS.get(w.key) !== w) return;
    const now = parts.join('\n');
    if (w.liveKey !== key) { w.liveKey = key; w.liveSig = now; return; } // a new page: this is what it shows
    if (now === w.liveSig) return;
    if (!winBusy(w)) return await liveApply(w, now);
    w.livePending = now;
    if (!w.liveWait) w.liveWait = setInterval(() => {
      if (WINS.get(w.key) !== w) { clearInterval(w.liveWait); w.liveWait = null; return; }
      if (winBusy(w) || w.liveRun) return;
      clearInterval(w.liveWait); w.liveWait = null;
      if (w.livePending !== w.liveSig) liveApply(w, w.livePending);
    }, 300);
  } catch (e) { /* next time */ } finally { w.liveRun = false; }
}
async function liveApply(w, now) {
  w.liveSig = now;
  const top = window.scrollY, open = $$('details', w.body).map((d) => d.open);
  try { await w.redrawQuiet(); } catch (e) { w.liveSig = null; return; }
  window.scrollTo(0, top);
  $$('details', w.body).forEach((d, i) => { if (open[i]) d.open = true; });
}
function liveKick(w) { w.liveKey = null; liveCheck(w); }
function liveTick() {
  for (const w of [...WINS.values()]) {
    if (w.appId && !S.apps.some((a) => a.id === w.appId)) { if (!$('#layer').children.length) go('#/apps'); continue; } // the app was removed
    if (w.tickFn && !winBusy(w)) w.tickFn();
    liveCheck(w);
  }
}

const BAD = ['waiting', 'crashed', 'failed'];
function appMenu(id, x, y) {
  const a = S.apps.find((v) => v.id === id); if (!a) return;
  const has = (p) => a.perms.includes(p);
  const running = !['stopped', 'failed'].includes(a.state);
  menu(x, y, [
    has('app.open') && !a.noGui && { label: 'Open', bold: true, run: () => openApp(id) },
    { label: 'Settings', run: () => openAppSettings(id) },
    a.update && has('app.update') && { label: a.update === 'newer build' ? 'Update (newer build)' : 'Update to ' + a.update, run: () => updateApp(id) },
    has('app.power') && '-',
    has('app.power') && running && { label: 'Restart', run: () => appAction(id, 'restart', 'Restarting ' + a.name + '…') },
    has('app.power') && running && { label: 'Stop', run: () => appAction(id, 'stop', 'Stopping ' + a.name + '…') },
    has('app.power') && !running && { label: 'Start', run: () => appAction(id, 'start', 'Starting ' + a.name + '…') },
    has('app.remove') && '-',
    has('app.remove') && { label: 'Remove', danger: true, run: () => removeApp(id) },
  ]);
}
async function appAction(id, action, msg) {
  toast(msg);
  try { await POST(`/api/apps/${id}/${action}`); } catch (e) { oops(e); }
  refresh();
}
async function removeApp(id) {
  const a = S.apps.find((v) => v.id === id); if (!a) return;
  const d = dialog(`<h2>Remove ${esc(a.name)}?</h2><p class="muted">The app is taken off this mini PC. Folders on your NAS are never touched.</p>
    <label class="check"><input type="checkbox" data-data checked>Also delete the app's own data (settings, database)</label>
    <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn danger solid" data-go>Remove</button></div>`);
  $('[data-go]', d.el).onclick = (e) => busy(e.currentTarget, async () => {
    await DEL(`/api/apps/${id}${$('[data-data]', d.el).checked ? '?data=1' : ''}`);
    d.close(); toast(a.name + ' was removed.'); await refresh(); closeWin('app:' + id);
  });
}

// Open an app: its own page, in a new tab.
async function openApp(id) {
  const a = S.apps.find((v) => v.id === id); if (!a) return;
  if (a.state === 'installing') return toast(a.name + ' is still installing.');
  if (a.state === 'updating') return toast(a.name + ' is being updated.');
  if (a.state === 'backup') return toast(a.name + ' is busy with a backup. It is back in a moment.');
  if (BAD.includes(a.state) || a.state === 'stopped' || a.noGui || !a.perms.includes('app.open')) return openAppSettings(id);
  const tab = window.open('', '_blank'); // opened right away, so the browser doesn't block it
  let info; try { info = await GET(`/api/apps/${id}/open`); } catch (e) { if (tab) tab.close(); return oops(e); }
  if (tab) { tab.opener = null; tab.location = info.url; } else window.open(info.url, '_blank', 'noopener');
}

// --- search everything (Ctrl+K) ------------------------------------------------------
function openPalette(start) {
  if ($('.palette')) return;
  const scrim = el(`<div class="scrim" style="background:rgba(21,25,31,.3)"><div class="palette" role="dialog" aria-label="Search"><input type="search" placeholder="Search apps, settings and the Store" aria-label="Search"><div class="res"></div></div></div>`);
  $('#layer').append(scrim);
  const inp = $('input', scrim), res = $('.res', scrim); let items = [], sel = 0, storeTimer;
  const close = () => scrim.remove();
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(); });
  const gear = sysIcon(SVG.gear, '#3A414C');
  const base = () => {
    const out = [];
    for (const a of S.apps) {
      if (!a.noGui && a.perms.includes('app.open')) out.push({ t: a.name, s: 'Open', i: icon(a.storeId, a.name), run: () => openApp(a.id) });
      out.push({ t: a.name + ' settings', s: 'App', i: icon(a.storeId, a.name), run: () => openAppSettings(a.id) });
      if (a.perms.includes('app.power')) out.push({ t: 'Restart ' + a.name, s: 'Action', i: icon(a.storeId, a.name), run: () => appAction(a.id, 'restart', 'Restarting ' + a.name + '…') });
      if (a.perms.includes('app.share')) out.push({ t: 'Share ' + a.name + ' online', s: 'Action', i: icon(a.storeId, a.name), run: () => openAppSettings(a.id, 'network') });
    }
    for (const [k, label, show] of NAV()) if (show) out.push({ t: label, s: 'Page', i: k === 'store' ? sysIcon(SVG.store, '#15191F') : gear, run: () => go('#/' + (k === 'home' ? '' : k)) });
    out.push({ t: 'Profile and password', s: 'Page', i: gear, run: () => go('#/profile') });
    out.push({ t: 'Activity', s: 'Page', i: gear, run: () => go('#/activity') });
    out.push({ t: 'Sign out', s: 'Action', i: gear, run: async () => { await POST('/api/logout').catch(() => 0); S.user = null; location.hash = ''; boot(); } });
    return out;
  };
  const draw = () => { res.innerHTML = items.length ? '' : '<p class="muted" style="padding:.8em">Nothing found.</p>';
    items.forEach((it, i) => { const b = el(`<button class="${i === sel ? 'on' : ''}">${it.i}<span class="grow">${esc(it.t)}</span><span class="muted">${esc(it.s)}</span></button>`); b.onclick = () => { close(); it.run(); }; b.onmousemove = () => { if (sel !== i) { sel = i; $$('button', res).forEach((x, j) => x.classList.toggle('on', j === i)); } }; res.append(b); }); };
  const filter = () => { const q = inp.value.trim().toLowerCase(); sel = 0;
    items = base().filter((it) => !q || q.split(/\s+/).every((w) => it.t.toLowerCase().includes(w))).slice(0, 12); draw();
    clearTimeout(storeTimer);
    if (q.length > 1 && can('apps.install')) storeTimer = setTimeout(async () => { try { const r = await GET('/api/store?q=' + encodeURIComponent(q)); if (inp.value.trim().toLowerCase() !== q) return;
      for (const a of r.apps.filter((x) => !x.installed).slice(0, 6)) items.push({ t: a.name, s: 'In the Store', i: icon(a.id, a.name), run: () => openStore(a.id) }); draw(); } catch (e) { /* ignore */ } }, 200); };
  inp.oninput = filter;
  inp.onkeydown = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); } else if (e.key === 'Enter' && items[sel]) { close(); items[sel].run(); } };
  if (start) inp.value = start;
  filter(); inp.focus();
}
document.addEventListener('keydown', (e) => {
  if (!S.user || !$('#page')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  else if (e.key === 'Escape' && $('.shell.menu-open')) $('.shell').classList.remove('menu-open');
});
window.addEventListener('DOMContentLoaded', boot);
