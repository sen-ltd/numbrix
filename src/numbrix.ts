// Numbrix. Fill a w×h grid with 1…n (n = w·h) so that consecutive numbers
// sit in cells sharing an edge. Some numbers are printed; the rest are
// yours. Strip the labels and the answer is a **Hamiltonian path** of the
// grid graph — the numbers are nothing but the order you walked it in.
//
// What makes the puzzle worth a solver: **one printed number colours the
// whole board.** Colour the grid like a chessboard. Consecutive cells on
// the path always change colour, so the colour of the cell holding v is
// the colour of the cell holding 1 flipped (v−1) times: value parity and
// cell colour are locked together, globally, by a single anchor. Print one
// number anywhere and half of every domain on the board dies. No other
// clue in this series is that cheap or that wide — and the solver never
// hard-codes it: the chain rule below rediscovers it from scratch, because
// arc consistency on a path-shaped constraint network is exact.
//
// The rule ladder:
//
//   pin    the raw bookkeeping — one value per cell, one cell per value.
//          A pinned cell erases its value everywhere else; a value with a
//          single remaining home moves in.
//   link   the chain as arc consistency — v may live here only if v−1 can
//          live in some open neighbour and v+1 can live in some open
//          neighbour. The value-chain 1—2—…—n is a *tree*, so running this
//          to a fixpoint is exact for the walk relaxation, and the
//          chessboard theorem falls out of it as a consequence, not a rule.
//   block  the pigeonhole — the values a…b occupy b−a+1 *distinct* cells,
//          all of them inside the union of their surviving homes. If that
//          union is smaller, the board is dead; if it is exactly that size,
//          every cell of it belongs to the block and loses every value
//          outside it. This is the first rung that knows the walk may not
//          step on its own tail.
//   edge   the topology — forget values, look at the drawing. Every cell
//          has path-degree 2 except the two ends. Cells with two possible
//          edges force them; forced edges chain into runs whose labels are
//          consecutive by construction; a run may never close a cycle, and
//          the surviving edges must keep the board connected.
//   probe  assume one candidate, run the sub-ladder, drop it on explosion.
//
// The rung that is *not* here is the interesting one. The obvious second
// rule for a puzzle about consecutive numbers is the metric: |v − u| steps
// cannot cover more than |v − u| units of grid distance, so a cell far from
// every home of u loses a whole interval of values around u. It is sound,
// it is cheap, it is how people actually solve these — and it is provably
// worthless *after* `link`, because arc consistency on a path-shaped
// constraint network is exact: every value it leaves standing takes part in
// some complete walk, and that walk witnesses the distance bound. Anything
// you can prove with a ruler, the chain has already proved. `ruleSpan`
// below is kept, unused by the ladder, so tools/stats.mts can run it after
// `link` on real boards and report the number of bits it deletes — which
// is zero, every time.
//
// What survives the argument is what the walk relaxation cannot see: that
// the path never steps on its own tail. `block` (a pigeonhole on distinct
// cells) and `edge` (a degree count on the drawing) are both distinctness
// rules, and neither contains the other.

import {
  add,
  andInto,
  clearInterval,
  copy,
  count,
  equal,
  fill0,
  forEach,
  has,
  intersects,
  high,
  isEmpty,
  low,
  orInto,
  remove,
  shiftDown,
  shiftUp,
  single,
  trim,
  wordsFor,
} from './bits';

export const RULE_SETS = ['pin', 'link', 'block', 'edge', 'probe'] as const;
export type RuleName = (typeof RULE_SETS)[number];

/** given[k] === NONE: the setter printed nothing in this cell. */
export const NONE = 0;

export interface Puzzle {
  w: number;
  h: number;
  /** w·h: NONE, or a printed value 1…w·h. */
  given: Int32Array;
}

export interface Model {
  w: number;
  h: number;
  /** cells */
  n: number;
  /** values 1…N, N === n */
  N: number;
  /** words per domain */
  W: number;
  puzzle: Puzzle;
  /** 4n: grid neighbours, padded with −1. */
  neigh: Int32Array;
  /** 4n: the slot in the neighbour that points back here. */
  back: Int32Array;
  /** n: number of grid neighbours. */
  deg: Int32Array;
  /** n: (row + col) & 1 — the chessboard. */
  color: Uint8Array;
}

export interface State {
  /** n·W words: bit v of cell k's slot ⇔ value v still possible there. */
  cand: Uint32Array;
  /** 4n: 1 ⇔ this grid edge has been proved unusable by the path. */
  ban: Uint8Array;
}

/** Deterministic counters, so "how much work" is measurable, not timed. */
export const work = {
  /** Cell domains rewritten by `pin`. */
  pinScans: 0,
  /** Neighbour unions taken by `link`. */
  linkScans: 0,
  /** Multi-source BFS sweeps run by `span`. */
  spanSweeps: 0,
  /** Times the edge view was rebuilt. */
  edgeRuns: 0,
  /** Edges `edge` proved the path must use. */
  forcedEdges: 0,
  /** Forced runs whose labels `edge` propagated. */
  chainRuns: 0,
  /** Singleton assumptions made by `probe`. */
  probes: 0,
};

