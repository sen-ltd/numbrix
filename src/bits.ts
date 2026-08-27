// Fixed-width bitsets over the value alphabet 1…N.
//
// Numbrix domains are not digits 1…9 — a 10×10 board runs values 1…100, so
// the candidate set of one cell needs a hundred bits, not a machine word.
// Every domain lives in `W = ((N + 1) + 31) >> 5` consecutive words of one
// flat Uint32Array, and bit v of the domain is value v (bit 0 is unused so
// that values read as themselves).
//
// The rules lean on two operations a per-cell integer mask could not give
// cheaply: shifting a whole domain by k (the chain "v ↦ v ± k") and masking
// out an interval of values (the metric rule's "no value within d of u").
// Both are linear in W.

/** Words needed to hold values 0…N. */
export const wordsFor = (n: number): number => ((n + 1) + 31) >> 5;

export const has = (a: Uint32Array, off: number, v: number): boolean =>
  (a[off + (v >> 5)] & (1 << (v & 31))) !== 0;

export const add = (a: Uint32Array, off: number, v: number): void => {
  a[off + (v >> 5)] |= 1 << (v & 31);
};

export const remove = (a: Uint32Array, off: number, v: number): void => {
  a[off + (v >> 5)] &= ~(1 << (v & 31));
};

export const isEmpty = (a: Uint32Array, off: number, W: number): boolean => {
  for (let i = 0; i < W; i++) if (a[off + i] !== 0) return false;
  return true;
};

export function count(a: Uint32Array, off: number, W: number): number {
  let c = 0;
  for (let i = 0; i < W; i++) {
    let x = a[off + i];
    while (x) {
      x &= x - 1;
      c++;
    }
  }
  return c;
}

/** The single value in a singleton domain; −1 when the size is not 1. */
export function single(a: Uint32Array, off: number, W: number): number {
  let found = -1;
  for (let i = 0; i < W; i++) {
    const x = a[off + i];
    if (x === 0) continue;
    if ((x & (x - 1)) !== 0 || found >= 0) return -1;
    found = (i << 5) + (31 - Math.clz32(x));
  }
  return found;
}

/** Lowest / highest value present, or −1. */
export function low(a: Uint32Array, off: number, W: number): number {
  for (let i = 0; i < W; i++) {
    const x = a[off + i];
    if (x !== 0) return (i << 5) + (31 - Math.clz32(x & -x));
  }
  return -1;
}

export function high(a: Uint32Array, off: number, W: number): number {
  for (let i = W - 1; i >= 0; i--) {
    const x = a[off + i];
    if (x !== 0) return (i << 5) + (31 - Math.clz32(x));
  }
  return -1;
}

export function forEach(a: Uint32Array, off: number, W: number, fn: (v: number) => void): void {
  for (let i = 0; i < W; i++) {
    let x = a[off + i];
    while (x) {
      const b = x & -x;
      x ^= b;
      fn((i << 5) + (31 - Math.clz32(b)));
    }
  }
}

/** dst ← src, W words. */
export const copy = (dst: Uint32Array, d: number, src: Uint32Array, s: number, W: number): void => {
  for (let i = 0; i < W; i++) dst[d + i] = src[s + i];
};

export const orInto = (dst: Uint32Array, d: number, src: Uint32Array, s: number, W: number): void => {
  for (let i = 0; i < W; i++) dst[d + i] |= src[s + i];
};

export const andInto = (dst: Uint32Array, d: number, src: Uint32Array, s: number, W: number): void => {
  for (let i = 0; i < W; i++) dst[d + i] &= src[s + i];
};

export const fill0 = (a: Uint32Array, off: number, W: number): void => {
  for (let i = 0; i < W; i++) a[off + i] = 0;
};

export function equal(a: Uint32Array, x: number, b: Uint32Array, y: number, W: number): boolean {
  for (let i = 0; i < W; i++) if (a[x + i] !== b[y + i]) return false;
  return true;
}

/** Any bit shared? */
export function intersects(a: Uint32Array, x: number, b: Uint32Array, y: number, W: number): boolean {
  for (let i = 0; i < W; i++) if ((a[x + i] & b[y + i]) !== 0) return true;
  return false;
}

/**
 * dst ← { v + k : v ∈ src } for k ≥ 0, truncated at the top of the window.
 * This is the chain rule's whole vocabulary: "the cell k steps along this
 * forced run holds a value k larger".
 */
export function shiftUp(
  dst: Uint32Array,
  d: number,
  src: Uint32Array,
  s: number,
  W: number,
  k: number,
): void {
  const wordShift = k >> 5;
  const bitShift = k & 31;
  for (let i = W - 1; i >= 0; i--) {
    const j = i - wordShift;
    let v = 0;
    if (j >= 0) {
      v = src[s + j] << bitShift;
      if (bitShift !== 0 && j > 0) v |= src[s + j - 1] >>> (32 - bitShift);
    }
    dst[d + i] = v;
  }
}

/** dst ← { v − k : v ∈ src, v ≥ k } for k ≥ 0. */
export function shiftDown(
  dst: Uint32Array,
  d: number,
  src: Uint32Array,
  s: number,
  W: number,
  k: number,
): void {
  const wordShift = k >> 5;
  const bitShift = k & 31;
  for (let i = 0; i < W; i++) {
    const j = i + wordShift;
    let v = 0;
    if (j < W) {
      v = src[s + j] >>> bitShift;
      if (bitShift !== 0 && j + 1 < W) v |= src[s + j + 1] << (32 - bitShift);
    }
    dst[d + i] = v;
  }
}

/**
 * Clear every value strictly inside the open interval (u − d, u + d) — the
 * metric rule: a cell d grid-steps away from value u's homes cannot hold a
 * value fewer than d apart from u, because consecutive labels are adjacent
 * cells and the path can never beat the grid distance.
 */
export function clearInterval(
  a: Uint32Array,
  off: number,
  W: number,
  lo: number,
  hi: number,
): void {
  if (hi < lo) return;
  const l = Math.max(0, lo);
  const h = Math.min(W * 32 - 1, hi);
  if (h < l) return;
  const lw = l >> 5;
  const hw = h >> 5;
  if (lw === hw) {
    a[off + lw] &= ~(maskRange(l & 31, h & 31));
    return;
  }
  a[off + lw] &= ~maskRange(l & 31, 31);
  for (let i = lw + 1; i < hw; i++) a[off + i] = 0;
  a[off + hw] &= ~maskRange(0, h & 31);
}

/** Bits lo…hi of a single word, inclusive. */
const maskRange = (lo: number, hi: number): number =>
  (hi === 31 ? -1 : (1 << (hi + 1)) - 1) & ~((1 << lo) - 1);

/** Clear every bit above `n` — values outside the alphabet never exist. */
export const trim = (a: Uint32Array, off: number, W: number, n: number): void =>
  clearInterval(a, off, W, n + 1, W * 32 - 1);
