// Generation.
//
// A Kojun partition can fail to admit any board at all; a Numbrix answer
// can never fail, because a rectangle always has a Hamiltonian path — the
// boustrophedon one, snaking row by row. So there is no Las Vegas loop
// here. The interesting problem is the opposite: the obvious answer is far
// too regular to print, and rejection-sampling random walks until one
// happens to cover the board is hopeless past 5×5.
//
// The fix is to sample by *moving between answers* instead of drawing one.
// The **backbite** move takes a Hamiltonian path, picks one of its two
// ends, picks a random grid neighbour u of that end, and — if u is not
// already the next cell along — adds the edge (end, u) and deletes the edge
// that used to enter u from the far side. The result is another
// Hamiltonian path of the same grid, always: no rejection, no failure. The
// moves connect the whole space of Hamiltonian paths of a grid, so a few
// thousand of them from the snake is a well-mixed random answer, drawn in
// microseconds rather than by search.
//
// The givens are then bought the usual way: reveal until the target rule
// level finishes the board, then take back every given it can do without.

import { NONE, Puzzle, buildModel, countSolutions, fixpoint, initialState, isSolved } from './numbrix';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(arr: readonly T[], rng: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const neighboursOf = (w: number, h: number): number[][] => {
  const out: number[][] = [];
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = r * w + c;
      const list: number[] = [];
      if (c > 0) list.push(k - 1);
      if (c + 1 < w) list.push(k + 1);
      if (r > 0) list.push(k - w);
      if (r + 1 < h) list.push(k + w);
      out[k] = list;
    }
  return out;
};

/** The snake: row 0 left to right, row 1 right to left, and so on. */
export function boustrophedon(w: number, h: number): Int32Array {
  const seq = new Int32Array(w * h);
  let i = 0;
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) seq[i++] = r * w + (r % 2 === 0 ? c : w - 1 - c);
  return seq;
}

/**
 * One backbite move on `seq` (a Hamiltonian path as a cell sequence).
 * Returns true when the path actually changed.
 */
export function backbite(
  seq: Int32Array,
  pos: Int32Array,
  nbr: number[][],
  rng: () => number,
): boolean {
  const n = seq.length;
  const head = rng() < 0.5;
  const end = head ? seq[0] : seq[n - 1];
  const options = nbr[end];
  const u = options[Math.floor(rng() * options.length)];
  const j = pos[u];
  if (head) {
    if (j < 2) return false;
    for (let a = 0, b = j - 1; a < b; a++, b--) {
      const t = seq[a];
      seq[a] = seq[b];
      seq[b] = t;
      pos[seq[a]] = a;
      pos[seq[b]] = b;
    }
    pos[seq[j - 1]] = j - 1;
    return true;
  }
  if (j > n - 3) return false;
  for (let a = j + 1, b = n - 1; a < b; a++, b--) {
    const t = seq[a];
    seq[a] = seq[b];
    seq[b] = t;
    pos[seq[a]] = a;
    pos[seq[b]] = b;
  }
  pos[seq[j + 1]] = j + 1;
  return true;
}

export interface PathSample {
  /** cell → value 1…n */
  grid: Int32Array;
  /** path order: value−1 → cell */
  seq: Int32Array;
  /** backbite moves that actually changed the path */
  accepted: number;
  attempts: number;
}

/** A well-mixed random Hamiltonian path, by backbiting the snake. */
export function randomPath(w: number, h: number, rng: () => number, mix = 60): PathSample {
  const n = w * h;
  const nbr = neighboursOf(w, h);
  const seq = boustrophedon(w, h);
  const pos = new Int32Array(n);
  for (let i = 0; i < n; i++) pos[seq[i]] = i;
  const attempts = mix * n;
  let accepted = 0;
  for (let i = 0; i < attempts; i++) if (backbite(seq, pos, nbr, rng)) accepted++;
  const grid = new Int32Array(n);
  for (let i = 0; i < n; i++) grid[seq[i]] = i + 1;
  return { grid, seq: Int32Array.from(seq), accepted, attempts };
}

export const emptyPuzzle = (w: number, h: number): Puzzle => ({
  w,
  h,
  given: new Int32Array(w * h).fill(NONE),
});

/** Build a puzzle from an answer by revealing the listed cells. */
export function withGivens(
  w: number,
  h: number,
  grid: ArrayLike<number>,
  revealed: readonly number[],
): Puzzle {
  const given = new Int32Array(w * h).fill(NONE);
  for (const k of revealed) given[k] = grid[k];
  return { w, h, given };
}

