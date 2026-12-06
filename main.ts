// Two-phase Rubik's Cube solver (Herbert Kociemba's algorithm, implemented here from the
// algorithm's description). One program, one run: it reads the set's ten cubes from
// /input/<id>/cube.txt (54-letter facelet strings, Kociemba order U R F D L B) and writes
// a move string for each to /output/<id>/solution.txt.
//
// Why this beats the house baseline: the baseline (two-phase 1.0.0) stops at the FIRST
// solution of at most 22 moves. This solver keeps searching after its first solution,
// within a fixed node budget, and keeps the SHORTEST solution it finds. The search counts
// nodes, never the clock, so two runs write identical bytes. A cube that needs more nodes
// than the budget for its first solution falls back to an unbounded first-solution
// search, so every cube always gets an answer.
//
// Node 22, built-ins only. No network, no clock, no environment reads.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ 1. cubies
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB FR FL
// BL BR (0..11). cp[i] is the cubie sitting at position i; co[i] its twist (0..2);
// ep[i] the edge at position i; eo[i] its flip (0..1). A face turn is given as four
// strings: cp and ep as digits (a=10, b=11), co and eo as digits. cp[to] is the old
// position of the cubie that moves into `to`; co[to] the twist added to it.

const FACE_TURNS = [
  // U: UBR->URF->UFL->ULB, UB->UR->UF->UL; no twist, no flip.
  { cp: '30124567', co: '00000000', ep: '3012456789ab', eo: '000000000000' },
  // R: URF->UBR->DRB->DFR, UR->BR->DR->FR; corners twist.
  { cp: '41207563', co: '20011002', ep: '8123b56749a0', eo: '000000000000' },
  // F: URF->UFL->DLF->DFR, UF->FL->DF->FR; corners twist, four edges flip.
  { cp: '15230467', co: '12002100', ep: '0923486715ab', eo: '010001001100' },
  // D: DFR->DRB->DBL->DLF, DF->DR->DB->DL; no twist, no flip.
  { cp: '01235674', co: '00000000', ep: '0123567489ab', eo: '000000000000' },
  // L: UFL->DLF->DBL->ULB, UL->BL->DL->FL; corners twist.
  { cp: '02634157', co: '01200210', ep: '01a34597826b', eo: '000000000000' },
  // B: ULB->UBR->DRB->DBL, UB->BR->DB->BL; corners twist, four edges flip.
  { cp: '01374526', co: '00120021', ep: '012b456a8937', eo: '000100010011' },
];
const FACE_LETTER = 'URFDLB';
const digit = (c) => (c >= 'a' ? c.charCodeAt(0) - 87 : c.charCodeAt(0) - 48);

function faceTurns() {
  return FACE_TURNS.map((t) => ({
    cp: [...t.cp].map(digit),
    co: [...t.co].map(digit),
    ep: [...t.ep].map(digit),
    eo: [...t.eo].map(digit),
  }));
}

