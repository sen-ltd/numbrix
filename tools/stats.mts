// Measurement.
//
//   npm run stats
//
// Every stream here is unfiltered where it can be: a random Hamiltonian
// path drawn by backbite, a random or adversarial set of printed numbers,
// and nothing conditioned on solvability unless a section says so.
//
// Sections:
//   A  the chessboard — what one printed number is worth, in bits
//   B  what each rule level reaches on a random reveal
//   C  the rung that pays nothing — `span` measured after `link`
//   D  ablation: the full probe ladder minus one rule (reach *and* work)
//   E  adversarial ink vs random ink
//   F  the `pin` wall, and which numbers a minimal clue set prints
//   G  the reversal certificate — second solutions read off the answer
//   H  the external census: Hamiltonian paths, cycles, and the ladder graph
//   I  probe ⇔ unique, re-proved by the raw walk
//   J  backbite: how a Hamiltonian path is sampled without rejection

import {
  RULE_SETS,
  RuleName,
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
  resetWork,
  snapshotWork,
  spanDeletions,
  spanFixpoint,
  validate,
} from '../src/numbrix';
import type { Puzzle } from '../src/numbrix';
import {
  bruteForceCount,
  countHamiltonianCycles,
  countHamiltonianPaths,
  ladderPathCount,
} from '../src/brute';
import {
  boustrophedon,
  completesAt,
  minimalGivens,
  mulberry32,
  randomPath,
  shuffled,
  turnCount,
  withGivens,
} from '../src/generate';

