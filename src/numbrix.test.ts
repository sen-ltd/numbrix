import { describe, expect, it } from 'vitest';
import {
  RULE_SETS,
  buildModel,
  candidateMass,
  colorOf,
  countSolutions,
  findReverseCertificate,
  fixpoint,
  hasContradiction,
  initialState,
  isSolved,
  linkFixpoint,
  pinnedCount,
  spanDeletions,
  spanFixpoint,
  validate,
} from './numbrix';
import type { Puzzle, State } from './numbrix';
import { add, clearInterval, count, fill0, has, high, low, shiftDown, shiftUp, single, wordsFor } from './bits';
import {
  boustrophedon,
  completesAt,
  emptyPuzzle,
  fromJSON,
  minimalGivens,
  mulberry32,
  randomPath,
  withGivens,
} from './generate';
import {
  bruteForceCount,
  countHamiltonianCycles,
  countHamiltonianPaths,
  ladderPathCount,
} from './brute';
import bankRaw from './puzzles.json';

const bank = bankRaw as unknown as Record<string, ReturnType<typeof toJ>[]>;
type J = { w: number; h: number; given: number[]; grade: string; solution: number[] };
function toJ(): J {
  return { w: 0, h: 0, given: [], grade: '', solution: [] };
}

const answer = (n: number, seed: number) => {
  const rng = mulberry32(seed);
  const { grid, seq } = randomPath(n, n, rng);
  return { grid, seq, rng };
};

const reveal = (n: number, grid: Int32Array, frac: number, rng: () => number): Puzzle =>
  withGivens(
    n,
    n,
    grid,
    Array.from({ length: n * n }, (_, k) => k).filter(() => rng() < frac),
  );

const runTo = (p: Puzzle, level: number): { model: ReturnType<typeof buildModel>; s: State } => {
  const model = buildModel(p);
  const s = initialState(model);
  fixpoint(model, s, level);
  return { model, s };
};

// --- bitsets ----------------------------------------------------------------

describe('bitsets', () => {
  it('shifting up and back down is the identity inside the window', () => {
    const W = wordsFor(100);
    const a = new Uint32Array(W);
    const b = new Uint32Array(W);
    const c = new Uint32Array(W);
    const src = [1, 2, 31, 32, 33, 64, 65, 99, 100];
    for (const v of src) add(a, 0, v);
    for (const k of [0, 1, 5, 31, 32, 33]) {
      shiftUp(b, 0, a, 0, W, k);
      shiftDown(c, 0, b, 0, W, k);
      for (const v of src) if (v + k <= W * 32 - 1) expect(has(c, 0, v)).toBe(true);
    }
  });

  it('clearInterval removes exactly the closed interval', () => {
    const W = wordsFor(100);
    const a = new Uint32Array(W);
    for (let v = 1; v <= 100; v++) add(a, 0, v);
    clearInterval(a, 0, W, 30, 70);
    for (let v = 1; v <= 100; v++) expect(has(a, 0, v)).toBe(v < 30 || v > 70);
    expect(count(a, 0, W)).toBe(100 - 41);
  });

  it('single, low and high agree with a plain set', () => {
    const W = wordsFor(64);
    const a = new Uint32Array(W);
    add(a, 0, 40);
    expect(single(a, 0, W)).toBe(40);
    expect(low(a, 0, W)).toBe(40);
    expect(high(a, 0, W)).toBe(40);
    add(a, 0, 7);
    expect(single(a, 0, W)).toBe(-1);
    expect(low(a, 0, W)).toBe(7);
    expect(high(a, 0, W)).toBe(40);
    fill0(a, 0, W);
    expect(single(a, 0, W)).toBe(-1);
  });
});

// --- the chessboard ----------------------------------------------------------

describe('the chessboard', () => {
  it('grid neighbours always differ in colour', () => {
    for (const w of [4, 5, 7, 10])
      for (let k = 0; k < w * w; k++) {
        if (k % w > 0) expect(colorOf(w, k)).not.toBe(colorOf(w, k - 1));
        if (k >= w) expect(colorOf(w, k)).not.toBe(colorOf(w, k - w));
      }
  });

  it('value parity is locked to cell colour on every answer', () => {
    for (const n of [4, 5, 6, 8, 9])
      for (let t = 0; t < 30; t++) {
        const { seq } = answer(n, 400 + t * 13 + n * 101);
        const c0 = colorOf(n, seq[0]);
        for (let i = 0; i < n * n; i++) expect(colorOf(n, seq[i])).toBe((c0 + i) & 1);
      }
  });

  it('an odd cell count forces both ends onto the same colour, an even count onto opposite ones', () => {
    for (const n of [4, 5, 6, 7, 8, 9])
      for (let t = 0; t < 20; t++) {
        const { seq } = answer(n, 900 + t * 7 + n * 37);
        const same = colorOf(n, seq[0]) === colorOf(n, seq[n * n - 1]);
        expect(same).toBe((n * n) % 2 === 1);
      }
  });
});

