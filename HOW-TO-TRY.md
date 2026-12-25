# Lane Pots — how to try it before it goes live

This branch (`lane-pots`) is the rebuild. Nothing here is on the live site until it's pushed to `main`.

## Try it (trial mode — saves on this computer only)
1. Open the Bowling Pots folder and double-click `index.html` (opens in Chrome).
2. You'll see an orange "Trial mode" banner. Everything you do saves in this browser only.
3. Create a Weekend tournament and a Nationals one, add bowlers, enter scores, check Pots and Totals.

On the live site you can also add `?local=1` to the address to test in trial mode.

## What changed vs. the 2026 app
- Home screen with multiple tournaments, each with its own share link and its own admin PIN
  (PIN is no longer readable in the page source).
- Nationals preset: same pot sizes as before (checked against the old math across 500 random setups).
- 9 out of 9 now counts 10th-frame strikes per set (enter 0–3 under each game); most strikes wins, ties split.
- Survivors cut automatically from the scores (Nationals: bottom half per set, lowest 1 per game for the 9-game).
- Weekend tournaments: brackets, high game, high series, 3/6/9-game survivors, all running at once,
  each with its own entry fee and entrants.
- Brackets: enter how many brackets each bowler wants, random draw (never twice in one bracket),
  byes for open spots, ties advance, combined G3 final, payout places suggested by bracket count.
- Bug fixes: export now matches the screen; tied high series no longer overpays; mystery matches split.
- The old 2026 Nationals data stays where it was. The home screen offers to copy it into Lane Pots.

## Run the payout tests
    node test/engine.test.js <path to the old index.html>