const t0 = Date.now();
const log = (msg: string): void => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${msg}`);
const pct = (num: number, den: number): string =>
  den === 0 ? '—' : `${((100 * num) / den).toFixed(1)}%`;
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const a = xs.slice().sort((p, q) => p - q);
  return a[a.length >> 1];
};

const SIZES = [4, 6, 8, 10];
/**
 * Node budget for a counting search. Boards with few printed numbers can run
 * a propagating search for a very long time on the larger grids, and a run
 * that never finishes measures nothing — so the cap shrinks as the board
 * grows and capped boards are dropped from the sample, never counted.
 */
const CAP = (n: number): number => (n <= 6 ? 300000 : n === 8 ? 120000 : 60000);

const answer = (n: number, seed: number) => {
  const rng = mulberry32(seed);
  const { grid, seq, accepted, attempts } = randomPath(n, n, rng);
  return { grid, seq, accepted, attempts, rng };
};

const randomReveal = (n: number, grid: Int32Array, frac: number, rng: () => number): Puzzle => {
  const cells = Array.from({ length: n * n }, (_, k) => k).filter(() => rng() < frac);
  return withGivens(n, n, grid, cells);
};

const stateAt = (p: Puzzle, level: number) => {
  const model = buildModel(p);
  const s = initialState(model);
  fixpoint(model, s, level);
  return { model, s };
};

const out: string[] = [];
const say = (line: string): void => {
  out.push(line);
  console.log(line);
};

// --- A. the chessboard -------------------------------------------------------

say('\n== A. what one printed number is worth ==');
say('n | givens | mass after pin | mass after link | cells pinned | (mass is surviving cell×value pairs)');
for (const n of SIZES) {
  for (const g of [0, 1, 2, 4, 8]) {
    const massPin: number[] = [];
    const massLink: number[] = [];
    const pins: number[] = [];
    for (let t = 0; t < 40; t++) {
      const { grid, rng } = answer(n, 1000 + t * 31 + n * 7919);
      const cells = shuffled(
        Array.from({ length: n * n }, (_, k) => k),
        rng,
      ).slice(0, g);
      const p = withGivens(n, n, grid, cells);
      const a = stateAt(p, 0);
      massPin.push(candidateMass(a.model, a.s) / (n * n * n * n));
      const b = stateAt(p, 1);
      massLink.push(candidateMass(b.model, b.s) / (n * n * n * n));
      pins.push(pinnedCount(b.model, b.s) / (n * n));
    }
    say(
      `${n}×${n} | ${g} | ${(100 * mean(massPin)).toFixed(1)}% | ${(100 * mean(massLink)).toFixed(1)}% | ${(100 * mean(pins)).toFixed(1)}%`,
    );
  }
}
log('A done');

say('\n-- the chessboard theorem, checked on every sampled answer --');
{
  let paths = 0;
  let parityOk = 0;
  let endsOpposite = 0;
  let endsSame = 0;
  for (const n of [4, 5, 6, 7, 8, 9, 10]) {
    for (let t = 0; t < 200; t++) {
      const rng = mulberry32(77 + t + n * 104729);
      const { seq } = randomPath(n, n, rng);
      paths++;
      const c0 = colorOf(n, seq[0]);
      let ok = true;
      for (let i = 0; i < n * n; i++) if (colorOf(n, seq[i]) !== ((c0 + i) & 1)) ok = false;
      if (ok) parityOk++;
      const cEnd = colorOf(n, seq[n * n - 1]);
      if (cEnd === c0) endsSame++;
      else endsOpposite++;
    }
  }
  say(`answers sampled: ${paths}; value parity ≡ cell colour on ${pct(parityOk, paths)}`);
  say(
    `ends the same colour: ${endsSame} (all odd cell counts), ends opposite: ${endsOpposite} (all even)`,
  );
}
log('A2 done');

// --- B. reach by level -------------------------------------------------------

say('\n== B. what each level reaches on a random reveal ==');
say('n | reveal | ' + RULE_SETS.join(' | ') + ' | (cells pinned; “solved” in brackets)');
for (const n of SIZES) {
  for (const frac of [0.2, 0.3, 0.4]) {
    const cols: string[] = [];
    for (let lv = 0; lv < RULE_SETS.length; lv++) {
      const pins: number[] = [];
      let solved = 0;
      const T = 24;
      for (let t = 0; t < T; t++) {
        const { grid, rng } = answer(n, 3000 + t * 17 + n * 131);
        const p = randomReveal(n, grid, frac, rng);
        const { model, s } = stateAt(p, lv);
        pins.push(pinnedCount(model, s) / (n * n));
        if (isSolved(model, s)) solved++;
      }
      cols.push(`${(100 * mean(pins)).toFixed(1)}% [${pct(solved, T)}]`);
    }
    say(`${n}×${n} | ${(100 * frac).toFixed(0)}% | ${cols.join(' | ')}`);
  }
  log(`B n=${n} done`);
}

// --- C. the rung that pays nothing ------------------------------------------

say('\n== C. `span` measured after `link` ==');
say('n | boards | bits span deletes after link | bits span deletes after pin only | pinned by pin+span | pinned by pin+link');
for (const n of SIZES) {
  let afterLink = 0;
  let afterPin = 0;
  const spanPins: number[] = [];
  const linkPins: number[] = [];
  const T = 40;
  for (let t = 0; t < T; t++) {
    const { grid, rng } = answer(n, 5000 + t * 13 + n * 7);
    const p = randomReveal(n, grid, 0.25, rng);
    const model = buildModel(p);
    // after a link fixpoint
    const a = initialState(model);
    linkFixpoint(model, a);
    if (!hasContradiction(model, a)) {
      afterLink += spanDeletions(model, a);
      linkPins.push(pinnedCount(model, a) / (n * n));
    }
    // after pin alone
    const b = initialState(model);
    fixpoint(model, b, 0);
    if (!hasContradiction(model, b)) afterPin += spanDeletions(model, b);
    // the ladder that never shipped
    const c = initialState(model);
    spanFixpoint(model, c);
    if (!hasContradiction(model, c)) spanPins.push(pinnedCount(model, c) / (n * n));
  }
  say(
    `${n}×${n} | ${T} | ${afterLink} | ${afterPin} | ${(100 * mean(spanPins)).toFixed(1)}% | ${(100 * mean(linkPins)).toFixed(1)}%`,
  );
}
log('C done');

// --- D. ablation -------------------------------------------------------------

say('\n== D. ablation: the full ladder minus one rule ==');
say('n | variant | cells pinned | boards whose fixpoint moved | pin scans | link scans | edge runs | forced edges | probes');
for (const n of [6, 8, 10]) {
  const boards: Puzzle[] = [];
  for (let t = 0; t < 12; t++) {
    const { grid, rng } = answer(n, 8000 + t * 29 + n * 37);
    boards.push(randomReveal(n, grid, 0.25, rng));
  }
  const baseline: number[][] = [];
  for (const variant of ['full', ...RULE_SETS] as const) {
    const omit: ReadonlySet<RuleName> =
      variant === 'full' ? new Set() : new Set([variant as RuleName]);
    resetWork();
    let pins = 0;
    let moved = 0;
    const marks: number[][] = [];
    boards.forEach((p, i) => {
      const model = buildModel(p);
      const s = initialState(model);
      fixpoint(model, s, 4, omit);
      pins += pinnedCount(model, s);
      const sig: number[] = [];
      for (let k = 0; k < model.n; k++) sig.push(candidateMassOf(model, s, k));
      marks.push(sig);
      if (variant !== 'full' && baseline[i] && sig.join(',') !== baseline[i].join(',')) moved++;
    });
    if (variant === 'full') marks.forEach((m, i) => (baseline[i] = m));
    const w = snapshotWork();
    say(
      `${n}×${n} | ${variant === 'full' ? 'full' : '−' + variant} | ${pct(pins, boards.length * n * n)} | ${variant === 'full' ? '—' : `${moved} of ${boards.length}`} | ${w.pinScans} | ${w.linkScans} | ${w.edgeRuns} | ${w.forcedEdges} | ${w.probes}`,
    );
  }
  log(`D n=${n} done`);
}

function candidateMassOf(model: ReturnType<typeof buildModel>, s: ReturnType<typeof initialState>, k: number): number {
  let c = 0;
  for (let i = 0; i < model.W; i++) {
    let x = s.cand[k * model.W + i];
    while (x) {
      x &= x - 1;
      c++;
    }
  }
  return c;
}

// --- E. adversarial ink vs random ink ---------------------------------------

say('\n== E. adversarial ink vs random ink ==');
say('n | level | median minimal givens | as % of cells | random reveal needed for a unique board (median %)');
for (const n of SIZES) {
  for (const target of [1, 2, 3, 4]) {
    const counts: number[] = [];
    const T = target === 4 ? 3 : 10;
    for (let t = 0; t < T; t++) {
      const { grid, rng } = answer(n, 11000 + t * 41 + n * 613);
      const rev = minimalGivens(
        n,
        n,
        grid,
        (q) => completesAt(q, target),
        rng,
        (q) => completesAt(q, Math.min(target, 3)),
      );
      if (rev) counts.push(rev.length);
    }
    let randomNeed = '—';
    if (target === 3) {
      // Uniqueness is monotone in the length of a random reveal prefix, so
      // the shortest unique prefix is a binary search, not a linear scan —
      // which matters, because the *short* prefixes are exactly the ones a
      // counting search cannot finish cheaply.
      const fracs: number[] = [];
      for (let t = 0; t < 10; t++) {
        const { grid, rng } = answer(n, 12000 + t * 43 + n * 811);
        const order = shuffled(
          Array.from({ length: n * n }, (_, k) => k),
          rng,
        );
        const uniqueAt = (len: number): boolean => {
          const p = withGivens(n, n, grid, order.slice(0, len));
          const model = buildModel(p);
          const r = countSolutions(model, initialState(model), 3, 2, CAP(n));
          return !r.capped && r.count === 1;
        };
        let lo = 1;
        let hi = n * n;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (uniqueAt(mid)) hi = mid;
          else lo = mid + 1;
        }
        fracs.push((100 * lo) / (n * n));
      }
      randomNeed = `${median(fracs).toFixed(0)}%`;
    }
    say(
      `${n}×${n} | ${RULE_SETS[target]} | ${median(counts)} | ${pct(median(counts), n * n)} | ${randomNeed}`,
    );
  }
  log(`E n=${n} done`);
}

// --- F. the pin wall, and which numbers get printed --------------------------

say('\n== F. the `pin` wall ==');
{
  const rows: string[] = [];
  for (const n of [4, 6]) {
    const counts: number[] = [];
    for (let t = 0; t < 6; t++) {
      const { grid, rng } = answer(n, 15000 + t + n);
      const rev = minimalGivens(n, n, grid, (q) => completesAt(q, 0), rng);
      if (rev) counts.push(rev.length);
    }
    rows.push(`${n}×${n}: minimal givens for \`pin\` = ${counts.join(', ')} (cells = ${n * n})`);
  }
  rows.forEach(say);
  say('the bijection alone pins a cell only when it is printed or last — so it needs n−1 numbers.');
}
log('F done');