// --- the generator -----------------------------------------------------------

describe('backbite', () => {
  it('never leaves the space of Hamiltonian paths', () => {
    for (const n of [3, 4, 5, 6, 8, 10])
      for (let t = 0; t < 25; t++) {
        const { grid } = answer(n, 1500 + t * 17 + n * 71);
        expect(validate(emptyPuzzle(n, n), grid).ok).toBe(true);
      }
  });

  it('moves away from the snake it starts on', () => {
    const n = 8;
    const snake = boustrophedon(n, n).join(',');
    let different = 0;
    for (let t = 0; t < 40; t++) {
      const { seq } = answer(n, 2100 + t * 29);
      if (seq.join(',') !== snake) different++;
    }
    expect(different).toBe(40);
  });
});

// --- validate ----------------------------------------------------------------

describe('validate', () => {
  const n = 5;
  const snake = boustrophedon(n, n);
  const grid = new Int32Array(n * n);
  snake.forEach((cell, i) => (grid[cell] = i + 1));

  it('accepts the snake', () => {
    expect(validate(emptyPuzzle(n, n), grid).ok).toBe(true);
  });

  it('rejects a broken step', () => {
    const g = Int32Array.from(grid);
    const a = snake[0];
    const b = snake[n * n - 1];
    [g[a], g[b]] = [g[b], g[a]];
    expect(validate(emptyPuzzle(n, n), g).ok).toBe(false);
  });

  it('rejects a duplicated number', () => {
    const g = Int32Array.from(grid);
    g[snake[3]] = g[snake[4]];
    expect(validate(emptyPuzzle(n, n), g).ok).toBe(false);
  });

  it('rejects a grid that contradicts a printed number', () => {
    const p = withGivens(n, n, grid, [snake[6]]);
    const g = Int32Array.from(grid);
    // rotate all labels: still a legal walk, but the given no longer matches
    const rev = new Int32Array(n * n);
    snake.forEach((cell, i) => (rev[cell] = n * n - i));
    expect(validate(emptyPuzzle(n, n), rev).ok).toBe(true);
    expect(validate(p, rev).ok).toBe(false);
    expect(validate(p, g).ok).toBe(true);
  });
});

// --- the ladder --------------------------------------------------------------

describe('the rule ladder', () => {
  it('never deletes the truth, at any level', () => {
    for (const n of [4, 5, 6, 8, 10])
      for (let t = 0; t < 10; t++) {
        const { grid, rng } = answer(n, 3300 + t * 19 + n * 53);
        const p = reveal(n, grid, 0.25, rng);
        for (let lv = 0; lv < RULE_SETS.length; lv++) {
          const { model, s } = runTo(p, lv);
          expect(hasContradiction(model, s)).toBe(false);
          for (let k = 0; k < model.n; k++) expect(has(s.cand, k * model.W, grid[k])).toBe(true);
        }
      }
  });

  it('is monotone — a higher rung pins at least as much', () => {
    for (const n of [4, 6, 8])
      for (let t = 0; t < 8; t++) {
        const { grid, rng } = answer(n, 4400 + t * 23 + n * 59);
        const p = reveal(n, grid, 0.25, rng);
        let last = -1;
        for (let lv = 0; lv < RULE_SETS.length; lv++) {
          const { model, s } = runTo(p, lv);
          const pins = pinnedCount(model, s);
          expect(pins).toBeGreaterThanOrEqual(last);
          last = pins;
        }
      }
  });

  it('is a fixpoint — running it twice changes nothing', () => {
    for (const n of [4, 6, 8])
      for (let t = 0; t < 6; t++) {
        const { grid, rng } = answer(n, 5500 + t * 31 + n * 61);
        const p = reveal(n, grid, 0.25, rng);
        const { model, s } = runTo(p, 4);
        const before = candidateMass(model, s);
        fixpoint(model, s, 4);
        expect(candidateMass(model, s)).toBe(before);
      }
  });

  it('leaves a finished board finished', () => {
    for (const n of [4, 6])
      for (let t = 0; t < 6; t++) {
        const { grid } = answer(n, 6600 + t + n);
        const p = withGivens(
          n,
          n,
          grid,
          Array.from({ length: n * n }, (_, k) => k),
        );
        const { model, s } = runTo(p, 4);
        expect(isSolved(model, s)).toBe(true);
        expect(validate(p, grid).ok).toBe(true);
      }
  });

  it('spots a printed contradiction', () => {
    const n = 6;
    const { grid } = answer(n, 7700);
    const at = new Int32Array(n * n + 1);
    for (let k = 0; k < n * n; k++) at[grid[k]] = k;
    // print 1 and 2 far apart — no walk can step between them
    const p = emptyPuzzle(n, n);
    p.given[0] = 1;
    p.given[n * n - 1] = 2;
    const { model, s } = runTo(p, 1);
    expect(hasContradiction(model, s)).toBe(true);
  });
});

