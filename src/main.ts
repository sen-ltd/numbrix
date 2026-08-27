import {
  Model,
  NONE,
  RULE_SETS,
  buildModel,
  candidateMass,
  colorOf,
  firstDeduction,
  fixpoint,
  initialState,
  pinnedCount,
  solveFrom,
  validate,
} from './numbrix';
import type { Puzzle } from './numbrix';
import { PuzzleJSON, fromJSON } from './generate';
import bankRaw from './puzzles.json';

const bank = bankRaw as unknown as Record<string, PuzzleJSON[]>;

const boardEl = document.getElementById('board') as HTMLDivElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;
const sizeEl = document.getElementById('size') as HTMLSelectElement;
const rulesEl = document.getElementById('rules') as HTMLSelectElement;
const newEl = document.getElementById('new') as HTMLButtonElement;
const hintEl = document.getElementById('hint') as HTMLButtonElement;
const solveEl = document.getElementById('solve') as HTMLButtonElement;
const clearEl = document.getElementById('clear') as HTMLButtonElement;

let puzzle: Puzzle;
let model: Model;
let json: PuzzleJSON;
/** NONE = untouched, else a value 1…n. */
let marks: Int32Array;
let selected = -1;
/** Digits typed since the selection last moved, so 1 → 12 → 123 works. */
let typing = '';
const cursor: Record<string, number> = {};

const levelOf = (): number => RULE_SETS.indexOf(rulesEl.value as (typeof RULE_SETS)[number]);

const poolOf = (size: string, grade: string): PuzzleJSON[] =>
  (bank[size] ?? []).filter((b) => b.grade === grade);

/** Not every size fills every grade bucket — grey out what the bank lacks. */
function syncRuleOptions(): void {
  let fallback = '';
  for (const opt of rulesEl.options) {
    const available = poolOf(sizeEl.value, opt.value).length > 0;
    opt.disabled = !available;
    if (available && !fallback) fallback = opt.value;
  }
  if (poolOf(sizeEl.value, rulesEl.value).length === 0 && fallback) rulesEl.value = fallback;
}

/** What each rung leaves standing on this board — measured, once per board. */
let ladderRows: { rule: string; mass: number; pinned: number }[] = [];

function measureLadder(): void {
  ladderRows = [];
  for (let lv = 0; lv < RULE_SETS.length; lv++) {
    const s = initialState(model);
    fixpoint(model, s, lv);
    ladderRows.push({
      rule: RULE_SETS[lv],
      mass: candidateMass(model, s),
      pinned: pinnedCount(model, s),
    });
  }
}

function newBoard(): void {
  syncRuleOptions();
  const key = `${sizeEl.value}:${rulesEl.value}`;
  const pool = poolOf(sizeEl.value, rulesEl.value);
  const i = (cursor[key] = ((cursor[key] ?? -1) + 1) % pool.length);
  json = pool[i];
  puzzle = fromJSON(json);
  model = buildModel(puzzle);
  marks = new Int32Array(puzzle.w * puzzle.h).fill(NONE);
  for (let k = 0; k < marks.length; k++) if (puzzle.given[k] !== NONE) marks[k] = puzzle.given[k];
  selected = -1;
  typing = '';
  measureLadder();
  const givens = Array.from(puzzle.given).filter((g) => g !== NONE).length;
  render(
    `${puzzle.w}×${puzzle.h}, ${json.grade} grade — board ${i + 1} of ${pool.length}, ` +
      `${givens} number${givens === 1 ? '' : 's'} printed out of ${model.n}.`,
  );
}

/**
 * Violations that are *already certain* — nothing here depends on what the
 * empty cells become. Two cells holding the same number; two consecutive
 * numbers that are not neighbours; and a chessboard clash, which is just as
 * definite: the path changes colour every step, so two placed numbers whose
 * difference is even must share a colour, and whose difference is odd must
 * not.
 */
