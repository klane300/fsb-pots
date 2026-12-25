// Run: node test/engine.test.js <path-to-original-index.html>
const fs = require('fs'), assert = require('assert');
const LP = require('../js/engine.js');
let pass = 0; const t = (name, fn) => { fn(); pass++; };

// ── 1. Nationals amounts match the 2026 app to the dollar ──
const orig = fs.readFileSync(process.argv[2], 'utf8');
const start = orig.indexOf('const r5 = n =>');
const getStart = orig.indexOf('function getPots()');
const getEnd = orig.indexOf('function gs(g,p)');
const helpers = orig.slice(start, getStart);
const src = helpers + orig.slice(getStart, getEnd);
const makeOld = new Function('S', src + '; return getPots();');
let rnd = 42; const rng = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
for (let k = 0; k < 500; k++) {
  const nFull = 2 + Math.floor(rng() * 30), nSet1 = Math.floor(rng() * 8);
  const pcts = { hg: 15, hs: 10, ms: 10, sv3: 40, sv9: 15, nnn: 10 };
  if (k % 3 === 0) Object.keys(pcts).forEach(x => pcts[x] = Math.floor(rng() * 30));
  const buyin = [10, 20, 25, 40][k % 4], set1buyin = [5, 10][k % 2], freeEntry = k % 5 === 0;
  const players = [], playerMeta = {};
  for (let i = 0; i < nFull; i++) players.push('F' + i);
  for (let i = 0; i < nSet1; i++) { players.push('S' + i); playerMeta['S' + i] = { set1only: true }; }
  const O = makeOld({ players, playerMeta, buyin, set1buyin, freeEntry, pcts });
  const N = LP.nationalsAmounts({ buyin, set1buyin, freeEntry, pcts, rounding: 5 }, nFull, nSet1);
  t('parity ' + k, () => {
    assert.strictEqual(N.pool, O.pool);
    assert.deepStrictEqual(N.hgSet1, [O.hgS1_1st, O.hgS1_2nd]);
    assert.deepStrictEqual(N.hgFull, [O.hgF_1st, O.hgF_2nd]);
    assert.deepStrictEqual(N.hs, [O.hs1st, O.hs2nd]);
    assert.strictEqual(N.msSet1, O.msEachSet1R); assert.strictEqual(N.msFull, O.msEachR);
    assert.deepStrictEqual(N.svTeam, [O.sv3Team1st, O.sv3Team2nd, O.sv3Team3rd]);
    assert.deepStrictEqual(N.svSet, [O.sv3Each1st, O.sv3Each2nd, O.sv3Each3rd]);
    assert.deepStrictEqual(N.sv9, [O.sv91st, O.sv92nd, O.sv93rd]);
    assert.strictEqual(N.nnnSet1, O.nnnEachSet1R); assert.strictEqual(N.nnnFull, O.nnnEachR);
    assert.strictEqual(N.remainder, O.remainder);
  });
}

// ── 2. Place payouts with ties ──
t('tie for first splits 1st+2nd', () => {
  const r = LP.payPlaces([{ id: 'a', score: 250 }, { id: 'b', score: 250 }, { id: 'c', score: 200 }], [70, 30]);
  assert.deepStrictEqual(r.pay, { a: 50, b: 50 });
});
t('tie for second splits 2nd', () => {
  const r = LP.payPlaces([{ id: 'a', score: 260 }, { id: 'b', score: 250 }, { id: 'c', score: 250 }], [70, 30]);
  assert.deepStrictEqual(r.pay, { a: 70, b: 15, c: 15 });
});
t('missing scores ignored', () => {
  const r = LP.payPlaces([{ id: 'a', score: 0 }, { id: 'b', score: 180 }], [70, 30]);
  assert.deepStrictEqual(r.pay, { b: 70 });
});
t('winner take all ties split', () => {
  const r = LP.winnerTakeAll([{ id: 'a', score: 7 }, { id: 'b', score: 7 }, { id: 'c', score: 5 }], 60);
  assert.deepStrictEqual(r.pay, { a: 30, b: 30 });
});

