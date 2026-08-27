// Bank generation.
//
//   npm run generate
//
// Draw an answer by backbiting the snake, then buy the target rule level's
// completion by revealing cells: reveal until the level finishes, then take
// back every given it can do without. Grade each board by the weakest level
// that still finishes it, and re-prove uniqueness two ways — the
// propagating search and the raw walk — before shipping.
//
// The `pin` rung gets no bucket, and that is a theorem rather than an
// oversight: with only the bijection to reason from, a cell becomes pinned
// exactly when it is printed or when it is the last unclaimed cell, so the
// weakest grade a shippable board can carry is `link`.

import { writeFileSync } from 'node:fs';
import { RULE_SETS, buildModel, countSolutions, initialState, validate } from '../src/numbrix';
import type { Puzzle } from '../src/numbrix';
import { bruteForceCount } from '../src/brute';
import {
  PuzzleJSON,
  completesAt,
  emptyPuzzle,
  minimalGivens,
  mulberry32,
  randomPath,
  toJSON,
  withGivens,
} from '../src/generate';

const SIZES = [4, 6, 8, 10];
const PER_BUCKET = 4;
const ATTEMPTS = 400;
/** `pin` can only finish a board that is already printed in full. */
const TARGETS = [1, 2, 3, 4];
/** Walk nodes the raw engine may spend confirming one board. */
const RAW_CAP = 1e7;

const gradeOf = (p: Puzzle): number => {
  for (let lv = 0; lv < RULE_SETS.length; lv++) if (completesAt(p, lv)) return lv;
  return -1;
};

const t0 = Date.now();
const stamp = (): string => `[${((Date.now() - t0) / 1000).toFixed(0)}s]`;
const bank: Record<string, PuzzleJSON[]> = {};

for (const n of SIZES) {
  const buckets: PuzzleJSON[][] = RULE_SETS.map(() => []);
  const space = (): boolean => TARGETS.some((t) => buckets[t].length < PER_BUCKET);
  for (let i = 0; i < ATTEMPTS && space(); i++) {
    const rng = mulberry32(0x5eed + n * 131071 + i);
    const { grid } = randomPath(n, n, rng);
    if (!validate(emptyPuzzle(n, n), grid).ok) {
      console.error(`REJECT n=${n} i=${i}: generator produced an illegal answer`);
      continue;
    }
    for (const target of TARGETS) {
      if (!TARGETS.filter((t) => t <= target).some((t) => buckets[t].length < PER_BUCKET)) continue;
      const tStart = Date.now();
      const reveal = minimalGivens(
        n,
        n,
        grid,
        (q) => completesAt(q, target),
        rng,
        (q) => completesAt(q, Math.min(target, 3)),
      );
      if (!reveal) continue;
      const p = withGivens(n, n, grid, reveal);
      const grade = gradeOf(p);
      if (grade < 0 || buckets[grade].length >= PER_BUCKET) continue;
      const m2 = buildModel(p);
      const r = countSolutions(m2, initialState(m2), 3, 2, 600000);
      if (r.capped || r.count !== 1 || !validate(p, r.solutions[0]).ok) {
        console.error(`REJECT n=${n} i=${i}: count=${r.count} capped=${r.capped}`);
        continue;
      }
      // The raw walk has no candidate machinery to lean on, so a board with
      // few printed numbers can cost it a very long search. Capping it and
      // rejecting on the cap keeps the invariant strong: every shipped board
      // was confirmed unique by both engines, cheaply.
      const raw = bruteForceCount(p, 2, RAW_CAP);
      if (raw.capped || raw.count !== 1) {
        console.error(
          `REJECT n=${n} i=${i} target=${RULE_SETS[target]}: raw count=${raw.count} capped=${raw.capped} nodes=${raw.nodes}`,
        );
        continue;
      }
      console.error(
        `${stamp()} n=${n} i=${i} target=${RULE_SETS[target]} → grade=${RULE_SETS[grade]} givens=${reveal.length} rawNodes=${raw.nodes} ${((Date.now() - tStart) / 1000).toFixed(1)}s`,
      );
      buckets[grade].push(toJSON(p, RULE_SETS[grade], grid));
    }
    if (i % 5 === 0)
      console.error(
        `${stamp()} n=${n} i=${i}: ${TARGETS.map((t) => `${RULE_SETS[t]}=${buckets[t].length}`).join(' ')}`,
      );
  }
  bank[String(n)] = buckets.flat();
  console.error(
    `${stamp()} n=${n} done: ${TARGETS.map((t) => `${RULE_SETS[t]}=${buckets[t].length}`).join(' ')}`,
  );
}

writeFileSync(new URL('../src/puzzles.json', import.meta.url), JSON.stringify(bank));
console.error('wrote src/puzzles.json');