export const resetWork = (): void => {
  work.pinScans = 0;
  work.linkScans = 0;
  work.spanSweeps = 0;
  work.edgeRuns = 0;
  work.forcedEdges = 0;
  work.chainRuns = 0;
  work.probes = 0;
};

export const snapshotWork = (): typeof work => ({ ...work });

export function buildModel(puzzle: Puzzle): Model {
  const { w, h } = puzzle;
  const n = w * h;
  const neigh = new Int32Array(4 * n).fill(-1);
  const back = new Int32Array(4 * n).fill(-1);
  const deg = new Int32Array(n);
  const color = new Uint8Array(n);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = r * w + c;
      color[k] = (r + c) & 1;
      let t = 0;
      if (c > 0) neigh[4 * k + t++] = k - 1;
      if (c < w - 1) neigh[4 * k + t++] = k + 1;
      if (r > 0) neigh[4 * k + t++] = k - w;
      if (r < h - 1) neigh[4 * k + t++] = k + w;
      deg[k] = t;
    }
  for (let k = 0; k < n; k++)
    for (let t = 0; t < deg[k]; t++) {
      const m = neigh[4 * k + t];
      for (let u = 0; u < deg[m]; u++) if (neigh[4 * m + u] === k) back[4 * k + t] = u;
    }
  return { w, h, n, N: n, W: wordsFor(n), puzzle, neigh, back, deg, color };
}

export function initialState(model: Model): State {
  const { n, N, W } = model;
  const cand = new Uint32Array(n * W);
  for (let k = 0; k < n; k++) {
    const off = k * W;
    for (let i = 0; i < W; i++) cand[off + i] = -1;
    cand[off] &= ~1; // bit 0 is not a value
    trim(cand, off, W, N);
    const g = model.puzzle.given[k];
    if (g !== NONE) {
      fill0(cand, off, W);
      add(cand, off, g);
    }
  }
  return { cand, ban: new Uint8Array(4 * n) };
}

export const cloneState = (s: State): State => ({
  cand: Uint32Array.from(s.cand),
  ban: Uint8Array.from(s.ban),
});

export function hasContradiction(model: Model, s: State): boolean {
  const { n, W } = model;
  for (let k = 0; k < n; k++) if (isEmpty(s.cand, k * W, W)) return true;
  return false;
}

export function isSolved(model: Model, s: State): boolean {
  const { n, W } = model;
  for (let k = 0; k < n; k++) if (single(s.cand, k * W, W) < 0) return false;
  return true;
}

/** The grid a fully pinned state describes. */
export function gridOf(model: Model, s: State): Int32Array {
  const g = new Int32Array(model.n);
  for (let k = 0; k < model.n; k++) g[k] = single(s.cand, k * model.W, model.W);
  return g;
}

export const domainSize = (model: Model, s: State, k: number): number =>
  count(s.cand, k * model.W, model.W);

export const banEdge = (model: Model, s: State, k: number, t: number): boolean => {
  if (s.ban[4 * k + t]) return false;
  s.ban[4 * k + t] = 1;
  const m = model.neigh[4 * k + t];
  s.ban[4 * m + model.back[4 * k + t]] = 1;
  return true;
};

// --- scratch ----------------------------------------------------------------
//
// The rules are re-entered by `probe` inside `fixpoint`, but never while
// another rule is mid-flight, so a single scratch arena per process is
// enough. It is sized to the largest board seen so far.

let arena: {
  n: number;
  W: number;
  a: Uint32Array; // W words
  b: Uint32Array;
  c: Uint32Array;
  d: Uint32Array;
  homes: Int32Array; // per value
  homeCount: Int32Array;
  homeCell: Int32Array;
  Wc: number; // words per cell-set
  homeSets: Uint32Array; // value → set of cells
  unionBuf: Uint32Array;
  loOf: Int32Array;
  hiOf: Int32Array;
  byLo: Int32Array;
  nextInLo: Int32Array;
  cntByHi: Int32Array;
  dist: Int32Array; // per cell
  queue: Int32Array;
  uf: Int32Array;
  fdeg: Int32Array;
  fadj: Int32Array; // 2 per cell
  seen: Uint8Array;
  chain: Int32Array;
  before: Uint32Array;
} | null = null;

function arenaFor(n: number, W: number): NonNullable<typeof arena> {
  if (!arena || arena.n < n || arena.W < W) {
    arena = {
      n,
      W,
      a: new Uint32Array(W),
      b: new Uint32Array(W),
      c: new Uint32Array(W),
      d: new Uint32Array(W),
      homes: new Int32Array(n + 2),
      homeCount: new Int32Array(n + 2),
      homeCell: new Int32Array(n + 2),
      Wc: (n + 31) >> 5,
      homeSets: new Uint32Array((n + 2) * ((n + 31) >> 5)),
      unionBuf: new Uint32Array((n + 31) >> 5),
      loOf: new Int32Array(n),
      hiOf: new Int32Array(n),
      byLo: new Int32Array(n + 3),
      nextInLo: new Int32Array(n),
      cntByHi: new Int32Array(n + 3),
      dist: new Int32Array(n),
      queue: new Int32Array(n),
      uf: new Int32Array(n),
      fdeg: new Int32Array(n),
      fadj: new Int32Array(2 * n).fill(-1),
      seen: new Uint8Array(n),
      chain: new Int32Array(n),
      before: new Uint32Array(n * W),
    };
  }
  return arena;
}

