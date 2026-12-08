// ZeroOS web UI: the pages (Home, Apps, Store, an app, settings), NAS and playit flows, folder picker.
'use strict';

// --- adding a NAS share (used in setup and in Settings › Space) ----------------------
function nasFlow(box, onAdded) {
  box.innerHTML = `<div class="col">
    <div class="col" data-found><div class="row"><span class="spinner dark"></span><span class="muted">Looking for a NAS on your network…</span></div></div>
    <form class="col" data-login>
      <label class="f">NAS address<input type="text" name="host" placeholder="For example 192.168.1.20" required></label>
      <div class="row" style="align-items:flex-end"><label class="f grow">NAS username<input type="text" name="user" autocomplete="off"></label><label class="f grow">NAS password<input type="password" name="pass" autocomplete="off"></label></div>
      <p class="muted">Use an account from your NAS that can read and write the shares.</p>
      <div class="note bad hide" role="alert"></div>
      <div><button class="btn" type="submit">Show its shares</button></div>
    </form>
    <div class="col hide" data-shares></div><div class="col" data-added></div></div>`;
  const f = $('[data-login]', box), found = $('[data-found]', box), sharesBox = $('[data-shares]', box), added = $('[data-added]', box);
  POST('/api/storage/discover').then((r) => {
    if (!r.found.length) { found.innerHTML = `<p class="muted">No NAS found automatically. Type its address below.</p>`; return; }
    const row = (n) => `<button type="button" class="opt" data-host="${esc(n.host)}"><span class="grow"><strong>${esc(n.name)}</strong><br><span class="muted">${esc(n.host)}</span></span></button>`;
    const nas = r.found.filter((n) => n.nas), pcs = r.found.filter((n) => !n.nas);
    found.innerHTML = (nas.length ? `<h3>Found on your network</h3>` + nas.map(row).join('') : `<p class="muted">No NAS found automatically. Type its address below.</p>`)
      + (pcs.length ? `<details ${nas.length ? '' : 'open'}><summary class="muted" style="cursor:pointer">Other computers that share folders (${pcs.length})</summary><div class="col" style="margin-top:.5em">${pcs.map(row).join('')}</div></details>` : '');
    $$('[data-host]', found).forEach((b) => b.onclick = () => { $$('.opt', found).forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); f.host.value = b.dataset.host; f.user.focus(); });
    if (nas.length === 1) $('[data-host]', found).click();
  }).catch(() => { found.innerHTML = ''; });
  f.onsubmit = async (e) => {
    e.preventDefault(); const note = $('.note', f); note.classList.add('hide');
    await busy($('button', f), async () => {
      try {
        const r = await POST('/api/storage/list', { host: f.host.value, username: f.user.value, password: f.pass.value });
        if (!r.shares.length) throw new Error("This NAS has no shares this account can see.");
        sharesBox.classList.remove('hide');
        sharesBox.innerHTML = `<h3>Which shares can apps use?</h3><div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(10em,1fr))">${r.shares.map((s) => `<label class="opt"><input type="checkbox" value="${esc(s)}"><strong>${esc(s)}</strong></label>`).join('')}</div><div class="note bad hide" role="alert"></div><div><button class="btn pri" type="button">Add selected</button></div>`;
        $('button', sharesBox).onclick = (ev) => busy(ev.currentTarget, async () => {
          const n2 = $('.note', sharesBox); n2.classList.add('hide');
          const picks = $$('input:checked', sharesBox).map((i) => i.value);
          if (!picks.length) { n2.textContent = 'Tick at least one share.'; n2.classList.remove('hide'); return; }
          for (const share of picks) {
            try { await POST('/api/storage/shares', { name: share, host: f.host.value, share, username: f.user.value, password: f.pass.value });
              added.append(el(`<div class="note ok">✓ ${esc(share)} is connected and can be read and written.</div>`));
              $(`input[value="${CSS.escape(share)}"]`, sharesBox).closest('label').remove();
            } catch (err) { n2.textContent = share + ': ' + err.message; n2.classList.remove('hide'); }
          }
          if (!$$('input[type=checkbox]', sharesBox).length) { sharesBox.classList.add('hide'); sharesBox.innerHTML = ''; }
          if (onAdded) onAdded();
        });
      } catch (err) { note.textContent = err.message; note.classList.remove('hide'); }
    });
  };
}

// --- linking playit (used in setup and in Settings › Sharing online) ------------------
function playitLinkBox(box, onLinked) {
  let timer;
  const stop = () => clearInterval(timer);
  const draw = async () => {
    let info; try { info = (await GET('/api/sharing')).playit; } catch (e) { box.innerHTML = `<div class="note bad">${esc(e.message)}</div>`; return; }
    if (info.linked) { stop(); box.innerHTML = `<div class="note ok">✓ playit is linked${info.premium ? ' (Premium)' : ''}. You can share apps online from each app's settings.</div>`; if (onLinked) onLinked(); return; }
    box.innerHTML = `<div class="col"><div><button class="btn pri" data-link>Link playit account</button></div><div data-wait class="col hide"></div>
      <details><summary class="muted" style="cursor:pointer">I already have an agent secret key</summary><form class="row" style="margin-top:.6em;flex-wrap:nowrap"><input type="password" name="k" placeholder="Secret key" aria-label="Secret key" required><button class="btn">Use key</button></form></details></div>`;
    $('[data-link]', box).onclick = (e) => busy(e.currentTarget, async () => {
      const r = await POST('/api/sharing/claim');
      const w = $('[data-wait]', box); w.classList.remove('hide');
      w.innerHTML = `<p>1. Open this link and sign in to playit.gg (or make a free account):</p><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">Open playit.gg</a><p>2. Approve this computer there. This page continues by itself.</p><div class="row"><span class="spinner dark"></span><span class="muted" data-st>Waiting for you to open the link…</span></div>`;
      stop(); timer = setInterval(async () => {
        if (!document.body.contains(box)) return stop();
        try { const s = await GET('/api/sharing/claim'); const st = $('[data-st]', box);
          if (s.state === 'linked') { stop(); draw(); } else if (s.state === 'rejected') { stop(); w.innerHTML = '<div class="note bad">The link was declined on playit.gg. Try again.</div>'; } else if (st) st.textContent = s.state === 'approve' ? 'Waiting for you to approve it on playit.gg…' : 'Waiting for you to open the link…';
        } catch (err) { /* keep waiting */ }
      }, 3000);
    });
    $('form', box).onsubmit = (e) => { e.preventDefault(); busy($('button', e.target), async () => { await POST('/api/sharing/key', { secret: e.target.k.value }); draw(); }); };
  };
  draw();
}

// --- secure (https) addresses -------------------------------------------------------------
// playit only lets a person make these, on playit.gg. ZeroOS shows what to fill in there,
// then finds the tunnel by itself.
function secureBox(o) { // o: { secure, premium, port, what, canSetUp }
  const x = o.secure;
  if (x) return `<div class="box"><div class="between"><h3>Secure address</h3><span class="badge ${x.cert && !x.problem ? 'ok' : 'warn'}">${x.problem ? 'Switched off on playit.gg' : x.cert ? 'Encrypted' : 'Needs a change'}</span></div>
    <div class="row" style="flex-wrap:nowrap"><code class="addr grow">${esc(x.address)}</code><button class="btn sm" data-copy="${esc(x.address)}">Copy</button></div>
    ${x.problem ? `<div class="note warn">playit.gg has this tunnel switched off: ${esc(x.problem)}</div>` : x.cert ? `<span class="muted">Browsers and phone and TV apps trust this address, with no warning. Right after it is made, playit needs about a minute to fetch its certificate.</span>`
      : `<div class="note warn">This tunnel doesn't use playit's certificate yet, so the address won't open. On playit.gg, open the tunnel "${esc(x.name)}" and set <strong>TLS Termination</strong> to <strong>letsencrypt</strong>.</div>`}</div>`;
  if (!o.canSetUp) return '';
  if (!o.premium) return `<div class="box"><h3>Secure address</h3><span class="muted">An address that starts with https:// and opens without a warning needs playit Premium.</span></div>`;
  return `<div class="box"><div class="between"><h3>Secure address</h3><span class="badge prem">Premium</span></div>
    <span class="muted">An address that starts with https://, which browsers and phone and TV apps trust. playit only lets you make it on their website, once for ${esc(o.what)}. ZeroOS finds it by itself afterwards.</span>
    <details><summary class="link" style="cursor:pointer">Show me how</summary>
      <ol class="steps-list">
        <li>Open playit.gg and start a new tunnel.<div><a class="btn sm" href="https://playit.gg/account/setup/new-tunnel" target="_blank" rel="noopener">Open playit.gg</a></div></li>
        <li>As what to share, choose <strong>Website (HTTPS)</strong>.</li>
        <li>As the computer, choose <strong>ZeroOS</strong>.</li>
        <li>Fill in <strong>Http Port</strong> <code class="addr">${o.port}</code> <button class="btn sm" data-copy="${o.port}">Copy</button> and set <strong>TLS Termination</strong> to <strong>letsencrypt</strong>.</li>
        <li>As the address, pick a name. Premium includes three names that end in .playit.plus, and a name under one you already have (like jellyfin.yourname.playit.plus) doesn't use up another.</li>
      </ol>
      <div class="row"><button class="btn sm" data-seccheck>I've made it, check now</button><span class="muted" data-secmsg></span></div>
    </details></div>`;
}
function secureWire(root, redraw, found) { // found(): asks ZeroOS again and tells whether the tunnel is there now
  $$('[data-copy]', root).forEach((b) => { if (!b.onclick) b.onclick = () => copyText(b.dataset.copy); });
  const c = $('[data-seccheck]', root);
  if (c) c.onclick = () => busy(c, async () => { await POST('/api/sharing/refresh');
    if (await found()) { toast('Found it.'); redraw(); } else $('[data-secmsg]', root).textContent = 'Not found yet. Check the Http Port on playit.gg, then try again.'; });
}

// --- folder picker ---------------------------------------------------------------------
function pickFolder(title, hint) {
  return new Promise((resolve) => {
    let done = false, root = null, path = [];
    const d = dialog(`<h2>${esc(title)}</h2>${hint ? `<p class="muted">${esc(hint)}</p>` : ''}<nav class="row" data-crumbs style="gap:.3em;font-size:.9em" aria-label="Folder path"></nav><div class="list" data-list style="max-height:42vh;overflow:auto"></div>
      <div class="between"><button class="btn sm hide" data-new>New folder</button><span></span></div><div class="foot"><button class="btn" data-close>Cancel</button><button class="btn pri" data-ok disabled>Choose this folder</button></div>`, { wide: true, onClose: () => { if (!done) resolve(null); } });
    const list = $('[data-list]', d.el), crumbs = $('[data-crumbs]', d.el), okb = $('[data-ok]', d.el), newb = $('[data-new]', d.el);
    const draw = async () => {
      okb.disabled = !root; newb.classList.toggle('hide', !root);
      crumbs.innerHTML = `<button class="link" data-i="-1">All places</button>` + (root ? ` / <button class="link" data-i="0">${esc(root.label)}</button>` : '') + path.map((p, i) => ` / <button class="link" data-i="${i + 1}">${esc(p)}</button>`).join('');
      $$('button', crumbs).forEach((b) => b.onclick = () => { const i = +b.dataset.i; if (i < 0) { root = null; path = []; } else path = path.slice(0, i); draw(); });
      list.innerHTML = '<div class="row" style="padding:1em"><span class="spinner dark"></span></div>';
      try {
        if (!root) {
          const roots = await GET('/api/folders/roots');
          list.innerHTML = '';
          for (const r of roots) { const b = el(`<button class="frow" ${r.connected ? '' : 'disabled'}>${SVG.folder}<span class="grow"><strong>${esc(r.label)}</strong></span>${r.connected ? '' : '<span class="badge warn">Not connected</span>'}</button>`); b.onclick = () => { root = r; path = []; draw(); }; list.append(b); }
          if (roots.length === 1) list.append(el(`<p class="muted" style="padding:.8em 1em">No NAS share added yet. Add one under Storage to keep big files on your NAS.</p>`));
          return;
        }
        const items = await GET(`/api/folders?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent('/' + path.join('/'))}`);
        list.innerHTML = items.length ? '' : '<p class="muted" style="padding:.8em 1em">No folders in here. You can choose this folder, or make a new one.</p>';
        for (const it of items) { const b = el(`<button class="frow">${SVG.folder}<span class="grow">${esc(it.name)}</span><span class="muted">${it.items} ${it.items === 1 ? 'item' : 'items'}</span></button>`); b.onclick = () => { path.push(it.name); draw(); }; list.append(b); }
      } catch (e) { list.innerHTML = `<div class="note bad" style="margin:.8em">${esc(e.message)}</div>`; }
    };
    newb.onclick = () => { const n = dialog(`<h2>New folder</h2><form class="col"><label class="f">Name<input type="text" name="n" required></label><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Create</button></div></form>`);
      $('form', n.el).onsubmit = (e) => { e.preventDefault(); busy($('button.pri', n.el), async () => { await POST('/api/folders', { root: root.id, path: '/' + path.join('/'), name: e.target.n.value }); path.push(e.target.n.value.trim()); n.close(); draw(); }); }; };
    okb.onclick = () => { done = true; d.close(); resolve({ root: root.id, path: '/' + path.join('/'), label: root.label + (path.length ? ' / ' + path.join(' / ') : '') }); };
    draw();
  });
}


// --- page pieces ------------------------------------------------------------------------------
const pageHead = (title, sub, actions = '') => `<div class="head"><div class="t"><h1 class="dup">${title}</h1>${sub ? `<p class="muted" style="font-size:1em">${sub}</p>` : ''}</div>${actions}</div>`;
const crumb = (href, label, here) => `<p class="crumb"><a href="${href}">${esc(label)}</a> › ${esc(here)}</p>`;
const lrow = (title, sub, right = '', attrs = '') => `<div class="lrow" ${attrs}><div class="lbl"><p>${title}</p>${sub ? `<p>${sub}</p>` : ''}</div>${right}</div>`;
const sw = (attrs, on, label, disabled) => `<input type="checkbox" class="switch" ${attrs} ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''} aria-label="${esc(label)}">`;
const SEARCH_SVG = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const DRIVE_SVG = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#3A414C" stroke-width="2" stroke-linejoin="round"><rect x="2" y="7" width="20" height="10" rx="2"/><path d="M6 11h.01M10 11h.01"/></svg>';
const NAS_SVG = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#3A414C" stroke-width="2" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h3"/></svg>';
const greyIcon = (svg) => `<span class="ic" style="--c:#ECEDEA;--s:2.9em">${svg}</span>`;

const STATE_TEXT = { running: 'Running', starting: 'Starting up…', stopped: 'Stopped', waiting: 'Waiting for your NAS', crashed: 'Stopped unexpectedly', failed: "Didn't install", installing: 'Installing…', removing: 'Removing…', updating: 'Updating…', backup: 'Busy with a backup…' };
const stateDot = (s) => `<span class="dot ${s === 'waiting' || ['installing', 'updating', 'backup', 'starting', 'removing'].includes(s) ? 'warn' : s === 'crashed' || s === 'failed' ? 'bad' : s === 'stopped' ? 'off' : ''}"></span>`;
function appStatus(a) {
  const bits = [STATE_TEXT[a.state] || a.state];
  if (a.state === 'running' && a.net === 'playit') bits.push('online with playit');
  else if (a.state === 'running' && a.net === 'forward') bits.push('online by port forwarding');
  else if (a.state === 'running' && a.shared) bits.push('shared online');
  if (a.update) bits.push('update ready');
  return bits.join(' · ');
}
function useText(u) { return u ? `CPU ${Math.round(u.cpu)}% · ${fmtBytes(u.mem)}` : ''; }
const attentionAction = (a) => a.appId ? ['Look at it', () => openAppSettings(a.appId)] : a.backups ? ['Check backups', () => go('#/backups')] : ['Check storage', () => go('#/storage')];
function attentionCards(list) {
  return list.map((a, i) => `<section class="card warn" style="flex-direction:row;align-items:center;flex-wrap:wrap;gap:1em">${a.appId ? icon(a.storeId, a.name) : greyIcon(NAS_SVG)}<p style="flex:1;min-width:14em;line-height:1.5">${esc(a.text)}</p><button class="btn pri" data-att="${i}">${attentionAction(a)[0]}</button></section>`).join('');
}
function wireAttention(root, list) { $$('[data-att]', root).forEach((b) => b.onclick = () => attentionAction(list[+b.dataset.att])[1]()); }