// ── 3. Survivor ──
const sc = m => (id, g) => (m[id] || [])[g] || 0;
t('survivor half cut, ties at line survive', () => {
  const m = { a: [200, 210, 220], b: [190, 200, 150], c: [190, 180, 160], d: [150, 0, 0], e: [140, 0, 0] };
  const r = LP.runSurvivor(['a', 'b', 'c', 'd', 'e'], [0, 1, 2], sc(m), 'half', 3);
  assert.deepStrictEqual(r.rounds[0].out.sort(), ['d', 'e']);
  assert.deepStrictEqual(r.rounds[1].out, []); // keepMin 3
  assert.ok(r.complete);
  assert.deepStrictEqual(r.finalists.sort(), ['a', 'b', 'c']);
});
t('survivor waits for missing scores', () => {
  const m = { a: [200], b: [0] };
  const r = LP.runSurvivor(['a', 'b'], [0, 1, 2], sc(m), 'half', 1);
  assert.ok(!r.complete); assert.ok(r.rounds[0].pending);
});
t('survivor bottom-1 cut', () => {
  const m = { a: [200, 200], b: [190, 190], c: [150, 150], d: [100, 100] };
  const r = LP.runSurvivor(['a', 'b', 'c', 'd'], [0, 1], sc(m), 1, 3);
  assert.deepStrictEqual(r.rounds[0].out, ['d']);
});

// ── 4. Brackets ──
t('draw: nobody twice in a bracket, sizes right', () => {
  for (let k = 0; k < 300; k++) {
    const entries = {}; const n = 3 + Math.floor(rng() * 40);
    for (let i = 0; i < n; i++) entries['b' + i] = 1 + Math.floor(rng() * 6);
    const total = Object.values(entries).reduce((a, b) => a + b, 0);
    const br = LP.drawBrackets(entries, 8, rng);
    const counts = {};
    br.forEach(b => {
      assert.strictEqual(b.slots.length, 8);
      const ids = b.slots.filter(Boolean);
      assert.strictEqual(new Set(ids).size, ids.length);
      ids.forEach(id => counts[id] = (counts[id] || 0) + 1);
      for (let p = 0; p < 4; p++) if (ids.length >= 4) assert.ok(b.slots[p * 2] || b.slots[p * 2 + 1], 'no empty pair when 4+ bowlers');
    });
    assert.deepStrictEqual(counts, entries);
    assert.strictEqual(br.length, Math.max(Math.max(...Object.values(entries)), Math.ceil(total / 8)));
  }
});
t('resolve: byes advance, ties advance', () => {
  const slots = ['a', 'b', 'c', null, 'e', 'f', 'g', 'h'];
  const m = { a: [200, 190], b: [180], c: [0, 210], e: [220, 200], f: [220, 200], g: [150], h: [160, 199] };
  const r = LP.resolveBracket(slots, 0, 1, sc(m));
  assert.deepStrictEqual(r.r1[1].winners, ['c']); // bye
  assert.deepStrictEqual(r.r1[2].winners, ['e', 'f']); // tie both advance
  assert.deepStrictEqual(r.finalists, ['c', 'e', 'f']);
});
t('combined final pays across brackets', () => {
  const s = { bowlers: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(id => ({ id, name: id })), rounding: 5,
    scores: {}, pots: [] };
  s.bowlers.forEach((b, i) => s.scores[b.id] = [150 + i * 5, 150 + i * 5, 150 + i * 5]);
  const pot = { id: 'p', type: 'brackets', name: 'Brackets', games: [0, 1, 2], entry: 10,
    brackets: [{ slots: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }, { slots: ['i', 'a', null, null, null, null, null, null] }] };
  const r = LP.computePot(s, pot);
  assert.strictEqual(r.pool, 100);
  assert.deepStrictEqual(r.amounts, [100]); // 2 brackets → 1 place
  assert.ok(r.complete);
  // bracket 1 finalists: d (beats c? scores rise with index) → winners b? pairs (a,b)->b,(c,d)->d,(e,f)->f,(g,h)->h; halves b vs d -> d, f vs h -> h
  // bracket 2: (i,a)->i ; finalists i ; final: i (190) beats h (185), d
  assert.deepStrictEqual(r.pay, { i: 100 });
});
t('suggested places by bracket count', () => {
  assert.strictEqual(LP.suggestBracketPcts(5).length, 2);
  assert.strictEqual(LP.suggestBracketPcts(20).length, 6);
});
t('weekend pots: pool, invested, rounding', () => {
  const s = { bowlers: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], rounding: 5, scores: { a: [200, 210, 190], b: [220, 180, 170], c: [150, 160, 170] } };
  const hg = LP.computePot(s, { id: 'x', type: 'highGame', games: [0, 1, 2], entry: 5, entrants: ['a', 'b', 'c'] });
  assert.strictEqual(hg.pool, 15); assert.deepStrictEqual(hg.amounts, [10, 5]);
  assert.deepStrictEqual(hg.pay, { b: 10, a: 5 });
  const hs = LP.computePot(s, { id: 'y', type: 'highSeries', games: [0, 1, 2], entry: 10, entrants: ['a', 'b'] });
  assert.strictEqual(hs.pool, 20); assert.deepStrictEqual(hs.pay, { a: 15, b: 5 });
  const all = LP.computeSession(Object.assign({}, s, { pots: [{ id: 'x', type: 'highGame', games: [0, 1, 2], entry: 5, entrants: ['a', 'b', 'c'] }] }));
  assert.strictEqual(all.invested.a, 5); assert.strictEqual(all.won.b, 10);
});

