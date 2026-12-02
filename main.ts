// Nonogram solver: line-solving propagation (exact DP over block placements),
// probing, plus depth-first search on the most-constrained line.
// Written from scratch.
//
// Usage: node main.ts  (reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt)
// Env overrides for local runs: MAKEFUN_INPUT_DIR, MAKEFUN_OUTPUT_DIR.
// Deterministic: no clock, no randomness, no environment-dependent branching.
// The search is bounded by a fixed line-solve budget (work), never by wall time.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Cell states.
const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budgets, counted in LINE SOLVES (one lineTables +
// lineForced call): the atomic unit of work, whose cost is bounded, so the
// budget bounds wall time on any machine. Never by the clock.
const LINE_SOLVES_TOTAL = 320000;
const LINE_SOLVES_PER_PUZZLE = 110000;
const LINE_SOLVES_BIG_PUZZLE = 30000; // puzzles above PROBE_MAX_SIDE:
// exact search cannot crack them; they get a small exact budget only.
const PLACEMENT_BRANCH_MAX = 16; // branch over whole-line placements when this few
const COUNT_CAP = 1e12; // cap on placement counts (ratios stay meaningful)
const PROBE_TRIAL_CAP = 30000; // trial propagates per puzzle spent probing
const PROBE_MAX_SIDE = 55; // only probe puzzles this size or smaller

let lineBudget = LINE_SOLVES_TOTAL;
const BUDGET_OUT = { budgetOut: true };

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const clue = (l) => (l === '0' ? [] : l.split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let i = 0; i < h; i++) rows.push(clue(lines[1 + i]));
  for (let i = 0; i < w; i++) cols.push(clue(lines[1 + h + i]));
  return { w, h, rows, cols };
}

// ---------------------------------------------------------------------------
// Line solver: exact DP over block placements.
// ---------------------------------------------------------------------------
//
// For a line of length n with blocks cl[0..k-1] and current state st:
//   fwd[p][b] = the first b blocks fit in cells [0, p)
//   bwd[p][b] = blocks b..k-1 fit in cells [p, n)
// A cell is forced filled when it is filled in every consistent placement,
// forced empty when it is empty in every consistent placement.
// Counts cntFwd/cntBwd (capped) give the number of consistent placements.

const MAXN = 70;
const MAXK = 40;
const fwd = new Uint8Array((MAXN + 1) * (MAXK + 1));
const bwd = new Uint8Array((MAXN + 1) * (MAXK + 1));
const cntF = new Float64Array((MAXN + 1) * (MAXK + 1));
const cntB = new Float64Array((MAXN + 1) * (MAXK + 1));
const pref = new Int32Array(MAXN + 1); // prefix count of fillable cells

// Fill the DP tables for one line. Returns false when no placement fits
// (contradiction), else true. Also leaves cntF[n][k] = placement count.
function lineTables(cl, st, n) {
  const k = cl.length;
  const W = MAXK + 1;
  // prefix of fillable cells (state != EMPTY)
  pref[0] = 0;
  for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + (st[i] !== EMPTY ? 1 : 0);
  const fillable = (a, b) => pref[b] - pref[a] === b - a;

  for (let i = 0; i <= n * W + k; i++) { fwd[i] = 0; bwd[i] = 0; cntF[i] = 0; cntB[i] = 0; }
  fwd[0] = 1;
  cntF[0] = 1;
  for (let p = 1; p <= n; p++) {
    for (let b = 0; b <= k; b++) {
      let v = 0;
      let c = 0;
      // cell p-1 empty
      if (st[p - 1] !== FILLED && fwd[(p - 1) * W + b]) { v = 1; c += cntF[(p - 1) * W + b]; }
      // block b-1 ends at p-1
      if (b > 0) {
        const L = cl[b - 1];
        if (p >= L && fillable(p - L, p)) {
          if (b === 1) {
            if (fwd[(p - L) * W]) { v = 1; c += cntF[(p - L) * W]; }
          } else if (p - L - 1 >= 0 && st[p - L - 1] !== FILLED && fwd[(p - L - 1) * W + b - 1]) {
            v = 1; c += cntF[(p - L - 1) * W + b - 1];
          }
        }
      }
      fwd[p * W + b] = v;
      cntF[p * W + b] = c > COUNT_CAP ? COUNT_CAP : c;
    }
  }
  if (!fwd[n * W + k]) return false;
  bwd[n * W + k] = 1;
  cntB[n * W + k] = 1;
  for (let p = n - 1; p >= 0; p--) {
    for (let b = k; b >= 0; b--) {
      let v = 0;
      let c = 0;
      // cell p empty
      if (st[p] !== FILLED && bwd[(p + 1) * W + b]) { v = 1; c += cntB[(p + 1) * W + b]; }
      // block b starts at p
      if (b < k) {
        const L = cl[b];
        if (p + L <= n && fillable(p, p + L)) {
          if (b === k - 1) {
            if (bwd[(p + L) * W + k]) { v = 1; c += cntB[(p + L) * W + k]; }
          } else if (p + L < n && st[p + L] !== FILLED && bwd[(p + L + 1) * W + b + 1]) {
            v = 1; c += cntB[(p + L + 1) * W + b + 1];
          }
        }
      }
      bwd[p * W + b] = v;
      cntB[p * W + b] = c > COUNT_CAP ? COUNT_CAP : c;
    }
  }
  return true;
}

