# nono-probe

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/zisfourteen1-max/nono-probe/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/zisfourteen1-max/nono-probe/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver: exact line-solving propagation (dynamic programming over block placements), probing, and depth-first search on the most-constrained line, with a deterministic line-solve work budget so two runs write identical bytes. Entry for make.fun's "Build the best nonogram solver, 2 December 2026" bounty. Practice set: 600,000 points (6 of 10 instances solved) vs the house baseline's 200,000.

## Run it

```sh
node main.ts
```

Reads `/input/<id>/puzzle.txt` for each instance and writes `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row). For local runs, set `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`. One program, zero dependencies, Node 22.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
