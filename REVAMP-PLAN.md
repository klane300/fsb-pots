# Bowling Pots — Revamp Plan (2027 season)

Goal: turn the Nationals-only "Fluffy Spin Biscuits Pots" app into a pot manager that can run any tournament, with Nationals as one preset.

Status: proposal, nothing in the code changed yet. Live site: https://2026fsb.netlify.app (repo klane300/fsb-pots, auto-deploys from `main`).

## What's hardcoded for Nationals today

| # | Hardcoded thing | Where |
|---|---|---|
| 1 | Name "Fluffy Spin Biscuits" / "FSB" | `<title>`, header, setup hero, export title and filename |
| 2 | Format is 9 games = 3 sets of 3 | `getSetGames`, every `g<9` / `set<3` loop, `getTotalSeries`, scores tabs, export table |
| 3 | Sets are Team / Doubles / Singles | survivor names, "Set 1 only" logic, import `eventMap` |
| 4 | "Set 1 only" = team-event-only entrants with their own buy-in | `playerMeta.set1only`, `getPots`, every pot renderer |
| 5 | Fixed pot menu: high game, high series, mystery, 3 set survivors, 9-game survivor, 9-out-of-9 | `S.pcts`, Pots tabs, Standings, Export |
| 6 | Fixed splits: 70/30 (HG, HS), 50/30/20 (survivors), round to $5 | `getPots`, `r5` |
| 7 | Survivor cut rules: bottom half per round (set), bottom 1 per game (9-game) | `svAutoElimSet`, `sv9AutoElim` |
| 8 | Mystery range 100–300 | `drawMystery` |
| 9 | bowl.com import locked to USBC Open (`/usbcopen/national/viewentry.aspx`) and its Team/Doubles/Singles row format | `fetchImportPlayers`, `runImportScores` |
| 10 | One session for everyone: Firebase path `session` | `startListening` — a new tournament overwrites the last one |
| 11 | Admin PIN `1234` sitting in the page source | top `<script>` |

## Problems found along the way

