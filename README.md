# Numbrix

**Fill the grid with 1 … n so that consecutive numbers share an edge.** Strip
the labels and the answer is a *Hamiltonian path* of the grid graph — the
numbers only record the order you walked it in.

This is a Numbrix player with five rule sets inside, a raw walk engine that
shares none of the solver's machinery, a generator that samples answers
without ever searching for one, and a measurement harness that makes every
claim below reproducible.

TypeScript, no runtime dependencies.

## Why this puzzle is worth a solver

**One printed number colours the whole board.** Colour the grid like a
chessboard. The walk changes colour at every step, so the colour of the cell
holding *v* is the colour of the cell holding 1 flipped *v−1* times: value
parity and cell colour are locked together, globally. Print one number
anywhere and every other number on the board learns which half of the grid it
lives in. Measured on random 8×8 answers, one clue takes the surviving
cell×number pairs from 100% to 43.0%; a second clue only takes it to 36.9%.

Two corollaries fall out and both were checked exhaustively on 1,400 sampled
answers: value parity ≡ cell colour, always; and the two ends of the walk sit
on the *same* colour when the cell count is odd and on *opposite* colours when
it is even.

## The rule ladder

| rung | what it reads |
| --- | --- |
| `pin` | the bijection — one number per cell, one cell per number |
| `link` | the chain as arc consistency — *v* lives here only if *v−1* and *v+1* can live next door |
| `block` | the pigeonhole — a…b needs b−a+1 distinct cells, read from the numbers and from the cells |
| `edge` | the drawing — every cell has path-degree 2 except the two ends |
| `probe` | assume one candidate, run the sub-ladder, drop it on explosion |

### The rung that is deliberately missing

The obvious second rule is a ruler: |v−u| steps cannot cover more than |v−u|
units of grid distance, so a cell far from every home of *u* loses an interval
of numbers around *u*. It is sound, it is cheap, and it is **provably
worthless after `link`** — the value chain 1—2—…—n is a *path*, arc
consistency on a tree-shaped constraint network is exact, so every candidate
`link` leaves standing takes part in some complete walk, and that walk is
itself the witness for the distance bound.

The code is still in `src/numbrix.ts` as `ruleSpan`, unused by the ladder, so
the claim stays measurable. On 160 random boards it deleted **0 bits** after
`link` — while deleting 2,851 to 196,219 bits after `pin` alone. It is not a
weak rule. It is a redundant one.

## The generator: backbite, not rejection

A Numbrix answer can never fail to exist — a rectangle always has the
boustrophedon path, snaking row by row — but that answer is far too regular to
print, and rejection-sampling random walks until one covers the board is
hopeless past 5×5.

So the generator moves *between* answers instead of drawing one. The
**backbite** move takes a Hamiltonian path, picks one of its two ends, picks a
random grid neighbour *u* of that end, and — if *u* is not already the next
cell along — adds the edge (end, *u*) and deletes the edge that used to enter
*u* from the far side. The result is another Hamiltonian path of the same
grid, always. No rejection, no failure, microseconds per answer.

## The census

The raw walk engine is checked against published combinatorics, not against
itself:

| board | directed Hamiltonian paths | source |
| --- | --- | --- |
| 3×3 | 40 | OEIS A096969 |
| 4×4 | 552 | OEIS A096969 |
| 5×5 | 8,648 | OEIS A096969 |
| 6×6 | 458,696 | OEIS A096969 |
| 2×m | 2(m² − m + 2) | closed form, proved in `src/brute.ts` |

| board | Hamiltonian cycles | source |
| --- | --- | --- |
| 4×4 | 6 | OEIS A003763 |
| 6×6 | 1,072 | OEIS A003763 |
| 3×3, 5×5 | 0 | theorem: a cycle alternates colours, an odd cell count cannot |

## Setup

```sh
npm install
npm run dev        # play it
npm test           # the full suite
npm run generate   # rebuild src/puzzles.json
npm run stats      # rebuild every number quoted above
npm run build      # production bundle
```

## Layout

| path | what it is |
| --- | --- |
| `src/bits.ts` | fixed-width bitsets over 1…n — shifts and interval masks |
| `src/numbrix.ts` | the model, the five rules, the fixpoint, the searching engine, the certificate |
| `src/brute.ts` | the independent walk engine and the census |
| `src/generate.ts` | backbite sampling, minimal clue sets, grading |
| `src/main.ts` | the browser player |
| `tools/generate.mts` | builds the shipped board bank |
| `tools/stats.mts` | every measurement in this README |

## License

MIT

<!-- sen-publish:links -->
## Links

- 🌐 Demo: https://sen.ltd/portfolio/numbrix/
- 📝 記事: https://qiita.com/sen-ltd/items/1dfcd0253ed0055b1981
- 📝 dev.to: https://dev.to/sendotltd/numbrix-one-number-colours-the-whole-board-and-the-ruler-rung-that-provably-pays-nothing-2j4c
<!-- /sen-publish:links -->