function broken(): Set<number> {
  const { w } = puzzle;
  const n = model.n;
  const bad = new Set<number>();
  const at = new Map<number, number>();
  for (let k = 0; k < n; k++) {
    const v = marks[k];
    if (v === NONE) continue;
    if (v < 1 || v > n) {
      bad.add(k);
      continue;
    }
    const prev = at.get(v);
    if (prev !== undefined) {
      bad.add(k);
      bad.add(prev);
    } else at.set(v, k);
  }
  const adjacent = (a: number, b: number): boolean =>
    Math.abs(Math.floor(a / w) - Math.floor(b / w)) + Math.abs((a % w) - (b % w)) === 1;
  for (const [v, k] of at) {
    const nb = at.get(v + 1);
    if (nb !== undefined && !adjacent(k, nb)) {
      bad.add(k);
      bad.add(nb);
    }
  }
  const entries = Array.from(at.entries());
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++) {
      const [v1, k1] = entries[i];
      const [v2, k2] = entries[j];
      const sameColour = colorOf(w, k1) === colorOf(w, k2);
      if (sameColour !== ((v1 - v2) % 2 === 0)) {
        bad.add(k1);
        bad.add(k2);
      }
    }
  return bad;
}

/** The live note: what the printed numbers have already deleted. */
function colourNote(): void {
  const el = document.getElementById('colournote');
  if (!el) return;
  const total = model.n * model.N;
  const rows = ladderRows
    .map(
      (r) =>
        `<tr><td><code>${r.rule}</code></td><td>${r.mass.toLocaleString('en-US')}</td><td>${((100 * r.mass) / total).toFixed(1)}%</td><td>${r.pinned} of ${model.n}</td></tr>`,
    )
    .join('');
  let anchor = '';
  let lowest = -1;
  let lowestCell = -1;
  for (let k = 0; k < model.n; k++) {
    const g = puzzle.given[k];
    if (g !== NONE && (lowest < 0 || g < lowest)) {
      lowest = g;
      lowestCell = k;
    }
  }
  if (lowest > 0) {
    const dark = colorOf(puzzle.w, lowestCell) === 0;
    const parity = lowest % 2 === 0 ? 'even' : 'odd';
    const other = lowest % 2 === 0 ? 'odd' : 'even';
    anchor =
      `<p class="cap">This board prints <span class="anchor">${lowest}</span> on a ` +
      `<span class="anchor">${dark ? 'dark' : 'light'}</span> cell, so every ${parity} number ` +
      `on the board is ${dark ? 'dark' : 'light'} and every ${other} number is ` +
      `${dark ? 'light' : 'dark'}. That single fact is half of the ${total.toLocaleString('en-US')} ` +
      `cell×number pairs the empty grid allows.</p>`;
  }
  el.innerHTML =
    `<table><tr><th>rule set</th><th>surviving cell×number pairs</th><th>of the empty grid</th><th>cells pinned</th></tr>${rows}</table>` +
    anchor;
}

function render(message?: string): void {
  const { w, h } = puzzle;
  const n = model.n;
  const U = w >= 10 ? 50 : w >= 8 ? 56 : 64;
  const pad = U * 0.18;
  const W = w * U + 2 * pad;
  const H = h * U + 2 * pad;
  const bad = broken();
  const cx = (k: number): number => pad + (k % w) * U + U / 2;
  const cy = (k: number): number => pad + Math.floor(k / w) * U + U / 2;
  const parts: string[] = [];
  parts.push(`<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">`);

  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = r * w + c;
      const given = puzzle.given[k] !== NONE;
      const cls =
        'cell ' +
        (colorOf(w, k) === 0 ? 'dark' : 'light') +
        (given ? ' fixed' : '') +
        (k === selected ? ' sel' : '') +
        (bad.has(k) ? ' broken' : '');
      parts.push(
        `<rect class="${cls}" data-k="${k}" x="${pad + c * U}" y="${pad + r * U}" width="${U}" height="${U}" />`,
      );
    }

  // the path so far: a segment wherever v and v+1 are both placed and touch
  const at = new Map<number, number>();
  for (let k = 0; k < n; k++) if (marks[k] !== NONE) at.set(marks[k], k);
  for (let v = 1; v < n; v++) {
    const a = at.get(v);
    const b = at.get(v + 1);
    if (a === undefined || b === undefined) continue;
    if (Math.abs(Math.floor(a / w) - Math.floor(b / w)) + Math.abs((a % w) - (b % w)) !== 1)
      continue;
    const givenPair = puzzle.given[a] !== NONE && puzzle.given[b] !== NONE;
    // Stop short of both cell centres so the connector lives in the gutter
    // between the two numbers instead of running underneath them.
    const gap = U * 0.3;
    const dx = Math.sign(cx(b) - cx(a)) * gap;
    const dy = Math.sign(cy(b) - cy(a)) * gap;
    parts.push(
      `<line class="path${givenPair ? ' given' : ''}" x1="${cx(a) + dx}" y1="${cy(a) + dy}" x2="${cx(b) - dx}" y2="${cy(b) - dy}" />`,
    );
  }

  for (let k = 0; k < n; k++) {
    const v = marks[k];
    if (v === NONE) continue;
    const given = puzzle.given[k] !== NONE;
    const scls = 'sym' + (given ? ' given' : '') + (bad.has(k) ? ' wrong' : '');
    const digits = String(v).length;
    const size = U * (digits >= 3 ? 0.32 : digits === 2 ? 0.4 : 0.46);
    parts.push(
      `<text class="${scls}" x="${cx(k)}" y="${cy(k)}" font-size="${size}" text-anchor="middle" dominant-baseline="central">${v}</text>`,
    );
  }
  parts.push(`<rect class="frame" x="${pad}" y="${pad}" width="${w * U}" height="${h * U}" />`);
  parts.push('</svg>');
  boardEl.innerHTML = parts.join('');

  const complete = Array.from(marks).every((v) => v !== NONE);
  const done = complete && validate(puzzle, marks).ok;
  boardEl.classList.toggle('solved', done);
  let placed = 0;
  for (const m of marks) if (m !== NONE) placed++;
  colourNote();
  statusEl.textContent = done
    ? 'Solved! One walk, every cell once, every step to a neighbour.'
    : (message ? `${message} ` : '') +
      `${placed} of ${n} cells filled` +
      (bad.size ? ' — something red needs fixing.' : '.');
}