t('auto cut: half when big, 2 then 1 when small', () => {
  const ids = Array.from({ length: 20 }, (_, i) => 'p' + i);
  const m = {}; ids.forEach((id, i) => m[id] = Array(9).fill(150 + i));
  const r = LP.runSurvivor(ids, [0,1,2,3,4,5,6,7,8], sc(m), 'auto', 3, [], 8);
  assert.deepStrictEqual(r.rounds.slice(0, 5).map(x => x.alive.length - x.out.length), [10, 5, 4, 3, 3]);
});
t('hand cuts and reinstatements', () => {
  const m = { a: [200, 200, 200], b: [190, 190, 190], c: [150, 150, 150], d: [100, 100, 100] };
  const r = LP.runSurvivor(['a','b','c','d'], [0,1,2], sc(m), 'half', 1, [{ d: 'in', a: 'out' }]);
  assert.deepStrictEqual(r.rounds[0].out, ['a']); assert.deepStrictEqual(r.rounds[0].auto, ['d']);
  const r2 = LP.runSurvivor(['a','b','c'], [0,1,2], (id,g) => id === 'c' && g === 0 ? 0 : sc(m)(id,g), 'manual', 1, [{ c: 'out' }]);
  assert.ok(!r2.rounds[0].pending); assert.deepStrictEqual(r2.rounds[0].out, ['c']);
});

t('high game paid every game', () => {
  const s = { bowlers: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], rounding: 5, scores: { a: [200, 150, 190], b: [180, 210, 170], c: [150, 160, 230] } };
  const r = LP.computePot(s, { id: 'x', type: 'highGame', mode: 'perGame', games: [0, 1, 2], entry: 10, entrants: ['a', 'b', 'c'] });
  assert.strictEqual(r.pool, 30); assert.deepStrictEqual(r.amounts, [5, 5]);
  assert.deepStrictEqual(r.pay, { a: 10, b: 10, c: 10 });
  assert.strictEqual(r.remainder, 0); assert.ok(r.complete);
});
console.log('All ' + pass + ' engine checks passed');