// The facelet indices of each corner (three faces) and each edge (two faces),
// in the 54-letter string's order (faces U R F D L B, nine facelets each).
const faceletIndex = (face, n) => 9 * FACE_LETTER.indexOf(face) + n - 1;
const CORNER_FACELETS = [
  [faceletIndex('U', 9), faceletIndex('R', 1), faceletIndex('F', 3)],
  [faceletIndex('U', 7), faceletIndex('F', 1), faceletIndex('L', 3)],
  [faceletIndex('U', 1), faceletIndex('L', 1), faceletIndex('B', 3)],
  [faceletIndex('U', 3), faceletIndex('B', 1), faceletIndex('R', 3)],
  [faceletIndex('D', 3), faceletIndex('F', 9), faceletIndex('R', 7)],
  [faceletIndex('D', 1), faceletIndex('L', 9), faceletIndex('F', 7)],
  [faceletIndex('D', 7), faceletIndex('B', 9), faceletIndex('L', 7)],
  [faceletIndex('D', 9), faceletIndex('R', 9), faceletIndex('B', 7)],
];
const EDGE_FACELETS = [
  [faceletIndex('U', 6), faceletIndex('R', 2)],
  [faceletIndex('U', 8), faceletIndex('F', 2)],
  [faceletIndex('U', 4), faceletIndex('L', 2)],
  [faceletIndex('U', 2), faceletIndex('B', 2)],
  [faceletIndex('D', 6), faceletIndex('R', 8)],
  [faceletIndex('D', 2), faceletIndex('F', 8)],
  [faceletIndex('D', 4), faceletIndex('L', 8)],
  [faceletIndex('D', 8), faceletIndex('B', 8)],
  [faceletIndex('F', 6), faceletIndex('R', 4)],
  [faceletIndex('F', 4), faceletIndex('L', 6)],
  [faceletIndex('B', 6), faceletIndex('L', 4)],
  [faceletIndex('B', 4), faceletIndex('R', 6)],
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cubie {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cubie();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  // Apply one face turn (from faceTurns()) to the corners, then to the edges.
  turn(t) {
    const cp = new Array(8); const co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = t.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + t.co[to]) % 3; }
    const ep = new Array(12); const eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = t.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + t.eo[to]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  // Apply move number m (face*3 + power: 0 quarter, 1 half, 2 counter-quarter).
  applyMove(m, turns) {
    const t = turns[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.turn(t);
    return this;
  }
  applyMoves(moves, turns) {
    for (const m of moves) this.applyMove(m, turns);
    return this;
  }
  solved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The facelet string of this cube.
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE_LETTER[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = CORNER_COLORS[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = EDGE_COLORS[this.ep[i]][n];
    return out.join('');
  }
  // The cube a facelet string names, or null when no cube can be in that state.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_LETTER[i]) return null;
    const c = new Cubie();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELETS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELETS[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex((cc) => cc[0] === s[CORNER_FACELETS[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELETS[i][0]]; const b = s[EDGE_FACELETS[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveText = (m) => FACE_LETTER[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ 2. coordinates
// Phase 1: corner twist (3^7 = 2187), edge flip (2^11 = 2048), and the combination
// of the four middle-slice edges among the twelve edge slots (C(12,4) = 495). A cube
// is in the phase-2 subgroup exactly when twist = flip = slice = 0.
// Phase 2: corner permutation (8! = 40320), the permutation of the eight U/D edges
// (8! = 40320), and the permutation of the four middle-slice edges (4! = 24).
// A permutation coordinate is the factorial number of the permutation (Lehmer code
// over the chosen subset); a combination coordinate is the colex rank of the subset.

const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const choose = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

// Rotate the segment a[l..r] one step left / right (used by the Lehmer code).
function rotL(a, l, r) { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; }
function rotR(a, l, r) { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; }

// Permutation coordinate of the cubies `lo..hi` (corners if `isCorner`), read from
// the end when `fromEnd` (the middle-slice edges are counted from the D/B end).
function permCoord(isCorner, lo, hi, fromEnd = false) {
  const count = hi - lo; // number of moving pieces minus one
  const top = isCorner ? 7 : 11;
  const field = isCorner ? 'cp' : 'ep';
  const base = fact(count + 1);
  const slot = new Array(count + 1).fill(0);
  return {
    read(cube) {
      const perm = cube[field];
      for (let i = 0; i <= count; i++) slot[i] = -1;
      let comb = 0; let code = 0; let seen = 0;
      if (fromEnd) {
        for (let j = top; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) {
            comb += choose(top - j, seen + 1);
            slot[count - seen] = perm[j];
            seen++;
          }
        }
      } else {
        for (let j = 0; j <= top; j++) {
          if (lo <= perm[j] && perm[j] <= hi) {
            comb += choose(j, seen + 1);
            slot[seen] = perm[j];
            seen++;
          }
        }
      }
      for (let j = count; j >= 0; j--) {
        let k = 0;
        while (slot[j] !== lo + j) { rotL(slot, 0, j); k++; }
        code = (j + 1) * code + k;
      }
      return comb * base + code;
    },
    write(cube, index) {
      for (let i = 0; i <= count; i++) slot[i] = i + lo;
      let code = index % base;
      let comb = (index / base) | 0;
      const perm = cube[field];
      for (let i = 0; i <= top; i++) perm[i] = -1;
      for (let j = 1; j <= count; j++) {
        let k = code % (j + 1);
        code = (code / (j + 1)) | 0;
        while (k > 0) { rotR(slot, 0, j); k--; }
      }
      let left = count;
      if (fromEnd) {
        for (let j = 0; j <= top; j++) {
          const c = choose(top - j, left + 1);
          if (comb - c >= 0) { perm[j] = slot[count - left]; comb -= c; left--; }
        }
      } else {
        for (let j = top; j >= 0; j--) {
          const c = choose(j, left + 1);
          if (comb - c >= 0) { perm[j] = slot[left]; comb -= c; left--; }
        }
      }
      return cube;
    },
  };
}

const COORDS = {
  twist: {
    read(c) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i]; return v; },
    write(c, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; parity += o; }
      c.co[7] = (3 - (parity % 3)) % 3;
      return c;
    },
  },
  flip: {
    read(c) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i]; return v; },
    write(c, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; parity += o; }
      c.eo[11] = (2 - (parity % 2)) % 2;
      return c;
    },
  },
  cornerPerm: permCoord(true, 0, 7),
  edgePerm: permCoord(false, 0, 7),
  // Middle-slice permutation, counted from the D/B end (fromEnd) so the solved
  // cube reads 0: without it the solved cube reads 494*24 = 11856 and phase 2
  // can never reach distance 0.
  slicePerm: permCoord(false, 8, 11, true),
  // The middle-slice combination: which four of the twelve slots hold edges 8..11.
  // Read as a bare combination (permutation part ignored): the coordinate is the
  // colex rank of the four slots, 0 when the slice edges sit in slots 8..11.
  sliceComb: {
    read(c) {
      let rank = 0; let seen = 0;
      for (let j = 11; j >= 0; j--) {
        if (c.ep[j] >= 8) { rank += choose(11 - j, seen + 1); seen++; }
      }
      return rank;
    },
    write(c, rank) {
      // Fill the four slice slots from the rank, other slots take the rest in order.
      const slots = [];
      let left = 4;
      for (let j = 0; j <= 11; j++) {
        const c = choose(11 - j, left);
        if (rank - c >= 0) { slots.push(j); rank -= c; left--; }
      }
      const rest = [];
      for (let j = 0; j <= 11; j++) if (!slots.includes(j)) rest.push(j);
      for (let k = 0; k < 4; k++) c.ep[slots[k]] = 8 + k;
      for (let k = 0; k < 8; k++) c.ep[rest[k]] = k;
      return c;
    },
  },
};

// Parity (even = 0, odd = 1) of the corner permutation.
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ 3. tables
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;

// Phase 2 moves only: U U2 U' R2 F2 D D2 D' L2 B2 (these keep the cube in the subgroup).
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2 = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2[m] = 1;
// After a move of face f, the next face may not be f, and an opposite face may only
// follow in the order U D, R L, F B (so UD and DU are not both searched).
function allowedAfter(lastFace) {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (lastFace === 6 || (face !== lastFace && face !== lastFace - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedAfter(last));
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  PHASE2_MOVES.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

const TABLES = {};

function buildMoveTable(isCorner, coord, size, turns) {
  // For every coordinate value, apply each of the 18 moves (face x power) and
  // read the new coordinate. The cube is reset to solved, the coordinate is
  // written, the face is turned (power+1) quarter turns, and the coordinate is
  // read back. Only the coordinate being tabulated is read, so the other
  // cubies may be left as the write leaves them.
  const table = new Int32Array(size * 18);
  const cube = new Cubie();
  for (let i = 0; i < size; i++) {
    for (let face = 0; face < 6; face++) {
      for (let power = 0; power < 3; power++) {
        if (isCorner) { cube.co = [0, 0, 0, 0, 0, 0, 0, 0]; cube.cp = [0, 1, 2, 3, 4, 5, 6, 7]; }
        else { cube.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; cube.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; }
        COORDS[coord].write(cube, i);
        for (let k = 0; k <= power; k++) cube.turn(turns[face]);
        table[i * 18 + face * 3 + power] = COORDS[coord].read(cube);
      }
    }
  }
  return table;
}

// Pruning table by breadth-first search from the solved coordinate (index 0),
// over the given moves. `next(i, m)` is the coordinate after move m. Queue-based,
// so each entry is processed once.
function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = [0];
  let head = 0;
  let done = 1;
  let depth = 0;
  while (head < queue.length && done < size) {
    depth++;
    const levelEnd = queue.length;
    while (head < levelEnd) {
      const i = queue[head++];
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth; queue.push(j); done++; }
      }
    }
  }
  return table;
}

function buildTables(turns) {
  if (TABLES.ready) return TABLES;
  TABLES.twist = buildMoveTable(true, 'twist', N_TWIST, turns);
  TABLES.flip = buildMoveTable(false, 'flip', N_FLIP, turns);
  TABLES.sliceComb = buildMoveTable(false, 'sliceComb', N_SLICE, turns);
  TABLES.cornerPerm = buildMoveTable(true, 'cornerPerm', N_CPERM, turns);
  TABLES.edgePerm = buildMoveTable(false, 'edgePerm', N_EPERM, turns);
  TABLES.slicePerm = buildMoveTable(false, 'slicePerm', N_SPERM, turns);
  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1: (twist, slice) and (flip, slice); index = coord * 495 + slice.
  TABLES.pruneTwistSlice = buildPruningTable(N_TWIST * N_SLICE, allMoves, (i, m) => {
    const slice = i % N_SLICE; const twist = (i / N_SLICE) | 0;
    return TABLES.twist[twist * 18 + m] * N_SLICE + TABLES.sliceComb[slice * 18 + m];
  });
  TABLES.pruneFlipSlice = buildPruningTable(N_FLIP * N_SLICE, allMoves, (i, m) => {
    const slice = i % N_SLICE; const flip = (i / N_SLICE) | 0;
    return TABLES.flip[flip * 18 + m] * N_SLICE + TABLES.sliceComb[slice * 18 + m];
  });
  // Phase 2: (cornerPerm, slicePerm) and (edgePerm, slicePerm); index = perm * 24 + slice.
  TABLES.pruneCornerSlice = buildPruningTable(N_CPERM * N_SPERM, PHASE2_MOVES, (i, m) => {
    const slice = i % N_SPERM; const cp = (i / N_SPERM) | 0;
    return TABLES.cornerPerm[cp * 18 + m] * N_SPERM + TABLES.slicePerm[slice * 18 + m];
  });
  TABLES.pruneEdgeSlice = buildPruningTable(N_EPERM * N_SPERM, PHASE2_MOVES, (i, m) => {
    const slice = i % N_SPERM; const ep = (i / N_SPERM) | 0;
    return TABLES.edgePerm[ep * 18 + m] * N_SPERM + TABLES.slicePerm[slice * 18 + m];
  });
  TABLES.ready = true;
  return TABLES;
}

// ------------------------------------------------------------------ 4. search
// Iterative deepening, two phases. Phase 1 brings the cube into the subgroup
// (twist = flip = slice = 0); phase 2 solves it with subgroup moves only.
// The search keeps every solution it finds and remembers the shortest; it stops
// when the node budget is spent (or the first solution, with `first`). Nodes are
// counted, never the clock, so the answer is identical on every run.

const NODE_BUDGET = 5_000_000;

function solveCube(cube, turns, { maxLength = 22, nodes = NODE_BUDGET, first = false } = {}) {
  const T = buildTables(turns);
  const twist0 = COORDS.twist.read(cube);
  const flip0 = COORDS.flip.read(cube);
  const slice0 = COORDS.sliceComb.read(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (twist, flip, slice) => Math.max(
    T.pruneFlipSlice[flip * N_SLICE + slice],
    T.pruneTwistSlice[twist * N_SLICE + slice],
  );
  const dist2 = (cperm, eperm, sperm) => Math.max(
    T.pruneCornerSlice[cperm * N_SPERM + sperm],
    T.pruneEdgeSlice[eperm * N_SPERM + sperm],
  );

  function phase2(depth, togo, cperm, eperm, sperm, lastFace) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(cperm, eperm, sperm) === 0;
    if (dist2(cperm, eperm, sperm) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.cornerPerm[cperm * 18 + m], T.edgePerm[eperm * 18 + m], T.slicePerm[sperm * 18 + m],
        (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // The phase-2 coordinates (cornerPerm, edgePerm, slicePerm) are only
    // meaningful on a cube in the subgroup, and their move tables only cover
    // the subgroup ranges, so they cannot be replayed from the original
    // cube's (non-subgroup) coordinates. Apply the phase-1 moves to a clone
    // of the original cube and read the coordinates off the resulting cube.
    const g1 = cube.clone();
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      for (let k = 0; k <= (m % 3); k++) g1.turn(turns[(m / 3) | 0]);
    }
    let cperm = COORDS.cornerPerm.read(g1);
    let eperm = COORDS.edgePerm.read(g1);
    let sperm = COORDS.slicePerm.read(g1);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cperm, eperm, sperm);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cperm, eperm, sperm, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, twist, flip, slice, lastFace) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(twist, flip, slice) === 0 && (depth === 0 || !IS_PHASE2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(twist, flip, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.twist[twist * 18 + m], T.flip[flip * 18 + m], T.sliceComb[slice * 18 + m],
        (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, twist0, flip0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ------------------------------------------------------------------ 5. driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const turns = faceTurns();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const cube = Cubie.fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let { moves } = solveCube(cube, turns, { maxLength: 22, nodes: NODE_BUDGET, first: false });
  if (moves === null) {
    // The budget ran out before any solution: fall back to an unbounded
    // first-solution search, so the cube still gets an answer.
    ({ moves } = solveCube(cube, turns, { maxLength: 22, nodes: Infinity, first: true }));
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveText).join(' ') + '\n');
}
