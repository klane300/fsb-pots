/* Lane Pots — app (UI, storage, routing). Payout math lives in engine.js. */
(function () {
  'use strict';
  const LP = window.LP;

  // ─── Utilities ───────────────────────────────────────────────────────
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => { const v = Math.round((n || 0) * 100) / 100; return '$' + (Number.isInteger(v) ? v : v.toFixed(2)); };
  const uid = (p, n) => p + Math.random().toString(36).slice(2, 2 + (n || 8));
  const clone = o => JSON.parse(JSON.stringify(o));
  function hash(str) { // small one-way hash (cyrb53) so the PIN isn't stored as plain text
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200); }
  function modal(html) { $('modal-body').innerHTML = html; $('modal').classList.add('open'); const f = $('modal-body').querySelector('input'); if (f) setTimeout(() => f.focus(), 30); }
  function closeModal() { $('modal').classList.remove('open'); }

  // ─── Storage: Firebase when live, this device only in trial mode ─────
  const Store = {
    mode: 'local', db: null, offs: [],
    async init() {
      const forceLocal = /[?&]local=1/.test(location.search);
      if (!forceLocal && /^https?:/.test(location.protocol) && window.firebase) {
        try {
          const res = await fetch('/api/config');
          if (res.ok) {
            const cfg = await res.json();
            if (cfg && cfg.apiKey) { firebase.initializeApp(cfg); this.db = firebase.database(); this.mode = 'firebase'; }
          }
        } catch (e) { /* fall back to trial mode */ }
      }
      if (this.mode === 'firebase') {
        this.db.ref('.info/connected').on('value', s => setDot(s.val() ? 'ok' : 'err'));
      } else setDot('local');
      window.addEventListener('storage', e => { if (e.key === 'lanepots.local') this._emitLocal(); });
    },
    _local() { return ls.get('lanepots.local') || {}; },
    _subs: [],
    _emitLocal() { const all = this._local(); this._subs.forEach(fn => fn(all)); },
    watchIndex(cb) {
      if (this.mode === 'firebase') {
        const ref = this.db.ref('sessionIndex'); const fn = s => cb(s.val() || {}); ref.on('value', fn);
        return () => ref.off('value', fn);
      }
      const fn = all => { const idx = {}; Object.keys(all).forEach(id => { idx[id] = metaOf(all[id]); }); cb(idx); };
      this._subs.push(fn); fn(this._local());
      return () => { this._subs = this._subs.filter(x => x !== fn); };
    },
    watchSession(id, cb) {
      if (this.mode === 'firebase') {
        const ref = this.db.ref('sessions/' + id); const fn = s => cb(s.val()); ref.on('value', fn, () => setDot('err'));
        return () => ref.off('value', fn);
      }
      const fn = all => cb(all[id] || null);
      this._subs.push(fn); fn(this._local());
      return () => { this._subs = this._subs.filter(x => x !== fn); };
    },
    save(s) {
      const data = clone(s);
      if (this.mode === 'firebase') {
        return Promise.all([this.db.ref('sessions/' + s.id).set(data), this.db.ref('sessionIndex/' + s.id).set(metaOf(s))])
          .catch(e => { setDot('err'); console.error(e); toast('Could not save — check connection'); });
      }
      const all = this._local(); all[s.id] = data; ls.set('lanepots.local', all); this._emitLocal();
      return Promise.resolve();
    },
    remove(id) {
      if (this.mode === 'firebase') return Promise.all([this.db.ref('sessions/' + id).remove(), this.db.ref('sessionIndex/' + id).remove()]);
      const all = this._local(); delete all[id]; ls.set('lanepots.local', all); this._emitLocal(); return Promise.resolve();
    },
    legacy() { // the 2026 app's single session, left untouched at its old path
      if (this.mode !== 'firebase') return Promise.resolve(null);
      return this.db.ref('session').once('value').then(s => s.val()).catch(() => null);
    }
  };
  const metaOf = s => ({ name: s.name || 'Untitled', preset: s.preset, createdAt: s.createdAt || 0, bowlers: (s.bowlers || []).length });
  function setDot(st) { const d = $('dot'); if (d) d.className = 'sync-dot ' + st; App.dot = st; }

  // ─── Session shape ───────────────────────────────────────────────────
  const NAT_NAMES = ['Team', 'Doubles', 'Singles', '9-Game'];
  const defaultNationals = () => ({ buyin: 20, set1buyin: 5, freeEntry: false, pcts: { hg: 15, hs: 10, ms: 10, sv3: 40, sv9: 15, nnn: 10 },
    svNames: NAT_NAMES.slice(), mystery: [null, null, null], teamOnly: {} });
  function toArr(x) {
    if (Array.isArray(x)) return x.slice();
    if (x && typeof x === 'object') { const a = []; Object.keys(x).forEach(k => { a[+k] = x[k]; }); return a; }
    return [];
  }
  function fixLen(x, n, fill) { const a = toArr(x).slice(0, n); for (let i = 0; i < n; i++) if (a[i] === undefined || a[i] === null) a[i] = fill; return a; }
  function normalize(s) {
    s.nGames = s.nGames || 9;
    s.rounding = s.rounding == null ? 5 : s.rounding;
    s.bowlers = toArr(s.bowlers).filter(Boolean);
    s.scores = s.scores || {}; s.tenth = s.tenth || {};
    s.bowlers.forEach(b => {
      s.scores[b.id] = fixLen(s.scores[b.id], s.nGames, null);
      if (s.preset === 'nationals') s.tenth[b.id] = fixLen(s.tenth[b.id], s.nGames, null);
    });
    if (s.preset === 'nationals') {
      const d = defaultNationals();
      const n = s.nationals = Object.assign(d, s.nationals || {});
      n.pcts = Object.assign(defaultNationals().pcts, n.pcts || {});
      n.svNames = fixLen(n.svNames, 4, '').map((v, i) => v || NAT_NAMES[i]);
      n.mystery = fixLen(n.mystery, 3, null);
      n.teamOnly = n.teamOnly || {};
      n.svOverrides = fixLen(n.svOverrides, 4, null).map(o => toArr(o).map(r => r || {}));
      n.rounding = 5;
    }
    s.pots = toArr(s.pots).filter(Boolean).map(p => {
      p.games = toArr(p.games).map(Number);
      p.entrants = toArr(p.entrants).filter(Boolean);
      p.pcts = toArr(p.pcts).map(Number).filter(v => !isNaN(v));
      if (p.type === 'survivor') p.overrides = toArr(p.overrides).map(r => r || {});
      if (p.type === 'brackets') {
        p.entries = p.entries || {};
        p.brackets = toArr(p.brackets).filter(Boolean).map(b => ({ slots: fixLen(b.slots, 8, null), dropped: !!b.dropped }));
      }
      return p;
    });
    if (s.bracketTable) s.bracketTable = toArr(s.bracketTable).filter(Boolean).map(r => ({ upTo: Number(r.upTo), pcts: toArr(r.pcts).map(Number) }));
    return s;
  }
  const blockName = (s, i) => s.preset === 'nationals' ? s.nationals.svNames[i] : 'Set ' + (i + 1);
  const gamesLabel = games => games.length === 1 ? 'Game ' + (games[0] + 1) : 'Games ' + (games[0] + 1) + '–' + (games[games.length - 1] + 1);
  const nameOf = id => { const b = App.s && App.s.bowlers.find(x => x.id === id); return b ? b.name : '?'; };

  // ─── App state ───────────────────────────────────────────────────────
  const App = { s: null, sid: null, view: 'setup', setTab: 0, potTab: 0, index: {}, offSession: null, offIndex: null, lastJSON: '', dot: 'local', legacy: null, showTenth: true };
  const isAdmin = () => !!App.s && ls.get('lanepots.admin.' + App.s.id) === App.s.pinHash;

  function commit(fn) {
    if (!App.s || !isAdmin()) return;
    fn(App.s);
    App.s.updatedAt = Date.now();
    normalize(App.s);
    App.lastJSON = JSON.stringify(App.s);
    Store.save(App.s);
    render();
  }

  // ─── Routing ─────────────────────────────────────────────────────────
  function route() {
    const m = location.hash.match(/^#\/s\/([a-z0-9]+)(?:\/(\w+))?/);
    if (m) {
      if (App.sid !== m[1]) openSession(m[1]);
      if (m[2]) App.view = m[2];
    } else {
      if (App.offSession) { App.offSession(); App.offSession = null; }
      App.sid = null; App.s = null;
    }
    render();
  }
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  function openSession(id) {
    if (App.offSession) App.offSession();
    App.sid = id; App.s = null; App.view = 'scores'; App.loading = true;
    App.offSession = Store.watchSession(id, data => {
      App.loading = false;
      if (!data) { App.s = null; render(); return; }
      const incoming = normalize(data);
      const json = JSON.stringify(incoming);
      if (App.s && json === App.lastJSON) return; // our own write echoing back
      App.s = incoming;
      App.lastJSON = json;
      if (!App._viewChosen) { App.view = isAdmin() && !App.s.bowlers.length ? 'setup' : App.view; App._viewChosen = true; }
      render();
    });
  }

  // ─── Render shell (keeps focus and typed text across live updates) ───
  function render() {
    const act = document.activeElement;
    const keep = act && act.id && (act.tagName === 'INPUT' || act.tagName === 'SELECT')
      ? { id: act.id, value: act.value, start: act.selectionStart, end: act.selectionEnd } : null;
    renderHeader();
    $('main').innerHTML = App.sid ? renderSession() : renderHome();
    $('main').className = 'main' + (App.sid && App.view === 'pots' ? ' wide' : ''); // pots get the full desktop width
    renderNav();
    // Survivor ladders open scrolled to the latest round; keep any scroll the user did.
    App.svScroll = App.svScroll || {};
    document.querySelectorAll('.sv-wrap').forEach(w => {
      const k = w.dataset.sk;
      w.scrollLeft = k in App.svScroll ? App.svScroll[k] : w.scrollWidth;
      w.addEventListener('scroll', () => { App.svScroll[k] = w.scrollLeft; }, { passive: true });
    });
    if (keep) {
      const el = $(keep.id);
      if (el) {
        if (el.value !== keep.value && el.dataset.keepTyped !== 'no') el.value = keep.value;
        el.focus();
        try { if (keep.start != null) el.setSelectionRange(keep.start, keep.end); } catch (e) { /* number inputs */ }
      }
    }
  }
  function renderHeader() {
    const s = App.s;
    let h = '';
    if (App.sid) h += `<button class="btn btn-ghost btn-sm" data-act="home" aria-label="All tournaments">‹</button>`;
    h += `<div class="hdr-title">${s ? esc(s.name) + ` <div class="hdr-sub">${s.preset === 'nationals' ? 'Nationals' : 'Weekend tournament'} · Lane Pots</div>` : 'Lane <span>Pots</span>'}</div>`;
    h += `<div class="sync-dot ${App.dot}" id="dot" title="${Store.mode === 'firebase' ? 'Live sync' : 'Trial mode (this device only)'}"></div>`;
    if (s) {
      h += `<button class="btn btn-sm" data-act="share">Share</button>`;
      h += isAdmin() ? `<span class="badge b-acc">Admin</span>` : `<button class="btn btn-sm" data-act="unlock">🔑 Admin</button>`;
    }
    $('hdr').innerHTML = h;
  }
  function renderNav() {
    const nav = $('nav');
    if (!App.s) { nav.style.display = 'none'; return; }
    nav.style.display = 'flex';
    const items = [['setup', '⚙', 'Setup'], ['scores', '🎳', 'Scores'], ['pots', '💰', 'Pots'], ['totals', '🏆', 'Totals']];
    nav.innerHTML = items.map(([v, i, l]) => `<button class="ni${App.view === v ? ' active' : ''}" data-act="view" data-v="${v}"><span class="ni-icon">${i}</span>${l}</button>`).join('');
  }
  const trialBanner = () => Store.mode === 'local'
    ? `<div class="banner trial"><b>Trial mode.</b> Everything saves on this device only, so you can test freely. Nothing here touches the live site.</div>` : '';

  // ─── Home ────────────────────────────────────────────────────────────
  function renderHome() {
    const ids = Object.keys(App.index).sort((a, b) => (App.index[b].createdAt || 0) - (App.index[a].createdAt || 0));
    let h = trialBanner();
    h += `<div class="hero"><h1>Lane <span>Pots</span></h1><p>Pots, brackets and survivors for any tournament — live for everyone with the link.</p></div>`;
    h += `<div class="card"><div class="card-title">Start a tournament</div>
      <div class="field mb8"><span>Tournament name</span><input type="text" id="new-name" placeholder="e.g. Rockford Doubles Weekend" /></div>
      <div class="choice mb8">
        <label><input type="radio" name="preset" value="weekend" checked /><b>Weekend</b><span class="xs muted">Pick your pots: brackets, high game, high series, survivors</span></label>
        <label><input type="radio" name="preset" value="nationals" /><b>Nationals</b><span class="xs muted">Full Nationals format: team, doubles, singles, 9 out of 9</span></label>
      </div>
      <div class="grid2">
        <div class="field"><span>Games (weekend)</span><select id="new-games"><option value="3">3 games</option><option value="6">6 games</option><option value="9" selected>9 games</option></select></div>
        <div class="field"><span>Admin PIN (you'll need it on other devices)</span><input type="password" id="new-pin" inputmode="numeric" placeholder="4+ digits" /></div>
      </div>
      <button class="btn btn-accent btn-full mt12" data-act="create">Create tournament</button>
    </div>`;
    h += `<div class="card"><div class="card-title">Tournaments</div>`;
    if (!ids.length) h += `<div class="muted small">None yet. Create one above.</div>`;
    ids.forEach(id => {
      const m = App.index[id];
      const date = m.createdAt ? new Date(m.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
      h += `<div class="list-item" data-act="open" data-id="${id}"><div class="grow"><div class="name">${esc(m.name)}</div><div class="xs muted">${date} · ${m.bowlers || 0} bowlers</div></div>
        <span class="badge ${m.preset === 'nationals' ? 'b-acc' : 'b-info'}">${m.preset === 'nationals' ? 'Nationals' : 'Weekend'}</span></div>`;
    });
    h += `</div>`;
    if (App.legacy) h += `<div class="card"><div class="card-title">From the old app</div>
      <div class="small mb8">“${esc(App.legacy.sessionName || 'Nationals')}” — ${(App.legacy.players || []).length} bowlers. It's still saved where it was; this makes a copy in Lane Pots.</div>
      <button class="btn btn-sm" data-act="import-legacy">Bring it into Lane Pots</button></div>`;
    return h;
  }

  function createSession() {
    const name = $('new-name').value.trim();
    const preset = (document.querySelector('input[name=preset]:checked') || {}).value || 'weekend';
    const pin = $('new-pin').value.trim();
    if (!name) { toast('Give the tournament a name'); $('new-name').focus(); return; }
    if (pin.length < 4) { toast('Pick a PIN of at least 4 digits'); $('new-pin').focus(); return; }
    const id = uid('', 6);
    const s = { id, name, preset, createdAt: Date.now(), nGames: preset === 'nationals' ? 9 : Number($('new-games').value), rounding: 5,
      pinHash: hash(pin + '|' + id), bowlers: [], scores: {}, tenth: {}, pots: [] };
    if (preset === 'nationals') s.nationals = defaultNationals();
    const myTable = ls.get('lanepots.bracketTable');
    if (myTable) s.bracketTable = myTable;
    ls.set('lanepots.admin.' + id, s.pinHash);
    Store.save(normalize(s)).then(() => { App._viewChosen = true; App.view = 'setup'; go('#/s/' + id + '/setup'); });
  }

  function importLegacy() {
    const L = App.legacy; if (!L) return;
    modal(`<h3>Bring in “${esc(L.sessionName || 'Nationals')}”</h3>
      <p class="small muted mb8">Pick an admin PIN for the copy. The old app's data stays where it is.</p>
      <input type="password" id="legacy-pin" inputmode="numeric" placeholder="PIN" />
      <div class="row mt12"><button class="btn btn-accent" data-act="do-import">Copy it</button><button class="btn btn-ghost" data-act="close-modal">Cancel</button></div>`);
  }
  function doImport() {
    const L = App.legacy, pin = $('legacy-pin').value.trim();
    if (pin.length < 4) { toast('PIN needs 4+ digits'); return; }
    const id = uid('', 6);
    const players = toArr(L.players).filter(Boolean);
    const byName = {};
    const s = { id, name: L.sessionName || 'Nationals 2026', preset: 'nationals', createdAt: Date.now(), nGames: 9, rounding: 5,
      pinHash: hash(pin + '|' + id), bowlers: [], scores: {}, tenth: {}, pots: [], nationals: defaultNationals() };
    players.forEach(p => { const bid = uid('b'); byName[p] = bid; s.bowlers.push({ id: bid, name: p }); s.scores[bid] = new Array(9).fill(null); });
    const sc = L.scores || {};
    Object.keys(sc).forEach(g => Object.keys(sc[g] || {}).forEach(p => { if (byName[p] != null) s.scores[byName[p]][+g] = parseInt(sc[g][p]) || null; }));
    const n = s.nationals;
    n.buyin = L.buyin || 20; n.set1buyin = L.set1buyin || 5; n.freeEntry = !!L.freeEntry;
    n.pcts = Object.assign(n.pcts, L.pcts || {});
    n.svNames = fixLen(L.svNames, 4, '').map((v, i) => v || NAT_NAMES[i]);
    n.mystery = fixLen(L.mystery, 3, null);
    Object.keys(L.playerMeta || {}).forEach(p => { if (L.playerMeta[p] && L.playerMeta[p].set1only && byName[p]) n.teamOnly[byName[p]] = true; });
    ls.set('lanepots.admin.' + id, s.pinHash);
    closeModal();
    Store.save(normalize(s)).then(() => go('#/s/' + id + '/pots'));
    toast('Copied. 9 out of 9 needs 10th-frame strikes entered.');
  }

  // ─── Session views ───────────────────────────────────────────────────
  function renderSession() {
    if (App.loading) return `<div class="muted small" style="padding:40px 0;text-align:center;">Loading…</div>`;
    if (!App.s) return `<div class="card"><div class="card-title">Not found</div><p class="small">This tournament doesn't exist${Store.mode === 'local' ? ' on this device (trial mode saves locally)' : ''}.</p><button class="btn mt12" data-act="home">All tournaments</button></div>`;
    let h = trialBanner();
    if (!isAdmin()) h += `<div class="banner view">👁 View only — scores update live</div>`;
    const R = LP.computeSession(App.s);
    App.R = R;
    if (App.view === 'setup') h += App.s.preset === 'nationals' ? setupNationals() : setupWeekend(R);
    else if (App.view === 'scores') h += viewScores();
    else if (App.view === 'pots') h += App.s.preset === 'nationals' ? potsNationals(R) : potsWeekend(R);
    else h += viewTotals(R);
    return h;
  }

  // Bowlers card (both presets)
  function bowlersCard() {
    const s = App.s, adm = isAdmin(), nat = s.preset === 'nationals';
    let h = `<div class="card"><div class="card-title"><span class="grow">Bowlers · ${s.bowlers.length}</span></div>`;
    if (adm) h += `<div class="row mb8"><input class="grow" type="text" id="new-bowler" placeholder="Bowler name — Enter to add" /><button class="btn btn-accent" data-act="add-bowler">Add</button></div>
      <div class="xs muted mb8">Tip: paste a list (one name per line or comma-separated) to add everyone at once.${nat ? ' Tap ⇄ to mark a bowler Team-event only.' : ''}</div>`;
    h += `<div class="chips">` + s.bowlers.map(b => {
      const team = nat && s.nationals.teamOnly[b.id];
      return `<span class="chip${team ? ' team' : ''}">${team ? '<span class="xs" style="color:var(--accent2)">TEAM</span>' : ''}${esc(b.name)}${adm && nat ? `<button data-act="team-only" data-id="${b.id}" title="Team event only">⇄</button>` : ''}${adm ? `<button data-act="del-bowler" data-id="${b.id}" title="Remove">×</button>` : ''}</span>`;
    }).join('') + `</div>`;
    if (!s.bowlers.length) h += `<div class="muted small">No bowlers yet.</div>`;
    return h + `</div>`;
  }

  function setupNationals() {
    const s = App.s, n = s.nationals, adm = isAdmin(), dis = adm ? '' : 'disabled';
    const all = s.bowlers.length, team = s.bowlers.filter(b => n.teamOnly[b.id]).length;
    const A = LP.nationalsAmounts(n, all - team, team);
    const total = Object.values(n.pcts).reduce((a, b) => a + (+b || 0), 0);
    let h = bowlersCard();
    h += `<div class="card"><div class="card-title">Buy-ins</div><div class="grid2">
      <div class="field"><span>Full event buy-in ($)</span><input type="number" id="n-buyin" data-ch="nat" data-k="buyin" value="${n.buyin}" ${dis} /></div>
      <div class="field"><span>Team-only buy-in ($)</span><input type="number" id="n-set1" data-ch="nat" data-k="set1buyin" value="${n.set1buyin}" ${dis} /></div>
    </div><label class="chk mt12"><input type="checkbox" id="n-free" data-ch="nat" data-k="freeEntry" ${n.freeEntry ? 'checked' : ''} ${dis} /> I bowl free (one full entry comes out of the pool)</label></div>`;
    const pct = (k, label) => `<div class="field"><span>${label}</span><input type="number" id="n-p-${k}" data-ch="pct" data-k="${k}" value="${n.pcts[k]}" ${dis} /></div>`;
    h += `<div class="card"><div class="card-title"><span class="grow">Pot split</span><span class="badge ${total === 100 ? 'b-win' : 'b-out'}">${total}%</span></div><div class="grid2">
      ${pct('hg', 'High game, all 9 games %')}${pct('hs', 'High series, 9 games %')}${pct('ms', 'Mystery score %')}
      ${pct('sv3', 'Set survivors, combined %')}${pct('sv9', '9-game survivor %')}${pct('nnn', '9 out of 9 %')}</div>
      <div class="mg mt12">
        <div class="metric"><div class="ml">Total pool</div><div class="mv ok">${fmt(A.pool)}</div></div>
        <div class="metric"><div class="ml">High game / game</div><div class="mv acc">${fmt(A.hgFull[0])} / ${fmt(A.hgFull[1])}</div></div>
        <div class="metric"><div class="ml">High series</div><div class="mv acc">${fmt(A.hs[0])} / ${fmt(A.hs[1])}</div></div>
        <div class="metric"><div class="ml">Mystery / set</div><div class="mv acc">${fmt(A.msFull)}</div></div>
        <div class="metric"><div class="ml">Set survivor</div><div class="mv acc">${A.svSet.map(fmt).join(' / ')}</div></div>
        <div class="metric"><div class="ml">9-game survivor</div><div class="mv acc">${A.sv9.map(fmt).join(' / ')}</div></div>
        <div class="metric"><div class="ml">9 out of 9 / set</div><div class="mv acc">${fmt(A.nnnFull)}</div></div>
      </div>
      ${team ? `<div class="xs muted mt8">Team-only money goes to the Team-set pots: Set 1 high games ${fmt(A.hgSet1[0])} / ${fmt(A.hgSet1[1])}, Team mystery ${fmt(A.msSet1)}, Team survivor ${A.svTeam.map(fmt).join(' / ')}, Team 9 out of 9 ${fmt(A.nnnSet1)}.</div>` : ''}
      ${A.remainder ? `<div class="xs mt8 ${A.remainder > 0 ? 'ok' : 'bad'}">${A.remainder > 0 ? fmt(A.remainder) + ' left over after rounding to $5' : fmt(-A.remainder) + ' over the pool after rounding'}</div>` : ''}
      <div class="xs muted mt8">High game and high series pay 70/30. Survivors pay 50/30/20. Everything rounds to $5.</div></div>`;
    h += `<div class="card"><div class="card-title">Set names</div><div class="grid2">` +
      [0, 1, 2, 3].map(i => `<div class="field"><span>${i < 3 ? 'Set ' + (i + 1) : '9-game survivor'}</span><input type="text" id="n-sv-${i}" data-ch="svname" data-i="${i}" value="${esc(n.svNames[i])}" ${dis} /></div>`).join('') + `</div></div>`;
    if (adm) h += dangerCard();
    return h;
  }

  function dangerCard() {
    return `<div class="card"><div class="card-title">Tournament</div><div class="row">
      <button class="btn btn-sm" data-act="rename">Rename</button>
      <button class="btn btn-sm btn-danger" data-act="delete-session">Delete tournament</button></div></div>`;
  }

  const TYPE_LABEL = { brackets: 'Brackets', highGame: 'High game', highSeries: 'High series', survivor: 'Survivor' };

  function setupWeekend(R) {
    const s = App.s, adm = isAdmin();
    let h = bowlersCard();
    if (adm) {
      const lens = [3, 6, 9].filter(l => l <= s.nGames);
      h += `<div class="card"><div class="card-title">Add a pot</div><div class="grid2">
        <div class="field"><span>Pot</span><select id="np-type">
          <option value="brackets">Brackets (3 games, 8 per bracket)</option><option value="highGame">High game</option>
          <option value="highSeries">High series</option><option value="survivor">Survivor</option></select></div>
        <div class="field"><span>Length</span><select id="np-len">${lens.map(l => `<option value="${l}">${l} games</option>`).join('')}</select></div>
        <div class="field"><span>Which games</span><select id="np-start">${startOptions(3)}</select></div>
        <div class="field"><span>Entry ($)</span><input type="number" id="np-entry" value="5" min="0" /></div>
      </div>
      <label class="chk mt12"><input type="checkbox" id="np-every" ${s.nGames > 3 ? 'checked' : ''} /> Add one for every set (3-game pots)</label>
      <button class="btn btn-accent btn-full mt12" data-act="add-pot">Add pot</button></div>`;
    }
    if (!s.pots.length) h += `<div class="card muted small">No pots yet.${adm ? ' Add brackets, high game, high series or survivors above. They can all run at once.' : ''}</div>`;
    s.pots.forEach((p, i) => { h += potSetupCard(p, i, R.pots[i]); });
    h += `<div class="card"><div class="card-title">Rounding</div><div class="row"><select id="w-round" data-ch="rounding" style="max-width:220px" ${adm ? '' : 'disabled'}>
      ${[[5, 'Round payouts to $5'], [1, 'Round to $1'], [0, 'No rounding']].map(([v, l]) => `<option value="${v}" ${s.rounding === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span class="xs muted">Leftover from rounding shows on each pot.</span></div></div>`;
    if (adm) h += dangerCard();
    return h;
  }
  function startOptions(len) {
    const n = App.s ? App.s.nGames : 9, out = [];
    for (let st = 0; st + len <= n; st += 3) out.push(`<option value="${st}">${len === 3 ? 'Set ' + (st / 3 + 1) + ' (G' + (st + 1) + '–' + (st + 3) + ')' : gamesLabel(LP.range(st, len))}</option>`);
    return out.join('');
  }

  function potSetupCard(p, i, r) {
    const s = App.s, adm = isAdmin(), dis = adm ? '' : 'disabled';
    let h = `<div class="card"><div class="pot-head"><div class="grow">
        ${adm ? `<input type="text" id="p-name-${p.id}" data-ch="pot" data-i="${i}" data-k="name" value="${esc(p.name)}" style="font-family:var(--display);font-size:18px;font-weight:700;" />` : `<div class="pot-name">${esc(p.name)}</div>`}
        <div class="xs muted mt8">${TYPE_LABEL[p.type]} · ${gamesLabel(p.games)} · pool <b class="acc">${fmt(r.pool)}</b></div></div>
        ${adm ? `<button class="btn btn-xs btn-danger" data-act="del-pot" data-i="${i}">Remove</button>` : ''}</div>`;
    h += `<div class="grid2"><div class="field"><span>Entry ($${p.type === 'brackets' ? ' per bracket' : ''})</span><input type="number" id="p-entry-${p.id}" data-ch="pot" data-i="${i}" data-k="entry" value="${p.entry}" ${dis} /></div>`;
    if (p.type !== 'brackets') h += `<div class="field"><span>Payout % by place</span><input type="text" id="p-pcts-${p.id}" data-ch="pot" data-i="${i}" data-k="pcts" value="${r.pcts.join('/')}" ${dis} /></div>`;
    if (p.type === 'highGame' && p.games.length > 1) h += `<div class="field"><span>Pays</span><select id="p-mode-${p.id}" data-ch="pot" data-i="${i}" data-k="mode" ${dis}>
        <option value="best" ${p.mode !== 'perGame' ? 'selected' : ''}>Best single game in the set</option>
        <option value="perGame" ${p.mode === 'perGame' ? 'selected' : ''}>Every game (${p.games.length} pots)</option></select></div>`;
    if (p.type === 'survivor') {
      h += `<div class="field"><span>Cut after each game</span><select id="p-cut-${p.id}" data-ch="pot" data-i="${i}" data-k="cut" ${dis}>
        ${[['auto', 'Auto — half when big, 1–2 when small'], ['half', 'Bottom half'], ['1', 'Lowest 1'], ['2', 'Lowest 2'], ['3', 'Lowest 3'], ['manual', 'By hand only']].map(([v, l]) => `<option value="${v}" ${String(p.cut || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
      if ((p.cut || 'auto') === 'auto') h += `<div class="field"><span>Cut half while this many or more are left</span><input type="number" min="3" id="p-big-${p.id}" data-ch="pot" data-i="${i}" data-k="bigField" value="${p.bigField || 8}" ${dis} /></div>`;
    }
    h += `</div>`;
    if (p.type !== 'brackets') {
      h += `<div class="xs muted mt8">Pays ${r.amounts.map(fmt).join(' / ')}${r.perGame ? ' each game' : ''}${r.remainder ? ` · ${fmt(r.remainder)} left after rounding` : ''}</div>`;
      h += `<div class="row mt12 mb8"><span class="small grow">Entered: <b>${p.entrants.length}</b> of ${s.bowlers.length}</span>${adm ? `<button class="btn btn-xs" data-act="ent-all" data-i="${i}">Everyone</button><button class="btn btn-xs" data-act="ent-none" data-i="${i}">Clear</button>` : ''}</div>`;
      h += `<div class="chips">` + s.bowlers.map(b => {
        const on = p.entrants.indexOf(b.id) >= 0;
        return `<span class="chip pick${on ? ' on' : ''}" ${adm ? `data-act="ent-toggle" data-i="${i}" data-id="${b.id}"` : ''}>${on ? '✓ ' : ''}${esc(b.name)}</span>`;
      }).join('') + `</div>`;
    } else h += bracketSetup(p, i, r);
    return h + `</div>`;
  }

  function bracketSetup(p, i, r) {
    const s = App.s, adm = isAdmin();
    const total = Object.values(p.entries).reduce((a, b) => a + (+b || 0), 0);
    const drawn = p.brackets.length > 0;
    const drawnCounts = {};
    p.brackets.forEach(b => b.slots.forEach(id => { if (id) drawnCounts[id] = (drawnCounts[id] || 0) + 1; }));
    const changed = drawn && s.bowlers.some(b => (+p.entries[b.id] || 0) !== (drawnCounts[b.id] || 0));
    let h = `<div class="set-label">Entries — how many brackets each bowler is in</div>`;
    h += `<div class="tbl-wrap"><table class="tbl"><tbody>` + s.bowlers.map(b => `<tr><td class="L">${esc(b.name)}</td><td style="width:90px">${adm
      ? `<input type="number" min="0" max="30" id="be-${p.id}-${b.id}" data-ch="bentry" data-i="${i}" data-id="${b.id}" value="${p.entries[b.id] || ''}" placeholder="0" />`
      : (p.entries[b.id] || '—')}</td></tr>`).join('') + `</tbody></table></div>`;
    h += `<div class="row mt8"><span class="small grow">${total} entries${total ? ` · makes ${Math.max(Math.max(0, ...Object.values(p.entries).map(Number)), Math.ceil(total / 8))} brackets` : ''}</span>
      ${adm ? `<button class="btn btn-sm btn-accent" data-act="draw" data-i="${i}" ${total ? '' : 'disabled'}>${drawn ? 'Redraw' : 'Random draw'}</button>` : ''}</div>`;
    if (changed) h += `<div class="xs mt8" style="color:var(--warning)">Entries changed since the draw. Redraw to include them.</div>`;
    if (drawn) {
      const live = p.brackets.filter(b => !b.dropped).length;
      const byes = p.brackets.filter(b => !b.dropped).reduce((a, b) => a + b.slots.filter(x => !x).length, 0);
      h += `<div class="set-label">Payout — ${live} bracket${live === 1 ? '' : 's'}, ${fmt(r.pool)} prize pool${byes ? `, ${byes} bye${byes === 1 ? '' : 's'}` : ''}</div>`;
      const auto = !p.pcts.length;
      h += `<div class="small">${auto ? 'Suggested for ' + live + ' brackets: ' : 'Your payout: '}<b>${r.pcts.length} place${r.pcts.length === 1 ? '' : 's'}</b> — ${r.amounts.map((a, k) => `${k + 1}${['st', 'nd', 'rd'][k] || 'th'} ${fmt(a)}`).join(', ')}${r.remainder ? ` <span class="muted">(${fmt(r.remainder)} left after rounding)</span>` : ''}</div>`;
      if (adm) h += `<div class="row mt8"><input type="text" id="bp-${p.id}" data-ch="pot" data-i="${i}" data-k="pcts" value="${r.pcts.join('/')}" style="max-width:220px" title="Percent per place, e.g. 50/30/20" />
        ${auto ? '<span class="xs muted">Edit to override</span>' : `<button class="btn btn-xs" data-act="bp-auto" data-i="${i}">Use suggestion</button>`}</div>`;
      h += `<div class="set-label">Brackets</div>`;
      p.brackets.forEach((b, k) => {
        h += bracketTree(p, k, null);
        if (adm) h += `<button class="btn btn-xs ${b.dropped ? '' : 'btn-danger'}" data-act="drop-bracket" data-i="${i}" data-k="${k}">${b.dropped ? 'Restore bracket #' + (k + 1) : 'Drop bracket #' + (k + 1) + ' + refund'}</button>`;
      });
    }
    h += `<details class="mt12"><summary>Default payout places by bracket count</summary>${bracketTableEditor()}</details>`;
    return h;
  }
  function bracketTableEditor() {
    const t = App.s.bracketTable || LP.DEFAULT_BRACKET_TABLE, adm = isAdmin();
    let h = `<div class="tbl-wrap mt8"><table class="tbl"><thead><tr><th class="L">Brackets</th><th class="L">Pay % by place</th></tr></thead><tbody>`;
    let lo = 1;
    t.forEach((row, k) => {
      const label = row.upTo >= 9999 ? lo + '+' : (lo === row.upTo ? '' + lo : lo + '–' + row.upTo);
      h += `<tr><td class="L">${label}</td><td class="L">${adm ? `<input type="text" id="bt-${k}" data-ch="btable" data-k="${k}" value="${row.pcts.join('/')}" />` : row.pcts.join('/')}</td></tr>`;
      lo = row.upTo + 1;
    });
    h += `</tbody></table></div><div class="xs muted mt8">New tournaments you create on this device start with this table.</div>`;
    return h;
  }

  // Scores
  function viewScores() {
    const s = App.s, adm = isAdmin(), nat = s.preset === 'nationals';
    const sets = Math.ceil(s.nGames / 3);
    if (App.setTab >= sets) App.setTab = 0;
    if (!s.bowlers.length) return `<div class="card muted small">Add bowlers in Setup first.</div>`;
    let h = `<div class="tabs">` + LP.range(0, sets).map(k => `<button class="tab${k === App.setTab ? ' active' : ''}" data-act="settab" data-k="${k}">${esc(blockName(s, k))} · G${k * 3 + 1}–${Math.min(k * 3 + 3, s.nGames)}</button>`).join('') + `</div>`;
    const games = LP.range(App.setTab * 3, Math.min(3, s.nGames - App.setTab * 3));
    const list = nat && App.setTab > 0 ? s.bowlers.filter(b => !s.nationals.teamOnly[b.id]) : s.bowlers;
    h += `<div class="card"><div class="card-title"><span class="grow">${esc(blockName(s, App.setTab))} — ${gamesLabel(games)}</span>
      ${nat ? `<label class="chk xs" style="text-transform:none;letter-spacing:0"><input type="checkbox" data-act="toggle-tenth" ${App.showTenth ? 'checked' : ''} /> 10th-frame strikes</label>` : ''}</div>`;
    h += `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="L">Bowler</th>${games.map(g => `<th>G${g + 1}</th>`).join('')}<th>Total</th></tr></thead><tbody>`;
    list.forEach((b, ri) => {
      const row = s.scores[b.id];
      const tot = games.reduce((a, g) => a + (row[g] || 0), 0);
      h += `<tr><td class="L">${esc(b.name)}</td>`;
      games.forEach(g => {
        const t = nat ? s.tenth[b.id][g] : null;
        h += `<td>${adm ? `<input type="number" inputmode="numeric" min="0" max="300" id="sc-${b.id}-${g}" data-ch="score" data-id="${b.id}" data-g="${g}" data-row="${ri}" value="${row[g] || ''}" placeholder="—" />`
          : `<span class="mono" style="font-size:17px">${row[g] || '—'}</span>`}`;
        if (nat && App.showTenth) h += adm
          ? `<br><select class="tenth" id="tn-${b.id}-${g}" data-ch="tenth" data-id="${b.id}" data-g="${g}" title="Strikes in the 10th frame"><option value="">10th</option>${[0, 1, 2, 3].map(v => `<option value="${v}" ${t === v ? 'selected' : ''}>${v ? v + 'X' : '0'}</option>`).join('')}</select>`
          : `<div class="xs muted">${t == null ? '' : t + 'X'}</div>`;
        h += `</td>`;
      });
      h += `<td class="mono" style="font-size:17px">${tot || '—'}</td></tr>`;
    });
    h += `</tbody></table></div>`;
    if (adm) h += `<div class="xs muted mt8">Scores save when you leave a box. Enter jumps to the next bowler.${nat ? ' 10th = strikes in the 10th frame (0–3) for 9 out of 9.' : ''}</div>`;
    return h + `</div>`;
  }

  // Shared result renderers
  const placeName = k => k + (['st', 'nd', 'rd'][k - 1] || 'th');
  function placesTable(places, scoreLabel) {
    if (!places || !places.length) return `<div class="small muted">No scores yet.</div>`;
    return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="L">Place</th><th class="L">Bowler</th><th>${scoreLabel || 'Score'}</th><th>Pays</th></tr></thead><tbody>` +
      places.map(p => {
        // Bracket entries look like "2:bowlerId"; a bowler with several entries shows once with ×count.
        const counts = {};
        p.ids.forEach(id => { const b = id.indexOf(':') > 0 ? id.split(':')[1] : id; counts[b] = (counts[b] || 0) + 1; });
        const who = Object.keys(counts).map(b => esc(nameOf(b)) + (counts[b] > 1 ? ` <span class="muted">×${counts[b]}</span>` : '')).join(', ');
        return `<tr><td class="L">${p.ids.length > 1 ? 'T-' : ''}${placeName(p.place)}</td><td class="L">${who}</td><td><span class="sb">${p.score}</span></td><td><span class="badge b-win">${fmt(p.each)}${p.ids.length > 1 ? ' each' : ''}</span></td></tr>`;
      }).join('') +
      `</tbody></table></div>`;
  }
  const status = r => r.complete ? `<span class="badge b-final">Final</span>` : `<span class="badge b-warn">In progress</span>`;
  // ref: 'n:<survivor index>' for Nationals, 'w:<pot index>' for weekend pots
  function survivorBody(r, amounts, ref) {
    // Elimination ladder: one column per game, ranked by that game's score,
    // dashed cut line under the survivors, cut bowlers in red below it.
    const run = r.run, adm = isAdmin(), sc = LP.scoreFn(App.s);
    const games = r.games || (r.pot && r.pot.games) || [];
    const ov = k => { const o = ref[0] === 'n' ? App.s.nationals.svOverrides[+ref.slice(2)] : App.s.pots[+ref.slice(2)].overrides; return (o && o[k]) || {}; };
    const cols = [];
    const rowHtml = (id, g, cls, k, extra) => {
      const tap = adm && k != null ? ` data-act="sv-toggle" data-ref="${ref}" data-r="${k}" data-id="${id}" title="${cls === 'out' ? 'Tap to keep in' : 'Tap to cut'}"` : '';
      return `<div class="sv-r ${cls}${tap ? ' tap' : ''}"${tap}><span class="nm" title="${esc(nameOf(id))}">${esc(nameOf(id))}</span>${extra || ''}<span class="sc">${sc(id, g) || '—'}</span></div>`;
    };
    run.rounds.forEach((rd, k) => {
      const o = ov(k);
      const sorted = rd.alive.slice().sort((a, b) => sc(b, rd.game) - sc(a, rd.game));
      const tag = id => o[id] ? `<span class="hand">hand</span>` : '';
      let body;
      if (rd.pending) {
        body = sorted.map(id => rowHtml(id, rd.game, rd.missing.indexOf(id) >= 0 ? 'wait' : '', k, tag(id))).join('');
      } else {
        const stay = sorted.filter(id => rd.out.indexOf(id) < 0), out = sorted.filter(id => rd.out.indexOf(id) >= 0);
        body = stay.map(id => rowHtml(id, rd.game, '', k, tag(id))).join('') +
          (out.length ? `<div class="sv-cut">cut</div>` + out.map(id => rowHtml(id, rd.game, 'out', k, tag(id))).join('') : '');
      }
      const head = rd.pending ? `<span class="muted">waiting on ${rd.missing.length}</span>` : `${rd.alive.length} → ${rd.alive.length - rd.out.length}`;
      cols.push(`<div class="sv-col"><div class="sv-h"><b>G${rd.game + 1}</b><span>${head}</span></div>${body}</div>`);
    });
    // Games not reached yet
    const reached = run.rounds.length + (run.finalists ? 1 : 0);
    games.slice(reached).forEach(g => {
      cols.push(`<div class="sv-col later"><div class="sv-h"><b>G${g + 1}</b><span>${g === games[games.length - 1] ? 'final' : 'upcoming'}</span></div><div class="sv-r"><span class="nm muted">—</span></div></div>`);
    });
    // Final
    if (run.finalists) {
      const g = run.finalGame;
      const payOf = id => { const pl = r.places.find(p => p.ids.indexOf(id) >= 0); return pl ? pl : null; };
      const sorted = run.finalists.slice().sort((a, b) => sc(b, g) - sc(a, g));
      const body = sorted.map(id => {
        const pl = payOf(id);
        const extra = pl ? `<span class="badge b-win">${fmt(pl.each)}</span>` : '';
        return `<div class="sv-r ${pl ? 'win' : ''}"><span class="nm">${pl ? (pl.ids.length > 1 ? 'T-' : '') + placeName(pl.place) + ' ' : ''}${esc(nameOf(id))}</span>${extra}<span class="sc">${sc(id, g) || '—'}</span></div>`;
      }).join('');
      cols.push(`<div class="sv-col final"><div class="sv-h"><b>G${g + 1} final</b><span>pays ${amounts.map(fmt).join(' / ')}</span></div>${body}</div>`);
    }
    let h = `<div class="sv-wrap" data-sk="${ref}"><div class="sv-ladder">${cols.join('')}</div></div>`;
    if (adm && run.rounds.length) h += `<div class="xs muted mt8">Tap a bowler to cut or keep them in by hand. Tap again to go back to the automatic cut.</div>`;
    return h;
  }

  function potsNationals(R) {
    const s = App.s, adm = isAdmin(), n = s.nationals;
    const tabs = ['High game', 'High series', 'Mystery', 'Survivor', '9 out of 9'];
    let h = `<div class="tabs">` + tabs.map((t, k) => `<button class="tab${k === App.potTab ? ' active' : ''}" data-act="pottab" data-k="${k}">${t}</button>`).join('') + `</div>`;
    const group = tabs[App.potTab] || tabs[0];
    const pots = R.pots.filter(p => p.group === group);
    if (group === 'High game') {
      [0, 1, 2].forEach(set => {
        h += `<div class="card"><div class="card-title">${esc(n.svNames[set])} — ${set === 0 ? 'all bowlers' : 'full event only'}</div>`;
        pots.filter(p => p.set === set).forEach(p => {
          h += `<div class="set-label">${p.name.replace('High game — ', '')} · ${fmt(p.amounts[0])} / ${fmt(p.amounts[1])} ${status(p)}</div>` + placesTable(p.places);
        });
        h += `</div>`;
      });
    } else if (group === 'High series') {
      const p = pots[0];
      h += `<div class="card"><div class="card-title"><span class="grow">High series — 9 games · ${fmt(p.amounts[0])} / ${fmt(p.amounts[1])}</span>${status(p)}</div>${placesTable(p.places, 'Series')}</div>`;
    } else if (group === 'Mystery') {
      pots.forEach(p => {
        h += `<div class="card"><div class="card-title"><span class="grow">${esc(p.name)} · ${fmt(p.amount)}</span></div>`;
        if (!p.drawn) h += adm ? `<button class="btn btn-accent btn-sm" data-act="mystery" data-k="${p.set}">Draw mystery number</button>` : `<span class="badge b-warn">Not drawn yet</span>`;
        else {
          h += `<div class="row"><div class="mystery-num">${p.drawn}</div><div class="grow small">${p.hits.length ? p.hits.map(id => `<span class="badge b-win">${esc(nameOf(id))} — ${fmt(p.pay[id])}</span>`).join(' ') : '<span class="badge b-acc">No match yet</span>'}</div></div>`;
          if (adm) h += `<div class="row mt8">${p.hits.length ? '' : `<button class="btn btn-sm" data-act="mystery" data-k="${p.set}">Redraw</button>`}<button class="btn btn-sm btn-danger" data-act="mystery-clear" data-k="${p.set}">Clear</button></div>`;
        }
        h += `<div class="xs muted mt8">Random number 100–300. Bowl it in any game of the set to win; matches split.</div></div>`;
      });
    } else if (group === 'Survivor') {
      pots.forEach(p => {
        h += `<div class="card"><div class="card-title"><span class="grow">${esc(p.name)} · ${gamesLabel(p.games)} · ${p.amounts.map(fmt).join(' / ')}</span>${status(p)}</div>
          <div class="xs muted mb8">${p.key === 'sv3' ? 'Lowest score cut after each of G1–G8' : 'Bottom half cut after the first two games'}; ties at the cut line stay in.</div>${survivorBody(p, p.amounts, 'n:' + p.key.slice(2))}</div>`;
      });
    } else {
      pots.forEach(p => {
        const ranked = p.list.slice().sort((a, b) => b.score - a.score).filter(x => x.score > 0);
        h += `<div class="card"><div class="card-title"><span class="grow">${esc(p.name)} · ${fmt(p.amount)}</span>${status(p)}</div>`;
        if (p.winners.length) h += `<div class="mb8"><span class="badge b-win">${p.winners.map(id => esc(nameOf(id))).join(' & ')} — ${p.best} strike${p.best === 1 ? '' : 's'} — ${fmt(p.amount / p.winners.length)}${p.winners.length > 1 ? ' each' : ''}</span></div>`;
        h += ranked.length ? `<div class="small muted">${ranked.slice(0, 12).map(x => `${esc(nameOf(x.id))} ${x.score}`).join(' · ')}</div>` : `<div class="small muted">Enter 10th-frame strikes on the Scores tab.</div>`;
        h += `</div>`;
      });
      h += `<div class="xs muted">Strikes in the 10th frame across the set's 3 games, up to 9. Most strikes wins the set's pot; ties split.</div>`;
    }
    return h;
  }

  function potsWeekend(R) {
    if (!R.pots.length) return `<div class="card muted small">No pots yet. Add them in Setup.</div>`;
    let h = '';
    R.pots.forEach(r => {
      const p = r.pot;
      h += `<div class="card"><div class="pot-head"><div class="grow"><div class="pot-name">${esc(p.name)}</div>
        <div class="xs muted">${TYPE_LABEL[p.type]} · ${gamesLabel(p.games)} · pool ${fmt(r.pool)} · pays ${r.amounts.map(fmt).join(' / ') || '—'}${r.perGame ? ' each game' : ''}</div></div>${status(r)}</div>`;
      if (p.type === 'highGame' && r.perGame) r.perGame.forEach(gr => { h += `<div class="set-label">Game ${gr.game + 1} · ${r.amounts.map(fmt).join(' / ')} ${gr.complete ? '' : '<span class="badge b-warn">In progress</span>'}</div>` + placesTable(gr.places, 'G' + (gr.game + 1)); });
      else if (p.type === 'highGame') h += placesTable(r.places, 'Best game');
      else if (p.type === 'highSeries') h += placesTable(r.places, 'Series');
      else if (p.type === 'survivor') h += survivorBody(r, r.amounts, 'w:' + App.s.pots.indexOf(p === r.pot ? App.s.pots.find(x => x.id === p.id) : p));
      else h += bracketsBody(r);
      h += `</div>`;
    });
    return h;
  }
  // A classic bracket tree for one 8-slot bracket: G1 matchups → G2 → final.
  function bracketTree(pot, k, res) {
    const b = pot.brackets[k], g = pot.games, sc = LP.scoreFn(App.s);
    const row = (id, game, winners, opts) => {
      if (!id) return `<div class="bk-p bye"><span class="nm">bye</span></div>`;
      const v = game == null ? '' : (opts && opts.bye ? 'bye' : (sc(id, game) || ''));
      const cls = winners ? (winners.indexOf(id) >= 0 ? 'w' : 'l') : '';
      return `<div class="bk-p ${cls}"><span class="nm">${esc(nameOf(id))}</span><span class="sc">${v}</span></div>`;
    };
    const tbd = n => Array.from({ length: n }, () => `<div class="bk-p"><span class="nm muted">—</span></div>`).join('');
    // Column 1: G1 pairs, grouped two matches per connector
    const m1 = LP.range(0, 4).map(p => {
      const m = res && res.r1[p];
      const players = [b.slots[p * 2], b.slots[p * 2 + 1]];
      const winners = m && !m.pending && m.players.length > 1 ? m.winners : null;
      const onlyOne = players.filter(Boolean).length === 1;
      return `<div class="bk-m">${players.map(id => row(id, res ? g[0] : null, winners, { bye: onlyOne })).join('')}</div>`;
    });
    // Column 2: G2, each half's G1 winners
    const m2 = [0, 1].map(h => {
      const m = res && res.r2[h];
      if (!m || m.pending || !m.players) return `<div class="bk-m">${tbd(2)}</div>`;
      const winners = m.players.length > 1 ? m.winners : null;
      return `<div class="bk-m">${m.players.length ? m.players.map(id => row(id, g[1], winners, { bye: m.players.length === 1 })).join('') : tbd(1)}</div>`;
    });
    // Column 3: who this bracket sends to the combined G3 final
    const fin = res && res.finalists;
    const m3 = `<div class="bk-m">${fin ? (fin.length ? fin.map(id => row(id, g[2], null)).join('') : tbd(1)) : tbd(2)}</div>`;
    return `<div class="bk-title">Bracket #${k + 1}${b.dropped ? ' <span class="badge b-out">Dropped — refunded</span>' : ''}</div>
      <div class="bk-wrap" style="${b.dropped ? 'opacity:.45' : ''}"><div class="bk">
        <div><div class="bk-head">G${g[0] + 1}</div><div class="bk-col c1" style="height:calc(100% - 18px)"><div class="bk-pair">${m1[0]}${m1[1]}</div><div class="bk-pair">${m1[2]}${m1[3]}</div></div></div>
        <div><div class="bk-head">G${g[1] + 1}</div><div class="bk-col c2" style="height:calc(100% - 18px)"><div class="bk-pair">${m2[0]}${m2[1]}</div></div></div>
        <div><div class="bk-head">Final G${g[2] + 1}</div><div class="bk-col c3" style="height:calc(100% - 18px)">${m3}</div></div>
      </div></div>`;
  }

  function bracketsBody(r) {
    const p = r.pot, sc = LP.scoreFn(App.s);
    if (!p.brackets.length) return `<div class="small muted">Not drawn yet. Add entries and draw in Setup.</div>`;
    let h = `<div class="set-label">Combined final — G${p.games[2] + 1} · ${r.finalEntries.length} in</div>`;
    h += r.finalReady ? placesTable(r.places, 'G' + (p.games[2] + 1)) : `<div class="small muted">Waiting on G${p.games[0] + 1}–G${p.games[1] + 1} results.</div>`;
    p.brackets.forEach((b, k) => { h += bracketTree(p, k, r.resolved[k]); });
    return h;
  }

  function viewTotals(R) {
    const s = App.s, nat = s.preset === 'nationals';
    const rows = s.bowlers.map(b => ({ b, won: R.won[b.id] || 0, inv: nat ? (s.nationals.teamOnly[b.id] ? s.nationals.set1buyin : s.nationals.buyin) : (R.invested[b.id] || 0) }))
      .sort((a, b) => b.won - a.won || a.b.name.localeCompare(b.b.name));
    const pool = nat ? LP.nationalsAmounts(s.nationals, s.bowlers.filter(b => !s.nationals.teamOnly[b.id]).length, s.bowlers.filter(b => s.nationals.teamOnly[b.id]).length).pool : R.pots.reduce((a, p) => a + p.pool, 0);
    const paid = Object.values(R.won).reduce((a, b) => a + b, 0);
    const final = R.pots.filter(p => p.complete).length;
    let h = `<div class="card"><div class="mg">
      <div class="metric"><div class="ml">Total pool</div><div class="mv acc">${fmt(pool)}</div></div>
      <div class="metric"><div class="ml">Paying out now</div><div class="mv ok">${fmt(paid)}</div></div>
      <div class="metric"><div class="ml">Pots final</div><div class="mv">${final} / ${R.pots.length}</div></div></div>
      <div class="xs muted mt8">Pots still in progress show who's winning right now.</div></div>`;
    h += `<div class="card"><div class="card-title">Standings</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th class="L">Bowler</th><th>In</th><th>Won</th><th>Net</th></tr></thead><tbody>` +
      rows.map((r, i) => {
        const net = r.won - r.inv;
        const parts = R.pots.filter(p => p.pay && p.pay[r.b.id]).map(p => `${esc(p.name)} ${fmt(p.pay[r.b.id])}`);
        return `<tr><td class="L">${i === 0 && r.won > 0 ? '🏆 ' : ''}${esc(r.b.name)}${parts.length ? `<div class="xs muted" style="font-weight:400">${parts.join(' · ')}</div>` : ''}</td>
          <td class="mono">${fmt(r.inv)}</td><td class="mono ok">${fmt(r.won)}</td><td class="mono ${net >= 0 ? 'ok' : 'bad'}">${net >= 0 ? '+' : '−'}${fmt(Math.abs(net))}</td></tr>`;
      }).join('') + `</tbody></table></div>${nat && s.nationals.freeEntry ? '<div class="xs muted mt8">“In” shows each bowler\'s buy-in; the free entry isn\'t assigned to anyone.</div>' : ''}</div>`;
    h += `<button class="btn btn-accent btn-full" data-act="export">Download results record</button>`;
    return h;
  }

  // ─── Export (built from the same numbers the screens show) ───────────
  function exportRecord() {
    const s = App.s, R = LP.computeSession(s);
    const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const games = LP.range(0, s.nGames);
    const scoreRows = s.bowlers.map(b => `<tr><td>${esc(b.name)}</td>${games.map(g => `<td>${s.scores[b.id][g] || '—'}</td>`).join('')}<td><b>${games.reduce((a, g) => a + (s.scores[b.id][g] || 0), 0) || '—'}</b></td></tr>`).join('');
    const potRows = R.pots.map(p => {
      const winners = Object.keys(p.pay || {}).sort((a, b) => p.pay[b] - p.pay[a]).map(id => `${esc(nameOf(id))} — ${fmt(p.pay[id])}`).join(' &nbsp;|&nbsp; ');
      return `<tr><td>${esc(p.name)}</td><td>${winners || (p.complete ? 'No winner' : 'Not finished')}</td></tr>`;
    }).join('');
    const standRows = s.bowlers.map(b => ({ n: b.name, w: R.won[b.id] || 0 })).sort((a, b) => b.w - a.w)
      .map((r, i) => `<tr><td>${i === 0 && r.w > 0 ? '🏆 ' : ''}${esc(r.n)}</td><td style="text-align:right;font-weight:700;color:#1a7a4a;">${fmt(r.w)}</td></tr>`).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Lane Pots — ${esc(s.name)} — ${date}</title><style>
      body{font-family:Georgia,serif;max-width:940px;margin:40px auto;padding:0 20px;color:#1a1a2e;}h1{font-size:28px;margin-bottom:4px;}
      h2{font-size:18px;margin:28px 0 10px;border-bottom:2px solid #f5c842;padding-bottom:4px;}.meta{color:#666;font-size:14px;margin-bottom:24px;}
      table{width:100%;border-collapse:collapse;font-size:13px;}th{background:#1a1d27;color:#f5c842;padding:7px 8px;text-align:left;}
      td{padding:6px 8px;border-bottom:1px solid #e0e0e0;}tr:nth-child(even) td{background:#f9f9f9;}</style></head><body>
      <h1>🎳 ${esc(s.name)}</h1><div class="meta">Lane Pots · ${date} · ${s.bowlers.length} bowlers</div>
      <h2>Scores</h2><table><thead><tr><th>Bowler</th>${games.map(g => `<th>G${g + 1}</th>`).join('')}<th>Total</th></tr></thead><tbody>${scoreRows}</tbody></table>
      <h2>Pot results</h2><table><thead><tr><th>Pot</th><th>Paid</th></tr></thead><tbody>${potRows}</tbody></table>
      <h2>Final standings</h2><table><thead><tr><th>Bowler</th><th style="text-align:right">Total won</th></tr></thead><tbody>${standRows}</tbody></table></body></html>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = `Lane-Pots-${s.name.replace(/[^a-z0-9]+/gi, '-')}-${date.replace(/[^a-z0-9]+/gi, '-')}.html`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ─── Actions ─────────────────────────────────────────────────────────
  const parsePcts = v => String(v).split(/[\/,\s]+/).map(Number).filter(x => !isNaN(x) && x > 0);
  function addBowlers(text) {
    const names = text.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean);
    if (!names.length) return;
    commit(s => names.forEach(name => {
      if (s.bowlers.some(b => b.name.toLowerCase() === name.toLowerCase())) return;
      const id = uid('b'); s.bowlers.push({ id, name });
      s.pots.forEach(p => { if (p.type !== 'brackets' && p.allIn) p.entrants.push(id); });
    }));
  }
  function addPot() {
    const type = $('np-type').value, len = type === 'brackets' ? 3 : Number($('np-len').value);
    const start = Number($('np-start').value), entry = Number($('np-entry').value) || 0;
    const every = $('np-every').checked && len === 3;
    const starts = every ? LP.range(0, Math.floor(App.s.nGames / 3)).map(k => k * 3) : [start];
    commit(s => starts.forEach(st => {
      const games = LP.range(st, len);
      const where = len === 3 ? 'Set ' + (st / 3 + 1) : gamesLabel(games);
      const pot = { id: uid('p'), type, name: `${len === 3 || type === 'brackets' ? '' : len + '-game '}${TYPE_LABEL[type].toLowerCase()} — ${where}`.replace(/^./, c => c.toUpperCase()),
        games, entry, entrants: type === 'brackets' ? [] : s.bowlers.map(b => b.id), pcts: [], allIn: type !== 'brackets' };
      if (type === 'survivor') { pot.cut = 'auto'; pot.bigField = 8; pot.overrides = []; }
      if (type === 'brackets') { pot.entries = {}; pot.brackets = []; }
      s.pots.push(pot);
    }));
    toast(starts.length > 1 ? starts.length + ' pots added' : 'Pot added');
  }

  function onChange(el) {
    const ch = el.dataset.ch, i = el.dataset.i != null ? Number(el.dataset.i) : null;
    if (ch === 'score') {
      const v = parseInt(el.value, 10);
      if (el.value !== '' && (isNaN(v) || v < 0 || v > 300)) { toast('Scores are 0–300'); el.value = ''; return; }
      commit(s => { s.scores[el.dataset.id][Number(el.dataset.g)] = el.value === '' ? null : v; });
    } else if (ch === 'tenth') {
      commit(s => { s.tenth[el.dataset.id][Number(el.dataset.g)] = el.value === '' ? null : Number(el.value); });
    } else if (ch === 'nat') {
      commit(s => { const k = el.dataset.k; s.nationals[k] = el.type === 'checkbox' ? el.checked : (Number(el.value) || 0); });
    } else if (ch === 'pct') {
      commit(s => { s.nationals.pcts[el.dataset.k] = Number(el.value) || 0; });
    } else if (ch === 'svname') {
      commit(s => { s.nationals.svNames[Number(el.dataset.i)] = el.value.trim() || NAT_NAMES[Number(el.dataset.i)]; });
    } else if (ch === 'pot') {
      const k = el.dataset.k;
      commit(s => {
        const p = s.pots[i];
        if (k === 'name') p.name = el.value.trim() || p.name;
        else if (k === 'entry') p.entry = Math.max(0, Number(el.value) || 0);
        else if (k === 'cut') p.cut = el.value;
        else if (k === 'mode') p.mode = el.value;
        else if (k === 'bigField') p.bigField = Math.max(3, parseInt(el.value, 10) || 8);
        else if (k === 'pcts') { const v = parsePcts(el.value); p.pcts = v; const t = v.reduce((a, b) => a + b, 0); if (v.length && t !== 100) toast('Places add up to ' + t + '%'); }
      });
    } else if (ch === 'bentry') {
      commit(s => { const v = Math.max(0, Math.min(30, parseInt(el.value, 10) || 0)); if (v) s.pots[i].entries[el.dataset.id] = v; else delete s.pots[i].entries[el.dataset.id]; });
    } else if (ch === 'btable') {
      commit(s => {
        const t = clone(s.bracketTable || LP.DEFAULT_BRACKET_TABLE);
        const v = parsePcts(el.value); if (v.length) t[Number(el.dataset.k)].pcts = v;
        s.bracketTable = t; ls.set('lanepots.bracketTable', t);
      });
    } else if (ch === 'rounding') {
      commit(s => { s.rounding = Number(el.value); });
    }
  }

  const actions = {
    home: () => go('#/'),
    open: el => { App._viewChosen = false; go('#/s/' + el.dataset.id); },
    create: createSession,
    view: el => { App.view = el.dataset.v; history.replaceState(null, '', '#/s/' + App.sid + '/' + App.view); render(); window.scrollTo(0, 0); },
    settab: el => { App.setTab = Number(el.dataset.k); render(); },
    pottab: el => { App.potTab = Number(el.dataset.k); render(); },
    'toggle-tenth': el => { App.showTenth = el.checked; render(); },
    'add-bowler': () => { const el = $('new-bowler'); addBowlers(el.value); el.value = ''; el.focus(); },
    'del-bowler': el => {
      const id = el.dataset.id;
      const hasScores = (App.s.scores[id] || []).some(Boolean);
      if (hasScores && !confirm('Remove ' + nameOf(id) + '? Their scores are deleted too.')) return;
      commit(s => {
        s.bowlers = s.bowlers.filter(b => b.id !== id); delete s.scores[id]; delete s.tenth[id];
        if (s.nationals) delete s.nationals.teamOnly[id];
        s.pots.forEach(p => { p.entrants = p.entrants.filter(x => x !== id); if (p.entries) delete p.entries[id]; });
      });
    },
    'team-only': el => commit(s => { const id = el.dataset.id; if (s.nationals.teamOnly[id]) delete s.nationals.teamOnly[id]; else s.nationals.teamOnly[id] = true; }),
    'add-pot': addPot,
    'del-pot': el => { if (confirm('Remove this pot?')) commit(s => { s.pots.splice(Number(el.dataset.i), 1); }); },
    'ent-all': el => commit(s => { const p = s.pots[Number(el.dataset.i)]; p.entrants = s.bowlers.map(b => b.id); p.allIn = true; }),
    'ent-none': el => commit(s => { const p = s.pots[Number(el.dataset.i)]; p.entrants = []; p.allIn = false; }),
    'ent-toggle': el => commit(s => {
      const p = s.pots[Number(el.dataset.i)], id = el.dataset.id;
      p.entrants = p.entrants.indexOf(id) >= 0 ? p.entrants.filter(x => x !== id) : p.entrants.concat(id);
      p.allIn = p.entrants.length === s.bowlers.length;
    }),
    draw: el => {
      const p = App.s.pots[Number(el.dataset.i)];
      if (p.brackets.length && !confirm('Redraw all brackets? The current draw is replaced.')) return;
      commit(s => { const pot = s.pots[Number(el.dataset.i)]; pot.brackets = LP.drawBrackets(pot.entries, 8); pot.pcts = []; });
      toast('Brackets drawn');
    },
    'sv-toggle': el => {
      const ref = el.dataset.ref, k = Number(el.dataset.r), id = el.dataset.id;
      const R = LP.computeSession(App.s);
      const pot = ref[0] === 'n' ? R.pots.find(p => p.key === 'sv' + ref.slice(2)) : R.pots[+ref.slice(2)];
      const rd = pot.run.rounds[k];
      const isOut = rd.out.indexOf(id) >= 0;
      commit(s => {
        let arr = ref[0] === 'n' ? s.nationals.svOverrides[+ref.slice(2)] : s.pots[+ref.slice(2)].overrides;
        if (!arr) { arr = []; if (ref[0] === 'n') s.nationals.svOverrides[+ref.slice(2)] = arr; else s.pots[+ref.slice(2)].overrides = arr; }
        const o = arr[k] = arr[k] || {};
        if (o[id]) delete o[id]; else o[id] = isOut ? 'in' : 'out';
      });
    },
    'bp-auto': el => commit(s => { s.pots[Number(el.dataset.i)].pcts = []; }),
    'drop-bracket': el => commit(s => { const b = s.pots[Number(el.dataset.i)].brackets[Number(el.dataset.k)]; b.dropped = !b.dropped; }),
    mystery: el => commit(s => { s.nationals.mystery[Number(el.dataset.k)] = Math.floor(Math.random() * 201) + 100; }),
    'mystery-clear': el => commit(s => { s.nationals.mystery[Number(el.dataset.k)] = null; }),
    share: () => {
      const url = location.origin + location.pathname + '#/s/' + App.s.id;
      if (Store.mode === 'local') { toast('Trial mode — sharing works on the live site'); return; }
      if (navigator.share) navigator.share({ title: App.s.name, url }).catch(() => {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Link copied'));
      else prompt('Share this link', url);
    },
    unlock: () => modal(`<h3>Admin access</h3><p class="small muted mb8">Enter this tournament's PIN to edit scores and pots.</p>
      <input type="password" id="pin-in" inputmode="numeric" placeholder="PIN" />
      <div id="pin-err" class="small bad mt8" style="display:none">Wrong PIN.</div>
      <div class="row mt12"><button class="btn btn-accent" data-act="check-pin">Unlock</button><button class="btn btn-ghost" data-act="close-modal">Cancel</button></div>`),
    'check-pin': () => {
      const h = hash($('pin-in').value.trim() + '|' + App.s.id);
      if (h === App.s.pinHash) { ls.set('lanepots.admin.' + App.s.id, h); closeModal(); render(); toast('Admin unlocked on this device'); }
      else $('pin-err').style.display = 'block';
    },
    'close-modal': closeModal,
    rename: () => { const n = prompt('Tournament name', App.s.name); if (n && n.trim()) commit(s => { s.name = n.trim(); }); },
    'delete-session': () => {
      if (!confirm('Delete “' + App.s.name + '” for everyone? This cannot be undone.')) return;
      Store.remove(App.s.id).then(() => { App.sid = null; App.s = null; go('#/'); toast('Deleted'); });
    },
    export: exportRecord,
    'import-legacy': importLegacy,
    'do-import': doImport
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || (el.tagName === 'INPUT' && el.type === 'checkbox' && el.dataset.act !== 'toggle-tenth')) return;
    if (el.tagName === 'INPUT' && el.type === 'checkbox' && el.dataset.act === 'toggle-tenth') { actions['toggle-tenth'](el); return; }
    const fn = actions[el.dataset.act];
    if (fn) { e.preventDefault(); fn(el); }
  });
  document.addEventListener('change', e => { const el = e.target; if (el.dataset && el.dataset.ch) onChange(el); });
  document.addEventListener('keydown', e => {
    const el = e.target;
    if (e.key !== 'Enter') return;
    if (el.id === 'new-bowler') { e.preventDefault(); actions['add-bowler'](); return; }
    if (el.id === 'pin-in') { e.preventDefault(); actions['check-pin'](); return; }
    if (el.id === 'legacy-pin') { e.preventDefault(); doImport(); return; }
    if (el.dataset && el.dataset.ch === 'score') {
      e.preventDefault();
      const next = document.querySelector(`input[data-ch="score"][data-g="${el.dataset.g}"][data-row="${Number(el.dataset.row) + 1}"]`);
      el.blur();
      setTimeout(() => { const n = next && $(next.id); if (n) { n.focus(); n.select(); } }, 0);
    }
  });
  document.addEventListener('paste', e => {
    const el = e.target;
    if (el.id !== 'new-bowler') return;
    const text = (e.clipboardData || window.clipboardData).getData('text');
    if (/[\n,;]/.test(text)) { e.preventDefault(); addBowlers(text); }
  });
  $('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('input', e => {
    if (e.target.id === 'np-type' || e.target.id === 'np-len') {
      const type = $('np-type').value;
      const lenSel = $('np-len'); if (type === 'brackets') lenSel.value = '3';
      lenSel.disabled = type === 'brackets';
      $('np-start').innerHTML = startOptions(Number(lenSel.value));
      $('np-every').closest('label').style.display = Number(lenSel.value) === 3 ? '' : 'none';
    }
  });

  // ─── Start ───────────────────────────────────────────────────────────
  (async function start() {
    await Store.init();
    App.offIndex = Store.watchIndex(idx => { App.index = idx || {}; if (!App.sid) render(); });
    Store.legacy().then(L => { if (L && L.players && L.started) { App.legacy = L; if (!App.sid) render(); } });
    window.addEventListener('hashchange', route);
    route();
  })();
  window.LanePots = { App, Store, normalize }; // for testing in the console
})();