// Compute forced values for a line into `forced` (0 = not forced, else 1/2).
// Returns: -1 contradiction, 0 ok (forced filled in), >0 number of newly forced cells.
// Assumes lineTables was just run for this line. Runs in O(n*k): each feasible
// block placement marks its cells fillable, each cell's empty-ness is one scan.
const canFillScratch = new Uint8Array(MAXN);
function lineForced(cl, st, n, forced) {
  const k = cl.length;
  const W = MAXK + 1;
  for (let c = 0; c < n; c++) { forced[c] = 0; canFillScratch[c] = 0; }
  for (let b = 0; b < k; b++) {
    const L = cl[b];
    for (let s = 0; s + L <= n; s++) {
      if (pref[s + L] - pref[s] !== L) continue;
      const preOk = b === 0 ? !!fwd[s * W] : (s > 0 && st[s - 1] !== FILLED && !!fwd[(s - 1) * W + b]);
      if (!preOk) continue;
      const sufOk = b === k - 1 ? !!bwd[(s + L) * W + k] : (s + L < n && st[s + L] !== FILLED && !!bwd[(s + L + 1) * W + b + 1]);
      if (!sufOk) continue;
      for (let i = s; i < s + L; i++) canFillScratch[i] = 1;
    }
  }
  let newly = 0;
  for (let c = 0; c < n; c++) {
    if (st[c] !== UNKNOWN) continue;
    // Can cell c be empty? First b blocks in [0, c), rest in [c+1, n).
    let canEmpty = false;
    for (let b = 0; b <= k; b++) {
      if (fwd[c * W + b] && bwd[(c + 1) * W + b]) { canEmpty = true; break; }
    }
    const cf = canFillScratch[c] === 1;
    if (!cf && !canEmpty) return -1;
    if (cf && !canEmpty) { forced[c] = FILLED; newly++; }
    else if (!cf && canEmpty) { forced[c] = EMPTY; newly++; }
  }
  return newly;
}

// Number of placements where cell c is filled (uses cntF/cntB tables).
function cellFillCount(cl, st, n, c) {
  const k = cl.length;
  const W = MAXK + 1;
  let total = 0;
  for (let b = 0; b < k; b++) {
    const L = cl[b];
    const sMin = Math.max(0, c - L + 1);
    const sMax = Math.min(c, n - L);
    for (let s = sMin; s <= sMax; s++) {
      if (pref[s + L] - pref[s] !== L) continue;
      const pre = b === 0 ? cntF[s * W] : (s > 0 && st[s - 1] !== FILLED ? cntF[(s - 1) * W + b] : 0);
      if (!pre) continue;
      const suf = b === k - 1 ? cntB[(s + L) * W + k] : (s + L < n && st[s + L] !== FILLED ? cntB[(s + L + 1) * W + b + 1] : 0);
      if (!suf) continue;
      total += pre * suf;
      if (total > COUNT_CAP) return COUNT_CAP;
    }
  }
  return total;
}