export const completesAt = (p: Puzzle, level: number): boolean => {
  const model = buildModel(p);
  const s = initialState(model);
  fixpoint(model, s, level);
  return isSolved(model, s);
};

/**
 * Reveal cells at random until `completes` holds, then take back every one
 * the level can do without. The growth phase adds a batch at a time and the
 * shrink phase is exact, so the result is irredundant either way.
 */
export function minimalGivens(
  w: number,
  h: number,
  grid: ArrayLike<number>,
  completes: (p: Puzzle) => boolean,
  rng: () => number,
  /**
   * A cheaper predicate for the growth phase. The ladder is monotone, so
   * any set a *weaker* level finishes is also finished by the target level:
   * growing with `edge` and shrinking with `probe` costs a fraction of
   * growing with `probe`, and lands on the same kind of irredundant set.
   */
  grow: (p: Puzzle) => boolean = completes,
): number[] | null {
  const order = shuffled(
    Array.from({ length: w * h }, (_, k) => k),
    rng,
  );
  const chosen: number[] = [];
  const batch = Math.max(1, (w * h) >> 3);
  let idx = 0;
  while (!grow(withGivens(w, h, grid, chosen)) && idx < order.length)
    for (let t = 0; t < batch && idx < order.length; t++) chosen.push(order[idx++]);
  if (!completes(withGivens(w, h, grid, chosen))) return null;
  for (const k of shuffled(chosen, rng)) {
    const without = chosen.filter((x) => x !== k);
    if (completes(withGivens(w, h, grid, without))) chosen.splice(chosen.indexOf(k), 1);
  }
  return chosen;
}

export const isUnique = (p: Puzzle, cap = 400000): { unique: boolean; capped: boolean } => {
  const model = buildModel(p);
  const r = countSolutions(model, initialState(model), 3, 2, cap);
  return { unique: !r.capped && r.count === 1, capped: r.capped };
};

export interface PuzzleJSON {
  w: number;
  h: number;
  given: number[];
  grade: string;
  solution: number[];
}

export const toJSON = (p: Puzzle, grade: string, solution: ArrayLike<number>): PuzzleJSON => ({
  w: p.w,
  h: p.h,
  given: Array.from(p.given),
  grade,
  solution: Array.from(solution),
});

export const fromJSON = (j: PuzzleJSON): Puzzle => ({
  w: j.w,
  h: j.h,
  given: Int32Array.from(j.given),
});

// --- what one number is worth ------------------------------------------------

/**
 * The chessboard reach of a single anchor. Colour the grid; the path
 * alternates colours, so cell colour and value parity are locked together
 * once any one value is placed. This returns, for a board with exactly the
 * listed cells revealed, how many (cell, value) pairs of the full n×n
 * matrix survive — the honest measure of "how much did that clue delete".
 */
export function domainMass(p: Puzzle, level: number): { mass: number; total: number } {
  const model = buildModel(p);
  const s = initialState(model);
  fixpoint(model, s, level);
  let mass = 0;
  for (let k = 0; k < model.n; k++)
    for (let v = 1; v <= model.N; v++)
      if (s.cand[k * model.W + (v >> 5)] & (1 << (v & 31))) mass++;
  return { mass, total: model.n * model.N };
}

/** Cells pinned to a single value at the given level. */
export function pinnedCells(p: Puzzle, level: number): number {
  const model = buildModel(p);
  const s = initialState(model);
  fixpoint(model, s, level);
  let c = 0;
  for (let k = 0; k < model.n; k++) {
    let seen = 0;
    for (let i = 0; i < model.W; i++) {
      let x = s.cand[k * model.W + i];
      while (x) {
        x &= x - 1;
        seen++;
      }
    }
    if (seen === 1) c++;
  }
  return c;
}

/** Turns in a path — how snake-like the answer looks. */
export function turnCount(w: number, seq: ArrayLike<number>, n: number): number {
  let turns = 0;
  for (let i = 1; i + 1 < n; i++) {
    const a = seq[i - 1];
    const b = seq[i];
    const c = seq[i + 1];
    const d1 = a - b;
    const d2 = b - c;
    const h1 = Math.abs(d1) === 1;
    const h2 = Math.abs(d2) === 1;
    if (h1 !== h2) turns++;
  }
  void w;
  return turns;
}