say('\n-- which numbers a minimal `edge`-level clue set chooses to print --');
say('n | boards | prints 1 | prints n | mean |v−u| between clue values in path order | mean clue value spread');
for (const n of SIZES) {
  let has1 = 0;
  let hasN = 0;
  let boards = 0;
  const gaps: number[] = [];
  for (let t = 0; t < 12; t++) {
    const { grid, rng } = answer(n, 17000 + t * 53 + n * 97);
    const rev = minimalGivens(n, n, grid, (q) => completesAt(q, 3), rng);
    if (!rev) continue;
    boards++;
    const vals = rev.map((k) => grid[k]).sort((a, b) => a - b);
    if (vals[0] === 1) has1++;
    if (vals[vals.length - 1] === n * n) hasN++;
    for (let i = 1; i < vals.length; i++) gaps.push(vals[i] - vals[i - 1]);
  }
  say(
    `${n}×${n} | ${boards} | ${pct(has1, boards)} | ${pct(hasN, boards)} | ${mean(gaps).toFixed(1)} | ${(n * n / Math.max(1, mean(gaps))).toFixed(1)} clues`,
  );
  log(`F2 n=${n} done`);
}

// --- G. the reversal certificate ---------------------------------------------

say('\n== G. the reversal certificate ==');
say('n | ambiguous boards | explained by one 2-opt reversal | false alarms on unique boards');
for (const n of SIZES) {
  let ambiguous = 0;
  let explained = 0;
  let unique = 0;
  let falseAlarm = 0;
  for (let t = 0; t < 200 && ambiguous < 60; t++) {
    const { grid, rng } = answer(n, 21000 + t * 59 + n * 1013);
    const p = randomReveal(n, grid, n <= 6 ? 0.25 : 0.16, rng);
    const model = buildModel(p);
    const r = countSolutions(model, initialState(model), 3, 2, CAP(n), 2);
    if (r.capped) continue;
    if (r.count === 1) {
      unique++;
      if (findReverseCertificate(p, r.solutions[0])) falseAlarm++;
      continue;
    }
    if (r.count < 2) continue;
    ambiguous++;
    const cert = findReverseCertificate(p, r.solutions[0]);
    if (cert && validate(p, cert.grid).ok) explained++;
  }
  say(`${n}×${n} | ${ambiguous} | ${pct(explained, ambiguous)} | ${falseAlarm} of ${unique}`);
  log(`G n=${n} done`);
}