// --- the rules --------------------------------------------------------------

/**
 * `pin` — the bijection, and nothing else. Values and cells are matched one
 * to one: a cell pinned to v evicts v from every other cell, and a value
 * with exactly one surviving home takes it.
 */
function rulePin(model: Model, s: State): boolean {
  const { n, N, W } = model;
  const sc = arenaFor(n, W);
  const owner = sc.homes;
  const pinnedMask = sc.a;
  fill0(pinnedMask, 0, W);
  owner.fill(-1, 0, N + 1);
  for (let k = 0; k < n; k++) {
    const v = single(s.cand, k * W, W);
    if (v > 0) {
      if (owner[v] >= 0) {
        // two cells claim the same value — kill one of them
        fill0(s.cand, k * W, W);
        return true;
      }
      owner[v] = k;
      add(pinnedMask, 0, v);
    }
  }
  let changed = false;
  for (let k = 0; k < n; k++) {
    const off = k * W;
    work.pinScans++;
    if (single(s.cand, off, W) > 0) continue;
    for (let i = 0; i < W; i++) {
      const keep = (s.cand[off + i] & ~pinnedMask[i]) >>> 0;
      if (keep !== s.cand[off + i]) {
        s.cand[off + i] = keep;
        changed = true;
      }
    }
    if (isEmpty(s.cand, off, W)) return true;
  }
  // hidden singles: a value with one home
  const homeCount = sc.homeCount;
  const homeCell = sc.homeCell;
  homeCount.fill(0, 0, N + 1);
  homeCell.fill(-1, 0, N + 1);
  for (let k = 0; k < n; k++)
    forEach(s.cand, k * W, W, (v) => {
      homeCount[v]++;
      homeCell[v] = k;
    });
  for (let v = 1; v <= N; v++) {
    if (homeCount[v] === 0) {
      fill0(s.cand, 0, W);
      return true;
    }
    if (homeCount[v] === 1) {
      const k = homeCell[v];
      if (single(s.cand, k * W, W) !== v) {
        fill0(s.cand, k * W, W);
        add(s.cand, k * W, v);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * `link` — the chain as arc consistency. v survives in cell k only if some
 * open neighbour of k can hold v−1 and some open neighbour can hold v+1
 * (the two ends of the alphabet need only one side). The value-chain is a
 * path, so a fixpoint of this rule is exact consistency for the relaxation
 * that lets the walk revisit cells — which is why the chessboard parity
 * argument never has to be written down anywhere: it is implied.
 */
function ruleLink(model: Model, s: State): boolean {
  const { n, N, W } = model;
  const sc = arenaFor(n, W);
  const u = sc.a;
  const pred = sc.b;
  const succ = sc.c;
  let changed = false;
  for (let k = 0; k < n; k++) {
    const off = k * W;
    work.linkScans++;
    fill0(u, 0, W);
    for (let t = 0; t < model.deg[k]; t++) {
      if (s.ban[4 * k + t]) continue;
      orInto(u, 0, s.cand, model.neigh[4 * k + t] * W, W);
    }
    shiftUp(pred, 0, u, 0, W, 1); // { v : v−1 ∈ U }
    add(pred, 0, 1);
    shiftDown(succ, 0, u, 0, W, 1); // { v : v+1 ∈ U }
    add(succ, 0, N);
    for (let i = 0; i < W; i++) {
      const keep = (s.cand[off + i] & pred[i] & succ[i]) >>> 0;
      if (keep !== s.cand[off + i]) {
        s.cand[off + i] = keep;
        changed = true;
      }
    }
    if (isEmpty(s.cand, off, W)) return true;
  }
  return changed;
}

/**
 * `block` — the pigeonhole on consecutive value blocks. Hall's condition,
 * run over every interval of values a…b: those b−a+1 values need b−a+1
 * distinct cells, and all of them come from the union of the block's
 * surviving homes. A union smaller than the block kills the board. A union
 * exactly the size of the block is a *tight set*: those cells are spoken
 * for, so every value outside a…b leaves them. Sweeping a from 1 to N and
 * growing b keeps the whole family at one bitset-OR per interval.
 */
function ruleBlock(model: Model, s: State): boolean {
  const { n, N, W } = model;
  const sc = arenaFor(n, W);
  const Wc = sc.Wc;
  const homeSets = sc.homeSets;
  homeSets.fill(0, 0, (N + 1) * Wc);
  for (let k = 0; k < n; k++)
    forEach(s.cand, k * W, W, (v) => {
      homeSets[v * Wc + (k >> 5)] |= 1 << (k & 31);
    });
  const u = sc.unionBuf;
  let changed = false;
  for (let a = 1; a <= N; a++) {
    u.fill(0);
    let size = 0;
    for (let b = a; b <= N; b++) {
      // only the *newly* covered cells are counted, so the whole sweep from
      // b = a to N costs one popcount per cell, not one per interval
      for (let i = 0; i < Wc; i++) {
        const fresh = homeSets[b * Wc + i] & ~u[i];
        if (fresh === 0) continue;
        u[i] |= fresh;
        let x = fresh;
        while (x) {
          x &= x - 1;
          size++;
        }
      }
      const need = b - a + 1;
      if (size < need) {
        fill0(s.cand, 0, W);
        return true;
      }
      if (size > need) {
        if (size >= n) break;
        continue;
      }
      if (need === n) continue;
      // tight: the cells of u hold exactly the values a…b
      for (let i = 0; i < Wc; i++) {
        let x = u[i];
        while (x) {
          const bit = x & -x;
          x ^= bit;
          const k = (i << 5) + (31 - Math.clz32(bit));
          const off = k * W;
          if (a > 1) {
            const beforeLow = sc.a;
            copy(beforeLow, 0, s.cand, off, W);
            clearInterval(s.cand, off, W, 1, a - 1);
            if (!equal(beforeLow, 0, s.cand, off, W)) changed = true;
          }
          if (b < N) {
            const beforeHigh = sc.a;
            copy(beforeHigh, 0, s.cand, off, W);
            clearInterval(s.cand, off, W, b + 1, N);
            if (!equal(beforeHigh, 0, s.cand, off, W)) changed = true;
          }
          if (isEmpty(s.cand, off, W)) return true;
        }
      }
      // A wider tight interval is the disjoint union of this one and
      // another tight interval starting at b+1, which the outer sweep will
      // reach on its own — so there is nothing left to learn from this `a`.
      break;
    }
  }

  // The other half of Hall's condition, read from the cells instead of the
  // values: if b−a+1 cells have nothing left but values inside a…b, those
  // cells *are* the block, and every other cell on the board loses a…b.
  // Sweeping a downward keeps the family at one counter update per cell.
  const lo = sc.loOf;
  const hi = sc.hiOf;
  for (let k = 0; k < n; k++) {
    lo[k] = low(s.cand, k * W, W);
    hi[k] = high(s.cand, k * W, W);
  }
  const byLo = sc.byLo;
  byLo.fill(-1, 0, N + 2);
  const nextInLo = sc.nextInLo;
  for (let k = 0; k < n; k++) {
    const l = lo[k];
    if (l < 1) continue;
    nextInLo[k] = byLo[l];
    byLo[l] = k;
  }
  const cntByHi = sc.cntByHi;
  cntByHi.fill(0, 0, N + 2);
  for (let a = N; a >= 1; a--) {
    for (let k = byLo[a]; k >= 0; k = nextInLo[k]) cntByHi[hi[k]]++;
    let running = 0;
    for (let b = a; b <= N; b++) {
      running += cntByHi[b];
      const need = b - a + 1;
      if (running > need) {
        fill0(s.cand, 0, W);
        return true;
      }
      if (running !== need || need === n) continue;
      for (let k = 0; k < n; k++) {
        if (lo[k] >= a && hi[k] <= b) continue;
        const off = k * W;
        copy(sc.a, 0, s.cand, off, W);
        clearInterval(s.cand, off, W, a, b);
        if (!equal(sc.a, 0, s.cand, off, W)) {
          changed = true;
          if (isEmpty(s.cand, off, W)) return true;
          lo[k] = low(s.cand, off, W);
          hi[k] = high(s.cand, off, W);
        }
      }
      break; // same decomposition argument as above
    }
  }
  return changed;
}

/**
 * `span` — the metric, and the rung this ladder does **not** use. Walking from the cell holding u to the cell holding
 * v takes exactly |v − u| steps, and no walk beats the grid distance, so
 * dist(cell, homes-of-u) ≤ |v − u| for every surviving pair. One
 * multi-source BFS from each value's home set yields the distance field;
 * every cell then drops the whole open interval (u − d, u + d) at once.
 */
export function ruleSpan(model: Model, s: State): boolean {
  const { n, N, W } = model;
  const sc = arenaFor(n, W);
  const dist = sc.dist;
  const queue = sc.queue;
  const homeCount = sc.homeCount;
  homeCount.fill(0, 0, N + 1);
  for (let k = 0; k < n; k++) forEach(s.cand, k * W, W, (v) => homeCount[v]++);
  let changed = false;
  const wide = n >> 1;
  for (let uv = 1; uv <= N; uv++) {
    if (homeCount[uv] === 0 || homeCount[uv] > wide) continue;
    work.spanSweeps++;
    dist.fill(-1, 0, n);
    let head = 0;
    let tail = 0;
    for (let k = 0; k < n; k++)
      if (has(s.cand, k * W, uv)) {
        dist[k] = 0;
        queue[tail++] = k;
      }
    while (head < tail) {
      const k = queue[head++];
      for (let t = 0; t < model.deg[k]; t++) {
        const m = model.neigh[4 * k + t];
        if (dist[m] >= 0) continue;
        dist[m] = dist[k] + 1;
        queue[tail++] = m;
      }
    }
    for (let k = 0; k < n; k++) {
      const d = dist[k];
      if (d <= 0) continue;
      const off = k * W;
      const lo = uv - d + 1;
      const hi = uv + d - 1;
      const bLo = Math.max(1, lo);
      const bHi = Math.min(N, hi);
      if (bHi < bLo) continue;
      let touched = false;
      for (let i = 0; i < W; i++) sc.d[i] = s.cand[off + i];
      clearInterval(s.cand, off, W, bLo, bHi);
      for (let i = 0; i < W; i++)
        if (s.cand[off + i] !== sc.d[i]) {
          touched = true;
          break;
        }
      if (touched) {
        changed = true;
        if (isEmpty(s.cand, off, W)) return true;
      }
    }
  }
  return changed;
}

/**
 * `edge` — the drawing, not the labels. An edge of the grid is *possible*
 * when some pair of consecutive values could sit across it. From there the
 * puzzle is a degree problem: every cell has path-degree 2 except the two
 * ends, so a non-end cell with exactly two possible edges must use both.
 * Forced edges glue into runs; a run's labels are consecutive by
 * construction, which is a far stronger statement about its cells than any
 * value rule can make; a run may not close a cycle; and what survives must
 * still connect the whole board.
 */
function ruleEdge(model: Model, s: State): boolean {
  const { n, N, W } = model;
  const sc = arenaFor(n, W);
  work.edgeRuns++;
  let changed = false;

  // 1. impossible edges — no consecutive pair can cross them.
  for (let k = 0; k < n; k++)
    for (let t = 0; t < model.deg[k]; t++) {
      const m = model.neigh[4 * k + t];
      if (m < k || s.ban[4 * k + t]) continue;
      shiftUp(sc.a, 0, s.cand, k * W, W, 1);
      const fwd = intersects(sc.a, 0, s.cand, m * W, W);
      shiftUp(sc.b, 0, s.cand, m * W, W, 1);
      const rev = intersects(sc.b, 0, s.cand, k * W, W);
      if (!fwd && !rev) {
        banEdge(model, s, k, t);
        changed = true;
      }
    }

  // 2. degrees. `endp` = this cell could still be an end of the path.
  const fdeg = sc.fdeg;
  const fadj = sc.fadj;
  fdeg.fill(0, 0, n);
  fadj.fill(-1, 0, 2 * n);
  const uf = sc.uf;
  for (let k = 0; k < n; k++) uf[k] = k;
  const find = (x: number): number => {
    while (uf[x] !== x) x = uf[x] = uf[uf[x]];
    return x;
  };

  const endp = (k: number): boolean => has(s.cand, k * W, 1) || has(s.cand, k * W, N);
  const dropEnds = (k: number): void => {
    const off = k * W;
    if (has(s.cand, off, 1) || has(s.cand, off, N)) {
      remove(s.cand, off, 1);
      remove(s.cand, off, N);
      changed = true;
    }
  };
  const keepEndsOnly = (k: number): void => {
    const off = k * W;
    fill0(sc.a, 0, W);
    if (has(s.cand, off, 1)) add(sc.a, 0, 1);
    if (has(s.cand, off, N)) add(sc.a, 0, N);
    if (!equal(s.cand, off, sc.a, 0, W)) {
      copy(s.cand, off, sc.a, 0, W);
      changed = true;
    }
  };

  let dead = false;
  const force = (k: number, t: number): void => {
    if (dead) return;
    const m = model.neigh[4 * k + t];
    if (fadj[2 * k] === m || fadj[2 * k + 1] === m) return;
    if (fdeg[k] >= 2 || fdeg[m] >= 2) {
      dead = true;
      return;
    }
    if (find(k) === find(m)) {
      dead = true; // a forced cycle
      return;
    }
    uf[find(k)] = find(m);
    fadj[2 * k + fdeg[k]++] = m;
    fadj[2 * m + fdeg[m]++] = k;
    work.forcedEdges++;
  };

  const allowedCount = (k: number): number => {
    let c = 0;
    for (let t = 0; t < model.deg[k]; t++) if (!s.ban[4 * k + t]) c++;
    return c;
  };

  // Forced edges to a small fixpoint of their own.
  for (let round = 0; round < 2 * n && !dead; round++) {
    let moved = false;
    for (let k = 0; k < n && !dead; k++) {
      const av = allowedCount(k);
      const canEnd = endp(k);
      if (av < (canEnd ? 1 : 2)) {
        dead = true;
        break;
      }
      if (av === 1) {
        // degree one: this cell is an end of the path, and that edge is used
        keepEndsOnly(k);
        for (let t = 0; t < model.deg[k]; t++) if (!s.ban[4 * k + t]) force(k, t);
        continue;
      }
      if (fdeg[k] === 2) {
        dropEnds(k);
        for (let t = 0; t < model.deg[k]; t++) {
          const m = model.neigh[4 * k + t];
          if (s.ban[4 * k + t] || fadj[2 * k] === m || fadj[2 * k + 1] === m) continue;
          banEdge(model, s, k, t);
          changed = true;
          moved = true;
        }
        continue;
      }
      if (!canEnd && av === 2 && fdeg[k] < 2) {
        for (let t = 0; t < model.deg[k]; t++) if (!s.ban[4 * k + t]) force(k, t);
        moved = true;
        continue;
      }
      if (!canEnd && fdeg[k] === 1 && av === 2) {
        for (let t = 0; t < model.deg[k]; t++) if (!s.ban[4 * k + t]) force(k, t);
        moved = true;
      }
    }
    if (dead) break;
    // an edge whose ends already share a forced run would close a cycle
    for (let k = 0; k < n; k++)
      for (let t = 0; t < model.deg[k]; t++) {
        const m = model.neigh[4 * k + t];
        if (m < k || s.ban[4 * k + t]) continue;
        if (fadj[2 * k] === m || fadj[2 * k + 1] === m) continue;
        if (find(k) === find(m)) {
          banEdge(model, s, k, t);
          changed = true;
          moved = true;
        }
      }
    if (!moved) break;
  }
  if (dead) {
    fill0(s.cand, 0, W);
    return true;
  }

  // 3. at most two cells can be an end of the path
  let mustEnd = 0;
  for (let k = 0; k < n; k++) {
    let only = true;
    forEach(s.cand, k * W, W, (v) => {
      if (v !== 1 && v !== N) only = false;
    });
    if (only) mustEnd++;
  }
  if (mustEnd > 2) {
    fill0(s.cand, 0, W);
    return true;
  }

  // 4. label the forced runs. A run of L cells carries L consecutive
  //    values, in one of two directions; intersecting both readings is an
  //    exact propagation along the run.
  const seen = sc.seen;
  seen.fill(0, 0, n);
  const chain = sc.chain;
  for (let start = 0; start < n; start++) {
    if (seen[start] || fdeg[start] !== 1) continue;
    let L = 0;
    let cur = start;
    let prev = -1;
    for (;;) {
      seen[cur] = 1;
      chain[L++] = cur;
      const a = fadj[2 * cur];
      const b = fadj[2 * cur + 1];
      const nxt = a !== prev && a >= 0 ? a : b !== prev ? b : -1;
      if (nxt < 0) break;
      prev = cur;
      cur = nxt;
    }
    if (L < 2) continue;
    work.chainRuns++;
    // S_inc: possible label of chain[0] reading upward
    const inc = sc.a;
    const dec = sc.b;
    for (let i = 0; i < W; i++) inc[i] = -1;
    for (let i = 0; i < W; i++) dec[i] = -1;
    for (let i = 0; i < L; i++) {
      shiftDown(sc.c, 0, s.cand, chain[i] * W, W, i);
      andInto(inc, 0, sc.c, 0, W);
      shiftUp(sc.d, 0, s.cand, chain[i] * W, W, i);
      andInto(dec, 0, sc.d, 0, W);
    }
    trim(inc, 0, W, N);
    trim(dec, 0, W, N);
    remove(inc, 0, 0);
    remove(dec, 0, 0);
    if (L === n) {
      // the run is the whole path: it reads 1…n or n…1
      fill0(sc.c, 0, W);
      if (has(inc, 0, 1)) add(sc.c, 0, 1);
      copy(inc, 0, sc.c, 0, W);
      fill0(sc.c, 0, W);
      if (has(dec, 0, N)) add(sc.c, 0, N);
      copy(dec, 0, sc.c, 0, W);
    }
    for (let i = 0; i < L; i++) {
      const off = chain[i] * W;
      shiftUp(sc.c, 0, inc, 0, W, i);
      shiftDown(sc.d, 0, dec, 0, W, i);
      for (let j = 0; j < W; j++) {
        const keep = (s.cand[off + j] & (sc.c[j] | sc.d[j])) >>> 0;
        if (keep !== s.cand[off + j]) {
          s.cand[off + j] = keep;
          changed = true;
        }
      }
      if (isEmpty(s.cand, off, W)) return true;
    }
  }

  // 5. what survives must still hold the board together
  const queue = sc.queue;
  const dist = sc.dist;
  dist.fill(-1, 0, n);
  dist[0] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const k = queue[head++];
    for (let t = 0; t < model.deg[k]; t++) {
      if (s.ban[4 * k + t]) continue;
      const m = model.neigh[4 * k + t];
      if (dist[m] >= 0) continue;
      dist[m] = 1;
      queue[tail++] = m;
    }
  }
  if (tail < n) {
    fill0(s.cand, 0, W);
    return true;
  }
  return changed;
}

/**
 * How many candidate bits `span` would still delete from a state — the
 * measurement that turns the subsumption argument into a number. Run it on
 * a state that is already a `link` fixpoint and it returns 0.
 */
export function spanDeletions(model: Model, s: State): number {
  const probe = cloneState(s);
  let before = 0;
  for (let k = 0; k < model.n; k++) before += count(s.cand, k * model.W, model.W);
  ruleSpan(model, probe);
  let after = 0;
  for (let k = 0; k < model.n; k++) after += count(probe.cand, k * model.W, model.W);
  return before - after;
}

/** `pin` + `span` alone, to a fixpoint — the ladder that never shipped. */
export function spanFixpoint(model: Model, s: State): void {
  for (let round = 0; round < 512; round++) {
    let changed = rulePin(model, s);
    if (hasContradiction(model, s)) return;
    changed = ruleSpan(model, s) || changed;
    if (hasContradiction(model, s)) return;
    if (!changed) return;
  }
}

/** `pin` + `link` alone, to a fixpoint — the same ladder with the ruler swapped. */
export function linkFixpoint(model: Model, s: State): void {
  for (let round = 0; round < 512; round++) {
    let changed = rulePin(model, s);
    if (hasContradiction(model, s)) return;
    changed = ruleLink(model, s) || changed;
    if (hasContradiction(model, s)) return;
    if (!changed) return;
  }
}

/** Cells pinned to exactly one value. */
export function pinnedCount(model: Model, s: State): number {
  let c = 0;
  for (let k = 0; k < model.n; k++) if (single(s.cand, k * model.W, model.W) > 0) c++;
  return c;
}

/** Total surviving (cell, value) pairs — the honest size of the search space. */
export function candidateMass(model: Model, s: State): number {
  let m = 0;
  for (let k = 0; k < model.n; k++) m += count(s.cand, k * model.W, model.W);
  return m;
}

const EMPTY: ReadonlySet<RuleName> = new Set();

/** Run every rule at or below `level` to a fixpoint. `omit` drives ablation. */
export function fixpoint(
  model: Model,
  s: State,
  level: number,
  omit: ReadonlySet<RuleName> = EMPTY,
): void {
  const dead = (): boolean => hasContradiction(model, s);
  for (let round = 0; round < 4096; round++) {
    let changed = false;
    if (level >= 0 && !omit.has('pin')) changed = rulePin(model, s) || changed;
    if (dead()) return;
    if (level >= 1 && !omit.has('link')) changed = ruleLink(model, s) || changed;
    if (dead()) return;
    if (level >= 2 && !omit.has('block')) changed = ruleBlock(model, s) || changed;
    if (dead()) return;
    if (level >= 3 && !omit.has('edge')) changed = ruleEdge(model, s) || changed;
    if (dead()) return;
    if (!changed) break;
  }
  if (level < 4 || omit.has('probe')) return;
  const budget = { left: PROBE_BUDGET };
  for (let round = 0; round < 64; round++) {
    if (!probeOnce(model, s, omit, budget)) return;
    if (dead()) return;
    fixpoint(model, s, 3, omit);
    if (dead()) return;
    if (budget.left <= 0) return;
  }
}

/** How many candidates a cell may carry before `probe` stops paying for it. */
export const PROBE_WIDTH = 8;

/**
 * Assumptions one `probe` call may make. A cap, not a heuristic: it is a
 * fixed number, so the rule stays a deterministic function of the position
 * and a board's grade means the same thing on every machine. Without it a
 * single under-clued 10×10 can spend tens of thousands of assumptions
 * re-deriving nothing.
 */
export const PROBE_BUDGET = 2000;

/** Assume one candidate, run the sub-ladder, delete it on contradiction. */
function probeOnce(
  model: Model,
  s: State,
  omit: ReadonlySet<RuleName>,
  budget: { left: number },
): boolean {
  const { n, W } = model;
  let changed = false;
  for (let k = 0; k < n; k++) {
    const off = k * W;
    const size = count(s.cand, off, W);
    if (size < 2 || size > PROBE_WIDTH) continue;
    const values: number[] = [];
    forEach(s.cand, off, W, (v) => values.push(v));
    for (const v of values) {
      if (!has(s.cand, off, v)) continue;
      if (count(s.cand, off, W) < 2) break;
      if (budget.left-- <= 0) return changed;
      work.probes++;
      const copyState = cloneState(s);
      fill0(copyState.cand, off, W);
      add(copyState.cand, off, v);
      fixpoint(model, copyState, 3, omit);
      if (hasContradiction(model, copyState)) {
        remove(s.cand, off, v);
        changed = true;
        if (isEmpty(s.cand, off, W)) return true;
      }
    }
  }
  return changed;
}

// --- validation (raw rules, no candidate machinery) -------------------------

export function validate(puzzle: Puzzle, grid: ArrayLike<number>): { ok: boolean; reason?: string } {
  const { w, h } = puzzle;
  const n = w * h;
  const where = new Int32Array(n + 1).fill(-1);
  for (let k = 0; k < n; k++) {
    const v = grid[k];
    if (v < 1 || v > n) return { ok: false, reason: `cell ${k} holds ${v}, outside 1…${n}` };
    if (where[v] >= 0) return { ok: false, reason: `value ${v} appears twice` };
    where[v] = k;
    const g = puzzle.given[k];
    if (g !== NONE && v !== g) return { ok: false, reason: `given at ${k} is ${g}, grid has ${v}` };
  }
  for (let v = 1; v < n; v++) {
    const a = where[v];
    const b = where[v + 1];
    const dr = Math.abs(Math.floor(a / w) - Math.floor(b / w));
    const dc = Math.abs((a % w) - (b % w));
    if (dr + dc !== 1) return { ok: false, reason: `${v} and ${v + 1} are not adjacent` };
  }
  return { ok: true };
}

// --- searching ---------------------------------------------------------------

export interface CountResult {
  count: number;
  nodes: number;
  capped: boolean;
  solutions: Int32Array[];
}

/**
 * Count solutions by propagate-and-branch. Branching is on the *value* with
 * the fewest surviving homes, which grows the path from its most pinched
 * point rather than sweeping cells in scan order.
 */
export function countSolutions(
  model: Model,
  start: State,
  level = 3,
  limit = 2,
  nodeCap = 200000,
  keep = 2,
  rng?: () => number,
): CountResult {
  const { n, N, W } = model;
  const res: CountResult = { count: 0, nodes: 0, capped: false, solutions: [] };
  const rec = (cur: State): void => {
    if (res.count >= limit || res.capped) return;
    if (++res.nodes > nodeCap) {
      res.capped = true;
      return;
    }
    const s = cloneState(cur);
    fixpoint(model, s, Math.min(level, 3));
    if (hasContradiction(model, s)) return;
    if (isSolved(model, s)) {
      const grid = gridOf(model, s);
      if (!validate(model.puzzle, grid).ok) return;
      res.count++;
      if (res.solutions.length < keep) res.solutions.push(grid);
      return;
    }
    let bestV = -1;
    let bestHomes: number[] = [];
    for (let v = 1; v <= N; v++) {
      const homes: number[] = [];
      for (let k = 0; k < n; k++) if (has(s.cand, k * W, v)) homes.push(k);
      if (homes.length < 2) continue;
      if (bestV < 0 || homes.length < bestHomes.length) {
        bestV = v;
        bestHomes = homes;
        if (homes.length === 2) break;
      }
    }
    if (bestV < 0) return;
    if (rng)
      for (let i = bestHomes.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [bestHomes[i], bestHomes[j]] = [bestHomes[j], bestHomes[i]];
      }
    for (const k of bestHomes) {
      const next = cloneState(s);
      fill0(next.cand, k * W, W);
      add(next.cand, k * W, bestV);
      rec(next);
      if (res.count >= limit || res.capped) return;
    }
  };
  rec(start);
  return res;
}

export interface Deduction {
  cell: number;
  value: number;
  rule: RuleName;
}

const stateFromMarks = (model: Model, marks: ArrayLike<number>): State => {
  const s = initialState(model);
  for (let k = 0; k < model.n; k++)
    if (marks[k] !== NONE) {
      fill0(s.cand, k * model.W, model.W);
      add(s.cand, k * model.W, marks[k]);
    }
  return s;
};

/** The first cell the given rule set can pin from a position. */
export function firstDeduction(
  model: Model,
  marks: ArrayLike<number>,
  level: number,
): Deduction | null {
  for (let lv = 0; lv <= level; lv++) {
    const s = stateFromMarks(model, marks);
    fixpoint(model, s, lv);
    if (hasContradiction(model, s)) continue;
    for (let k = 0; k < model.n; k++) {
      if (marks[k] !== NONE) continue;
      const v = single(s.cand, k * model.W, model.W);
      if (v > 0) return { cell: k, value: v, rule: RULE_SETS[lv] };
    }
  }
  return null;
}

/** Complete a partial position (marks[k] === NONE for open cells). */
export function solveFrom(model: Model, marks: ArrayLike<number>): Int32Array | null {
  const s = stateFromMarks(model, marks);
  if (hasContradiction(model, s)) return null;
  return countSolutions(model, s, 3, 1, 400000, 1).solutions[0] ?? null;
}

// --- the second-solution certificate ----------------------------------------
//
// A Numbrix answer is a walk, so the cheapest way to build a *different*
// answer out of one you already have is the classic 2-opt reversal: pick
// two positions i < j on the path whose cells happen to be adjacent in the
// grid, and walk the stretch between them backwards. That needs the edge
// (p[i], p[j]) to exist, the edge (p[i+1], p[j+1]) to exist (or j to be the
// far end of the path, in which case the tail just reverses), and no
// printed number strictly inside the reversed window to change value.
//
// Scanning every (i, j) is O(n²) with O(1) work each — a second solution
// read directly off the answer, with no search at all.

export interface ReverseCertificate {
  /** Path positions (0-based) of the reversed window, inclusive. */
  from: number;
  to: number;
  grid: Int32Array;
}

export function findReverseCertificate(
  puzzle: Puzzle,
  grid: ArrayLike<number>,
): ReverseCertificate | null {
  const { w, h } = puzzle;
  const n = w * h;
  const at = new Int32Array(n + 1);
  for (let k = 0; k < n; k++) at[grid[k]] = k;
  const adjacent = (a: number, b: number): boolean => {
    const dr = Math.abs(Math.floor(a / w) - Math.floor(b / w));
    const dc = Math.abs((a % w) - (b % w));
    return dr + dc === 1;
  };
  // positions are 1-based values; p[v] = cell holding v
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      // reverse values i+2 … j+1 (1-based); cells at[i+2] … at[j+1]
      const anchorA = i === 0 ? -1 : at[i]; // value i, stays put
      const first = at[i + 1];
      const last = at[j + 1];
      const after = j + 2 <= n ? at[j + 2] : -1;
      if (anchorA >= 0 && !adjacent(anchorA, last)) continue;
      if (after >= 0 && !adjacent(after, first)) continue;
      if (anchorA < 0 && after < 0) continue;
      // givens inside the window must land on the same value again
      let ok = true;
      for (let v = i + 1; v <= j + 1 && ok; v++) {
        const cell = at[v];
        const nv = i + 1 + (j + 1) - v;
        if (puzzle.given[cell] !== NONE && nv !== v) ok = false;
      }
      if (!ok) continue;
      const g2 = Int32Array.from(grid);
      for (let v = i + 1; v <= j + 1; v++) g2[at[v]] = i + 1 + (j + 1) - v;
      if (validate(puzzle, g2).ok) {
        let same = true;
        for (let k = 0; k < n; k++)
          if (g2[k] !== grid[k]) {
            same = false;
            break;
          }
        if (!same) return { from: i + 1, to: j + 1, grid: g2 };
      }
    }
  return null;
}

/** The chessboard fact, kept here so the tests can check it directly. */
export const colorOf = (w: number, k: number): number =>
  ((k % w) + Math.floor(k / w)) & 1;