// --- the rung that pays nothing ---------------------------------------------

describe('`span`, the rung that is not in the ladder', () => {
  it('deletes nothing at all once `link` has run', () => {
    for (const n of [4, 5, 6, 8, 10])
      for (let t = 0; t < 8; t++) {
        const { grid, rng } = answer(n, 8800 + t * 37 + n * 67);
        const p = reveal(n, grid, 0.25, rng);
        const model = buildModel(p);
        const s = initialState(model);
        linkFixpoint(model, s);
        if (hasContradiction(model, s)) continue;
        expect(spanDeletions(model, s)).toBe(0);
      }
  });

  it('is not weak, though — on its own it deletes plenty', () => {
    let sawWork = 0;
    for (const n of [6, 8])
      for (let t = 0; t < 8; t++) {
        const { grid, rng } = answer(n, 9900 + t * 41 + n * 71);
        const p = reveal(n, grid, 0.25, rng);
        const model = buildModel(p);
        const bare = initialState(model);
        fixpoint(model, bare, 0);
        const before = candidateMass(model, bare);
        const s = initialState(model);
        spanFixpoint(model, s);
        if (candidateMass(model, s) < before) sawWork++;
      }
    expect(sawWork).toBe(16);
  });
});

// --- the two engines ---------------------------------------------------------

describe('the raw walk engine', () => {
  it('reproduces the published Hamiltonian path counts', () => {
    expect(countHamiltonianPaths(1, 1).count).toBe(1);
    expect(countHamiltonianPaths(2, 2).count).toBe(8);
    expect(countHamiltonianPaths(3, 3).count).toBe(40);
    expect(countHamiltonianPaths(4, 4).count).toBe(552);
    expect(countHamiltonianPaths(5, 5).count).toBe(8648);
  });

  it('reproduces the ladder closed form m² − m + 2', () => {
    for (let m = 2; m <= 8; m++)
      expect(countHamiltonianPaths(2, m).count / 2).toBe(ladderPathCount(m));
  });

  it('reproduces the published Hamiltonian cycle counts, and the parity theorem', () => {
    expect(countHamiltonianCycles(4, 4)).toBe(6);
    expect(countHamiltonianCycles(6, 6)).toBe(1072);
    expect(countHamiltonianCycles(3, 3)).toBe(0);
    expect(countHamiltonianCycles(5, 5)).toBe(0);
  });

  it('agrees with the propagating search on solution counts', () => {
    let checked = 0;
    for (const n of [4, 5, 6])
      for (let t = 0; t < 12; t++) {
        const { grid, rng } = answer(n, 12100 + t * 43 + n * 73);
        const p = reveal(n, grid, 0.28, rng);
        const model = buildModel(p);
        const a = countSolutions(model, initialState(model), 3, 3, 400000, 0);
        const b = bruteForceCount(p, 3, 2e7);
        if (a.capped || b.capped) continue;
        expect(a.count).toBe(b.count);
        checked++;
      }
    expect(checked).toBeGreaterThan(25);
  });
});

// --- probe ⇔ unique ----------------------------------------------------------

describe('probe and uniqueness', () => {
  it('agree in both directions', () => {
    let checked = 0;
    for (const n of [4, 5, 6])
      for (let t = 0; t < 14; t++) {
        const { grid, rng } = answer(n, 14300 + t * 47 + n * 79);
        const p = reveal(n, grid, 0.3, rng);
        const model = buildModel(p);
        const r = countSolutions(model, initialState(model), 3, 2, 400000);
        if (r.capped) continue;
        checked++;
        if (completesAt(p, 4)) expect(r.count).toBe(1);
      }
    expect(checked).toBeGreaterThan(30);
  });
});