// --- H. the external census --------------------------------------------------

say('\n== H. the external census ==');
say('the raw walk engine against published combinatorics — no rule ladder involved');
say('board | directed Hamiltonian paths (engine) | published | ladder closed form m²−m+2');
{
  const squares: [number, number, number][] = [
    [1, 1, 1],
    [2, 2, 8],
    [3, 3, 40],
    [4, 4, 552],
    [5, 5, 8648],
    [6, 6, 458696],
  ];
  for (const [w, h, known] of squares) {
    const r = countHamiltonianPaths(w, h);
    say(`${w}×${h} | ${r.count.toLocaleString('en-US')} | ${known.toLocaleString('en-US')} | —`);
    if (r.count !== known) say(`  MISMATCH at ${w}×${h}`);
  }
  for (let m = 2; m <= 8; m++) {
    const r = countHamiltonianPaths(2, m);
    const closed = ladderPathCount(m);
    say(`2×${m} | ${r.count} directed = ${r.count / 2} undirected | — | ${closed}`);
    if (r.count / 2 !== closed) say(`  MISMATCH at 2×${m}`);
  }
  say('board | Hamiltonian cycles (engine) | published / theorem');
  say(`4×4 | ${countHamiltonianCycles(4, 4)} | 6`);
  say(`6×6 | ${countHamiltonianCycles(6, 6)} | 1072`);
  say(`3×3 | ${countHamiltonianCycles(3, 3)} | 0 (odd cell count — a theorem)`);
  say(`5×5 | ${countHamiltonianCycles(5, 5)} | 0 (odd cell count — a theorem)`);
}
log('H done');