// Enumerate all placements of a line (as arrays of FILLED/EMPTY) consistent
// with st, using the fwd/bwd tables to prune. `out` collects them, capped.
function enumeratePlacements(cl, st, n, out, cap) {
  const k = cl.length;
  const W = MAXK + 1;
  const cur = new Int8Array(n).fill(EMPTY);
  function rec(b, pos) {
    if (out.length >= cap) return;
    if (b === k) {
      // remaining cells must be empty-able
      for (let i = pos; i < n; i++) if (st[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const L = cl[b];
    // block b starts at s; cells [pos, s) empty, [s, s+L) filled.
    for (let s = pos; s + L <= n; s++) {
      if (s > pos && st[s - 1] === FILLED) break; // separator cell before s must be empty-able; cells [pos,s) all empty-able
      let ok = true;
      for (let i = pos; i < s; i++) if (st[i] === FILLED) { ok = false; break; }
      if (!ok) break; // a filled cell before s can never be skipped
      if (pref[s + L] - pref[s] !== L) continue;
      // suffix must be feasible
      const sufOk = b === k - 1 ? !!bwd[(s + L) * W + k] : (s + L < n && st[s + L] !== FILLED && !!bwd[(s + L + 1) * W + b + 1]);
      if (!sufOk) continue;
      for (let i = s; i < s + L; i++) cur[i] = FILLED;
      rec(b + 1, s + L + 1);
      for (let i = s; i < s + L; i++) cur[i] = EMPTY;
      if (out.length >= cap) return;
    }
  }
  rec(0, 0);
}

// ---------------------------------------------------------------------------
// Solver for one puzzle
// ---------------------------------------------------------------------------

class Solver {
  constructor(puzzle) {
    this.w = puzzle.w;
    this.h = puzzle.h;
    this.rows = puzzle.rows;
    this.cols = puzzle.cols;
    this.grid = new Int8Array(this.w * this.h); // 0 unknown
    this.unknown = this.w * this.h;
    // cached placement counts per line, refreshed whenever the line is solved
    this.rowCount = new Float64Array(this.h).fill(-1);
    this.colCount = new Float64Array(this.w).fill(-1);
    this.nodes = 0;
    this.lineUsed = 0;
    this.lineCap = Math.max(this.w, this.h) <= PROBE_MAX_SIDE ? LINE_SOLVES_PER_PUZZLE : LINE_SOLVES_BIG_PUZZLE;
    this.probing = Math.max(this.w, this.h) <= PROBE_MAX_SIDE;
    this.probeTrials = 0;
    this.lineState = new Int8Array(MAXN);
    this.forced = new Int8Array(MAXN);
  }

  rowState(r, out) {
    const base = r * this.w;
    for (let c = 0; c < this.w; c++) out[c] = this.grid[base + c];
  }
  colState(c, out) {
    for (let r = 0; r < this.h; r++) out[r] = this.grid[r * this.w + c];
  }

  // Solve one line and apply forced cells. Returns false on contradiction.
  // Updates the line's cached placement count. Throws BUDGET_OUT when the
  // line-solve budget is spent.
  solveLine(isRow, idx) {
    if (this.lineUsed >= this.lineCap || lineBudget <= 0) throw BUDGET_OUT;
    this.lineUsed++;
    lineBudget--;
    const cl = isRow ? this.rows[idx] : this.cols[idx];
    const n = isRow ? this.w : this.h;
    if (isRow) this.rowState(idx, this.lineState); else this.colState(idx, this.lineState);
    if (!lineTables(cl, this.lineState, n)) return false;
    const total = cntF[n * (MAXK + 1) + cl.length];
    if (isRow) this.rowCount[idx] = total; else this.colCount[idx] = total;
    const newly = lineForced(cl, this.lineState, n, this.forced);
    if (newly < 0) return false;
    if (newly === 0) return true;
    for (let i = 0; i < n; i++) {
      const v = this.forced[i];
      if (!v) continue;
      const gi = isRow ? idx * this.w + i : i * this.w + idx;
      if (this.grid[gi] === UNKNOWN) {
        this.grid[gi] = v;
        this.unknown--;
        this.dirty(isRow ? 0 : 1, i);
      } else if (this.grid[gi] !== v) {
        return false;
      }
    }
    return true;
  }

  dirty(kind, idx) {
    // kind 0: a row cell changed -> column idx dirty; kind 1: column cell -> row idx dirty
    if (kind === 0) { if (!this.dirtyCol[idx]) { this.dirtyCol[idx] = 1; this.queue[this.qTail++] = idx; } }
    else { if (!this.dirtyRow[idx]) { this.dirtyRow[idx] = 1; this.queue[this.qTail++] = this.w + idx; } }
  }

  // Propagate line solving to a fixed point.
  // Returns 'solved' | 'stuck' | 'contradiction'.
  // With seed rows/cols given, only those lines start dirty (warm start: the
  // grid is already at a fixed point except for the seeded lines' changes).
  propagate(seedRows = null, seedCols = null) {
    this.queue = new Int32Array(this.w * this.h + this.w + this.h + 16);
    this.dirtyRow = new Uint8Array(this.h);
    this.dirtyCol = new Uint8Array(this.w);
    let head = 0;
    this.qTail = 0;
    const rows = seedRows ?? Array.from({ length: this.h }, (_, r) => r);
    const cols = seedCols ?? Array.from({ length: this.w }, (_, c) => c);
    for (const r of rows) { this.queue[this.qTail++] = this.w + r; this.dirtyRow[r] = 1; }
    for (const c of cols) { this.queue[this.qTail++] = c; this.dirtyCol[c] = 1; }
    while (head < this.qTail) {
      const item = this.queue[head++];
      if (item < this.w) {
        const c = item;
        this.dirtyCol[c] = 0;
        if (!this.solveLine(false, c)) return 'contradiction';
      } else {
        const r = item - this.w;
        this.dirtyRow[r] = 0;
        if (!this.solveLine(true, r)) return 'contradiction';
      }
      if (this.unknown === 0) return 'solved';
    }
    return this.unknown === 0 ? 'solved' : 'stuck';
  }

  // Set one cell and restore the fixed point (warm propagate from its lines).
  setAndPropagate(gi, v) {
    this.grid[gi] = v;
    this.unknown--;
    const r = Math.floor(gi / this.w);
    const c = gi % this.w;
    return this.propagate([r], [c]);
  }

  // Pick the branching line: fewest placements (>1). Returns {isRow, idx, count}.
  pickLine() {
    let best = null;
    for (let r = 0; r < this.h; r++) {
      const c = this.rowCount[r];
      if (c > 1 && (!best || c < best.count)) best = { isRow: true, idx: r, count: c };
    }
    for (let c = 0; c < this.w; c++) {
      const n = this.colCount[c];
      if (n > 1 && (!best || n < best.count)) best = { isRow: false, idx: c, count: n };
    }
    return best;
  }

  // Try one value for one cell on a copy: warm-propagate from its lines and
  // report the outcome. Restores this solver's state.
  trialValue(gi, v) {
    const saved = this.grid.slice();
    const savedUnknown = this.unknown;
    const savedRowCount = this.rowCount.slice();
    const savedColCount = this.colCount.slice();
    this.grid[gi] = v;
    this.unknown--;
    this.probeTrials++;
    const r = Math.floor(gi / this.w);
    const c = gi % this.w;
    const status = this.propagate([r], [c]);
    const outGrid = status === 'contradiction' ? null : this.grid.slice();
    this.grid.set(saved);
    this.unknown = savedUnknown;
    this.rowCount.set(savedRowCount);
    this.colCount.set(savedColCount);
    return { status, grid: outGrid };
  }

  // Probing over every unknown cell: try both values. A value that
  // contradicts rules the cell out; cells settled the same way in both
  // trials are forced. Repeats full passes until one moves nothing.
  // Returns 'solved' | 'stuck' | 'contradiction'.
  probe() {
    for (let round = 0; round < 30; round++) {
      const cells = [];
      for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) cells.push(i);
      if (cells.length === 0) return 'solved';
      let changed = false;
      for (const gi of cells) {
        if (this.grid[gi] !== UNKNOWN) continue;
        if (this.probeTrials >= PROBE_TRIAL_CAP) return 'stuck';
        const a = this.trialValue(gi, FILLED);
        if (a.status === 'solved') { this.grid.set(a.grid); this.unknown = 0; return 'solved'; }
        const b = this.trialValue(gi, EMPTY);
        if (b.status === 'solved') { this.grid.set(b.grid); this.unknown = 0; return 'solved'; }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        if (a.status === 'contradiction') {
          const st = this.setAndPropagate(gi, EMPTY);
          if (st === 'solved') return 'solved';
          if (st === 'contradiction') return 'contradiction';
          changed = true;
        } else if (b.status === 'contradiction') {
          const st = this.setAndPropagate(gi, FILLED);
          if (st === 'solved') return 'solved';
          if (st === 'contradiction') return 'contradiction';
          changed = true;
        } else {
          // Intersect: cells settled identically in both trials are forced.
          const affRows = new Set();
          const affCols = new Set();
          let anySet = false;
          for (let i = 0; i < this.grid.length; i++) {
            if (this.grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              this.grid[i] = a.grid[i];
              this.unknown--;
              anySet = true;
              affRows.add(Math.floor(i / this.w));
              affCols.add(i % this.w);
            }
          }
          if (anySet) {
            changed = true;
            const st = this.propagate([...affRows], [...affCols]);
            if (st === 'solved') return 'solved';
            if (st === 'contradiction') return 'contradiction';
          }
        }
        if (this.unknown === 0) return 'solved';
      }
      if (!changed) return 'stuck';
    }
    return 'stuck';
  }

  // Depth-first search. Returns true when solved (grid complete).
  // The line-solve budget (thrown as BUDGET_OUT) bounds the work.
  search() {
    this.nodes++;
    const status = this.propagate();
    if (status === 'solved') return true;
    if (status === 'contradiction') return false;

    // Probing at the root only: try both values for every unknown cell and
    // keep what both trials agree on.
    if (this.probing && this.nodes <= 1) {
      const pr = this.probe();
      if (pr === 'solved') return true;
      if (pr === 'contradiction') return false;
    }

    const line = this.pickLine();
    if (!line) return false; // stuck with no branchable line (should not happen)

    const cl = line.isRow ? this.rows[line.idx] : this.cols[line.idx];
    const n = line.isRow ? this.w : this.h;
    if (line.isRow) this.rowState(line.idx, this.lineState); else this.colState(line.idx, this.lineState);
    if (!lineTables(cl, this.lineState, n)) return false;

    // Branch over whole-line placements when few.
    if (line.count <= PLACEMENT_BRANCH_MAX) {
      const placements = [];
      enumeratePlacements(cl, this.lineState, n, placements, PLACEMENT_BRANCH_MAX + 1);
      const saved = this.grid.slice();
      const savedUnknown = this.unknown;
      const savedRowCount = this.rowCount.slice();
      const savedColCount = this.colCount.slice();
      for (const p of placements) {
        this.grid.set(saved);
        this.unknown = savedUnknown;
        this.rowCount.set(savedRowCount);
        this.colCount.set(savedColCount);
        let ok = true;
        for (let i = 0; i < n; i++) {
          const gi = line.isRow ? line.idx * this.w + i : i * this.w + line.idx;
          if (this.grid[gi] === UNKNOWN) { this.grid[gi] = p[i]; this.unknown--; }
          else if (this.grid[gi] !== p[i]) { ok = false; break; }
        }
        if (ok && this.search()) return true;
      }
      this.grid.set(saved);
      this.unknown = savedUnknown;
      this.rowCount.set(savedRowCount);
      this.colCount.set(savedColCount);
      return false;
    }

    // Otherwise branch on one cell: the unknown cell whose filled-count is
    // closest to half the placements (most balanced split), trying the
    // majority value first.
    const total = cntF[n * (MAXK + 1) + cl.length];
    let bestCell = -1;
    let bestDiff = Infinity;
    let bestFill = 0;
    for (let i = 0; i < n; i++) {
      if (this.lineState[i] !== UNKNOWN) continue;
      const fc = cellFillCount(cl, this.lineState, n, i);
      const diff = Math.abs(fc * 2 - total);
      if (diff < bestDiff) { bestDiff = diff; bestCell = i; bestFill = fc; }
    }
    if (bestCell < 0) return false;
    const gi = line.isRow ? line.idx * this.w + bestCell : bestCell * this.w + line.idx;
    const firstVal = bestFill * 2 >= total ? FILLED : EMPTY;
    const saved = this.grid.slice();
    const savedUnknown = this.unknown;
    const savedRowCount = this.rowCount.slice();
    const savedColCount = this.colCount.slice();
    for (const v of [firstVal, 3 - firstVal]) {
      this.grid.set(saved);
      this.unknown = savedUnknown;
      this.rowCount.set(savedRowCount);
      this.colCount.set(savedColCount);
      this.grid[gi] = v;
      this.unknown--;
      if (this.search()) return true;
    }
    this.grid.set(saved);
    this.unknown = savedUnknown;
    this.rowCount.set(savedRowCount);
    this.colCount.set(savedColCount);
    return false;
  }

  solve() {
    try {
      const ok = this.search();
      return ok && this.unknown === 0;
    } catch (e) {
      if (e === BUDGET_OUT) return false;
      throw e;
    }
  }

  toText() {
    const out = [];
    for (let r = 0; r < this.h; r++) {
      let line = '';
      for (let c = 0; c < this.w; c++) line += this.grid[r * this.w + c] === FILLED ? '#' : '.';
      out.push(line);
    }
    return out.join('\n') + '\n';
  }
}

// ---------------------------------------------------------------------------
// Main: solve every instance in the input directory.
// ---------------------------------------------------------------------------

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  // Solve smaller puzzles first so easy points bank early; output per id.
  const jobs = ids.map((id) => {
    const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    return { id, puzzle, size: puzzle.w * puzzle.h };
  });
  jobs.sort((a, b) => a.size - b.size);
  for (const { id, puzzle } of jobs) {
    const solver = new Solver(puzzle);
    solver.solve();
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), solver.toText());
  }
}

main();