function setCell(k: number, v: number): void {
  if (puzzle.given[k] !== NONE) return;
  marks[k] = v;
  render();
}

boardEl.addEventListener('click', (e) => {
  const t = (e.target as Element).closest('[data-k]');
  if (!t) return;
  selected = Number(t.getAttribute('data-k'));
  typing = '';
  render();
});

window.addEventListener('keydown', (e) => {
  if (selected < 0) return;
  const { w, h } = puzzle;
  const n = model.n;
  if (/^[0-9]$/.test(e.key)) {
    let next = typing + e.key;
    if (Number(next) > n || Number(next) === 0) next = e.key;
    if (Number(next) === 0) return;
    typing = next;
    setCell(selected, Number(next));
    e.preventDefault();
  } else if (e.key === 'Backspace' || e.key === 'Delete') {
    typing = '';
    setCell(selected, NONE);
    e.preventDefault();
  } else if (e.key === 'Escape' || e.key === 'Enter') {
    typing = '';
    e.preventDefault();
  } else if (e.key.startsWith('Arrow')) {
    const r = Math.floor(selected / w);
    const c = selected % w;
    const dr = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const dc = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    selected = Math.min(h - 1, Math.max(0, r + dr)) * w + Math.min(w - 1, Math.max(0, c + dc));
    typing = '';
    e.preventDefault();
    render();
  }
});

hintEl.addEventListener('click', () => {
  const bad = broken();
  if (bad.size > 0) {
    render('Fix the red parts first — no rule reasons from a broken position.');
    return;
  }
  const d = firstDeduction(model, marks, levelOf());
  if (!d) {
    render(`Nothing more at the ${rulesEl.value} level.`);
    return;
  }
  marks[d.cell] = d.value;
  typing = '';
  const where = `(${Math.floor(d.cell / puzzle.w) + 1},${(d.cell % puzzle.w) + 1})`;
  render(`${d.rule} proves ${where} is ${d.value}.`);
});

solveEl.addEventListener('click', () => {
  let grid: Int32Array | null = null;
  if (json.solution && json.solution.length === marks.length) {
    grid = Int32Array.from(json.solution);
    for (let k = 0; k < marks.length; k++)
      if (marks[k] !== NONE && marks[k] !== grid[k]) {
        grid = null;
        break;
      }
  }
  if (!grid) grid = solveFrom(model, marks);
  if (!grid) grid = solveFrom(model, new Int32Array(marks.length).fill(NONE));
  if (!grid) {
    render('No solution from here.');
    return;
  }
  for (let k = 0; k < marks.length; k++) marks[k] = grid[k];
  typing = '';
  render();
});

clearEl.addEventListener('click', () => {
  marks = new Int32Array(puzzle.w * puzzle.h).fill(NONE);
  for (let k = 0; k < marks.length; k++) if (puzzle.given[k] !== NONE) marks[k] = puzzle.given[k];
  selected = -1;
  typing = '';
  render();
});

newEl.addEventListener('click', newBoard);
sizeEl.addEventListener('change', newBoard);
rulesEl.addEventListener('change', newBoard);

newBoard();
