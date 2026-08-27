// The independent engine.
//
// It shares no candidate machinery, no consistency notion and no rule
// vocabulary with the ladder. It just *walks*: put 1 somewhere, step to an
// unvisited orthogonal neighbour, repeat, and score every completed walk
// with `validate` — the rule text itself. The only concession to running
// time is a reachability guard (the cells still unvisited must all be
// reachable from the head through unvisited cells), which is a statement
// about the walk, not about candidates.
//
// With the givens switched off it becomes a census machine, and that is
// where the cross-check has teeth: the number of Hamiltonian paths and
// Hamiltonian cycles of a grid graph is *published* combinatorics, not
// something this repository can quietly agree with itself about.

import { NONE, Puzzle, validate } from './numbrix';

export interface BruteResult {
  count: number;
  nodes: number;
  capped: boolean;
  solutions: Int32Array[];
}

interface WalkOptions {
  /** Only start the walk at these cells (default: all). */
  starts?: readonly number[];
  /** Require the walk to end at a cell adjacent to its start. */
  closed?: boolean;
  limit?: number;
  nodeCap?: number;
  visit?: (grid: Int32Array) => void;
  /** Score completed walks against a puzzle's printed numbers. */
  puzzle?: Puzzle;
}

function walk(w: number, h: number, opts: WalkOptions): BruteResult {
  const n = w * h;
  const limit = opts.limit ?? Infinity;
  const nodeCap = opts.nodeCap ?? 5e8;
  const given = opts.puzzle?.given;
  const nbr: number[][] = [];
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const list: number[] = [];
      const k = r * w + c;
      if (c > 0) list.push(k - 1);
      if (c + 1 < w) list.push(k + 1);
      if (r > 0) list.push(k - w);
      if (r + 1 < h) list.push(k + w);
      nbr[k] = list;
    }
  const res: BruteResult = { count: 0, nodes: 0, capped: false, solutions: [] };
  const grid = new Int32Array(n); // 0 = unvisited
  const stack = new Int32Array(n);

  // After d steps the walk has used the values 1…d, so every printed number
  // ≤ d must already be standing on its own cell. Counting them is O(1) per
  // step and is the only thing that lets the raw walk finish an 8×8.
  const needBy = new Int32Array(n + 1);
  if (given) {
    for (let k = 0; k < n; k++) if (given[k] !== NONE) needBy[given[k]]++;
    for (let v = 1; v <= n; v++) needBy[v] += needBy[v - 1];
  }
  let placedGivens = 0;

  // Every unvisited cell must still be reachable from the head.
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  const reachable = (head: number, remaining: number): boolean => {
    seen.fill(0);
    let tail = 0;
    let front = 0;
    let found = 0;
    for (const m of nbr[head])
      if (grid[m] === 0 && !seen[m]) {
        seen[m] = 1;
        queue[tail++] = m;
        found++;
      }
    while (front < tail) {
      const k = queue[front++];
      for (const m of nbr[k])
        if (grid[m] === 0 && !seen[m]) {
          seen[m] = 1;
          queue[tail++] = m;
          found++;
        }
    }
    return found >= remaining;
  };

  const rec = (head: number, depth: number): void => {
    if (res.count >= limit || res.capped) return;
    if (++res.nodes > nodeCap) {
      res.capped = true;
      return;
    }
    if (depth === n) {
      if (opts.closed && !nbr[head].includes(stack[0])) return;
      if (opts.puzzle && !validate(opts.puzzle, grid).ok) return;
      res.count++;
      if (opts.visit) opts.visit(Int32Array.from(grid));
      if (res.solutions.length < 2) res.solutions.push(Int32Array.from(grid));
      return;
    }
    if (given && placedGivens !== needBy[depth]) return;
    if (!reachable(head, n - depth)) return;
    for (const m of nbr[head]) {
      if (grid[m] !== 0) continue;
      const v = depth + 1;
      const isGiven = given ? given[m] !== NONE : false;
      if (isGiven && given![m] !== v) continue;
      grid[m] = v;
      stack[depth] = m;
      if (isGiven) placedGivens++;
      rec(m, depth + 1);
      if (isGiven) placedGivens--;
      grid[m] = 0;
      if (res.count >= limit || res.capped) return;
    }
  };

  const starts = opts.starts ?? Array.from({ length: n }, (_, k) => k);
  for (const s of starts) {
    if (given && given[s] !== NONE && given[s] !== 1) continue;
    grid[s] = 1;
    stack[0] = s;
    const startGiven = given ? given[s] !== NONE : false;
    if (startGiven) placedGivens++;
    rec(s, 1);
    if (startGiven) placedGivens--;
    grid[s] = 0;
    if (res.count >= limit || res.capped) break;
  }
  return res;
}

/** Solutions of an actual puzzle — the raw check on everything we ship. */
export const bruteForceCount = (
  puzzle: Puzzle,
  limit = 2,
  nodeCap = 5e7,
  visit?: (grid: Int32Array) => void,
): BruteResult => walk(puzzle.w, puzzle.h, { puzzle, limit, nodeCap, visit });

/**
 * Directed Hamiltonian paths of the w×h grid graph — every walk, from every
 * start. This is OEIS A096969 on the square boards (1, 8, 40, 552, 8648,
 * 458696, …) and the external anchor for the whole engine.
 */
export const countHamiltonianPaths = (w: number, h: number, nodeCap = 5e8): BruteResult =>
  walk(w, h, { nodeCap });

/**
 * Hamiltonian cycles of the w×h grid graph. Every cycle passes through cell
 * 0, so counting closed walks that start there and dividing by the two
 * directions is exact. On even-by-even boards this is OEIS A003763
 * (4×4 = 6, 6×6 = 1072); on boards with an odd number of cells it is 0,
 * and that zero is a theorem, not a measurement — the grid is bipartite,
 * a cycle alternates colours, so it needs the two colour classes to be
 * equal in size, and an odd cell count makes them differ by one.
 */
export function countHamiltonianCycles(w: number, h: number, nodeCap = 5e8): number {
  const r = walk(w, h, { starts: [0], closed: true, nodeCap });
  if (r.capped) throw new Error(`cycle census capped at ${w}×${h}`);
  return r.count / 2;
}

/**
 * The 2×m ladder, in closed form. Number the columns 1…m. A Hamiltonian
 * path of the ladder is determined by the column where it turns around:
 * from each of its two ends it must sweep the columns monotonically (a
 * column can only be left through its own rungs), so the walk is
 * "go left to column i, cross, come back, then run right to the end" for
 * some choice of end cell and turning column. Counting those choices gives
 *
 *     undirected Hamiltonian paths of P2 × Pm  =  m² − m + 2   (m ≥ 2)
 *
 * and 1 for m = 1. The engine, which knows nothing about ladders, has to
 * land exactly on it.
 */
export const ladderPathCount = (m: number): number => (m < 2 ? 1 : m * m - m + 2);