- **Export pays differently than the screen.** `exportSession()` ignores Set-1-only players and uses the flat full-player amounts for every game, mystery and 9-of-9, so the downloaded record can disagree with the Pots/Totals tabs whenever Set-1-only players exist.
- **Standings nets use an undefined value.** `renderStandings()` reads `P.hgEach` (doesn't exist), so the hidden "net" math is NaN. Display uses gross winnings so it's not visible today, but it's dead/broken code.
- **Session info panel** shows Set 1 amounts as if they applied to every game.
- **Security:** the PIN is readable by anyone who views source, and the Firebase database is likely still in "test mode" (open read/write). Anyone with the URL could edit scores.
- Duplicate CSS blocks for the import list (cosmetic).

## Proposed design

### 1. Tournament template (one config object drives everything)
```
template = {
  name, shortName,            // branding
  blocks: [ {name:'Team', games:3}, {name:'Doubles', games:3}, {name:'Singles', games:3} ],
  entryTiers: [ {id:'full', label:'Full event', buyin:20, blocks:'all'},
                {id:'team', label:'Team only',  buyin:5,  blocks:[0]} ],
  pots: [ {type:'highGame',   pct:15, scope:'perGame',  split:[70,30]},
          {type:'highSeries', pct:10, scope:'allGames', split:[70,30]},
          {type:'mystery',    pct:10, scope:'perBlock', range:[100,300]},
          {type:'survivor',   pct:40, scope:'perBlock', split:[50,30,20], cut:'half'},
          {type:'survivor',   pct:15, scope:'allGames', split:[50,30,20], cut:'last'},
          {type:'strikes',    pct:10, scope:'perBlock', label:'9 out of 9'} ],
  rounding: 5,
  import: { source:'bowl.com', eventMap:{Team:0, Doubles:1, Singles:2} }
}
```
- Pots become a list, so a tournament can add, drop or repeat pot types.
- "Set 1 only" generalizes to entry tiers (any tier can be limited to certain blocks).
- All renderers loop over `blocks` and `games` instead of 3 and 9.

### 2. Presets and the pot menu (decided Dec 19)
App becomes a general **Pots** app on the same Netlify site (2026fsb). Setup opens with:
- **Nationals preset** — today's full format (largest pot setup), unchanged behavior.
- **Weekend tournament** — pick-and-choose pot menu, each pot toggled on/off with its own entry and payout:
  - **Brackets** — 3-game bracket sets
  - **3-game high game**
  - **3-game high series**
  - **Survivor** — 3-game, 6-game or 9-game
- **Handicap toggle** (session-wide) — when on, choose the formula: percent (e.g. 80% / 90%) of a base (e.g. 220). Handicap = (base − average) × percent, per game. Scratch stays the default.

### 3. Multiple tournaments
- Each session gets its own ID: Firebase path `sessions/{id}`, share link `?s={id}`.
- Home screen lists recent sessions; old ones stay viewable as history.
- Nationals link keeps working.

### 4. Admin access
- PIN set per session when it's created, stored hashed — not in the page source.
- Lock Firebase rules down (viewers read, only admin writes). Best fix is Firebase anonymous auth + rules; minimum fix is hashed PIN + rules that block wipes.

### 5. Import
- Keep bowl.com, but take the tournament path and event-to-block mapping from the template instead of hardcoding USBC Open.
- Manual entry stays the fallback.

## Suggested order of work
1. Refactor to the template model with Nationals as the only preset — no visible change; verify payouts match today to the dollar. Fix export/standings bugs here.
2. Multi-session (`sessions/{id}`, share links, session list).
3. Tournament setup screen + presets + custom pots.
4. Generalized import.
5. Security (PIN out of source, Firebase rules) and polish.

## Decided (Dec 19)
- Same Netlify site (2026fsb); app becomes a general pots app with a Nationals preset.
- Weekend-tournament pot menu: brackets (3-game sets), 3-game high game, 3-game high series, 3/6/9-game survivor.
- Handicap toggle with selectable percent-of-base (80% or 90% of 220, etc.). Applies to the whole session (every pot), not per pot. Build later — phase after the pot menu.
- **Pots run in parallel.** In a weekend tournament, any mix can be live at once, e.g. 3-game, 6-game and 9-game survivors together. The 9-game runs the whole weekend; 3-game pots pay out at the end of each set. Each pot keeps its own entrant list and buy-in, so a bowler can be in some pots and not others.

### Score-sheet photo import (Nationals) — replaces bowl.com scraping as the main path
- After Nationals, admin photographs the printed score sheets (all 9 games, every frame).
- A Netlify function sends each photo to Claude's vision API, which reads frame by frame and returns structured JSON: bowler, game, each frame's balls, game total.
- App fills in all game scores and automatically counts 10th-frame strikes for the **9 out of 9** pot.

### 9 out of 9 pot (decided Dec 19)
- Three separate pots at Nationals: one each for Team, Doubles and Singles (per set, as the current app already does).
- Count per set = strikes in the 10th frame across that set's 3 games, up to 3 per game, so 9 max.
- Most strikes in the set wins that set's pot: 9 if anyone has it, otherwise 8, 7, etc. Ties split the pot evenly.
- Change from today: the app should compute the count from the frames (photo import) and pick the winner automatically, instead of the admin typing a winner and number.

### Photo import, continued
- Admin reviews a confirm screen (photo beside the parsed numbers, flagged if frames don't add up to the printed total) before anything is saved.
- Needs an Anthropic API key in Netlify env vars; cost is a few cents per sheet. bowl.com import stays as a backup or gets removed.

## Still open
- Score sheet: Kyle has a sample photo at home — send it to design the reader.
- Brackets (decided): 8 bowlers per bracket, head-to-head each game, winner advances (G1 8→4, G2 4→2, G3 final). Unlimited entries per bowler, but never twice in the same bracket. Entry = name + number of brackets; app draws randomly. Entry fee per bracket is a setup field (typically $5 or $10) and feeds the payout math. Format (updated): G1 and G2 are head-to-head inside each bracket (8→4→2). For G3, everyone still alive across ALL brackets bowls together as one combined final, ranked by G3 score, and the combined bracket prize pool pays out the top N places. Payout places are selectable: a table by bracket count (e.g. 1–5 brackets → pay 2 places, ~20 brackets → pay 6), each with editable percentages, adjustable per session. Open: confirm 2 per bracket make the combined final. Payout defaults (decided): ship editable default splits; once Kyle settles on numbers they become the saved default table. At setup the app looks at how many brackets filled and suggests how many places to pay (and the dollar amounts); admin can accept or override per session. Ties in a head-to-head game (decided): both bowlers advance to the next game. Partial brackets (decided): an unfilled bracket still runs; open spots become byes, drawn randomly, so those bowlers skip G1 and go straight to G2. No refunds for byes. Refund only when Kyle can't fill a bracket at all — admin button to refund/drop a bracket.
- Handicap: where does each bowler's average come from (typed in at setup)? Any cap or max handicap?
- App name (decided): **Lane Pots**.

## Build status (Dec 19, branch `lane-pots`, not pushed)
Done: app renamed Lane Pots; multiple tournaments with share links and per-tournament admin PIN; trial mode
(saves on this device only); Nationals preset (pot sizes match the 2026 app — tested across 500 random setups);
9 out of 9 from 10th-frame strike counts; automatic survivor cuts; weekend pot menu (brackets, high game,
high series, 3/6/9-game survivors, in parallel, per-pot entrants and fees); brackets with random draw, byes,
tie-advance, combined G3 final, suggested payout places by bracket count (editable, saved as your default);
fixed export, high-series tie overpay, mystery-match overpay; copy-in of the old 2026 Nationals data.
Not yet: score-sheet photo import (needs sample sheet + Anthropic API key in Netlify), handicap,
Firebase security rules, theme refresh.
Assumptions to confirm: weekend "high game" = best single game in the set; default survivor cuts
(3-game bottom half, 6-game lowest 2, 9-game lowest 1, never below the paid places); Nationals set survivors
now cut automatically (bottom half after G1 and G2, keeping at least 3) instead of by hand.