// --- I. probe ⇔ unique -------------------------------------------------------

say('\n== I. probe ⇔ unique ==');
say('n | boards | probe finishes & unique | probe stalls & ambiguous | disagreements | raw-walk agreement');
for (const n of SIZES) {
  let both = 0;
  let neither = 0;
  let disagree = 0;
  let boards = 0;
  let rawAgree = 0;
  for (let t = 0; t < 40; t++) {
    const { grid, rng } = answer(n, 26000 + t * 61 + n * 1201);
    const p = randomReveal(n, grid, n <= 6 ? 0.3 : 0.22, rng);
    const model = buildModel(p);
    const r = countSolutions(model, initialState(model), 3, 2, CAP(n));
    if (r.capped) continue;
    boards++;
    const solves = completesAt(p, 4);
    const uniq = r.count === 1;
    if (solves && uniq) both++;
    else if (!solves && !uniq) neither++;
    else disagree++;
    const raw = bruteForceCount(p, 2, 2e7);
    if (!raw.capped && (raw.count === 1) === uniq) rawAgree++;
  }
  say(`${n}×${n} | ${boards} | ${both} | ${neither} | ${disagree} | ${rawAgree}/${boards}`);
  log(`I n=${n} done`);
}

// --- J. backbite -------------------------------------------------------------

say('\n== J. backbite: sampling a Hamiltonian path without rejection ==');
say('n | mix (moves per cell) | accepted moves | turns in the answer (snake = 2(n−1)) | distinct answers in 200 draws');
for (const n of SIZES) {
  for (const mix of [0, 1, 4, 16, 60]) {
    const turns: number[] = [];
    let accepted = 0;
    let attempts = 0;
    const seen = new Set<string>();
    for (let t = 0; t < 200; t++) {
      const rng = mulberry32(31000 + t * 67 + n * 1409 + mix * 7);
      const r = randomPath(n, n, rng, mix);
      accepted += r.accepted;
      attempts += r.attempts;
      turns.push(turnCount(n, r.seq, n * n));
      seen.add(r.seq.join(','));
    }
    const snake = boustrophedon(n, n);
    say(
      `${n}×${n} | ${mix} | ${pct(accepted, attempts)} | ${mean(turns).toFixed(1)} (snake ${turnCount(n, snake, n * n)}) | ${seen.size}`,
    );
  }
  log(`J n=${n} done`);
}

say(`\ntotal ${((Date.now() - t0) / 1000).toFixed(0)}s`);