// --- Home ------------------------------------------------------------------------------------------
function homePage(w) {
  setTitle(w, 'Home');
  w.watch = () => [appsSig, () => JSON.stringify(S.attention), '/api/storage', { url: '/api/sharing', pick: (d) => [d.playit, d.tunnels.map((t) => [t.id, t.name, t.address, t.secure])] }].concat(can('backups.manage') ? ['/api/backups'] : []);
  w.redrawQuiet = () => homeDraw(w);
  homeDraw(w).then(() => liveKick(w));
}
async function homeDraw(w) {
  const [store, bk, sh] = await Promise.all([GET('/api/storage').catch(() => null), can('backups.manage') ? GET('/api/backups').catch(() => null) : null, GET('/api/sharing').catch(() => null)]);
  if (WINS.get(w.key) !== w) return;
  const running = S.apps.filter((a) => a.state === 'running').length, n = S.attention.length;
  const sub = `${esc(S.hostname)} · ${S.apps.length ? `${running} ${running === 1 ? 'app' : 'apps'} running` : 'no apps yet'}${n ? ` · ${n} ${n === 1 ? 'thing needs' : 'things need'} you` : ''}`;
  const s = S.system;
  const nas = store ? store.shares.filter((x) => x.connected && x.usage) : [];
  const nasUsed = nas.reduce((t, x) => t + x.usage.used, 0), nasTotal = nas.reduce((t, x) => t + x.usage.total, 0);
  const bar = (label, p) => `<span class="muted">${label}</span><div class="meter"><span style="width:${p}%"></span></div><span>${p}%</span>`;
  const mini = (rows) => rows ? `<div class="list" style="border-radius:.8em">${rows}</div>` : '';
  const more = (n, href, what) => n > 0 ? `<a class="link" href="${href}" style="font-size:.9em">${n} more ${what}</a>` : '';
  // Shared online: playit's state, then what is shared and where
  let shareHTML = '<p class="muted">Couldn\'t ask ZeroOS what is shared.</p>';
  if (sh) {
    const p = sh.playit, list = sh.tunnels.filter((t) => t.id || t.secure);
    const state = p.linked ? `<p class="muted"><span class="dot ${p.agentRunning ? '' : 'warn'}" style="margin-right:.45em;vertical-align:.1em"></span>${p.agentRunning ? 'Connected to playit' : 'playit agent isn\'t running'}${p.premium ? ' · Premium' : ''}${sh.remote && sh.remote.on ? ' · ZeroOS itself is reachable' : ''}</p>` : '';
    const row = (t) => { const addr = t.secure || t.address; return `<div class="lrow" style="padding:.7em .9em;gap:.7em">${t.kind === 'app' ? icon(t.storeId, t.name, '2.1em') : '<span class="ic" style="--c:#ECEDEA;--s:2.1em" title="A shared port"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#3A414C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/><rect x="2" y="6" width="20" height="12" rx="4"/></svg></span>'}<div class="lbl" style="min-width:8em"><p style="font-size:.95em">${esc(t.name)}</p><p style="font-size:.85em;overflow-wrap:anywhere">${addr ? esc(addr) : 'Getting its address…'}${t.kind === 'port' ? ' · port ' + t.localPort : ''}</p></div>${addr ? `<button class="btn sm" data-copy="${esc(addr)}">Copy</button>` : ''}</div>`; };
    shareHTML = !p.linked ? `<p class="muted">Nothing is reachable from outside your home yet. Link a free playit.gg account to share apps and game servers, with no router setup.</p>${can('playit.account') ? '<div><a class="btn" href="#/sharing">Link playit</a></div>' : ''}`
      : state + (list.length ? mini(list.slice(0, 5).map(row).join('')) + more(list.length - 5, '#/sharing', 'on Sharing online') : '<p class="muted">Nothing is shared yet. Choose playit on an app\'s Network tab.</p>');
  }
  // Backups: where, when, and how each app stands
  let backHTML = '';
  if (bk) {
    const p = bk.plan;
    if (!p.set) backHTML = `<p class="muted">Backups aren't set up yet. Choose a folder on your NAS, and every app is copied there by itself.</p><div><a class="btn" href="#/backups">Set up backups</a></div>`;
    else {
      const when = p.when === 'off' ? 'Automatic backups are off' : `${p.when === 'weekly' ? 'Every Sunday' : 'Every night'} at ${String(p.hour).padStart(2, '0')}:00`;
      const apps = [...bk.apps].sort((x, y) => (x.count ? 1 : 0) - (y.count ? 1 : 0) || (x.last || 0) - (y.last || 0));
      const row = (x) => `<div class="lrow" style="padding:.7em .9em;gap:.7em">${icon(x.storeId, x.name, '2.1em')}<div class="lbl" style="min-width:8em"><p style="font-size:.95em">${esc(x.name)}</p><p style="font-size:.85em;${x.count ? '' : 'color:var(--warn);font-weight:600'}">${x.count ? 'Last: ' + esc(fmtTime(x.last)) + ` · ${x.count} kept` : 'No backup yet'}</p></div></div>`;
      backHTML = `<p class="muted"><span class="dot ${p.connected ? '' : 'warn'}" style="margin-right:.45em;vertical-align:.1em"></span>${esc(p.label)}${p.connected ? '' : ' · not connected'}</p>
        <p class="muted">${when}${p.last ? ' · last run ' + esc(fmtTime(p.last)) : ''}${p.running ? ' · <strong>running now</strong>' : ''}</p>
        ${p.problem ? `<div class="note warn" style="padding:.6em .8em;font-size:.9em">${esc(p.problem)}</div>` : ''}
        ${apps.length ? mini(apps.slice(0, 5).map(row).join('')) + more(apps.length - 5, '#/backups', 'on Backups') : '<p class="muted">No apps to back up yet.</p>'}`;
    }
  }
  w.body.innerHTML = `
    <div class="head"><div class="t"><h1>Hi, ${esc(S.user.username)}</h1><p class="muted" style="font-size:1em">${sub}</p></div>
      <label class="search" style="width:min(22em,100%)"><span class="vh">Search apps, settings and the Store</span>${SEARCH_SVG}<input type="search" data-q placeholder="Search apps, settings, store"></label></div>
    ${attentionCards(S.attention)}
    <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(min(20em,100%),1fr))">
      <section class="card" style="grid-column:1/-1">
        <div class="between"><h2>Your apps</h2>${can('apps.install') ? '<a class="link" href="#/store">Get more</a>' : ''}</div>
        ${S.apps.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(15em,100%),1fr));gap:.7em">${S.apps.map((a) => `<a class="apptile" href="#/apps/${encodeURIComponent(a.id)}" data-app="${esc(a.id)}">${icon(a.storeId, a.name)}<span class="grow"><strong style="display:block">${esc(a.name)}</strong><span class="st" title="${esc(appStatus(a))}">${stateDot(a.state)}<span>${esc(appStatus(a))}</span></span></span></a>`).join('')}</div>`
          : `<div class="empty"><p class="muted">Your apps show up here.${can('apps.install') ? ' Get your first one from the Store.' : ''}</p>${can('apps.install') ? '<a class="btn pri" href="#/store">Open the Store</a>' : ''}</div>`}
      </section>
      ${s ? `<section class="card"><h2>This mini PC</h2><div class="stats">${bar('CPU', Math.round(s.cpu))}${bar('Memory', pct(s.memUsed, s.memTotal))}${bar('SSD', pct(s.ssd.used, s.ssd.total))}${nasTotal ? bar('NAS', pct(nasUsed, nasTotal)) : ''}</div></section>` : ''}
      <section class="card"><div class="between"><h2>Shared online</h2><a class="link" href="#/sharing">Manage</a></div>${shareHTML}</section>
      ${bk ? `<section class="card"><div class="between"><h2>Backups</h2><a class="link" href="#/backups">Open</a></div>${backHTML}</section>` : ''}
    </div>`;
  wireAttention(w.body, S.attention);
  $$('[data-copy]', w.body).forEach((b) => b.onclick = () => copyText(b.dataset.copy));
  const q = $('[data-q]', w.body);
  q.onfocus = () => { q.blur(); openPalette(); };
  $$('[data-app]', w.body).forEach((t) => t.addEventListener('contextmenu', (e) => { e.preventDefault(); appMenu(t.dataset.app, e.clientX, e.clientY); }));
}

// --- Apps ------------------------------------------------------------------------------------------
function appsPage(w) {
  setTitle(w, 'Apps');
  w.filter = w.filter || 'all';
  w.watch = () => [appsSig, { url: '/api/appstats', pick: (u) => Object.keys(u) }];
  w.redrawQuiet = () => appsDraw(w);
  w.tickFn = () => appsUsage(w);
  appsDraw(w).then(() => liveKick(w));
}
async function appsUsage(w) {
  let u; try { u = await GET('/api/appstats'); } catch (e) { return; }
  if (WINS.get(w.key) !== w) return;
  $$('[data-use]', w.body).forEach((x) => { x.textContent = useText(u[x.dataset.use]); });
}
async function appsDraw(w) {
  const running = S.apps.filter((a) => a.state === 'running').length;
  const filters = [['all', 'All', () => true], ['running', 'Running', (a) => a.state === 'running'], ['bad', 'Needs you', (a) => BAD.includes(a.state) || a.update], ['shared', 'Shared online', (a) => a.shared]];
  const pick = filters.find((f) => f[0] === w.filter) || filters[0];
  const list = S.apps.filter(pick[2]);
  const action = (a) => {
    if (a.state === 'waiting') return '<a class="btn" href="#/storage">Check storage</a>';
    if (a.update && a.perms.includes('app.update')) return `<button class="btn" data-upd="${esc(a.id)}">Update</button>`;
    if (!a.noGui && a.perms.includes('app.open') && a.state === 'running') return `<button class="btn" data-open="${esc(a.id)}">Open</button>`;
    return `<a class="btn" href="#/apps/${encodeURIComponent(a.id)}">Settings</a>`;
  };
  w.body.innerHTML = pageHead('Apps', S.apps.length ? `${S.apps.length} ${S.apps.length === 1 ? 'app' : 'apps'} · ${running} running` : 'No apps yet',
    `${S.apps.length ? '<button class="btn" data-checkall>Check for updates</button>' : ''}${can('apps.custom') ? '<button class="btn" data-own>Add your own (compose file)</button>' : ''}${can('apps.install') ? '<a class="btn pri" href="#/store">Get more</a>' : ''}`) + `
    <section class="group" aria-label="Installed apps">
      <div class="gh"><div class="chips" role="group" aria-label="Show">${filters.map((f) => `<button class="chip ${f === pick ? 'on' : ''}" data-f="${f[0]}" aria-pressed="${f === pick}">${f[1]}</button>`).join('')}</div></div>
      ${list.map((a) => `<div class="lrow" data-row="${esc(a.id)}">${icon(a.storeId, a.name)}<div class="lbl"><a href="#/apps/${encodeURIComponent(a.id)}" style="color:inherit;text-decoration:none;font-weight:600;font-size:1.02em">${esc(a.name)}</a><p class="sub" style="display:flex;align-items:center;gap:.45em;flex-wrap:wrap">${stateDot(a.state)}${esc(appStatus(a))}${a.problem && BAD.includes(a.state) ? ' · ' + esc(a.problem) : ''}${a.address ? ` · <button class="link" data-copy="${esc(a.address)}" title="Copy">${esc(a.address)}</button>` : ''}</p></div><span class="muted" style="min-width:10em" data-use="${esc(a.id)}"></span>${action(a)}</div>`).join('') || `<div class="lrow"><p class="muted">${S.apps.length ? 'No apps here.' : 'Nothing installed yet.'}</p></div>`}
    </section>`;
  $$('[data-f]', w.body).forEach((b) => b.onclick = () => { w.filter = b.dataset.f; appsDraw(w); });
  $$('[data-copy]', w.body).forEach((b) => b.onclick = () => copyText(b.dataset.copy));
  $$('[data-open]', w.body).forEach((b) => b.onclick = () => openApp(b.dataset.open));
  $$('[data-upd]', w.body).forEach((b) => b.onclick = () => updateApp(b.dataset.upd));
  $$('[data-row]', w.body).forEach((r) => r.addEventListener('contextmenu', (e) => { e.preventDefault(); appMenu(r.dataset.row, e.clientX, e.clientY); }));
  const own = $('[data-own]', w.body); if (own) own.onclick = () => customWizard();
  const ca = $('[data-checkall]', w.body); if (ca) ca.onclick = () => busy(ca, async () => { try { const r = await POST('/api/apps/check'); await refresh(); appsDraw(w); toast(r.updates ? `${r.updates} ${r.updates === 1 ? 'app has' : 'apps have'} an update.` : 'Every app is up to date.'); } catch (e) { oops(e); } });
  appsUsage(w);
}

// --- Store ---------------------------------------------------------------------------------
const catName = (c) => ({ ai: 'AI', iot: 'Smart home' }[c] || c.charAt(0).toUpperCase() + c.slice(1));
const STORE = { q: '', cat: '', verified: false, installedOnly: false }; // kept while you look at an app and come back
const sourceTag = (a) => a.verified ? '<span class="badge ok">Verified</span>' : a.catalog === 'casaos' ? '<span class="badge mute">CasaOS</span>' : '<span class="badge mute">Community</span>';
function storePage(w, sid) {
  setTitle(w, 'Store');
  w.seq = 0;
  w.list = () => { w.page = null; const r = storeList(w, ++w.seq); liveKick(w); return r; };
  w.show = (id) => { clearTimeout(w.qt); w.page = id; const r = storeApp(w, id, ++w.seq); liveKick(w); return r; };
  w.watch = () => w.page ? ['/api/store/' + encodeURIComponent(w.page), appsSig] : [`/api/store?q=${encodeURIComponent(STORE.q)}&cat=${encodeURIComponent(STORE.cat)}${STORE.verified ? '&verified=1' : ''}`, appsSig];
  w.redrawQuiet = () => w.page ? storeApp(w, w.page, ++w.seq) : storeList(w, ++w.seq);
  if (sid) w.show(sid); else w.list();
}
async function storeList(w, seq) {
  const st = STORE;
  let r; try { r = await GET(`/api/store?q=${encodeURIComponent(st.q)}&cat=${encodeURIComponent(st.cat)}${st.verified ? '&verified=1' : ''}`); } catch (e) { if (seq === w.seq) w.body.innerHTML = `<div class="note bad">${esc(e.message)}</div>`; return; }
  if (seq !== w.seq) return;
  if (!$('[data-q]', w.body)) {
    w.body.innerHTML = pageHead('Store', '', can('apps.custom') ? '<button class="btn" data-own>Add your own (compose file)</button>' : '') + `
      <label class="search"><span class="vh">Search the store</span>${SEARCH_SVG}<input type="search" data-q data-keep placeholder="Search, for example photos, passwords or Minecraft" style="min-height:3.3em;font-size:1.05rem"></label>
      <div class="chips" role="group" aria-label="Filter" data-chips></div><p class="muted" data-info></p>
      <section class="group" data-res aria-label="Apps in the store"></section>`;
    $('[data-q]', w.body).value = st.q;
    $('[data-q]', w.body).oninput = (e) => { clearTimeout(w.qt); w.qt = setTimeout(() => { st.q = e.target.value; w.list(); }, 200); };
    const own = $('[data-own]', w.body); if (own) own.onclick = () => customWizard();
  }
  const chips = $('[data-chips]', w.body);
  chips.innerHTML = `<button class="chip ${!st.cat && !st.installedOnly ? 'on' : ''}" data-c="">All</button>${r.categories.map((c) => `<button class="chip ${st.cat === c ? 'on' : ''}" data-c="${esc(c)}">${esc(catName(c))}</button>`).join('')}<button class="chip ${st.installedOnly ? 'on' : ''}" data-inst>Installed</button><button class="chip ${st.verified ? 'on' : ''}" data-v aria-pressed="${st.verified}">Only verified</button>`;
  $$('[data-c]', chips).forEach((b) => b.onclick = () => { st.cat = b.dataset.c; st.installedOnly = false; w.list(); });
  $('[data-inst]', chips).onclick = () => { st.installedOnly = !st.installedOnly; st.cat = ''; w.list(); };
  $('[data-v]', chips).onclick = () => { st.verified = !st.verified; w.list(); };
  const apps = st.installedOnly ? r.apps.filter((a) => a.installed) : r.apps;
  $('[data-info]', w.body).innerHTML = (r.loading ? `The store is still loading the rest of its catalog. ${can('store.repos') ? '<button class="link" data-sync>Load it now</button>' : 'Try again in a moment.'} ` : '') + (r.total ? `${apps.length} of ${r.total} apps, from the ZeroOS and CasaOS catalogs. <span class="badge ok">Verified</span> passed ZeroOS's install test.` : '');
  const sy = $('[data-sync]', w.body); if (sy) sy.onclick = (e) => busy(e.currentTarget, async () => { await POST('/api/store/sync'); w.list(); });
  const res = $('[data-res]', w.body);
  res.innerHTML = `<div class="gh"><h2>${st.q ? 'Results' : st.installedOnly ? 'Installed' : st.cat ? esc(catName(st.cat)) : 'All apps'}</h2></div>` + (r.total && !apps.length ? '<div class="lrow"><p class="muted">No apps match.</p></div>' : '');
  for (const a of apps) {
    const inst = a.installed && S.apps.find((x) => x.id === a.installed);
    const row = el(`<div class="lrow">${icon(a.id, a.name)}<div class="lbl"><p style="display:flex;gap:.5em;align-items:center;flex-wrap:wrap"><a href="#/store/${encodeURIComponent(a.id)}" style="color:inherit;text-decoration:none">${esc(a.name)}</a> ${sourceTag(a)}</p><p>${esc(a.shortDesc)}</p></div>${inst && !inst.noGui && inst.perms.includes('app.open') ? `<button class="btn" data-open>Open</button>` : a.installed ? `<a class="btn" href="#/apps/${encodeURIComponent(a.installed)}">Installed</a>` : can('apps.install') ? `<a class="btn pri" href="#/store/${encodeURIComponent(a.id)}">Get</a>` : ''}</div>`);
    const ob = $('[data-open]', row); if (ob) ob.onclick = () => openApp(inst.id);
    res.append(row);
  }
}
async function storeApp(w, id, seq) {
  let r; try { r = await GET('/api/store/' + encodeURIComponent(id)); } catch (e) { w.body.innerHTML = `${crumb('#/store', 'Store', 'Not found')}<div class="note bad">${esc(e.message)}</div>`; return; }
  if (seq !== w.seq) return;
  const a = r.app, inst = S.apps.find((x) => x.storeId === id);
  setTitle(w, a.name);
  const about = (a.description || '').split(/\n#+\s*Folder Info/i)[0].replace(/^#+\s*/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]{1,2}/g, '').trim();
  w.body.innerHTML = `${crumb('#/store', 'Store', a.name)}
    <div class="head">${icon(a.id, a.name, '4.6em')}<div class="t"><h1>${esc(a.name)}</h1><div class="row" style="gap:.4em;margin-top:.5em">${sourceTag(a)}${a.categories.map((c) => `<span class="badge mute">${esc(catName(c))}</span>`).join('')}</div></div>
      <div class="row">${inst && inst.update && inst.perms.includes('app.update') ? `<button class="btn" data-upd>${inst.update === 'newer build' ? 'Update' : 'Update to ' + esc(inst.update)}</button>` : ''}${inst ? `<a class="btn" href="#/apps/${encodeURIComponent(inst.id)}">Settings</a>${!inst.noGui && inst.perms.includes('app.open') ? '<button class="btn" data-open>Open</button>' : ''}` : ''}${can('apps.install') ? `<button class="btn pri" data-get>${inst ? 'Get another copy' : 'Get'}</button>` : ''}</div></div>
    <p style="font-size:1.1em">${esc(a.shortDesc)}</p>
    ${a.usesDocker ? '<div class="note warn">This app controls Docker on the whole mini PC (it needs that to do its job), so only the owner can install it.</div>' : ''}
    <section class="card"><h2>About</h2><div class="desc">${esc(about) || '<span class="muted">No description.</span>'}</div>
    ${a.catalog === 'casaos' ? '<p class="muted">From the CasaOS app store, adapted by ZeroOS so it installs the same way as the rest.</p>' : ''}
    ${a.website ? `<p class="muted">Website: <a href="${esc(a.website)}" target="_blank" rel="noopener noreferrer">${esc(a.website)}</a></p>` : ''}</section>`;
  const ob = $('[data-open]', w.body); if (ob) ob.onclick = () => openApp(inst.id);
  const gb = $('[data-get]', w.body); if (gb) gb.onclick = () => installWizard(a, r.gpuAvailable && a.catalog !== 'casaos', r);
  const upb = $('[data-upd]', w.body); if (upb) upb.onclick = () => updateApp(inst.id);
}
// --- how an app is reached ------------------------------------------------------------------
// netChooser asks how people reach an app, before it is installed (or later, on its Network tab).
// o: { name, ports, way, outside (keys, or null for the suggested ones), lan, lanWhy, playitLinked, clashes, addr, addrVars, tell, env }
const portKey = (p) => `${p.service}/${p.container}/${p.proto}`;
function portGroups(ports) { // a port with TCP and UDP is one line
  const out = [];
  for (const p of ports) { const g = out.find((x) => x.service === p.service && x.container === p.container && x.host === p.host); if (g) g.list.push(p); else out.push({ service: p.service, container: p.container, host: p.host, page: p.page, homeOnly: p.homeOnly, list: [p] }); if (p.page) out.find((x) => x.list.includes(p)).page = true; }
  return out;
}
const protoText = (g) => g.list.map((p) => p.proto.toUpperCase()).join(' and ');
function portText(g, many) { return `Port ${g.container} ${protoText(g)}${g.page ? ' · its page' : ''}${many ? ` · ${esc(g.service)}` : ''}`; }
function netChooser(o) {
  const groups = portGroups(o.ports || []), many = new Set((o.ports || []).map((p) => p.service)).size > 1;
  const chosen = (g) => o.outside ? g.list.some((p) => o.outside.includes(portKey(p))) : !g.homeOnly;
  const way = o.way || 'home';
  const opt = (v, title, text, off) => `<label class="opt" style="align-items:flex-start${off ? ';opacity:.6' : ''}"><input type="radio" name="netway" value="${v}" ${way === v ? 'checked' : ''} ${off ? 'disabled' : ''} style="margin-top:.2em"><span class="grow"><strong>${title}</strong><br><span class="muted">${text}</span></span></label>`;
  const clash = (o.clashes || []).map((c) => o.lan ? `<div class="note info">Port ${c.port} ${c.proto.toUpperCase()} is already used by ${esc(c.by)} on this mini PC. ${esc(o.name)} still has it on its own address at home; it just isn't on the mini PC's address too.</div>`
    : `<div class="note bad">Port ${c.port} ${c.proto.toUpperCase()} is already used by ${esc(c.by)} on this mini PC, so ${esc(o.name)} can't have it. ${o.lanWhy ? esc(o.lanWhy) : ''} Stop that app first, or change the port in the compose file.</div>`).join('');
  const html = `<div class="col" style="gap:.6em" data-net>
    <strong>How do people reach ${esc(o.name)}?</strong>
    ${opt('home', 'Only at home', o.lan ? `It gets its own address on your home network, like a TV or phone. Nothing outside your home reaches it.` : `Devices at home reach it on this mini PC's address. ${o.lanWhy ? esc(o.lanWhy) : ''}`)}
    ${opt('playit', 'From anywhere, with playit', o.playitLinked ? 'playit.gg makes a way in, with no router setup. ZeroOS makes the tunnels before it starts and tells it its address.' : 'Link a playit account under Sharing online first.', !o.playitLinked && way !== 'playit')}
    ${opt('forward', 'From anywhere, with port forwarding', 'Your router sends the ports to it. ZeroOS asks the router, and if the router doesn\'t allow that, shows you what to set up in it. It is then open to the whole internet, so use strong passwords.')}
    ${groups.length ? `<div class="box" data-outside><strong>Ports reached from outside</strong>${groups.map((g, i) => `<label class="check"><input type="checkbox" data-og="${i}" ${chosen(g) ? 'checked' : ''}>${portText(g, many)}${g.homeOnly ? ' <span class="muted">(for finding it at home)</span>' : ''}</label>`).join('')}</div>` : ''}
    ${(o.addr || []).length || (o.addrVars || []).length ? `<div class="box"><strong>Tell ${esc(o.name)} its address</strong><span class="muted">These settings look like where ${esc(o.name)} itself is reached. Ticked ones are given its address when it starts.</span>
      ${(o.addr || []).map((x) => `<label class="check"><input type="checkbox" data-tell="${esc(x.service + '/' + x.key)}" ${!o.tell || o.tell.includes(x.service + '/' + x.key) ? 'checked' : ''}><span><code>${esc(x.key)}</code> <span class="muted">(now ${esc(x.value)})</span></span></label>`).join('')}
      ${(o.addrVars || []).map((v) => `<label class="check"><input type="checkbox" data-tellvar="${esc(v)}" ${!o.env || !o.env[v] || o.env[v] === '{{zeroos.address}}' ? 'checked' : ''}><span><code>${esc(v)}</code></span></label>`).join('')}</div>` : ''}
    ${clash}
  </div>`;
  const wire = (root) => { const box = $('[data-net]', root); const show = () => { const v = $('input[name=netway]:checked', box)?.value || 'home'; const out = $('[data-outside]', box); if (out) out.classList.toggle('hide', v === 'home'); };
    $$('input[name=netway]', box).forEach((r) => r.onchange = show); show();
    $$('[data-tellvar]', box).forEach((c) => { const f = $(`[data-var="${CSS.escape(c.dataset.tellvar)}"]`, root); const sync = () => { if (f) { f.closest('label').classList.toggle('hide', c.checked); f.required = !c.checked; } }; c.addEventListener('change', sync); sync(); }); };
  const read = (root) => { const box = $('[data-net]', root); const net = $('input[name=netway]:checked', box)?.value || 'home';
    const outside = []; $$('[data-og]', box).forEach((c) => { if (c.checked) groups[+c.dataset.og].list.forEach((p) => outside.push(portKey(p))); });
    const tell = $$('[data-tell]', box).filter((c) => c.checked).map((c) => c.dataset.tell);
    const vars = {}; $$('[data-tellvar]', box).forEach((c) => { if (c.checked) vars[c.dataset.tellvar] = '{{zeroos.address}}'; });
    return { net, outside, tell, vars }; };
  return { html, wire, read };
}

// The install wizard asks only what has no good default.
function installWizard(a, gpuAvailable, r) {
  const fields = a.form.filter((f) => f.type !== 'random');
  const folders = {};
  const fieldHTML = (f) => {
    const id = 'ff-' + f.env_variable, def = f.default ?? '';
    if (f.type === 'boolean') return `<label class="check"><input type="checkbox" data-env="${esc(f.env_variable)}" ${def === true || def === 'true' ? 'checked' : ''}>${esc(f.label)}</label>`;
    if (f.options && f.options.length) return `<label class="f">${esc(f.label)}<select data-env="${esc(f.env_variable)}">${f.options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(def) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>${f.hint ? `<span class="muted" style="font-weight:400">${esc(f.hint)}</span>` : ''}</label>`;
    const type = f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : f.type === 'email' ? 'email' : 'text';
    return `<label class="f" for="${id}">${esc(f.label)}${f.required ? '' : ' (optional)'}<input id="${id}" type="${type}" data-env="${esc(f.env_variable)}" value="${esc(def)}" placeholder="${esc(f.placeholder || '')}" ${f.required ? 'required' : ''} autocomplete="off">${f.hint ? `<span class="muted" style="font-weight:400">${esc(f.hint)}</span>` : ''}</label>`;
  };
  const nc = netChooser({ name: a.name, ports: (r && r.ports) || [], lan: r && r.lan, lanWhy: r && r.lanWhy, playitLinked: r && r.playitLinked });
  const d = dialog(`<div class="row" style="flex-wrap:nowrap">${icon(a.id, a.name, '3.2em')}<div class="col" style="gap:.2em"><h2>Get ${esc(a.name)}</h2><span class="muted">A few quick questions, then it installs.</span></div></div>
    <form class="col">
      ${a.folders.map((n, i) => `<div class="box"><strong>${esc(n.label)}</strong><span class="muted">${esc(n.hint)}</span><div class="row"><code class="addr grow" data-fl="${i}">On this mini PC</code><button type="button" class="btn sm" data-pick="${i}">Choose folder</button></div></div>`).join('')}
      ${fields.map(fieldHTML).join('')}
      ${gpuAvailable ? `<label class="check"><input type="checkbox" data-gpu>Let it use this mini PC's graphics chip (faster video)</label>` : ''}
      ${nc.html}
      <p class="muted">Its own data goes on this mini PC's SSD.</p>
      <div class="note bad hide" role="alert"></div>
      <div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri" type="submit">Install</button></div>
    </form>`, { wide: true });
  nc.wire(d.el);
  $$('[data-pick]', d.el).forEach((b) => b.onclick = async () => { const n = a.folders[+b.dataset.pick]; const p = await pickFolder(n.label, n.hint); if (p) { folders[n.key] = { root: p.root, path: p.path }; $(`[data-fl="${b.dataset.pick}"]`, d.el).textContent = p.label; } });
  $('form', d.el).onsubmit = async (e) => {
    e.preventDefault(); const note = $('.note.bad[role=alert]', d.el); note.classList.add('hide');
    const env = {}; $$('[data-env]', d.el).forEach((i) => env[i.dataset.env] = i.type === 'checkbox' ? String(i.checked) : i.value);
    const n = nc.read(d.el);
    await busy($('button[type=submit]', d.el), async () => {
      try { const r = await POST('/api/apps', { storeId: a.id, env, folders, gpu: !!$('[data-gpu]', d.el)?.checked, net: n.net, outside: n.outside }); d.close(); refresh(); installProgress(a, r.job, r.appId); }
      catch (err) { note.textContent = err.message; note.classList.remove('hide'); }
    });
  };
}
// jobProgress follows an install, update or undo. o: { title, doing, okText(j), failToast, okToast, onFail(d), open }
function jobProgress(a, jobId, appId, o) {
  const d = dialog(`<div class="row" style="flex-wrap:nowrap">${icon(a.storeId || a.id, a.name, '3.2em')}<div class="col grow" style="gap:.2em"><h2>${esc(o.title)}</h2><div class="row"><span class="spinner dark" data-sp></span><span data-step class="muted">Starting…</span></div></div></div>
    <details><summary class="muted" style="cursor:pointer">Details</summary><pre class="log" data-log style="max-height:30vh;margin-top:.6em"></pre></details>
    <div class="foot"><button class="btn" data-close>Hide (it keeps ${esc(o.doing)})</button></div>`, { wide: true });
  const t = setInterval(async () => {
    let j; try { j = await GET('/api/jobs/' + jobId); } catch (e) { return; }
    if (!document.body.contains(d.el)) { if (j.done) { clearInterval(t); refresh(); toast(j.error ? o.failToast : o.okToast, !!j.error); } return; }
    $('[data-step]', d.el).textContent = j.step; const lg = $('[data-log]', d.el); lg.textContent = j.lines.join('\n'); lg.scrollTop = lg.scrollHeight;
    if (!j.done) return;
    clearInterval(t); refresh(); $('[data-sp]', d.el).remove();
    const foot = $('.foot', d.el);
    if (j.error) { $('[data-step]', d.el).innerHTML = `<span style="color:var(--bad)">${esc(j.error)}</span>`; $('details', d.el).open = true; foot.innerHTML = `<button class="btn" data-x>Close</button>`; if (o.onFail) o.onFail(d, foot); }
    else { $('[data-step]', d.el).textContent = o.okText; foot.innerHTML = `<button class="btn" data-x>Close</button>${a.noGui || !o.open ? '' : '<button class="btn pri" data-o>Open</button>'}`; const ob = $('[data-o]', d.el); if (ob) ob.onclick = async () => { d.close(); await refresh(); openApp(appId); }; }
    $('[data-x]', d.el).onclick = d.close;
  }, 1200);
}
function installProgress(a, jobId, appId) {
  jobProgress(a, jobId, appId, { title: 'Installing ' + a.name, doing: 'installing', okText: a.name + ' is ready. It is in Apps.', okToast: a.name + ' is ready.', failToast: a.name + " didn't install.", open: true,
    onFail: (d, foot) => { foot.insertAdjacentHTML('beforeend', '<button class="btn danger" data-rm>Remove it</button>'); $('[data-rm]', d.el).onclick = async () => { await DEL(`/api/apps/${appId}?data=1`).catch(oops); d.close(); refresh(); }; } });
}

// --- your own app, from a compose file ---------------------------------------------------
// customWizard(): add one. customWizard(id, src): change the one that is installed (src from /api/apps/id/compose).
function customWizard(id, src) {
  const edit = !!id, st = { name: src ? src.name : '', compose: src ? src.compose : '', page: src ? src.page : null, folders: {}, env: src ? { ...(src.env || {}) } : {}, files: src ? { ...(src.files || {}) } : {}, check: null, ctx: null,
    net: src ? src.net : 'home', outside: src ? src.outside : null, tell: src ? src.tell : null };
  const d = dialog('<div data-step class="col"></div>', { wide: true });
  const box = $('[data-step]', d.el);
  const step1 = () => {
    box.innerHTML = `<h2>${edit ? 'Change ' + esc(st.name) : 'Add your own app'}</h2>
      <p class="muted">${edit ? 'Change the compose file below. ZeroOS keeps a copy of the app first, so the change can be undone.' : 'Paste a docker-compose.yml. It runs exactly as written, the way docker compose up -d runs it, and you get an app like the ones from the Store: an icon, Open, its address, updates with undo.'}</p>
      <form class="col"><label class="f">Name<input type="text" name="n" maxlength="40" required value="${esc(st.name)}" placeholder="For example My website"></label>
      <label class="f">Compose file<textarea name="c" required spellcheck="false" style="min-height:16em;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em;white-space:pre;overflow:auto" placeholder="services:&#10;  web:&#10;    image: nginx&#10;    ports:&#10;      - &quot;8080:80&quot;">${esc(st.compose)}</textarea></label>
      <div class="note bad hide" role="alert"></div>
      <div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Next</button></div></form>`;
    $('[data-close]', box).onclick = d.close;
    $('form', box).onsubmit = (e) => { e.preventDefault(); const f = e.target, note = $('.note', box); note.classList.add('hide');
      busy($('button.pri', box), async () => { st.name = f.n.value.trim(); st.compose = f.c.value;
        try { st.ctx = await POST('/api/custom/check' + (edit ? '?app=' + encodeURIComponent(id) : ''), { compose: st.compose }); st.check = st.ctx.check; step2(); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); };
  };
  const step2 = () => {
    const c = st.check, web = c.ports.filter((p) => p.proto === 'tcp');
    const key = (p) => p.service + ':' + p.container;
    let sel = st.page && st.page.kind === 'port' && web.some((p) => key(p) === st.page.service + ':' + st.page.port) ? st.page.service + ':' + st.page.port : st.page && st.page.kind !== 'port' ? st.page.kind : web.length ? key(web[0]) : c.hostNet ? 'fixed' : 'none';
    const ports = c.ports.map((p) => ({ service: p.service, container: p.container, host: +p.published || 0, proto: p.proto, page: false }));
    const nc = netChooser({ name: st.name, ports, way: st.net, outside: st.outside, lan: st.ctx.lan, lanWhy: st.ctx.lanWhy, playitLinked: st.ctx.playitLinked, clashes: c.clashes, addr: c.addr, addrVars: c.addrVars, tell: st.tell, env: st.env });
    const blocked = !st.ctx.lan && c.clashes.length > 0;
    box.innerHTML = `<h2>${esc(st.name)}</h2>
      <form class="col">
      <div class="box"><strong>It runs</strong>${c.services.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
      ${c.warnings.length ? `<div class="note warn"><strong>Only add this if you trust where it came from.</strong>${c.warnings.map((x) => `<div>${esc(x)}</div>`).join('')}</div>` : ''}
      <label class="f">Where is the app's page?<select name="page">${web.map((p) => `<option value="${esc(key(p))}" ${sel === key(p) ? 'selected' : ''}>Port ${p.container} of ${esc(p.service)}${p.published ? ` (on the mini PC as ${esc(p.published)})` : ''}</option>`).join('')}
        <option value="fixed" ${sel === 'fixed' ? 'selected' : ''}>On another port, which I type</option><option value="none" ${sel === 'none' ? 'selected' : ''}>It has no page</option></select>
        <span class="muted" style="font-weight:400" data-pagehint></span></label>
      <label class="f hide" data-fixed>Port of the app's page<input type="number" name="fixed" min="1" max="65535" inputmode="numeric" value="${st.page && st.page.kind === 'fixed' ? st.page.port : ''}"></label>
      ${c.folders.map((f, i) => { const cur = st.folders[f.key] || (edit && src.folders && src.folders[f.key]); return `<div class="box"><strong>Folder the app sees as ${esc(f.container)}</strong><span class="muted">The file says ${esc(f.key)}. It stays there, or choose another folder, for example on your NAS.</span><div class="row"><code class="addr grow" data-fl="${i}">${cur && cur.root ? 'Chosen: ' + esc(cur.label || cur.path || 'a folder of yours') : 'As written: ' + esc(f.key)}</code><button type="button" class="btn sm" data-pick="${i}">Choose folder</button>${cur && cur.root ? `<button type="button" class="btn sm" data-asw="${i}">As written</button>` : ''}</div></div>`; }).join('')}
      ${c.files.map((f) => `<label class="f">What goes in ${esc(f)}<textarea data-file="${esc(f)}" spellcheck="false" style="min-height:6em;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em" placeholder="NAME=value">${esc(st.files[f] || '')}</textarea><span class="muted" style="font-weight:400">The compose file reads settings from this file. Paste its lines here; it can stay empty.</span></label>`).join('')}
      ${c.vars.map((v) => `<label class="f">${esc(v)}<input type="${/PASS|SECRET|TOKEN|KEY/i.test(v) ? 'password' : 'text'}" data-var="${esc(v)}" value="${esc(st.env[v] && st.env[v] !== '{{zeroos.address}}' ? st.env[v] : '')}" required autocomplete="off"><span class="muted" style="font-weight:400">The compose file expects a value for this.</span></label>`).join('')}
      ${nc.html}
      <p class="muted">Everything runs as written: the same ports, folders and settings as with docker compose up -d. Folders written as ./something are in the app's own folder on this mini PC's SSD.</p>
      <div class="note bad hide" role="alert"></div>
      <div class="foot"><button class="btn" type="button" data-back>Back</button><button class="btn pri" data-go ${blocked ? 'disabled' : ''}>${edit ? 'Save changes' : 'Install'}</button></div></form>`;
    nc.wire(box);
    const f = $('form', box), fixed = $('[data-fixed]', box), hint = $('[data-pagehint]', box);
    const showFixed = () => { const v = f.page.value; fixed.classList.toggle('hide', v !== 'fixed'); f.fixed.required = v === 'fixed';
      hint.textContent = v === 'fixed' ? 'For apps that open their port themselves.' : v === 'none' ? 'It gets no Open button. It works in the background.' : 'Open goes here, on the app\'s own address.'; };
    f.page.onchange = showFixed; showFixed();
    $('[data-back]', box).onclick = () => { collect(); step1(); };
    $$('[data-pick]', box).forEach((b) => b.onclick = async () => { const n = c.folders[+b.dataset.pick]; const p = await pickFolder('Folder the app sees as ' + n.container, 'The file says ' + n.key + '.'); if (p) { collect(); st.folders[n.key] = { root: p.root, path: p.path, label: p.label }; step2(); } });
    $$('[data-asw]', box).forEach((b) => b.onclick = () => { collect(); st.folders[c.folders[+b.dataset.asw].key] = { root: '', path: '' }; step2(); });
    const collect = () => { const v = f.page.value;
      st.page = v === 'none' ? { kind: 'none' } : v === 'fixed' ? { kind: 'fixed', port: +f.fixed.value || 0 } : { kind: 'port', service: v.slice(0, v.lastIndexOf(':')), port: +v.slice(v.lastIndexOf(':') + 1) };
      $$('[data-var]', box).forEach((i) => st.env[i.dataset.var] = i.value);
      $$('[data-file]', box).forEach((t) => st.files[t.dataset.file] = t.value);
      const n = nc.read(box); st.net = n.net; st.outside = n.outside; st.tell = n.tell; Object.assign(st.env, n.vars); };
    const send = (noUndo) => busy($('[data-go]', box), async () => {
      const note = $('.note.bad[role=alert]', box); note.classList.add('hide'); collect();
      const folders = {}; for (const [k, v] of Object.entries(st.folders)) folders[k] = { root: v.root, path: v.path };
      const body = { name: st.name, compose: st.compose, page: st.page, folders, env: st.env, files: st.files, net: st.net, outside: st.net === 'home' ? null : st.outside, tell: st.tell };
      const a = { id: 'custom', storeId: 'custom', name: st.name, noGui: st.page.kind === 'none' };
      try {
        if (!edit) { const r = await POST('/api/custom', body); d.close(); refresh(); installProgress(a, r.job, r.appId); return; }
        const r = await PUT(`/api/apps/${id}/compose`, { ...body, noUndo }); d.close(); refresh();
        jobProgress(a, r.job, id, { title: 'Changing ' + st.name, doing: 'changing it', okText: `${st.name} now runs the new compose file. You can undo this for a week on its page.`, okToast: st.name + ' was changed.', failToast: st.name + " wasn't changed.", open: true });
      } catch (err) {
        if (err.data && err.data.noSpace && !noUndo) { note.textContent = err.message + ' You can free up space first, or save without a way back.'; note.classList.remove('hide');
          const b = $('[data-go]', box); b.textContent = 'Save without a way back'; b.classList.remove('pri'); b.classList.add('danger'); f.onsubmit = (e) => { e.preventDefault(); send(true); };
        } else { note.textContent = err.message; note.classList.remove('hide'); }
      }
    });
    f.onsubmit = (e) => { e.preventDefault(); send(false); };
  };
  step1();
}

// --- updating an app, and going back -----------------------------------------------------------
// a: an installed app from S.apps. to: the version in the store.
function updateApp(id) {
  const a = S.apps.find((v) => v.id === id); if (!a || !a.update) return;
  const build = a.update === 'newer build'; // same version, newer download
  const d = dialog(`<div class="row" style="flex-wrap:nowrap">${icon(a.storeId, a.name, '3.2em')}<div class="col" style="gap:.2em"><h2>${build ? `Update ${esc(a.name)} to its newer build?` : `Update ${esc(a.name)} to ${esc(a.update)}?`}</h2><span class="muted">It stops for a moment while it updates.</span></div></div>
    <p>ZeroOS first keeps a copy of ${esc(a.name)} as it is now. If the new version doesn't start, the copy is put back by itself. Otherwise you can undo the update for a week.</p>
    <p class="muted">The copy holds the app's own data on this mini PC. Folders on your NAS aren't part of it.</p>
    <div class="note bad hide" role="alert"></div>
    <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn pri" data-go>Update</button></div>`, { wide: true });
  const go = (noUndo) => busy($('[data-go]', d.el), async () => {
    const note = $('.note', d.el);
    try { const r = await POST(`/api/apps/${id}/update`, { noUndo }); d.close(); refresh();
      jobProgress(a, r.job, id, { title: 'Updating ' + a.name, doing: 'updating', okText: `${a.name} is now on ${build ? 'the newer build' : a.update}. You can undo this for a week on its page.`, okToast: a.name + ' was updated.', failToast: a.name + " wasn't updated.", open: true });
    } catch (e) {
      if (e.data && e.data.noSpace && !noUndo) {
        note.textContent = e.message + ' You can free up space first, or update without a way back.'; note.classList.remove('hide');
        const b = $('[data-go]', d.el); b.textContent = 'Update without a way back'; b.classList.remove('pri'); b.classList.add('danger'); b.onclick = () => go(true);
      } else { note.textContent = e.message; note.classList.remove('hide'); }
    }
  });
  $('[data-go]', d.el).onclick = () => go(false);
}
async function undoUpdate(id, undo) {
  const a = S.apps.find((v) => v.id === id); if (!a) return;
  const was = undo.restore ? 'how it was before the backup was put back' : undo.edit ? 'its previous compose file' : undo.build ? 'the previous build' : undo.version;
  const what = undo.restore ? 'backup was put back' : undo.edit ? 'change' : 'update';
  if (!await confirmDlg(undo.restore ? `Go back to how ${a.name} was before?` : undo.edit ? `Go back to the previous compose file of ${a.name}?` : undo.build ? `Go back to the previous build of ${a.name}?` : `Go back to ${a.name} ${undo.version}?`, `${a.name} goes back to exactly how it was before the ${what} on ${fmtTime(undo.at)}. Anything you did in ${a.name} since then is lost. Folders on your NAS are not changed.`, 'Go back', true)) return;
  try { const r = await POST(`/api/apps/${id}/undo`); refresh();
    jobProgress(a, r.job, id, { title: undo.restore ? 'Putting ' + a.name + ' back as it was' : undo.edit ? 'Putting the previous compose file of ' + a.name + ' back' : undo.build ? 'Putting the previous build of ' + a.name + ' back' : 'Putting ' + a.name + ' ' + undo.version + ' back', doing: 'going back', okText: undo.restore ? `${a.name} is back to ${was}.` : `${a.name} is back on ${was}, as it was.`, okToast: undo.restore ? a.name + ' is back as it was.' : a.name + ' is back on ' + was + '.', failToast: a.name + " couldn't go back.", open: true });
  } catch (e) { oops(e); }
}

// --- one app's page ----------------------------------------------------------------------------
// homeAddr / outsideAddr: where an app is reached, for showing and copying.
const bare = (u) => (u || '').replace(/^https?:\/\//, '');
function homeAddr(n) { if (n.address.home) return bare(n.address.home); const p = n.ports.find((x) => x.home); return p ? p.home : n.ownIp || ''; }
// lanWaiting: the router is still being asked for the app's own address
const lanWaiting = (lan) => lan.can && lan.system && lan.on && !lan.ip && !lan.why;
function outsideAddr(n, d) { if (n.way === 'home') return ''; if (d && d.secure && d.secure.address) return d.secure.address; const p = n.ports.find((x) => x.page && x.outside) || n.ports.find((x) => x.outside); return p ? p.outside : ''; }
function appPage(w, id, tab) {
  w.appId = id; w.tab = tab;
  w.go = (t) => go('#/apps/' + encodeURIComponent(id) + (t === 'overview' ? '' : '/' + t));
  w.watch = () => ['/api/apps/' + id].concat(w.tab === 'overview' || w.tab === 'backups' ? [`/api/apps/${id}/backups`] : []).concat(w.tab === 'access' ? [`/api/apps/${id}/access`] : w.tab === 'activity' ? ['/api/activity?app=' + encodeURIComponent(id)] : []);
  w.redrawQuiet = () => appPageDraw(w, id);
  appPageDraw(w, id).then(() => liveKick(w));
}
async function appPageDraw(w, id) {
  w.tickFn = null;
  let d; try { d = await GET('/api/apps/' + id); } catch (e) { w.body.innerHTML = `${crumb('#/apps', 'Apps', id)}<div class="note bad">${esc(e.message)}</div>`; return; }
  if (WINS.get(w.key) !== w) return;
  const a = d.app, has = (p) => d.perms.includes(p);
  setTitle(w, a.name);
  if (w.tab === 'sharing' || w.tab === 'lan') w.tab = 'network';
  const tabs = [['overview', 'Overview', true], ['network', 'Network', true], ['backups', 'Backups', has('app.backups')], ['folders', 'Folders', has('app.settings')], ['access', 'Who can use it', has('app.access')], ['activity', 'Activity', true], ['log', 'Log', has('app.settings')], ['compose', 'Compose file', !!d.canCompose]].filter((t) => t[2]);
  if (!tabs.some((t) => t[0] === w.tab)) w.tab = 'overview';
  const running = !['stopped', 'failed', 'installing', 'updating', 'backup'].includes(a.state), working = ['updating', 'backup'].includes(a.state);
  const bad = BAD.includes(a.state);
  w.body.innerHTML = `${crumb('#/apps', 'Apps', a.name)}
    <div class="head">${icon(a.storeId, a.name, '4.4em')}<div class="t"><h1 class="dup">${esc(a.name)}</h1><p class="muted" style="display:flex;align-items:center;gap:.5em;flex-wrap:wrap;font-size:1em">${stateDot(a.state)}<span ${bad ? 'style="color:var(--warn);font-weight:600"' : ''}>${esc(STATE_TEXT[a.state] || a.state)}</span>${d.version && d.version !== 'custom' ? `<span>· ${esc(d.version)}</span>` : ''}<span data-mem></span></p></div>
      <div class="row">${has('app.power') ? (running ? `<button class="btn" data-act="restart">Restart</button><button class="btn" data-act="stop">Stop</button>` : a.state !== 'installing' ? `<button class="btn" data-act="start">Start</button>` : '') : ''}${has('app.open') && !a.noGui && running ? `<button class="btn pri" data-open>Open ${esc(a.name)}</button>` : ''}</div></div>
    ${a.problem ? `<div class="note warn">${esc(a.problem)}</div>` : ''}
    <div class="sub2"><nav class="subnav" aria-label="${esc(a.name)}">${tabs.map(([k, l]) => `<button data-t="${k}" class="${w.tab === k ? 'on' : ''}" ${w.tab === k ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav><div class="pane" data-apppane></div></div>`;
  $$('[data-t]', w.body).forEach((b) => b.onclick = () => w.go(b.dataset.t));
  const o = $('[data-open]', w.body); if (o) o.onclick = () => openApp(id);
  $$('[data-act]', w.body).forEach((b) => b.onclick = () => busy(b, async () => { await POST(`/api/apps/${id}/${b.dataset.act}`); refresh(); appPageDraw(w, id); }));
  GET('/api/appstats').then((u) => { const m = $('[data-mem]', w.body); if (m && u[id]) m.textContent = '· uses ' + fmtBytes(u[id].mem) + ' memory'; }).catch(() => 0);
  const pane = $('[data-apppane]', w.body);
  const redraw = () => { refresh(); appPageDraw(w, id); };
  return (APP_TABS[w.tab] || APP_TABS.overview)(w, pane, d, { a, has, running, working, redraw, id });
}
const APP_TABS = {
  async overview(w, pane, d, { a, has, running, working, redraw, id }) {
    let bk = null; if (has('app.backups')) bk = await GET(`/api/apps/${id}/backups`).catch(() => null);
    const n = d.net, home = homeAddr(n), out = outsideAddr(n, d);
    const p = bk && bk.plan;
    const newest = bk && bk.list.length ? bk.list[0] : null;
    const backSub = !bk ? '' : !p.set ? 'No place for backups has been chosen yet.' : !p.connected ? 'The place for backups isn\'t connected right now.' : newest ? `Last backup: ${esc(fmtTime(newest.at))}${bk.auto && p.when !== 'off' ? ` · ${p.when === 'weekly' ? 'every Sunday' : 'every night'} at ${String(p.hour).padStart(2, '0')}:00` : ''}` : 'No backup of this app yet.';
    const folderSub = d.folders.map((f) => `${esc(f.rootLabel)}${f.path && f.path !== '/' ? esc(f.path.replace(/\//g, ' › ')) : ''}${f.connected ? '' : ' (not connected)'}`).join(', ');
    pane.innerHTML = `
      ${a.noGui ? '<div class="note info">This app has no page of its own to open. It works in the background.</div>' : ''}
      ${d.update && !working ? `<section class="card hl" style="flex-direction:row;align-items:center;flex-wrap:wrap"><div class="lbl"><p>${d.update.build ? 'A newer build is ready' : 'Update to ' + esc(d.update.to)}</p><p>Its data is saved first, so you can undo it for a week.</p></div>${has('app.update') ? '<button class="btn pri" data-update>Update</button>' : ''}</section>` : ''}
      ${d.undo && !working ? `<section class="card" style="flex-direction:row;align-items:center;flex-wrap:wrap"><div class="lbl"><p>${d.undo.restore ? 'Backup put back' : d.undo.edit ? 'Changed' : 'Updated'} ${esc(fmtTime(d.undo.at))}</p><p>You can go back to ${d.undo.restore ? 'how it was just before that' : d.undo.edit ? 'the compose file as it was' : d.undo.build ? 'the previous build' : 'version ' + esc(d.undo.version)} until ${esc(fmtTime(d.undo.at + d.undoDays * 86400))}. The copy takes ${fmtBytes(d.undo.size)}.</p></div>${has('app.update') ? `<button class="btn" data-undo>${d.undo.restore ? 'Undo putting it back' : d.undo.edit ? 'Undo the change' : 'Undo the update'}</button><button class="btn" data-keepver>${d.undo.restore ? 'Keep it like this' : 'Keep this version'}</button>` : ''}</section>` : ''}
      <section class="group" aria-label="Reaching ${esc(a.name)}">
        ${home ? lrow('At home', `<code class="addr">${esc(home)}</code>${n.ports.some((p) => p.hostNet) ? ' · on the mini PC\'s own network' : ''}`, `<button class="btn sm" data-copy="${esc(home)}">Copy</button>`)
          : lanWaiting(d.lan) ? lrow('At home', 'Asking your router for its address…', '')
          : lrow('At home', `<code class="addr">${esc(n.hostIp)}</code> · ${n.hostNet ? 'on the mini PC\'s own network, on the ports it opens itself' : 'the mini PC; it has no ports of its own'}`, `<button class="btn sm" data-copy="${esc(n.hostIp)}">Copy</button>`)}
        ${lrow('From outside', n.way === 'home' ? 'Off: only reached at home.' : out ? `<code class="addr">${esc(out)}</code> · ${n.way === 'playit' ? 'through playit' : 'through your router'}` : n.way === 'playit' ? 'Getting its address from playit…' : (n.forward && n.forward.problem ? esc(n.forward.problem) : 'Asking your router…'), (out ? `<button class="btn sm" data-copy="${esc(out)}">Copy</button>` : '') + '<button class="btn" data-goto="network">Change</button>')}
      </section>
      ${bk || has('app.update') ? `<section class="group" aria-label="Keeping it safe">
        ${bk ? lrow(p.set && bk.auto && p.when !== 'off' ? (p.when === 'weekly' ? 'Weekly backup' : 'Nightly backup') + (p.onSsd ? '' : ' to the NAS') : 'Backups', backSub, p.set && p.connected ? `<button class="btn" data-mk ${working || a.state === 'installing' || a.state === 'failed' ? 'disabled' : ''}>Back up now</button>` : bk.canManage ? '<a class="btn" href="#/backups">Choose where</a>' : '') : ''}
        ${has('app.update') && !d.update && !working && a.state !== 'installing' ? lrow('Updates', d.custom ? 'Checks whether newer builds of the images it runs can be downloaded.' : 'Up to date.', '<button class="btn" data-check>Check for updates</button>') : ''}
      </section>` : ''}
      <section class="group" aria-label="Access">
        ${d.folders.length ? lrow('Folders', folderSub + ' · its own data stays on the SSD', has('app.settings') ? `<button class="btn" data-goto="folders">Change</button>` : '') : ''}
        ${lrow('Who can use it', esc(d.people.join(', ')) || 'Nobody but the owner', has('app.access') ? `<button class="btn" data-goto="access">Change</button>` : '')}
        ${d.gpuAvailable && has('app.settings') ? lrow('Graphics chip', 'Lets the app use this mini PC\'s graphics chip, for faster video.', sw('data-gpu', a.settings.gpu, 'Let this app use the graphics chip')) : ''}
      </section>
      ${has('app.remove') ? `<div><button class="btn danger" data-rm>Remove ${esc(a.name)}</button></div>` : ''}
      ${d.custom ? '<p class="muted">Your own app, from a compose file.</p>' : ''}
      ${d.store ? `<p class="muted">${d.version ? 'Version ' + esc(d.version) + ' · ' : ''}From the Store${d.store.verified ? ' · Verified' : ''}${d.store.website ? ` · <a href="${esc(d.store.website)}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}</p>` : ''}`;
    $$('[data-goto]', pane).forEach((b) => b.onclick = () => w.go(b.dataset.goto));
    const rm = $('[data-rm]', pane); if (rm) rm.onclick = () => removeApp(id);
    const ub = $('[data-update]', pane); if (ub) ub.onclick = () => updateApp(id);
    const ck = $('[data-check]', pane); if (ck) ck.onclick = () => busy(ck, async () => { const r = await POST(`/api/apps/${id}/check`); if (r.update) redraw(); else toast(a.name + ' is up to date.'); });
    const un = $('[data-undo]', pane); if (un) un.onclick = () => undoUpdate(id, d.undo);
    const kv = $('[data-keepver]', pane); if (kv) kv.onclick = async () => { if (await confirmDlg(d.undo.restore ? 'Keep it like this?' : 'Keep this version?', `The copy for going back to ${d.undo.restore ? 'how it was before the backup was put back' : d.undo.build ? 'the previous build' : esc(d.undo.version)} is deleted now, which frees ${fmtBytes(d.undo.size)}. ${d.undo.restore ? 'Putting the backup back' : 'The update'} can't be undone after that.`, 'Delete the copy', true)) busy(kv, async () => { await DEL(`/api/apps/${id}/undo`); redraw(); }); };
    const g = $('[data-gpu]', pane); if (g) g.onchange = async () => { try { await PUT(`/api/apps/${id}/gpu`, { on: g.checked }); toast('Saved. The app restarts to use it.'); } catch (e) { g.checked = !g.checked; oops(e); } };
    $$('[data-copy]', pane).forEach((b) => b.onclick = () => copyText(b.dataset.copy));
    const mk = $('[data-mk]', pane); if (mk) mk.onclick = () => busy(mk, async () => { const r = await POST(`/api/apps/${id}/backups`); refresh();
      jobProgress(a, r.job, id, { title: 'Backing up ' + a.name, doing: 'backing up', okText: `The backup of ${a.name} is in ${p.label}.`, okToast: a.name + ' was backed up.', failToast: a.name + " wasn't backed up." }); });
    if (n.way === 'playit' && !out) setTimeout(() => { if (WINS.get(w.key) === w && w.tab === 'overview' && !$('#layer').children.length) appPageDraw(w, id); }, 5000);
  },
  async network(w, pane, d, { a, has, redraw, id }) {
    const n = d.net, lan = d.lan, many = new Set(n.ports.map((p) => p.service)).size > 1;
    const out = (p) => p.outside ? `<code class="addr">${esc(p.outside)}</code>` : n.way === 'home' ? '<span class="muted">Not reached from outside</span>' : n.way === 'playit' ? '<span class="muted">Getting its address…</span>' : '<span class="muted">Not forwarded</span>';
    const rows = portGroups(n.ports).map((g) => { const p = g.list[0], o = g.list.find((x) => x.outside), offHere = g.list.some((x) => x.off);
      return `<div class="lrow"><div class="lbl"><p>${portText(g, many)}${p.hostNet ? ' · on the mini PC\'s own network' : ''}</p><p>${p.home ? `At home <code class="addr">${esc(p.home)}</code>` : '<span class="muted">Not reached at home</span>'}${offHere ? ` <span class="muted">· ${esc(a.name)} has it on its own address only: another app has this port on the mini PC</span>` : ''}</p><p>From outside ${out(o || p)}</p></div>${p.home ? `<button class="btn sm" data-copy="${esc(p.home)}">Copy</button>` : ''}${o ? `<button class="btn sm" data-copy="${esc(o.outside)}">Copy outside</button>` : ''}</div>`; }).join('');
    const fw = n.forward;
    const fwBox = n.way !== 'forward' || !fw ? '' : fw.problem ? `<div class="note warn">${esc(fw.problem)}</div>`
      : fw.way === 'manual' ? `<div class="note info"><strong>Set up these forwards in your router</strong><br>Your router doesn't take requests from apps (UPnP and NAT-PMP are off, or it has neither), so it needs them set by hand, in its settings under port forwarding:${fw.ports.map((f) => `<div>Port ${f.ext} ${f.proto.toUpperCase()} → <code class="addr">${esc(f.to)}</code> port ${f.int}</div>`).join('')}Your home's address on the internet is <code class="addr">${esc(fw.public || 'unknown')}</code>.</div>`
      : `<div class="note info">Your router forwards ${fw.ports.filter((f) => f.ok).length} of ${fw.ports.length} ports to ${esc(a.name)} (it was asked by ${fw.way === 'upnp' ? 'UPnP' : 'NAT-PMP'}). Your home's address on the internet is <code class="addr">${esc(fw.public)}</code>.${fw.ports.some((f) => !f.ok) ? ` The router said no to: ${fw.ports.filter((f) => !f.ok).map((f) => f.ext + ' ' + f.proto.toUpperCase()).join(', ')}. Another device may have those ports.` : ''}</div>`;
    const canChange = has('app.share') && has('app.settings');
    const nc = netChooser({ name: a.name, ports: n.ports, way: n.way, outside: a.settings.outside || null, lan: lan.ready && lan.on && lan.can, lanWhy: lan.can ? lan.why : "", playitLinked: d.playitLinked });
    const none = n.hostNet ? `${esc(a.name)} runs on the mini PC's own network, at <code class="addr">${esc(n.hostIp)}</code>, on the ports it opens itself.` : `${esc(a.name)} publishes no ports${n.ownIp ? `. Its own address is <code class="addr">${esc(n.ownIp)}</code>` : ''}.`;
    pane.innerHTML = `<section class="group" aria-label="Addresses">${rows || `<div class="lrow"><p class="muted">${none}</p></div>`}</section>
      ${fwBox}
      ${canChange ? `<section class="card"><form class="col" data-netform>${nc.html}<div class="note bad hide" role="alert"></div><div class="row"><button class="btn pri" data-savenet>Save</button><span class="muted">${esc(a.name)} starts again, told its new address.</span></div></form></section>` : ''}
      <section class="group">${lrow('Its own address on your home network', !lan.can ? `${esc(a.name)} has no part that can have one.` : !lan.system ? 'Switched off for the whole server, under System.' : lan.on ? (lan.ip ? `<code class="addr">${esc(lan.ip)}</code>: devices at home see it as a device of its own, and it gets the same address every time.` : lan.why ? esc(lan.why) : 'Asking your router for an address…') : 'Off: devices at home reach it on the mini PC\'s address.', lan.can && lan.system && has('app.settings') ? sw('data-lan', lan.on, 'Its own address on your home network') : '')}</section>
      ${!lan.system && can('system.manage') ? '<div><a class="btn" href="#/system">Open System</a></div>' : ''}`;
    if (d.playitLinked && n.way === 'playit' && !a.noGui) { pane.insertAdjacentHTML('beforeend', secureBox({ secure: d.secure, premium: d.playitPremium, port: d.port, what: 'each app', canSetUp: true })); secureWire(pane, redraw, async () => !!(await GET(`/api/apps/${id}`)).secure); }
    if (d.sharingNote && n.way !== 'home') pane.insertAdjacentHTML('beforeend', `<div class="note info">${esc(d.sharingNote)}</div>`);
    $$('[data-copy]', pane).forEach((b) => b.onclick = () => copyText(b.dataset.copy));
    const form = $('[data-netform]', pane);
    if (form) { nc.wire(form); form.onsubmit = (e) => { e.preventDefault(); const note = $('.note.bad[role=alert]', form); note.classList.add('hide'); const r = nc.read(form);
      busy($('[data-savenet]', form), async () => { try { await PUT(`/api/apps/${id}/net`, { way: r.net, outside: r.net === 'home' ? null : r.outside }); toast(a.name + ' starts again with its new address.'); redraw(); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); }; }
    const ln = $('[data-lan]', pane); if (ln) ln.onchange = async () => { ln.disabled = true; try { await PUT(`/api/apps/${id}/lan`, { on: ln.checked }); toast(ln.checked ? a.name + ' restarts with its own address.' : a.name + ' restarts without its own address.'); } catch (e) { oops(e); } redraw(); };
    if (n.way === 'playit' && n.ports.some((p) => !p.outside && (a.settings.outside == null || a.settings.outside.includes(portKey(p))))) setTimeout(() => { if (WINS.get(w.key) === w && w.tab === 'network' && !$('#layer').children.length) appPageDraw(w, id); }, 5000);
  },
  async access(w, pane, d, { a, id }) {
    const acc = await GET(`/api/apps/${id}/access`);
    const cols = acc.perms.filter((p) => p.name !== 'app.view' && d.perms.includes(p.name));
    const short = { 'app.open': 'Open', 'app.power': 'Start/stop', 'app.settings': 'Settings', 'app.share': 'Share online', 'app.backups': 'Backups', 'app.update': 'Update', 'app.access': 'Give access', 'app.remove': 'Remove' };
    pane.innerHTML = `<p class="muted">Tick what each person may do with ${esc(a.name)}. People with nothing ticked don't see it at all.</p>
      <div class="tablebox"><table><thead><tr><th scope="col">Person</th>${cols.map((p) => `<th scope="col" title="${esc(p.label)}">${esc(short[p.name] || p.label)}</th>`).join('')}</tr></thead><tbody>
      ${acc.users.map((u) => `<tr><td><strong>${esc(u.username)}</strong><br><span class="muted">${esc(u.role || 'No role')}</span></td>${cols.map((p) => `<td><input type="checkbox" data-u="${u.id}" data-p="${p.name}" ${u.perms.includes(p.name) ? 'checked' : ''} ${u.locked ? 'disabled' : ''} aria-label="${esc(u.username)}: ${esc(p.label)}"></td>`).join('')}</tr>`).join('')}
      </tbody></table></div><p class="muted">Owners and admins can always do everything.</p>`;
    $$('input[data-u]', pane).forEach((c) => c.onchange = async () => { const uid = +c.dataset.u; const perms = $$(`input[data-u="${uid}"]:checked`, pane).map((x) => x.dataset.p);
      try { await PUT(`/api/apps/${id}/access`, { userId: uid, perms }); c.defaultChecked = c.checked; } catch (e) { c.checked = !c.checked; oops(e); } });
  },
  async backups(w, pane, d, { a, working, id }) {
    const b = await GET(`/api/apps/${id}/backups`);
    const p = b.plan, ready = p.set && p.connected, idle = !working && a.state !== 'installing' && a.state !== 'failed';
    pane.innerHTML = `<div class="between"><p class="muted">${p.set ? 'Kept in ' + esc(p.label) + '.' : 'A backup is a copy of the app that you can put back later.'}</p>${ready ? `<button class="btn pri" data-mk ${idle ? '' : 'disabled'}>Back up now</button>` : ''}</div>
      ${!p.set ? `<div class="note info">No place for backups has been chosen yet.${b.canManage ? '' : ' Ask someone who manages this server to choose one.'}</div>${b.canManage ? '<div><a class="btn pri" href="#/backups">Choose where backups go</a></div>' : ''}` : ''}
      ${p.set && !p.connected ? '<div class="note warn">The place for backups isn\'t connected right now, so backups can\'t be made or put back. ZeroOS keeps trying to reach it.</div>' : ''}
      ${p.set ? `<section class="group">${lrow(`Back up ${esc(a.name)} automatically`, p.when === 'off' ? 'Automatic backups are switched off for the whole server.' : `${p.when === 'weekly' ? 'Every Sunday' : 'Every night'} around ${String(p.hour).padStart(2, '0')}:00. The newest ${p.keep} automatic backups are kept; the ones you make yourself stay until you delete them.`, sw('data-keep data-auto', b.auto, `Back up ${a.name} automatically`))}</section>` : ''}
      ${ready ? (b.list.length ? `<section class="group"><div class="gh"><h2>Backups</h2></div>${b.list.map((x, i) => `<div class="lrow"><div class="lbl"><p>${esc(fmtTime(x.at))} <span class="badge">${x.auto ? 'Automatic' : 'Made by hand'}</span></p><p>${fmtBytes(x.size)}${x.version && x.catalog !== 'custom' ? ' · version ' + esc(x.version) : ''}</p></div><button class="btn" data-rs="${i}" ${idle ? '' : 'disabled'}>Restore</button><button class="btn danger" data-del="${i}">Delete</button></div>`).join('')}</section>` : '<p class="muted">No backups of this app yet.</p>') : ''}
      <p class="muted">A backup holds ${esc(a.name)}'s own data from this mini PC's SSD and its settings. Folders on your NAS aren't part of it. ${esc(a.name)} stops for a moment while a backup is made.</p>`;
    const au = $('[data-auto]', pane); if (au) au.onchange = async () => { try { await PUT(`/api/apps/${id}/backups/auto`, { on: au.checked }); } catch (e) { au.checked = !au.checked; oops(e); } };
    const mk = $('[data-mk]', pane); if (mk) mk.onclick = () => busy(mk, async () => { const r = await POST(`/api/apps/${id}/backups`); refresh();
      jobProgress(a, r.job, id, { title: 'Backing up ' + a.name, doing: 'backing up', okText: `The backup of ${a.name} is in ${p.label}.`, okToast: a.name + ' was backed up.', failToast: a.name + " wasn't backed up." }); });
    $$('[data-rs]', pane).forEach((bt) => bt.onclick = async () => { const x = b.list[+bt.dataset.rs];
      if (!await confirmDlg(`Put the backup from ${fmtTime(x.at)} back?`, `${esc(a.name)} goes back to how it was then. What you did in ${esc(a.name)} after that is replaced, but ZeroOS keeps how it is now for a week, so you can undo this. Folders on your NAS are not changed.`, 'Put it back', true)) return;
      busy(bt, async () => { const r = await POST(`/api/apps/${id}/backups/${x.file}/restore`); refresh();
        jobProgress(a, r.job, id, { title: 'Putting a backup of ' + a.name + ' back', doing: 'putting it back', okText: `${a.name} is back to how it was on ${fmtTime(x.at)}. You can undo this for a week on its page.`, okToast: 'The backup of ' + a.name + ' was put back.', failToast: 'The backup of ' + a.name + " wasn't put back.", open: true }); }); });
    $$('[data-del]', pane).forEach((bt) => bt.onclick = async () => { const x = b.list[+bt.dataset.del];
      if (await confirmDlg('Delete this backup?', `The backup of ${esc(a.name)} from ${fmtTime(x.at)} is deleted from ${esc(p.label)}. This frees ${fmtBytes(x.size)}.`, 'Delete', true)) busy(bt, async () => { await DEL(`/api/apps/${id}/backups/${x.file}`); appPageDraw(w, id); }); });
  },
  async compose(w, pane, d, { a, id }) {
    const src = await GET(`/api/apps/${id}/compose`);
    pane.innerHTML = `<div class="between"><p class="muted">${esc(a.name)} is your own app. This is the file it was made from.</p><button class="btn pri" data-editc ${a.state === 'updating' ? 'disabled' : ''}>Change</button></div>
      <pre class="log" style="max-height:none;white-space:pre;overflow:auto">${esc(src.compose)}</pre>
      <p class="muted">A change goes through the same steps as an update: ZeroOS keeps a copy first, puts it back if the new file doesn't start, and lets you undo for a week.</p>`;
    $('[data-editc]', pane).onclick = () => customWizard(id, src);
  },
  async activity(w, pane, d, { id }) { pane.innerHTML = await activityHTML('?app=' + encodeURIComponent(id)); },
  async log(w, pane, d, { id }) {
    pane.innerHTML = `<div class="between"><p class="muted">What the app itself has printed. Handy when something isn't working.</p><button class="btn sm" data-r>Refresh</button></div><pre class="log" data-l>Loading…</pre>`;
    const load = async () => { try { const r = await GET(`/api/apps/${id}/logs`); const l = $('[data-l]', pane); if (!l) return; l.textContent = r.log || 'Nothing yet.'; l.scrollTop = l.scrollHeight; } catch (e) { const l = $('[data-l]', pane); if (l) l.textContent = e.message; } };
    $('[data-r]', pane).onclick = load; load();
    // the log follows along by itself, as long as you are reading its end
    w.tickFn = () => { const l = $('[data-l]', pane); if (l && w.tab === 'log' && l.scrollHeight - l.scrollTop - l.clientHeight < 40) load(); };
  },
};

async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('Copied.'); } catch (e) { const d = dialog(`<h2>Copy this address</h2><input type="text" readonly value="${esc(t)}"><div class="foot"><button class="btn pri" data-close>Done</button></div>`); $('input', d.el).select(); } }
async function activityHTML(query) {
  let rows; try { rows = await GET('/api/activity' + (query || '')); } catch (e) { return `<div class="note bad">${esc(e.message)}</div>`; }
  if (!rows.length) return '<p class="muted">Nothing has happened yet.</p>';
  return `<div class="list">${rows.map((r) => `<div class="lrow"><div class="lbl"><p style="font-weight:400"><strong>${esc(r.user)}</strong> ${esc(r.action)} ${r.target ? `<strong>${esc(r.target)}</strong>` : ''}${r.ok ? '' : ` <span class="badge bad">Didn't work</span>`}</p>${!r.ok && r.detail ? `<p>${esc(r.detail)}</p>` : ''}</div><span class="muted">${esc(fmtTime(r.ts))}</span></div>`).join('')}</div>`;
}

// --- the settings pages: Sharing online, Storage, Backups, Users, System, Activity, Profile -------
const SECTIONS = {
  sharing: ['Sharing online', () => setSharing], space: ['Storage', () => setSpace], backups: ['Backups', () => setBackups], users: ['Users', () => setUsers],
  system: ['System', () => setSystem], activity: ['Activity', () => setActivity], profile: ['Profile', () => setProfile],
};
function settingsPage(w, sec) {
  w.sec = sec;
  setTitle(w, SECTIONS[sec][0]);
  w.go = (s) => openSettings(s);
  w.watch = () => ({
    users: ['/api/users', '/api/roles'].concat(w.uid && w.view !== 'roles' ? [`/api/users/${w.uid}/apps`] : []),
    space: ['/api/storage'], backups: ['/api/backups'], sharing: ['/api/sharing'], system: ['/api/system'], activity: ['/api/activity'],
    profile: [{ url: '/api/me/sessions', pick: (l) => l.map((x) => [x.id, x.current]) }, { url: '/api/me', pick: (u) => [u.username, u.role, u.totp] }],
  })[w.sec];
  w.redrawQuiet = () => settingsDraw(w, true);
  settingsDraw(w).then(() => liveKick(w));
}
function settingsDraw(w, quiet) { // quiet: keep showing the old page until the new one is ready
  if (!quiet) w.body.innerHTML = `<div class="head"><div class="t"><h1>${esc(SECTIONS[w.sec][0])}</h1></div></div><div class="row"><span class="spinner dark"></span></div>`;
  const pane = document.createElement('div'); pane.className = 'col'; pane.style.gap = '1.4em';
  return SECTIONS[w.sec][1]()(w, pane).then(() => { if (WINS.get(w.key) !== w) return; w.body.innerHTML = ''; w.body.append(pane); }) // the page's parts look things up in pane later, so pane itself goes in
    .catch((e) => { w.body.innerHTML = `${pageHead(esc(SECTIONS[w.sec][0]))}<div class="note bad">${esc(e.message)}</div>`; });
}

async function setSpace(w, pane) {
  const d = await GET('/api/storage');
  pane.innerHTML = pageHead('Storage', 'Drives in the mini PC and shares on your NAS.', d.canManage ? '<button class="btn pri" data-add>Add a NAS share</button>' : '') + `
    <section class="group" aria-label="Drives">
      <div class="gh"><h2>Drives in this mini PC</h2></div>
      <div class="lrow">${greyIcon(DRIVE_SVG)}<div class="lbl"><p style="display:flex;gap:.5em;align-items:center;flex-wrap:wrap">Main drive <span class="badge mute">Main</span></p><p>This mini PC's SSD · ZeroOS, your apps and their data</p></div>
        <div style="width:13em;max-width:100%;display:flex;flex-direction:column;gap:.4em"><div class="meter"><span style="width:${pct(d.ssd.used, d.ssd.total)}%"></span></div><span class="muted" style="font-size:.88em">${fmtBytes(d.ssd.used)} used · ${fmtBytes(d.ssd.free)} free</span></div></div>
    </section>
    <section class="group" aria-label="NAS shares">
      <div class="gh">${greyIcon(NAS_SVG)}<div class="lbl"><p>${d.shares.length ? esc([...new Set(d.shares.map((s) => s.host))].join(', ')) : 'Your NAS'}</p><p>${d.shares.length ? `${d.shares.length} ${d.shares.length === 1 ? 'share' : 'shares'} · big files like films, photos and backups` : 'No NAS share added yet.'}</p></div></div>
      ${d.shares.map((s) => `<div class="lrow"><div class="lbl"><p>${esc(s.name)}</p><p>${s.usedBy.length ? 'Used by ' + esc(s.usedBy.join(', ')) : 'Not used by any app yet'}${s.connected && s.usage ? ` · ${fmtBytes(s.usage.free)} free` : ''}${s.connected ? '' : ' · ' + esc(s.problem || "Can't reach it right now.") + ' ZeroOS keeps trying every 30 seconds, and apps that use it start by themselves.'}</p></div>
        <span class="badge ${s.connected ? 'ok' : 'warn'}">${s.connected ? 'Connected' : "Can't reach"}</span>
        ${d.canManage ? `${s.connected ? '' : `<button class="btn" data-re="${s.id}">Try now</button>`}<button class="btn ${s.connected ? '' : 'pri'}" data-login="${s.id}">${s.connected ? 'Change login' : 'Fix login'}</button><button class="btn danger" data-rm="${s.id}">Remove</button>` : ''}</div>`).join('')}
    </section>`;
  const again = () => settingsDraw(w, true);
  const add = $('[data-add]', pane); if (add) add.onclick = () => { const dl = dialog(`<h2>Add a NAS share</h2><div data-n></div><div class="foot"><button class="btn pri" data-close>Done</button></div>`, { wide: true, onClose: again }); nasFlow($('[data-n]', dl.el)); };
  $$('[data-re]', pane).forEach((b) => b.onclick = () => busy(b, async () => { await POST(`/api/storage/shares/${b.dataset.re}/reconnect`); toast('Connected.'); again(); }));
  $$('[data-rm]', pane).forEach((b) => b.onclick = async () => { if (await confirmDlg('Remove this NAS share?', 'ZeroOS forgets the share. Nothing on the NAS is deleted.', 'Remove', true)) busy(b, async () => { await DEL(`/api/storage/shares/${b.dataset.rm}`); again(); }); });
  $$('[data-login]', pane).forEach((b) => b.onclick = () => { const s = d.shares.find((x) => x.id === +b.dataset.login);
    const dl = dialog(`<h2>Change login for ${esc(s.name)}</h2><form class="col"><label class="f">NAS user name<input type="text" name="u" value="${esc(s.username)}" autocomplete="off"></label><label class="f">NAS password<input type="password" name="p" autocomplete="off"></label><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Save and connect</button></div></form>`);
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); busy($('button.pri', dl.el), async () => { await PUT(`/api/storage/shares/${s.id}/login`, { username: e.target.u.value, password: e.target.p.value }); dl.close(); toast('Connected.'); again(); }); }; });
}

async function setSharing(w, pane) {
  const d = await GET('/api/sharing'), p = d.playit;
  const apps = d.tunnels.filter((t) => t.kind === 'app'), ports = d.tunnels.filter((t) => t.kind === 'port');
  const tunRow = (t) => `<div class="lrow">${t.kind === 'app' ? icon(t.storeId, t.name) : ''}<div class="lbl"><p>${esc(t.name)}</p><p>${t.secure ? esc(t.secure) + (t.address ? ' · ' : '') : ''}${t.id ? (t.address ? esc(t.address) : 'Getting its address…') : ''}${t.kind === 'port' ? ` · port ${t.localPort}` : ''}</p></div>
    <span class="badge mute">${t.kind === 'port' ? (t.proto === 'both' ? 'Game · TCP + UDP' : 'Game · ' + esc(t.proto.toUpperCase())) : t.secure ? 'Secure web' : 'Web'}</span>
    ${t.secure || t.address ? `<button class="btn" data-copy="${esc(t.secure || t.address)}">Copy</button>` : ''}${t.canRemove ? sw(`data-stop="${t.id}" data-kind="${t.kind}" data-app="${esc(t.appId || '')}"`, true, 'Share ' + t.name) : ''}</div>`;
  pane.innerHTML = pageHead('Sharing online', 'Reach your apps from outside your home, through playit.gg.') + `
    ${p.linked ? `<section class="card" style="flex-direction:row;align-items:center;flex-wrap:wrap"><span class="dot ${p.agentRunning ? '' : 'warn'}" style="width:.65em;height:.65em"></span><div class="lbl"><p>Connected to playit${p.premium ? ' · Premium' : ''}</p><p>${p.agentRunning ? 'The playit agent is running on this mini PC.' : 'The playit agent isn\'t running.'} <a href="https://playit.gg/account" target="_blank" rel="noopener">Open playit.gg</a></p></div>${d.canAccount ? '<button class="btn" data-unlink>Unlink</button>' : ''}</section>${p.problem ? `<div class="note warn">${esc(p.problem)}</div>` : ''}`
      : d.canAccount ? `<section class="card"><h2>Link playit</h2><p class="muted">playit.gg is a free service that gives your apps an address on the internet, without changing anything on your router.</p><div data-link></div></section>` : '<div class="note info">Sharing online isn\'t set up on this server yet. Ask the owner.</div>'}
    ${p.linked ? `<section class="group" aria-label="Shared apps"><div class="gh"><h2>Shared apps</h2></div>${apps.map(tunRow).join('') || '<div class="lrow"><p class="muted">No app is shared through playit. Choose playit on an app\'s Network tab.</p></div>'}</section>
    <section class="group" aria-label="Shared ports"><div class="gh"><h2>Shared ports</h2>${d.canPorts ? '<button class="btn pri" data-port>Share a port</button>' : ''}</div>${ports.map(tunRow).join('') || '<div class="lrow"><p class="muted">For things without their own switch, like a game server made inside Pterodactyl.</p></div>'}</section>` : ''}
    ${p.linked && d.canRemote ? `<section class="group" aria-label="ZeroOS itself">${lrow('Reach ZeroOS from outside', d.remote.on ? (d.remote.address ? `${esc(d.remote.address)} · the first time, your browser warns that it doesn't know this site's certificate. That is expected: ZeroOS makes its own. Choose "Advanced" and continue.` : 'Getting its address from playit…') : 'Open this page when you are away from home.', (d.remote.on && d.remote.address ? `<button class="btn" data-copy="${esc(d.remote.address)}">Copy</button>` : '') + sw('data-remote', d.remote.on, 'Reach ZeroOS from outside', !d.remote.on && !d.twoStep))}
      ${!d.remote.on && !d.twoStep ? '<div class="lrow"><p class="muted" style="flex:1">Turn on two-step sign-in for your account first. It protects ZeroOS once it can be reached from the internet.</p><a class="btn" href="#/profile">Go to Profile</a></div>' : ''}</section>
      ${d.remote.on || d.remote.secure ? secureBox({ secure: d.remote.secure, premium: p.premium, port: d.remote.webPort, what: 'ZeroOS itself', canSetUp: true }) : ''}${d.remote.secure && !d.remote.on ? '<div class="note info">This secure address is closed while "Reach ZeroOS from outside" is off.</div>' : ''}` : ''}`;
  const again = () => { settingsDraw(w, true); refresh(); };
  const lk = $('[data-link]', pane); if (lk) playitLinkBox(lk, again);
  const un = $('[data-unlink]', pane); if (un) un.onclick = async () => { if (await confirmDlg('Unlink playit?', 'Everything stops being reachable from outside your home. Your tunnels stay on your playit account.', 'Unlink', true)) busy(un, async () => { await DEL('/api/sharing'); again(); }); };
  const rs = $('[data-remote]', pane); if (rs) rs.onchange = async () => { rs.disabled = true; try { await PUT('/api/sharing/remote', { on: rs.checked }); } catch (e) { oops(e); } again(); };
  $$('[data-copy]', pane).forEach((b) => b.onclick = () => copyText(b.dataset.copy));
  secureWire(pane, again, async () => !!(await GET('/api/sharing')).remote.secure);
  $$('[data-stop]', pane).forEach((b) => b.onchange = async () => { b.disabled = true;
    try { if (b.dataset.kind === 'app' && b.dataset.app) await PUT(`/api/apps/${b.dataset.app}/share`, { on: false }); else await DEL('/api/sharing/tunnels/' + b.dataset.stop); } catch (e) { oops(e); } again(); });
  const pb = $('[data-port]', pane); if (pb) pb.onclick = () => {
    const dl = dialog(`<h2>Share a port</h2><p class="muted">For things without their own switch, like a game server made in Pterodactyl. You'll find the port in that app.</p>
      <form class="col"><label class="f">Name<input type="text" name="n" placeholder="For example Minecraft · Survival" required></label><label class="f">Port on this mini PC<input type="number" name="p" min="1" max="65535" inputmode="numeric" required></label>
      <fieldset style="border:0;margin:0;padding:0" class="col"><legend style="font-weight:600;margin-bottom:.4em;font-size:.93em">Type</legend><div class="row"><label class="check"><input type="radio" name="t" value="tcp">TCP</label><label class="check"><input type="radio" name="t" value="udp">UDP</label><label class="check"><input type="radio" name="t" value="both" checked>Both</label></div><span class="muted">Not sure? Keep Both.</span></fieldset>
      <div class="note bad hide" role="alert"></div><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Share</button></div></form>`);
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); const f = e.target, note = $('.note', dl.el); note.classList.add('hide');
      busy($('button.pri', dl.el), async () => { try { await POST('/api/sharing/ports', { name: f.n.value, port: +f.p.value, proto: f.t.value }); dl.close(); again(); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); }; };
  if (d.tunnels.some((t) => t.id && !t.address) || (d.remote.on && !d.remote.address)) setTimeout(() => { if (WINS.get(w.key) === w && !$('#layer').children.length) settingsDraw(w, true); }, 6000);
}

async function setBackups(w, pane) {
  const d = await GET('/api/backups'), p = d.plan, ready = p.set && p.connected;
  const again = () => settingsDraw(w, true);
  const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === p.hour ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
  const keeps = [3, 7, 14, 30].map((k) => `<option value="${k}" ${k === p.keep ? 'selected' : ''}>The newest ${k}</option>`).join('') + ([3, 7, 14, 30].includes(p.keep) ? '' : `<option value="${p.keep}" selected>The newest ${p.keep}</option>`);
  pane.innerHTML = pageHead('Backups', "Every app's data, copied to your NAS.", ready && d.apps.length ? `<button class="btn pri" data-all ${p.running ? 'disabled' : ''}>${p.running ? 'Backing up…' : 'Back up everything now'}</button>` : '') + `
    ${p.problem ? `<div class="note warn">${esc(p.problem)}</div>` : ''}
    ${p.running ? '<div class="note info"><span class="spinner dark"></span> Backups are being made. Each app stops for a moment while it is copied.</div>' : ''}
    <section class="group" aria-label="Backup settings">
      ${lrow('Where', p.set ? esc(p.label) + (p.set && !p.connected ? ' · not connected right now, so no backups are made. ZeroOS keeps trying.' : '') + (p.set && p.onSsd ? ' · this folder is on the mini PC\'s own SSD. If the SSD breaks, these backups are lost with it. A NAS share is safer.' : '') : 'Not chosen yet. A folder on your NAS is the best place.', `${p.set ? `<span class="badge ${p.connected ? 'ok' : 'warn'}">${p.connected ? 'Connected' : 'Not connected'}</span>` : ''}<button class="btn ${p.set ? '' : 'pri'}" data-place>${p.set ? 'Change' : 'Choose folder'}</button>`)}
      ${p.set ? `<div class="lrow"><div class="lbl"><p>When</p><p>Each app stops for a moment while it is copied, so pick a time when nobody uses them.${p.last ? ' Last run: ' + esc(fmtTime(p.last)) + '.' : ''}</p></div>
        <label class="vh" for="bw">How often</label><select id="bw" data-keep name="when" style="width:auto"><option value="daily" ${p.when === 'daily' ? 'selected' : ''}>Every night</option><option value="weekly" ${p.when === 'weekly' ? 'selected' : ''}>Every Sunday</option><option value="off" ${p.when === 'off' ? 'selected' : ''}>Never</option></select>
        <label class="vh" for="bh">At</label><select id="bh" data-keep name="hour" style="width:auto">${hours}</select></div>
      <div class="lrow"><div class="lbl"><p>Keep</p><p>Older automatic backups are deleted by themselves; backups made by hand stay.</p></div><label class="vh" for="bk">Keep</label><select id="bk" data-keep name="keep" style="width:auto">${keeps}</select></div>` : ''}
    </section>
    ${p.set ? `<section class="group" aria-label="Apps"><div class="gh"><h2>Apps</h2></div>${d.apps.length ? d.apps.map((x) => `<div class="lrow">${icon(x.storeId, x.name)}<div class="lbl"><p>${esc(x.name)}</p><p>${x.count ? `Last backup: ${esc(fmtTime(x.last))} · ${x.count} ${x.count === 1 ? 'backup' : 'backups'} · ${fmtBytes(x.size)}` : 'No backup yet'}${x.auto ? '' : ' · left out of automatic backups'}</p></div>${x.count ? `<a class="btn" href="#/apps/${encodeURIComponent(x.id)}/backups">Restore</a>` : ''}${ready ? `<button class="btn" data-one="${esc(x.id)}">Back up now</button>` : ''}</div>`).join('') : '<div class="lrow"><p class="muted">No apps installed yet.</p></div>'}</section>
    ${d.gone.length ? `<section class="group" aria-label="Apps that aren't installed"><div class="gh"><div class="lbl"><p>Apps that aren't installed</p><p>Backups of apps that were removed, or that were on this mini PC before it was set up again. Bringing one back installs the app with everything in the backup.</p></div></div>
      ${d.gone.map((g, gi) => g.backups.map((x, i) => `<div class="lrow">${icon(g.storeId, g.name)}<div class="lbl"><p>${esc(g.name)}</p><p>${esc(fmtTime(x.at))} · ${fmtBytes(x.size)}${x.version && x.catalog !== 'custom' ? ' · version ' + esc(x.version) : ''}</p></div>${d.canInstall && ready ? `<button class="btn" data-back="${gi}:${i}">Bring back</button>` : ''}<button class="btn danger" data-gdel="${gi}:${i}">Delete</button></div>`).join('')).join('')}</section>` : ''}` : ''}
    <p class="muted">A backup holds an app's own data from the SSD and its settings. Films, photos and other folders on your NAS aren't copied; they are on the NAS already. ZeroOS's own settings are copied every night on the mini PC; go back to them with <code>sudo zeroos revert</code>.</p>`;
  const save = (over) => PUT('/api/backups', Object.assign({ root: p.root, path: p.path, when: p.when, hour: p.hour, keep: p.keep }, over));
  $('[data-place]', pane).onclick = async () => { const f = await pickFolder('Where should backups go?', 'Choose a folder on your NAS. ZeroOS makes one folder per app inside it.'); if (!f) return;
    try { await save({ root: f.root, path: f.path === '/' ? '/ZeroOS backups' : f.path }); toast('Backups go to ' + f.label + (f.path === '/' ? ' / ZeroOS backups' : '') + '.'); } catch (e) { oops(e); } again(); };
  $$('select[name]', pane).forEach((sl) => sl.onchange = async () => { try { await save({ [sl.name]: sl.name === 'when' ? sl.value : +sl.value }); toast('Saved.'); } catch (e) { oops(e); } again(); });
  const all = $('[data-all]', pane); if (all) all.onclick = async () => { if (!await confirmDlg('Back up everything now?', 'Every app stops for a moment, one after the other, while it is copied. With big apps this can take a while.', 'Back up now')) return; busy(all, async () => { await POST('/api/backups/run'); toast('Backups are being made.'); again(); }); };
  $$('[data-one]', pane).forEach((b) => b.onclick = () => busy(b, async () => { const a = S.apps.find((x) => x.id === b.dataset.one) || d.apps.find((x) => x.id === b.dataset.one); const r = await POST(`/api/apps/${b.dataset.one}/backups`); refresh();
    jobProgress(a, r.job, a.id, { title: 'Backing up ' + a.name, doing: 'backing up', okText: `The backup of ${a.name} is in ${p.label}.`, okToast: a.name + ' was backed up.', failToast: a.name + " wasn't backed up." }); }));
  const pick = (v) => { const [gi, i] = v.split(':').map(Number); return [d.gone[gi], d.gone[gi].backups[i]]; };
  $$('[data-back]', pane).forEach((b) => b.onclick = async () => { const [g, x] = pick(b.dataset.back);
    if (!await confirmDlg(`Bring ${esc(g.name)} back?`, `${esc(g.name)} is installed again, with its data and settings from the backup of ${fmtTime(x.at)}.`, 'Bring it back')) return;
    busy(b, async () => { const r = await POST(`/api/backups/${g.id}/${x.file}/install`); await refresh(); again();
      jobProgress({ id: g.id, storeId: g.storeId, name: g.name }, r.job, r.appId, { title: 'Bringing ' + g.name + ' back', doing: 'working', okText: g.name + ' is back. It is in Apps.', okToast: g.name + ' is back.', failToast: g.name + " couldn't be brought back.", open: true,
        onFail: (dl, foot) => { foot.insertAdjacentHTML('beforeend', '<button class="btn danger" data-rm>Remove it</button>'); $('[data-rm]', dl.el).onclick = async () => { await DEL(`/api/apps/${r.appId}?data=1`).catch(oops); dl.close(); refresh(); again(); }; } }); }); });
  $$('[data-gdel]', pane).forEach((b) => b.onclick = async () => { const [g, x] = pick(b.dataset.gdel);
    if (await confirmDlg('Delete this backup?', `The backup of ${esc(g.name)} from ${fmtTime(x.at)} is deleted. This frees ${fmtBytes(x.size)}. ${esc(g.name)} isn't installed, so this copy may be the only one.`, 'Delete', true)) busy(b, async () => { await DEL(`/api/backups/${g.id}/${x.file}`); again(); }); });
}

async function setSystem(w, pane) {
  const s = await GET('/api/system');
  const up = s.uptime >= 172800 ? Math.floor(s.uptime / 86400) + ' days' : s.uptime >= 7200 ? Math.floor(s.uptime / 3600) + ' hours' : s.uptime >= 120 ? Math.floor(s.uptime / 60) + ' minutes' : 'a minute';
  pane.innerHTML = pageHead('System', `${esc(s.hostname)} · ZeroOS ${esc(s.version)}`) + `
    <section class="card" style="flex-direction:row;align-items:center;flex-wrap:wrap"><div class="lbl"><p>ZeroOS ${esc(s.version)}</p><p>To update, run <code>sudo zeroos update</code> on the mini PC. Your apps keep running while it updates. To go back to the version before, or to earlier settings: <code>sudo zeroos revert</code>.</p></div></section>
    <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(min(24em,100%),1fr))">
      <section class="group" aria-label="This mini PC"><div class="gh"><h2>This mini PC</h2></div>
        ${lrow('Processor', `${esc(s.cpuModel || 'Unknown')} · ${s.cores} threads`, `<div style="width:8em" title="${Math.round(s.cpu)}% in use"><div class="meter"><span style="width:${Math.round(s.cpu)}%"></span></div></div><span class="muted" style="width:3em">${Math.round(s.cpu)}%</span>`)}
        ${lrow('Memory', `${fmtBytes(s.memUsed)} of ${fmtBytes(s.memTotal)} in use`, `<div style="width:8em"><div class="meter"><span style="width:${pct(s.memUsed, s.memTotal)}%"></span></div></div><span class="muted" style="width:3em">${pct(s.memUsed, s.memTotal)}%</span>`)}
        ${lrow('Graphics', s.gpu ? 'A graphics chip apps can use, for faster video' : 'No graphics chip found for apps')}
        ${lrow('System', `${esc(s.os || 'Linux')} · running for ${up}`)}
      </section>
      <section class="group" aria-label="Network"><div class="gh"><h2>Network</h2></div>
        ${lrow('Apps get their own home address', s.lan.on && s.lan.ready ? `TVs and phones find apps by themselves. Through the network connection ${esc(s.lan.iface)}.` : s.lan.on && s.lan.why ? esc(s.lan.why) : 'TVs and phones find apps by themselves. Needs the mini PC on a cable to the router.', can('system.manage') ? sw('data-lan', s.lan.on, 'Apps get their own home address') : '')}
        ${lrow('Name on the network', s.addresses.map((a) => `<a href="${esc(a)}">${esc(a.replace(/^https?:\/\//, ''))}</a>`).join(' or '))}
      </section>
    </div>
    <section class="group" aria-label="More">
      ${can('system.manage') ? lrow('Restart or shut down', 'The apps stop safely first.', '<button class="btn" data-pw="restart">Restart</button><button class="btn" data-pw="shutdown">Shut down</button>') : ''}
      ${lrow('Activity', 'What has been done on this server, and by whom.', '<a class="btn" href="#/activity">Open</a>')}
      ${can('store.repos') ? lrow('Store catalog', 'Refreshed by itself every day.', '<button class="btn" data-sync>Refresh now</button>') : ''}
    </section>`;
  const sy = $('[data-sync]', pane); if (sy) sy.onclick = () => busy(sy, async () => { const r = await POST('/api/store/sync'); toast(`The store has ${r.total} apps.`); });
  const ln = $('[data-lan]', pane); if (ln) ln.onchange = async () => { try { await PUT('/api/system/lan', { on: ln.checked }); toast(ln.checked ? 'Apps get their own address. Running apps restart for it.' : 'Apps are taken off the home network. Running apps restart for it.'); settingsDraw(w, true); } catch (e) { ln.checked = !ln.checked; oops(e); } };
  $$('[data-pw]', pane).forEach((b) => b.onclick = async () => { const rs = b.dataset.pw === 'restart';
    if (!await confirmDlg(rs ? 'Restart the mini PC?' : 'Shut down the mini PC?', rs ? 'Every app stops and starts again by itself. This page comes back in a minute or two.' : 'Every app stops. To start it again, press the power button on the mini PC.', rs ? 'Restart' : 'Shut down', true)) return;
    busy(b, async () => { await POST('/api/system/power', { action: b.dataset.pw }); toast(rs ? 'Restarting. This page comes back by itself.' : 'Shutting down.'); }); });
}
async function setActivity(w, pane) { pane.innerHTML = pageHead('Activity', can('system.view') ? 'Everything that was done on this server.' : 'What you have done on this server.') + await activityHTML(); }

async function setProfile(w, pane) {
  const [sessions] = await Promise.all([GET('/api/me/sessions')]);
  const u = S.user;
  pane.innerHTML = `<div class="head"><span class="av" style="font-size:1.5em">${esc(u.username[0].toUpperCase())}</span><div class="t"><h1>${esc(u.username)}</h1><p class="muted">${esc(u.isOwner ? 'Owner' : u.role || 'No role')}</p></div><button class="btn" data-out>Sign out</button></div>
    <form class="card" data-pw style="max-width:38em"><h2>Change password</h2><label class="f">Current password<input type="password" name="o" autocomplete="current-password" required></label><label class="f">New password<input type="password" name="n" autocomplete="new-password" minlength="8" required></label><div class="note bad hide" role="alert"></div><div><button class="btn pri">Change password</button></div></form>
    <section class="group">${lrow('Two-step sign-in', 'Asks for a code from an authenticator app on your phone when you sign in.', (u.totp ? '<span class="badge ok">On</span><button class="btn danger" data-toff>Turn off</button>' : '<button class="btn" data-ton>Turn on</button>'))}</section>
    <section class="group"><div class="gh"><h2>Where you're signed in</h2></div>${sessions.map((s) => lrow(esc(deviceName(s.agent)), 'Since ' + esc(fmtTime(s.created)), s.current ? '<span class="badge info">This device</span>' : `<button class="btn" data-end="${esc(s.id)}">Sign out</button>`)).join('')}</section>`;
  const f = $('[data-pw]', pane);
  f.onsubmit = (e) => { e.preventDefault(); const note = $('.note', f); note.classList.add('hide'); busy($('button', f), async () => { try { await PUT('/api/me/password', { old: f.o.value, new: f.n.value }); f.reset(); toast('Password changed. Other devices were signed out.'); settingsDraw(w); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); };
  $('[data-out]', pane).onclick = async () => { await POST('/api/logout').catch(() => 0); S.user = null; location.hash = ''; boot(); };
  $$('[data-end]', pane).forEach((b) => b.onclick = () => busy(b, async () => { await DEL('/api/me/sessions/' + b.dataset.end); settingsDraw(w); }));
  const reload = async () => { S.user = await GET('/api/me'); settingsDraw(w); };
  const off = $('[data-toff]', pane); if (off) off.onclick = async () => { if (await confirmDlg('Turn off two-step sign-in?', 'You will only need your password to sign in.', 'Turn off', true)) { await DEL('/api/me/totp').catch(oops); reload(); } };
  const on = $('[data-ton]', pane); if (on) on.onclick = () => busy(on, async () => { const t = await POST('/api/me/totp');
    const dl = dialog(`<h2>Turn on two-step sign-in</h2><p>1. In your authenticator app (Google Authenticator, Aegis, 1Password…), add an account and choose "enter a setup key". Type this key:</p><code class="addr" style="white-space:normal;word-break:break-all;font-size:1em">${esc(t.secret.replace(/(.{4})/g, '$1 '))}</code><p class="muted">On this phone? <a href="${esc(t.link)}">Open it in your authenticator app</a>.</p>
      <form class="col"><label class="f">2. Type the 6-digit code the app shows<input type="text" name="c" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label><div class="note bad hide" role="alert"></div><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Turn on</button></div></form>`);
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); const note = $('.note', dl.el); note.classList.add('hide'); busy($('button.pri', dl.el), async () => { try { await PUT('/api/me/totp', { secret: t.secret, code: e.target.c.value }); dl.close(); toast('Two-step sign-in is on.'); reload(); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); }; });
}
function deviceName(ua) { const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Unknown device'; const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser'; return `${br} on ${os}`; }

// Users and roles
async function setUsers(w, pane) {
  const [users, roles, perms] = await Promise.all([GET('/api/users'), GET('/api/roles'), GET('/api/perms')]);
  if (w.view === 'roles') return rolesView(w, pane, roles, perms);
  const cur = users.find((u) => u.id === w.uid) || users[0]; w.uid = cur.id;
  const again = () => settingsDraw(w, true);
  const ua = await GET(`/api/users/${cur.id}/apps`);
  const cols = perms.app.filter((p) => ['app.open', 'app.power', 'app.settings', 'app.share'].includes(p.name));
  const short = { 'app.open': 'Open', 'app.power': 'Start/stop', 'app.settings': 'Settings', 'app.share': 'Share online' };
  const mine = ua.apps.filter((a) => a.perms.length), others = ua.apps.filter((a) => !a.perms.length);
  const roleOf = (u) => u.isOwner ? 'Owner' : u.role || 'No role';
  pane.innerHTML = pageHead('Users', 'Who can sign in, and what each person may do.', `${can('roles.manage') ? '<button class="btn" data-roles>Edit roles</button>' : ''}<button class="btn pri" data-add>Add a user</button>`) + `
    <div class="sub2">
      <section class="group" aria-label="People" style="flex:1 1 15em;max-width:22em">${users.map((u) => `<button class="urow ${u.id === cur.id ? 'on' : ''}" data-u="${u.id}" ${u.id === cur.id ? 'aria-current="true"' : ''}><span class="av" style="background:${colorOf(u.username)}">${esc(u.username[0].toUpperCase())}</span><span class="lbl" style="min-width:0"><strong>${esc(u.username)}</strong><span class="sub" style="display:block">${esc(roleOf(u))}${u.totp ? ' · two-step sign-in on' : ''}</span></span></button>`).join('')}</section>
      <div class="pane" data-ud>
        <section class="card" style="flex-direction:row;align-items:center;flex-wrap:wrap"><span class="av" style="width:3.1em;height:3.1em;font-size:1.15em;background:${colorOf(cur.username)}">${esc(cur.username[0].toUpperCase())}</span><div class="lbl"><h2 style="font-size:1.4em">${esc(cur.username)}</h2><p class="muted">${esc(roleOf(cur))} · last seen ${esc(fmtTime(cur.lastSeen))}</p></div><button class="btn" data-pw>Reset password</button>${cur.isOwner || cur.id === S.user.id ? '' : '<button class="btn danger" data-del>Remove</button>'}</section>
        ${cur.isOwner ? '<div class="note info">The owner can always do everything, and sees every app.</div>' : `
        <section class="group" aria-label="Role">${lrow('Role', 'A role is a saved set of permissions. Changing the role starts from that role\'s permissions.', `<label class="vh" for="ur">Role</label><select id="ur" data-role style="width:auto">${roles.map((r) => `<option value="${r.id}" ${r.id === cur.roleId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`)}</section>
        <section class="group" aria-label="What ${esc(cur.username)} may do"><div class="gh"><h2>What ${esc(cur.username)} may do</h2></div>
          ${perms.global.map((p) => lrow(esc(p.label), '', sw(`data-g="${p.name}"`, cur.perms.includes(p.name), p.label, !S.user.perms.includes(p.name)))).join('')}</section>
        <section class="group" aria-label="Apps"><div class="gh"><h2>Apps on ${esc(cur.username)}'s home</h2>${!ua.locked && others.length ? '<button class="btn" data-addapp>Add an app</button>' : ''}</div>
          ${ua.locked ? '<div class="lrow"><p class="muted">This role sees and manages every app.</p></div>' : mine.length ? `<div style="overflow-x:auto"><table><thead><tr><th scope="col">App</th>${cols.map((p) => `<th scope="col">${short[p.name]}</th>`).join('')}<th scope="col"><span class="vh">Remove</span></th></tr></thead><tbody>
          ${mine.map((a) => `<tr><td><div class="row" style="flex-wrap:nowrap;gap:.6em">${icon(a.storeId, a.name, '2em')}<strong>${esc(a.name)}</strong></div></td>${cols.map((p) => `<td><input type="checkbox" data-a="${esc(a.id)}" data-p="${p.name}" ${a.perms.includes(p.name) ? 'checked' : ''} aria-label="${esc(a.name)}: ${short[p.name]}"></td>`).join('')}<td><button class="btn sm" data-take="${esc(a.id)}" aria-label="Take ${esc(a.name)} away from ${esc(cur.username)}">Take away</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="lrow"><p class="muted">${esc(cur.username)} has no apps yet. ${others.length ? 'Add one to put it on their home.' : 'Install an app first.'}</p></div>`}</section>
        <section class="group" aria-label="Limits"><div class="gh"><h2>Limits</h2></div>
          ${lrow('Apps they can install', '0 means no limit.', `<label class="vh" for="uqa">Apps they can install</label><input id="uqa" type="number" min="0" data-qa value="${cur.quotaApps}" style="width:6em">`)}
          ${lrow('Online shares they can make', '0 means none, unless sharing ports is switched on above.', `<label class="vh" for="uqt">Online shares they can make</label><input id="uqt" type="number" min="0" data-qt value="${cur.quotaTunnels}" style="width:6em">`)}</section>`}
      </div></div>`;
  $$('[data-u]', pane).forEach((b) => b.onclick = () => { w.uid = +b.dataset.u; settingsDraw(w, true); });
  const rb = $('[data-roles]', pane); if (rb) rb.onclick = () => { w.view = 'roles'; settingsDraw(w); };
  $('[data-add]', pane).onclick = () => {
    const dl = dialog(`<h2>Add a user</h2><form class="col"><label class="f">User name<input type="text" name="u" autocomplete="off" required></label><label class="f">Password<input type="password" name="p" autocomplete="new-password" minlength="8" required><span class="muted" style="font-weight:400">Tell them this password. They can change it under Profile.</span></label>
      <label class="f">Role<select name="r">${roles.map((r) => `<option value="${r.id}" ${r.name === 'Member' ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label><div class="note bad hide" role="alert"></div><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Add user</button></div></form>`);
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); const f = e.target, note = $('.note', dl.el); note.classList.add('hide');
      busy($('button.pri', dl.el), async () => { try { const r = await POST('/api/users', { username: f.u.value.trim(), password: f.p.value, roleId: +f.r.value }); w.uid = r.id; dl.close(); again(); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); }; };
  $('[data-pw]', pane).onclick = () => { const dl = dialog(`<h2>Reset password for ${esc(cur.username)}</h2><form class="col"><label class="f">New password<input type="password" name="p" autocomplete="new-password" minlength="8" required></label><p class="muted">They are signed out everywhere and use this password next time.</p><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Set password</button></div></form>`);
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); busy($('button.pri', dl.el), async () => { await PUT(`/api/users/${cur.id}/password`, { password: e.target.p.value }); dl.close(); toast('Password set.'); }); }; };
  const del = $('[data-del]', pane); if (del) del.onclick = async () => { if (await confirmDlg(`Remove ${esc(cur.username)}?`, 'They can no longer sign in. Apps they installed stay.', 'Remove', true)) busy(del, async () => { await DEL('/api/users/' + cur.id); w.uid = null; again(); }); };
  if (cur.isOwner) return;
  // Every change saves at once.
  const save = async (roleChanged) => {
    const roleId = +$('[data-role]', pane).value, r = roles.find((x) => x.id === roleId), rp = r ? r.perms : [];
    const checked = $$('input[data-g]:checked', pane).map((x) => x.dataset.g);
    const body = roleChanged ? { extraPerms: [], removedPerms: [] } : { extraPerms: checked.filter((p) => !rp.includes(p)), removedPerms: rp.filter((p) => !checked.includes(p)) };
    await PUT('/api/users/' + cur.id, { username: cur.username, roleId, ...body, quotaApps: +$('[data-qa]', pane).value || 0, quotaTunnels: +$('[data-qt]', pane).value || 0 });
    toast('Saved.');
  };
  $('[data-role]', pane).onchange = () => save(true).then(again, (e) => { oops(e); again(); });
  $$('input[data-g]', pane).forEach((c) => c.onchange = () => save(false).catch((e) => { c.checked = !c.checked; oops(e); }));
  $$('[data-qa],[data-qt]', pane).forEach((i) => i.onchange = () => { i.defaultValue = i.value; save(false).catch(oops); });
  const saveApps = async () => { const map = {}; mine.forEach((a) => map[a.id] = ['app.view', ...$$(`input[data-a="${CSS.escape(a.id)}"]:checked`, pane).map((x) => x.dataset.p)]); await PUT(`/api/users/${cur.id}/apps`, map); };
  $$('input[data-a]', pane).forEach((c) => c.onchange = () => saveApps().then(() => { c.defaultChecked = c.checked; }, (e) => { c.checked = !c.checked; oops(e); }));
  $$('[data-take]', pane).forEach((b) => b.onclick = async () => { try { await PUT(`/api/users/${cur.id}/apps`, { [b.dataset.take]: [] }); again(); } catch (e) { oops(e); } });
  const aa = $('[data-addapp]', pane); if (aa) aa.onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, others.map((a) => ({ label: a.name, run: async () => { try { await PUT(`/api/users/${cur.id}/apps`, { [a.id]: ['app.view', 'app.open'] }); again(); } catch (err) { oops(err); } } }))); };
}
function rolesView(w, pane, roles, perms) {
  const back = () => { w.view = null; settingsDraw(w); };
  pane.innerHTML = `<div><button class="link" data-back>← Users</button></div><div class="between"><div class="col" style="gap:.2em"><h1>Roles</h1><span class="muted">A role is a saved set of permissions. Changing a role changes everyone who has it.</span></div><button class="btn pri" data-new>New role</button></div>
    <div class="list">${roles.map((r) => `<div class="lrow"><span class="grow"><strong>${esc(r.name)}</strong><br><span class="muted">${r.users} ${r.users === 1 ? 'user' : 'users'} · ${r.perms.length ? r.perms.length + ' whole-server permissions' : 'only the apps shared with them'}</span></span><button class="btn sm" data-ed="${r.id}">Edit</button>${r.users ? '' : `<button class="btn sm danger" data-rm="${r.id}">Delete</button>`}</div>`).join('')}</div>`;
  $('[data-back]', pane).onclick = back;
  const edit = (r) => { const dl = dialog(`<h2>${r.id ? 'Edit role' : 'New role'}</h2><form class="col"><label class="f">Name<input type="text" name="n" value="${esc(r.name)}" required></label><h3>Whole server</h3><div class="col" style="gap:0">${perms.global.map((p) => `<label class="check"><input type="checkbox" data-g="${p.name}" ${r.perms.includes(p.name) ? 'checked' : ''} ${S.user.perms.includes(p.name) ? '' : 'disabled'}>${esc(p.label)}</label>`).join('')}</div><div class="note bad hide" role="alert"></div><div class="foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn pri">Save</button></div></form>`, { wide: true });
    $('form', dl.el).onsubmit = (e) => { e.preventDefault(); const note = $('.note', dl.el); note.classList.add('hide'); busy($('button.pri', dl.el), async () => { try { const body = { name: e.target.n.value, perms: $$('input[data-g]:checked', dl.el).map((x) => x.dataset.g), appPerms: r.appPerms }; r.id ? await PUT('/api/roles/' + r.id, body) : await POST('/api/roles', body); dl.close(); settingsDraw(w); } catch (err) { note.textContent = err.message; note.classList.remove('hide'); } }); }; };
  $('[data-new]', pane).onclick = () => edit({ id: 0, name: '', perms: [], appPerms: ['app.view', 'app.open'] });
  $$('[data-ed]', pane).forEach((b) => b.onclick = () => edit(roles.find((r) => r.id === +b.dataset.ed)));
  $$('[data-rm]', pane).forEach((b) => b.onclick = async () => { if (await confirmDlg('Delete this role?', 'Nobody has this role, so nothing else changes.', 'Delete', true)) busy(b, async () => { await DEL('/api/roles/' + b.dataset.rm); settingsDraw(w); }); });
}