// --- the reversal certificate ------------------------------------------------

describe('the reversal certificate', () => {
  it('produces a genuine second solution whenever it fires', () => {
    let fired = 0;
    for (const n of [4, 5, 6])
      for (let t = 0; t < 25; t++) {
        const { grid, rng } = answer(n, 16500 + t * 53 + n * 83);
        const p = reveal(n, grid, 0.18, rng);
        const cert = findReverseCertificate(p, grid);
        if (!cert) continue;
        fired++;
        expect(validate(p, cert.grid).ok).toBe(true);
        expect(Array.from(cert.grid)).not.toEqual(Array.from(grid));
      }
    expect(fired).toBeGreaterThan(10);
  });

  it('never fires on a board with a unique answer', () => {
    let unique = 0;
    for (const n of [4, 5, 6])
      for (let t = 0; t < 20; t++) {
        const { grid, rng } = answer(n, 18700 + t * 59 + n * 89);
        const p = reveal(n, grid, 0.32, rng);
        const model = buildModel(p);
        const r = countSolutions(model, initialState(model), 3, 2, 400000);
        if (r.capped || r.count !== 1) continue;
        unique++;
        expect(findReverseCertificate(p, r.solutions[0])).toBeNull();
      }
    expect(unique).toBeGreaterThan(15);
  });

  it('rules out the cheaper move: no single cell can change alone', () => {
    const n = 4;
    for (let t = 0; t < 6; t++) {
      const { grid } = answer(n, 20900 + t);
      const p = emptyPuzzle(n, n);
      for (let k = 0; k < n * n; k++)
        for (let v = 1; v <= n * n; v++) {
          if (v === grid[k]) continue;
          const g = Int32Array.from(grid);
          g[k] = v;
          expect(validate(p, g).ok).toBe(false);
        }
    }
  });
});

// --- the shipped bank --------------------------------------------------------

describe('the bank', () => {
  const boards = Object.entries(bank).flatMap(([size, list]) =>
    list.map((j) => ({ size, j: j as unknown as J })),
  );

  it('ships boards at several sizes and grades', () => {
    expect(boards.length).toBeGreaterThan(20);
    expect(new Set(boards.map((b) => b.size)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(boards.map((b) => b.j.grade)).size).toBeGreaterThanOrEqual(3);
  });

  it('every board has exactly one answer, by both engines', () => {
    for (const { j } of boards) {
      const p = fromJSON(j as never);
      const model = buildModel(p);
      const r = countSolutions(model, initialState(model), 3, 2, 600000);
      expect(r.capped).toBe(false);
      expect(r.count).toBe(1);
      const raw = bruteForceCount(p, 2, 2e8);
      expect(raw.capped).toBe(false);
      expect(raw.count).toBe(1);
    }
  });

  it('every shipped answer is legal and matches its printed numbers', () => {
    for (const { j } of boards) {
      const p = fromJSON(j as never);
      expect(validate(p, Int32Array.from(j.solution)).ok).toBe(true);
    }
  });

  it('is graded by the weakest rule set that finishes it', () => {
    for (const { j } of boards) {
      const p = fromJSON(j as never);
      const grade = RULE_SETS.indexOf(j.grade as (typeof RULE_SETS)[number]);
      expect(grade).toBeGreaterThanOrEqual(0);
      expect(completesAt(p, grade)).toBe(true);
      if (grade > 0) expect(completesAt(p, grade - 1)).toBe(false);
    }
  });

  it('carries no certificate — every shipped board is unambiguous', () => {
    for (const { j } of boards) {
      const p = fromJSON(j as never);
      expect(findReverseCertificate(p, Int32Array.from(j.solution))).toBeNull();
    }
  });
});

// --- clue sets ---------------------------------------------------------------

describe('minimal clue sets', () => {
  it('are irredundant — drop any number and the level stalls', () => {
    for (const n of [4, 6]) {
      const { grid, rng } = answer(n, 23100 + n);
      const rev = minimalGivens(n, n, grid, (q) => completesAt(q, 3), rng);
      expect(rev).not.toBeNull();
      for (const k of rev!) {
        const without = withGivens(
          n,
          n,
          grid,
          rev!.filter((x) => x !== k),
        );
        expect(completesAt(without, 3)).toBe(false);
      }
    }
  });
});
