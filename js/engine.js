/* Lane Pots — payout engine.
   Pure functions only (no DOM, no database), so every payout rule can be
   tested on its own. Works in the browser (window.LP) and in Node (require). */
(function (root) {
  'use strict';
  const LP = {};

  // ─── Basics ──────────────────────────────────────────────────────────
  const has = v => typeof v === 'number' && isFinite(v) && v > 0;
  LP.has = has;

  function roundTo(n, step) {
    if (!step) return Math.round(n * 100) / 100;
    return Math.round(n / step) * step;
  }
  LP.roundTo = roundTo;

  const sum = a => a.reduce((x, y) => x + (y || 0), 0);
  LP.sum = sum;

  // Split a pool by percentages, each place rounded to `step` dollars.
  LP.splitAmounts = function (pool, pcts, step) {
    const amounts = pcts.map(p => roundTo(pool * p / 100, step));
    while (amounts.length > 1 && amounts[amounts.length - 1] <= 0) amounts.pop(); // no $0 places
    return { amounts, remainder: Math.round((pool - sum(amounts)) * 100) / 100 };
  };

  // Rank [{id, score}] high to low; equal scores share a group. Missing scores are left out.
  function rankGroups(list) {
    const sorted = list.filter(x => has(x.score)).sort((a, b) => b.score - a.score);
    const groups = [];
    for (const x of sorted) {
      const g = groups[groups.length - 1];
      if (g && g.score === x.score) g.ids.push(x.id);
      else groups.push({ score: x.score, ids: [x.id] });
    }
    return groups;
  }
  LP.rankGroups = rankGroups;

  // Pay places with ties: a tied group occupying places i..j splits the
  // amounts for those places evenly (e.g. a tie for 1st splits 1st + 2nd).
  LP.payPlaces = function (list, amounts) {
    const groups = rankGroups(list);
    const pay = {}, places = [];
    let pos = 0;
    for (const g of groups) {
      if (pos >= amounts.length) break;
      const share = sum(amounts.slice(pos, pos + g.ids.length));
      const each = share / g.ids.length;
      g.ids.forEach(id => { pay[id] = (pay[id] || 0) + each; });
      places.push({ place: pos + 1, score: g.score, ids: g.ids.slice(), each });
      pos += g.ids.length;
    }
    return { places, pay, ranking: groups };
  };

  // Highest value wins the whole amount; ties split it.
  LP.winnerTakeAll = function (list, amount) {
    const groups = rankGroups(list);
    if (!groups.length) return { winners: [], score: 0, pay: {} };
    const top = groups[0];
    const pay = {};
    top.ids.forEach(id => { pay[id] = amount / top.ids.length; });
    return { winners: top.ids.slice(), score: top.score, pay };
  };

  // ─── Survivor ────────────────────────────────────────────────────────
  // games: game indexes in order. Cut after every game except the last.
  // cut: 'half' (keep the top half) or a number (drop that many lowest).
  // Ties at the cut line all survive. Never cuts below keepMin (paid places).
  // cut: 'half', a number (drop that many), 'auto' (half while `target` or more are
  // left — default 8 — then 2 a game, then 1 once 5 or fewer) or 'manual' (only hand cuts).
  // overrides[roundIndex] = {bowlerId: 'out' | 'in'} — hand cuts and reinstatements
  // made by the admin, applied on top of the automatic cut.
  LP.runSurvivor = function (entrants, games, scoreOf, cut, keepMin, overrides, target) {
    keepMin = keepMin || 1;
    overrides = overrides || [];
    let alive = entrants.slice();
    const rounds = [];
    for (let i = 0; i < games.length - 1; i++) {
      const g = games[i];
      const ov = overrides[i] || {};
      const handOut = alive.filter(id => ov[id] === 'out');
      const missing = alive.filter(id => ov[id] !== 'out' && !has(scoreOf(id, g)));
      if (missing.length) {
        rounds.push({ game: g, alive: alive.slice(), out: [], auto: [], pending: true, missing });
        return { rounds, alive, finalists: null, complete: false };
      }
      const scored = alive.filter(id => ov[id] !== 'out');
      let auto = [];
      if (cut !== 'manual' && scored.length > keepMin) {
        const sorted = scored.slice().sort((a, b) => scoreOf(b, g) - scoreOf(a, g));
        let keep;
        if (cut === 'half') keep = Math.ceil(scored.length / 2);
        else if (cut === 'auto') {
          // Kyle's rule: big field → cut half; small field → 2 a game, then 1.
          const big = target || 8;
          const n = scored.length;
          keep = n >= big ? Math.ceil(n / 2) : (n >= 6 ? n - 2 : n - 1);
        } else keep = scored.length - (Number(cut) || 1);
        keep = Math.max(keepMin, keep);
        if (keep < scored.length) {
          const line = scoreOf(sorted[keep - 1], g);
          auto = sorted.filter(id => scoreOf(id, g) < line);
        }
      }
      const out = handOut.concat(auto.filter(id => ov[id] !== 'in'));
      rounds.push({ game: g, alive: alive.slice(), out, auto, pending: false });
      alive = alive.filter(id => out.indexOf(id) < 0);
    }
    const last = games[games.length - 1];
    const complete = alive.length > 0 && alive.every(id => has(scoreOf(id, last)));
    return { rounds, alive, finalists: alive.slice(), finalGame: last, complete };
  };

  // ─── Brackets ────────────────────────────────────────────────────────
  function shuffle(a, rng) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // entries: {bowlerId: numberOfBrackets}. A bowler is never in the same bracket twice.
  // Returns brackets of `size` slots; empty slots are byes.
  LP.drawBrackets = function (entries, size, rng) {
    size = size || 8; rng = rng || Math.random;
    const ids = Object.keys(entries).filter(id => entries[id] > 0);
    const total = sum(ids.map(id => entries[id]));
    if (!total) return [];
    const maxC = Math.max.apply(null, ids.map(id => entries[id]));
    const nB = Math.max(maxC, Math.ceil(total / size));
    for (let attempt = 0; attempt < 200; attempt++) {
      const members = Array.from({ length: nB }, () => []);
      const order = shuffle(ids.slice(), rng).sort((a, b) => entries[b] - entries[a]);
      let ok = true;
      for (const id of order) {
        const open = shuffle(members.map((m, i) => i).filter(i => members[i].length < size), rng)
          .sort((a, b) => members[a].length - members[b].length);
        if (open.length < entries[id]) { ok = false; break; }
        open.slice(0, entries[id]).forEach(i => members[i].push(id));
      }
      if (!ok) continue;
      return members.map(m => ({ slots: placeInSlots(m, size, rng), dropped: false }));
    }
    throw new Error('Could not draw brackets');
  };

  // Put members into slots so every bye is paired with a real bowler where possible.
  function placeInSlots(members, size, rng) {
    const m = shuffle(members.slice(), rng);
    const pairs = size / 2;
    const slots = new Array(size).fill(null);
    if (m.length >= pairs) {
      const byes = size - m.length;
      const byePairs = shuffle(Array.from({ length: pairs }, (_, i) => i), rng).slice(0, byes);
      let k = 0;
      for (let p = 0; p < pairs; p++) {
        const byeSide = Math.floor(rng() * 2);
        if (byePairs.indexOf(p) >= 0) slots[p * 2 + (1 - byeSide)] = m[k++];
        else { slots[p * 2] = m[k++]; slots[p * 2 + 1] = m[k++]; }
      }
    } else {
      // Fewer bowlers than pairs: one per pair, spread across both halves.
      const order = [0, 2, 1, 3, 4, 6, 5, 7].filter(p => p < pairs);
      m.forEach((id, i) => { slots[order[i] * 2] = id; });
    }
    return slots;
  }

  // Head-to-head inside one 8-slot bracket: G1 by pairs, G2 by halves.
  // Ties advance together. Returns the bowlers who reach the combined final.
  LP.resolveBracket = function (slots, g1, g2, scoreOf) {
    const groupWinners = (players, g) => {
      if (players.length <= 1) return { winners: players.slice(), pending: false, bye: players.length === 1 };
      if (players.some(id => !has(scoreOf(id, g)))) return { winners: null, pending: true };
      const best = Math.max.apply(null, players.map(id => scoreOf(id, g)));
      return { winners: players.filter(id => scoreOf(id, g) === best), pending: false };
    };
    const r1 = [];
    for (let p = 0; p < slots.length / 2; p++) {
      const players = [slots[p * 2], slots[p * 2 + 1]].filter(Boolean);
      r1.push(Object.assign({ players }, groupWinners(players, g1)));
    }
    const half = r1.length / 2;
    const r2 = [r1.slice(0, half), r1.slice(half)].map(side => {
      if (side.some(m => m.pending)) return { players: null, winners: null, pending: true };
      const players = [].concat.apply([], side.map(m => m.winners));
      return Object.assign({ players }, groupWinners(players, g2));
    });
    const pending = r2.some(h => h.pending);
    const finalists = pending ? null : [].concat.apply([], r2.map(h => h.winners));
    return { r1, r2, finalists, pending };
  };

  // Default payout places by number of brackets (editable in the app).
  LP.DEFAULT_BRACKET_TABLE = [
    { upTo: 3, pcts: [100] },
    { upTo: 7, pcts: [70, 30] },
    { upTo: 11, pcts: [50, 30, 20] },
    { upTo: 15, pcts: [40, 30, 20, 10] },
    { upTo: 19, pcts: [35, 25, 20, 12, 8] },
    { upTo: 9999, pcts: [30, 22, 18, 13, 10, 7] }
  ];
  LP.suggestBracketPcts = function (nBrackets, table) {
    table = table || LP.DEFAULT_BRACKET_TABLE;
    const row = table.find(r => nBrackets <= r.upTo) || table[table.length - 1];
    return row.pcts.slice();
  };

  // ─── Nationals pot sizes (ported from the 2026 app, same math) ─────────
  LP.nationalsAmounts = function (cfg, nFull, nSet1) {
    const r5 = n => roundTo(n, cfg.rounding == null ? 5 : cfg.rounding);
    const pc = cfg.pcts;
    const set1b = cfg.set1buyin || 5;
    const hasSet1 = nSet1 > 0;
    const fullRaw = nFull * cfg.buyin;
    const fullPool = cfg.freeEntry ? fullRaw - cfg.buyin : fullRaw;
    const set1Pool = nSet1 * set1b;
    const pool = fullPool + set1Pool;

    const hgFullEach = (fullPool * pc.hg / 100) / 9;
    const hsRaw = fullPool * pc.hs / 100;
    const msFullEach = (fullPool * pc.ms / 100) / 3;
    const sv3FullEach = (fullPool * pc.sv3 / 100) / 3;
    const sv9Raw = fullPool * pc.sv9 / 100;
    const nnnFullEach = (fullPool * (pc.nnn || 0) / 100) / 3;

    const hgW = (pc.hg || 0) / 3, msW = (pc.ms || 0) / 3, svW = (pc.sv3 || 0) / 3, nnnW = (pc.nnn || 0) / 3;
    const totalW = hgW + msW + svW + nnnW || 1;
    const hgSet1Add = hasSet1 ? (set1Pool * hgW / totalW) / 3 : 0;
    const msSet1Add = hasSet1 ? (set1Pool * msW / totalW) : 0;
    const svSet1Add = hasSet1 ? (set1Pool * svW / totalW) : 0;
    const nnnSet1Add = hasSet1 ? (set1Pool * nnnW / totalW) : 0;

    const hgSet1Game = hgFullEach + hgSet1Add;
    const sv3EachTeam = sv3FullEach + svSet1Add;

    const A = {
      pool, fullPool, set1Pool,
      hgSet1: [r5(hgSet1Game * 0.7), r5(hgSet1Game * 0.3)],
      hgFull: [r5(hgFullEach * 0.7), r5(hgFullEach * 0.3)],
      hs: [r5(hsRaw * 0.7), r5(hsRaw * 0.3)],
      msSet1: r5(msFullEach + msSet1Add),
      msFull: r5(msFullEach),
      svTeam: [r5(sv3EachTeam * 0.5), r5(sv3EachTeam * 0.3), r5(sv3EachTeam * 0.2)],
      svSet: [r5(sv3FullEach * 0.5), r5(sv3FullEach * 0.3), r5(sv3FullEach * 0.2)],
      sv9: [r5(sv9Raw * 0.5), r5(sv9Raw * 0.3), r5(sv9Raw * 0.2)],
      nnnSet1: r5(nnnFullEach + nnnSet1Add),
      nnnFull: r5(nnnFullEach)
    };
    A.paidOut =
      sum(A.hgSet1) * 3 + sum(A.hgFull) * 6 + sum(A.hs) +
      A.msSet1 + A.msFull * 2 + sum(A.svTeam) + sum(A.svSet) * 2 + sum(A.sv9) +
      A.nnnSet1 + A.nnnFull * 2;
    A.remainder = Math.round((pool - A.paidOut) * 100) / 100;
    return A;
  };

  // ─── Whole-session results ───────────────────────────────────────────
  // session.scores[bowlerId] = [g0..gN], session.tenth[bowlerId] = [0-3 per game]
  function scoreFn(session) {
    return (id, g) => {
      const row = session.scores && session.scores[id];
      const v = row ? row[g] : null;
      return has(v) ? v : 0;
    };
  }
  LP.scoreFn = scoreFn;

  const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
  LP.range = range;

  LP.computeNationals = function (s) {
    const cfg = s.nationals;
    const score = scoreFn(s);
    const all = s.bowlers.map(b => b.id);
    const teamOnly = id => !!(cfg.teamOnly && cfg.teamOnly[id]);
    const full = all.filter(id => !teamOnly(id));
    const A = LP.nationalsAmounts(cfg, full.length, all.length - full.length);
    const elig = set => (set === 0 ? all : full);
    const pots = [];
    const names = cfg.svNames || ['Team', 'Doubles', 'Singles', '9-Game'];

    // High game — one pot per game, 70/30
    for (let g = 0; g < 9; g++) {
      const set = Math.floor(g / 3);
      const list = elig(set).map(id => ({ id, score: score(id, g) }));
      const amounts = set === 0 ? A.hgSet1 : A.hgFull;
      const r = LP.payPlaces(list, amounts);
      pots.push({ key: 'hg' + g, group: 'High game', name: 'High game — Game ' + (g + 1), set, amounts,
        pay: r.pay, places: r.places, complete: list.every(x => has(x.score)) && list.length > 0 });
    }
    // High series — 9-game total, full-event bowlers
    {
      const tot = id => sum(range(0, 9).map(g => score(id, g)));
      const list = full.map(id => ({ id, score: tot(id) }));
      const r = LP.payPlaces(list, A.hs);
      pots.push({ key: 'hs', group: 'High series', name: 'High series — 9 games', amounts: A.hs, pay: r.pay,
        places: r.places, complete: full.every(id => range(0, 9).every(g => has(score(id, g)))) && full.length > 0 });
    }
    // Mystery score — one number per set, matches split the pot
    for (let set = 0; set < 3; set++) {
      const drawn = cfg.mystery && cfg.mystery[set];
      const amount = set === 0 ? A.msSet1 : A.msFull;
      const games = range(set * 3, 3);
      const hits = drawn ? elig(set).filter(id => games.some(g => score(id, g) === drawn)) : [];
      const pay = {};
      hits.forEach(id => { pay[id] = amount / hits.length; });
      pots.push({ key: 'ms' + set, group: 'Mystery', name: 'Mystery — ' + names[set], set, drawn: drawn || null,
        hits, amount, pay, complete: !!drawn && hits.length > 0 });
    }
    // Survivors — three set survivors (cut half) and the 9-game survivor (cut 1)
    for (let sv = 0; sv < 3; sv++) {
      const games = range(sv * 3, 3);
      const entrants = sv === 0 ? all : full;
      const amounts = sv === 0 ? A.svTeam : A.svSet;
      const run = LP.runSurvivor(entrants, games, score, 'half', amounts.length, (cfg.svOverrides || [])[sv]);
      const fin = run.finalists ? LP.payPlaces(run.finalists.map(id => ({ id, score: score(id, run.finalGame) })), amounts) : { pay: {}, places: [] };
      pots.push({ key: 'sv' + sv, group: 'Survivor', name: names[sv] + ' survivor', set: sv, games, amounts, run,
        pay: run.complete ? fin.pay : {}, places: fin.places, complete: run.complete });
    }
    {
      const games = range(0, 9);
      const run = LP.runSurvivor(full, games, score, 1, A.sv9.length, (cfg.svOverrides || [])[3]);
      const fin = run.finalists ? LP.payPlaces(run.finalists.map(id => ({ id, score: score(id, 8) })), A.sv9) : { pay: {}, places: [] };
      pots.push({ key: 'sv3', group: 'Survivor', name: names[3] + ' survivor', games, amounts: A.sv9, run,
        pay: run.complete ? fin.pay : {}, places: fin.places, complete: run.complete });
    }
    // 9 out of 9 — strikes in the 10th frame per set (max 9); most wins, ties split
    for (let set = 0; set < 3; set++) {
      const games = range(set * 3, 3);
      const amount = set === 0 ? A.nnnSet1 : A.nnnFull;
      const strikes = id => {
        const t = s.tenth && s.tenth[id];
        return t ? sum(games.map(g => Number(t[g]) || 0)) : 0;
      };
      const entered = id => { const t = s.tenth && s.tenth[id]; return !!t && games.every(g => t[g] != null && t[g] !== ''); };
      const list = elig(set).map(id => ({ id, score: strikes(id) }));
      const r = LP.winnerTakeAll(list, amount);
      pots.push({ key: 'nnn' + set, group: '9 out of 9', name: '9 out of 9 — ' + names[set], set, amount, list,
        winners: r.winners, best: r.score, pay: r.pay,
        complete: elig(set).length > 0 && elig(set).every(entered) });
    }
    return { pots, amounts: A, pool: A.pool, remainder: A.remainder };
  };

  // Weekend pots — any mix, each with its own entrants and entry fee.
  LP.computePot = function (s, pot) {
    const score = scoreFn(s);
    const step = s.rounding == null ? 5 : s.rounding;
    const games = pot.games;
    const entrants = (pot.entrants || []).filter(id => s.bowlers.some(b => b.id === id));
    const out = { key: pot.id, pot, group: pot.type, name: pot.name, games };

    if (pot.type === 'brackets') {
      const brackets = (pot.brackets || []);
      const live = brackets.filter(b => !b.dropped);
      const entriesPlaced = sum(live.map(b => b.slots.filter(Boolean).length));
      out.pool = entriesPlaced * (pot.entry || 0);
      out.nBrackets = live.length;
      const pcts = pot.pcts && pot.pcts.length ? pot.pcts : LP.suggestBracketPcts(live.length, s.bracketTable);
      const split = LP.splitAmounts(out.pool, pcts, step);
      out.pcts = pcts; out.amounts = split.amounts; out.remainder = split.remainder;
      out.resolved = brackets.map((b, i) => b.dropped ? null : LP.resolveBracket(b.slots, games[0], games[1], score));
      const finalEntries = [];
      out.resolved.forEach((r, i) => { if (r && r.finalists) r.finalists.forEach(id => finalEntries.push({ key: i + ':' + id, id, bracket: i })); });
      out.finalEntries = finalEntries;
      const ready = out.resolved.every(r => !r || !r.pending);
      out.finalReady = ready;
      const pr = LP.payPlaces(finalEntries.map(e => ({ id: e.key, score: score(e.id, games[2]) })), split.amounts);
      out.places = pr.places;
      out.pay = {};
      if (ready) Object.keys(pr.pay).forEach(k => { const id = k.split(':')[1]; out.pay[id] = (out.pay[id] || 0) + pr.pay[k]; });
      out.complete = ready && finalEntries.length > 0 && finalEntries.every(e => has(score(e.id, games[2])));
      out.invested = {};
      live.forEach(b => b.slots.forEach(id => { if (id) out.invested[id] = (out.invested[id] || 0) + (pot.entry || 0); }));
      return out;
    }

    out.pool = entrants.length * (pot.entry || 0);
    out.invested = {};
    entrants.forEach(id => { out.invested[id] = pot.entry || 0; });
    const pcts = pot.pcts && pot.pcts.length ? pot.pcts : (pot.type === 'survivor' ? [50, 30, 20] : [70, 30]);
    const split = LP.splitAmounts(out.pool, pcts, step);
    out.pcts = pcts; out.amounts = split.amounts; out.remainder = split.remainder;
    const allIn = id => games.every(g => has(score(id, g)));

    if (pot.type === 'highGame' && pot.mode === 'perGame') {
      // One high-game pot per game: the pool splits evenly across the games.
      const per = LP.splitAmounts(out.pool / games.length, pcts, step);
      out.amounts = per.amounts;
      out.remainder = Math.round((out.pool - sum(per.amounts) * games.length) * 100) / 100;
      out.perGame = games.map(g => {
        const list = entrants.map(id => ({ id, score: score(id, g) }));
        return Object.assign({ game: g, complete: entrants.length > 0 && list.every(x => has(x.score)) }, LP.payPlaces(list, per.amounts));
      });
      out.pay = {};
      out.perGame.forEach(r => Object.keys(r.pay).forEach(id => { out.pay[id] = (out.pay[id] || 0) + r.pay[id]; }));
      out.places = [];
      out.complete = out.perGame.every(r => r.complete);
    } else if (pot.type === 'highGame') {
      // Best single game inside the pot's games.
      const best = id => Math.max.apply(null, games.map(g => score(id, g)));
      const r = LP.payPlaces(entrants.map(id => ({ id, score: best(id) })), split.amounts);
      Object.assign(out, { pay: r.pay, places: r.places, complete: entrants.length > 0 && entrants.every(allIn) });
    } else if (pot.type === 'highSeries') {
      const tot = id => sum(games.map(g => score(id, g)));
      const r = LP.payPlaces(entrants.map(id => ({ id, score: tot(id) })), split.amounts);
      Object.assign(out, { pay: r.pay, places: r.places, complete: entrants.length > 0 && entrants.every(allIn) });
    } else if (pot.type === 'survivor') {
      const run = LP.runSurvivor(entrants, games, score, pot.cut || 'auto', split.amounts.length, pot.overrides, pot.bigField || 8);
      const fin = run.finalists ? LP.payPlaces(run.finalists.map(id => ({ id, score: score(id, run.finalGame) })), split.amounts) : { pay: {}, places: [] };
      Object.assign(out, { run, pay: run.complete ? fin.pay : {}, places: fin.places, complete: run.complete });
    }
    return out;
  };

  LP.computeSession = function (s) {
    let pots = [];
    if (s.preset === 'nationals') pots = LP.computeNationals(s).pots;
    else pots = (s.pots || []).map(p => LP.computePot(s, p));
    const won = {}, invested = {};
    s.bowlers.forEach(b => { won[b.id] = 0; invested[b.id] = 0; });
    pots.forEach(p => {
      Object.keys(p.pay || {}).forEach(id => { if (id in won) won[id] += p.pay[id]; });
      Object.keys(p.invested || {}).forEach(id => { if (id in invested) invested[id] += p.invested[id]; });
    });
    return { pots, won, invested };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = LP;
  else root.LP = LP;
})(typeof window !== 'undefined' ? window : this);
