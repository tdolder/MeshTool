// MeshTool – mesh-bewerkingen (zuivere functies op geïndexeerde BufferGeometry)
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function fromArrays(pos, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos instanceof Float32Array ? pos : new Float32Array(pos), 3));
  const nv = pos.length / 3;
  const I = idx instanceof Uint32Array ? idx : new Uint32Array(idx);
  g.setIndex(new THREE.BufferAttribute(nv > 65535 ? I : new Uint32Array(I), 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// Maak een schone, geïndexeerde geometrie met alleen posities (samengevoegde punten)
export function cleanGeometry(src, tol = 1e-4) {
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', src.getAttribute('position').clone());
  if (src.index) g.setIndex(src.index.clone());
  if (g.index) g = g.toNonIndexed();
  g = mergeVertices(g, tol);
  const pos = g.attributes.position.array;
  const idx = g.index.array;
  return compact(pos, removeIndexDegenerate(idx));
}

function removeIndexDegenerate(idx) {
  const out = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
  return out;
}

// Verwijder ongebruikte punten
export function compact(pos, idx) {
  const nv = pos.length / 3;
  const map = new Int32Array(nv).fill(-1);
  const np = [];
  const ni = new Uint32Array(idx.length);
  let k = 0;
  for (let i = 0; i < idx.length; i++) {
    const v = idx[i];
    if (map[v] < 0) { map[v] = k++; np.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); }
    ni[i] = map[v];
  }
  return fromArrays(new Float32Array(np), ni);
}

export function flipIndex(g) {
  const idx = g.index.array;
  for (let t = 0; t < idx.length; t += 3) { const b = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = b; }
  g.index.needsUpdate = true;
}

// ---------------- Analyse ----------------
export function analyze(g) {
  const pos = g.attributes.position.array, idx = g.index.array;
  const nv = pos.length / 3, nt = idx.length / 3;
  const edges = new Map();
  let area = 0, vol = 0, degenerate = 0;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3();
  // union-find voor losse delen
  const parent = new Int32Array(nv); for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); C.fromArray(pos, c * 3);
    X.subVectors(B, A); Y.subVectors(C, A); X.cross(Y);
    const l = X.length();
    if (l < 1e-12) degenerate++;
    area += l / 2;
    vol += A.dot(Y.crossVectors(B, C)) / 6;
    const tri = [a, b, c];
    for (let e = 0; e < 3; e++) {
      const u = tri[e], v = tri[(e + 1) % 3];
      const k = u < v ? u * nv + v : v * nv + u;
      edges.set(k, (edges.get(k) || 0) + (u < v ? 1 : 65536));
    }
    const ra = find(a), rb = find(b), rc = find(c);
    if (ra !== rb) parent[ra] = rb;
    const rb2 = find(b); if (rb2 !== rc) parent[rb2] = rc;
  }
  let boundary = 0, nonManifold = 0, inconsistent = 0;
  const boundaryLines = [], nmLines = [];
  for (const [k, val] of edges) {
    const f = val & 65535, bk = val >>> 16, tot = f + bk;
    const u = Math.floor(k / nv), v = k - u * nv;
    if (tot === 1) { boundary++; boundaryLines.push(u, v); }
    else if (tot > 2) { nonManifold++; nmLines.push(u, v); }
    else if (f === 2 || bk === 2) inconsistent++;
  }
  const roots = new Set();
  const used = new Uint8Array(nv);
  for (let i = 0; i < idx.length; i++) used[idx[i]] = 1;
  for (let i = 0; i < nv; i++) if (used[i]) roots.add(find(i));
  g.computeBoundingBox();
  const size = g.boundingBox.getSize(new THREE.Vector3());
  return {
    triangles: nt, vertices: nv, area, volume: vol, degenerate,
    boundary, nonManifold, inconsistent, shells: roots.size,
    watertight: boundary === 0 && nonManifold === 0 && inconsistent === 0,
    size, boundaryLines, nmLines,
  };
}

export function linesGeometry(g, pairs) {
  const pos = g.attributes.position.array;
  const out = new Float32Array(pairs.length * 3);
  for (let i = 0; i < pairs.length; i++) {
    out[i * 3] = pos[pairs[i] * 3]; out[i * 3 + 1] = pos[pairs[i] * 3 + 1]; out[i * 3 + 2] = pos[pairs[i] * 3 + 2];
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(out, 3));
  return lg;
}

// ---------------- Reparatie ----------------
// Verwijder dubbele en gedegenereerde driehoeken
export function removeDuplicates(g) {
  const pos = g.attributes.position.array, idx = g.index.array;
  const out = [], seen = new Set();
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  let removed = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (a === b || b === c || a === c) { removed++; continue; }
    A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); C.fromArray(pos, c * 3);
    B.sub(A); C.sub(A);
    if (B.cross(C).lengthSq() < 1e-20) { removed++; continue; }
    const s = [a, b, c].sort((x, y) => x - y);
    const key = s[0] + ',' + s[1] + ',' + s[2];
    if (seen.has(key)) { removed++; continue; }
    seen.add(key);
    out.push(a, b, c);
  }
  return { geometry: compact(pos, out), removed };
}

// Buren per driehoek-rand (alleen manifold randen)
function buildNeighbors(idx, nv) {
  const nt = idx.length / 3;
  const nb = new Int32Array(nt * 3).fill(-1);
  const first = new Map();
  const nonManifold = new Set();
  for (let t = 0; t < nt; t++) {
    for (let e = 0; e < 3; e++) {
      const u = idx[t * 3 + e], v = idx[t * 3 + (e + 1) % 3];
      const k = u < v ? u * nv + v : v * nv + u;
      if (nonManifold.has(k)) continue;
      const f = first.get(k);
      if (f === undefined) first.set(k, t * 3 + e);
      else if (f < 0) { // al gekoppeld: derde driehoek -> niet-manifold
        nonManifold.add(k);
        const s1 = -f - 1; const s2 = nb[s1];
        nb[s1] = -1; if (s2 >= 0) nb[s2] = -1;
      } else {
        nb[f] = t * 3 + e; nb[t * 3 + e] = f; first.set(k, -f - 1);
      }
    }
  }
  return { nb, nonManifold, first };
}

// Maak normalen consistent en naar buiten gericht
export function fixOrientation(g) {
  const pos = g.attributes.position.array;
  const idx = Uint32Array.from(g.index.array);
  const nv = pos.length / 3, nt = idx.length / 3;
  const { nb } = buildNeighbors(idx, nv);
  const flip = new Uint8Array(nt), visited = new Uint8Array(nt);
  const comp = new Int32Array(nt);
  let nComp = 0, flipped = 0;
  const stack = [];
  for (let s = 0; s < nt; s++) {
    if (visited[s]) continue;
    visited[s] = 1; comp[s] = nComp; stack.push(s);
    while (stack.length) {
      const t = stack.pop();
      for (let e = 0; e < 3; e++) {
        const o = nb[t * 3 + e];
        if (o < 0) continue;
        const s2 = (o / 3) | 0, e2 = o % 3;
        if (visited[s2]) continue;
        const u = idx[t * 3 + e];
        const p = idx[s2 * 3 + e2];
        const origSame = p === u;
        flip[s2] = origSame ? 1 - flip[t] : flip[t];
        visited[s2] = 1; comp[s2] = nComp; stack.push(s2);
      }
    }
    nComp++;
  }
  // signed volume per component
  const vols = new Float64Array(nComp);
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), Y = new THREE.Vector3();
  for (let t = 0; t < nt; t++) {
    let a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    if (flip[t]) { const x = b; b = c; c = x; }
    A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); C.fromArray(pos, c * 3);
    vols[comp[t]] += A.dot(Y.crossVectors(B, C)) / 6;
  }
  for (let t = 0; t < nt; t++) {
    let f = flip[t];
    if (vols[comp[t]] < 0) f = 1 - f;
    if (f) { const x = idx[t * 3 + 1]; idx[t * 3 + 1] = idx[t * 3 + 2]; idx[t * 3 + 2] = x; flipped++; }
  }
  return { geometry: fromArrays(Float32Array.from(pos), idx), flipped };
}

// Gaten dichten (randlussen vullen)
export function fillHoles(g, maxEdges = Infinity) {
  const pos = Array.from(g.attributes.position.array);
  const idx = Array.from(g.index.array);
  const nv = pos.length / 3, nt = idx.length / 3;
  const { nb } = buildNeighbors(idx, nv);
  // gerichte randen die open zijn; omgekeerd voor de lus
  const out = new Map(); // v -> array van u (lusrand v->u)
  let count = 0;
  const edgeCount = new Map();
  for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
    const u = idx[t * 3 + e], v = idx[t * 3 + (e + 1) % 3];
    const k = u < v ? u * nv + v : v * nv + u;
    edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
  }
  for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
    if (nb[t * 3 + e] >= 0) continue;
    const u = idx[t * 3 + e], v = idx[t * 3 + (e + 1) % 3];
    const k = u < v ? u * nv + v : v * nv + u;
    if (edgeCount.get(k) !== 1) continue; // niet-manifold: overslaan
    if (!out.has(v)) out.set(v, []);
    out.get(v).push(u);
    count++;
  }
  let holes = 0;
  const P = new THREE.Vector3();
  while (out.size) {
    const [start, list] = out.entries().next().value;
    const loop = [start];
    let cur = list.pop(); if (!list.length) out.delete(start);
    let guard = 0;
    while (cur !== start && guard++ < 1e6) {
      loop.push(cur);
      const l = out.get(cur);
      if (!l) break;
      const nxt = l.pop(); if (!l.length) out.delete(cur);
      cur = nxt;
    }
    if (cur !== start || loop.length < 3 || loop.length > maxEdges) continue;
    holes++;
    if (loop.length === 3) { idx.push(loop[0], loop[1], loop[2]); continue; }
    fillPatch(pos, idx, loop);
  }
  return { geometry: fromArrays(new Float32Array(pos), new Uint32Array(idx)), holes, openEdges: count };
}

// Gat vullen met een gladde patch: ringen naar het midden, daarna 'faren' (randen vast)
function fillPatch(pos, idx, loop) {
  const n = loop.length;
  const P = (v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const c = [0, 0, 0];
  for (const v of loop) { const p = P(v); c[0] += p[0] / n; c[1] += p[1] / n; c[2] += p[2] / n; }
  let el = 0, rad = 0;
  for (let i = 0; i < n; i++) {
    const a = P(loop[i]), b = P(loop[(i + 1) % n]);
    el += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / n;
    rad += Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]) / n;
  }
  const R = n <= 6 ? 1 : Math.max(1, Math.min(80, Math.round(rad / Math.max(el, 1e-9))));
  const newV = [];
  const addV = (x, y, z) => { const id = pos.length / 3; pos.push(x, y, z); newV.push(id); return id; };
  const loopAt = (s) => { // punt op de lus bij fractie s
    const f = s * n, i0 = Math.floor(f) % n, i1 = (i0 + 1) % n, t = f - Math.floor(f);
    const a = P(loop[i0]), b = P(loop[i1]);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  let outer = loop;
  const tris = [];
  for (let r = 1; r < R; r++) {
    const f = r / R;
    const m = Math.max(3, Math.round(n * (1 - f)));
    const ring = [];
    for (let k = 0; k < m; k++) {
      const q = loopAt(k / m);
      ring.push(addV(q[0] + (c[0] - q[0]) * f, q[1] + (c[1] - q[1]) * f, q[2] + (c[2] - q[2]) * f));
    }
    // rits tussen buitenring en binnenring
    const a = outer.length, b = ring.length;
    let i = 0, j = 0;
    while (i < a || j < b) {
      if (j >= b || (i < a && (i + 1) / a <= (j + 1) / b)) { tris.push(outer[i], outer[(i + 1) % a], ring[j % b]); i++; }
      else { tris.push(outer[i % a], ring[(j + 1) % b], ring[j]); j++; }
    }
    outer = ring;
  }
  const ci = addV(c[0], c[1], c[2]);
  for (let i = 0; i < outer.length; i++) tris.push(outer[i], outer[(i + 1) % outer.length], ci);
  // faren: binnenpunten naar gemiddelde van buren (rand blijft vast)
  if (newV.length > 1) {
    const nb = new Map();
    for (const v of newV) nb.set(v, new Set());
    for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) {
      const u = tris[t + e], w = tris[t + (e + 1) % 3];
      if (nb.has(u)) nb.get(u).add(w);
      if (nb.has(w)) nb.get(w).add(u);
    }
    const lists = newV.map((v) => [v, [...nb.get(v)]]);
    const iters = Math.min(400, R * R + 30);
    for (let it = 0; it < iters; it++) {
      for (const [v, l] of lists) {
        let x = 0, y = 0, z = 0;
        for (const u of l) { x += pos[u * 3]; y += pos[u * 3 + 1]; z += pos[u * 3 + 2]; }
        pos[v * 3] = x / l.length; pos[v * 3 + 1] = y / l.length; pos[v * 3 + 2] = z / l.length;
      }
    }
  }
  for (const t of tris) idx.push(t);
}

// Losse delen
export function shells(g) {
  const pos = g.attributes.position.array, idx = g.index.array;
  const nv = pos.length / 3, nt = idx.length / 3;
  const parent = new Int32Array(nv); for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < nt; t++) { unite(idx[t * 3], idx[t * 3 + 1]); unite(idx[t * 3 + 1], idx[t * 3 + 2]); }
  const groups = new Map();
  for (let t = 0; t < nt; t++) {
    const r = find(idx[t * 3]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(t);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

export function subsetGeometry(g, tris) {
  const idx = g.index.array, out = new Uint32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) { const t = tris[i]; out[i * 3] = idx[t * 3]; out[i * 3 + 1] = idx[t * 3 + 1]; out[i * 3 + 2] = idx[t * 3 + 2]; }
  return compact(g.attributes.position.array, out);
}

export function removeSmallShells(g, fraction) {
  const groups = shells(g);
  const nt = g.index.count / 3;
  const keep = [];
  let removed = 0;
  for (const grp of groups) {
    if (grp.length >= nt * fraction || grp === groups[0]) keep.push(...grp); else removed++;
  }
  return { geometry: subsetGeometry(g, keep), removed };
}

// Verfijnen: elke driehoek -> 4
export function subdivide(g) {
  const pos = Array.from(g.attributes.position.array), idx = g.index.array;
  const nv = pos.length / 3;
  const map = new Map();
  const mid = (a, b) => {
    const k = a < b ? a * nv + b : b * nv + a;
    let m = map.get(k);
    if (m === undefined) {
      m = pos.length / 3;
      pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2);
      map.set(k, m);
    }
    return m;
  };
  const out = new Uint32Array(idx.length * 4);
  let o = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    out.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], o); o += 12;
  }
  return fromArrays(new Float32Array(pos), out);
}

// Buurlijst (CSR)
export function buildAdjacency(g) {
  const idx = g.index.array, nv = g.attributes.position.count;
  const deg = new Uint32Array(nv + 1);
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { deg[idx[t + e]] += 2; }
  const off = new Uint32Array(nv + 1);
  for (let i = 0; i < nv; i++) off[i + 1] = off[i] + deg[i];
  const fill = off.slice(0, nv);
  const list = new Uint32Array(off[nv]);
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) {
    const v = idx[t + e], a = idx[t + (e + 1) % 3], b = idx[t + (e + 2) % 3];
    list[fill[v]++] = a; list[fill[v]++] = b;
  }
  return { off, list };
}

// Laplace-glad maken van de hele mesh (gebruikt voor 'Glad maken' van alles)
export function smoothAll(g, iterations = 1, factor = 0.5) {
  const adj = buildAdjacency(g);
  const pos = Float32Array.from(g.attributes.position.array);
  const nv = pos.length / 3, tmp = new Float32Array(pos.length);
  for (let it = 0; it < iterations; it++) {
    for (let v = 0; v < nv; v++) {
      let x = 0, y = 0, z = 0; const s = adj.off[v], e = adj.off[v + 1];
      if (e === s) { tmp[v * 3] = pos[v * 3]; tmp[v * 3 + 1] = pos[v * 3 + 1]; tmp[v * 3 + 2] = pos[v * 3 + 2]; continue; }
      for (let j = s; j < e; j++) { const n = adj.list[j]; x += pos[n * 3]; y += pos[n * 3 + 1]; z += pos[n * 3 + 2]; }
      const c = e - s;
      tmp[v * 3] = pos[v * 3] + (x / c - pos[v * 3]) * factor;
      tmp[v * 3 + 1] = pos[v * 3 + 1] + (y / c - pos[v * 3 + 1]) * factor;
      tmp[v * 3 + 2] = pos[v * 3 + 2] + (z / c - pos[v * 3 + 2]) * factor;
    }
    pos.set(tmp);
  }
  return fromArrays(pos, Uint32Array.from(g.index.array));
}

// Hol maken: binnenwand door verschuiving langs (gladde) normalen
export function hollow(g, thickness, smoothIters = 3) {
  const pos = g.attributes.position.array, idx = g.index.array;
  const nv = pos.length / 3;
  const tmpG = fromArrays(Float32Array.from(pos), Uint32Array.from(idx));
  let n = Float32Array.from(tmpG.attributes.normal.array);
  if (smoothIters > 0) {
    const adj = buildAdjacency(g);
    const t2 = new Float32Array(n.length);
    for (let it = 0; it < smoothIters; it++) {
      for (let v = 0; v < nv; v++) {
        let x = n[v * 3], y = n[v * 3 + 1], z = n[v * 3 + 2];
        for (let j = adj.off[v]; j < adj.off[v + 1]; j++) { const k = adj.list[j]; x += n[k * 3]; y += n[k * 3 + 1]; z += n[k * 3 + 2]; }
        const l = Math.hypot(x, y, z) || 1;
        t2[v * 3] = x / l; t2[v * 3 + 1] = y / l; t2[v * 3 + 2] = z / l;
      }
      n.set(t2);
    }
  }
  const out = new Float32Array(nv * 6);
  out.set(pos, 0);
  for (let v = 0; v < nv; v++) {
    out[(nv + v) * 3] = pos[v * 3] - n[v * 3] * thickness;
    out[(nv + v) * 3 + 1] = pos[v * 3 + 1] - n[v * 3 + 1] * thickness;
    out[(nv + v) * 3 + 2] = pos[v * 3 + 2] - n[v * 3 + 2] * thickness;
  }
  const oi = new Uint32Array(idx.length * 2);
  oi.set(idx, 0);
  for (let t = 0; t < idx.length; t += 3) {
    oi[idx.length + t] = idx[t] + nv; oi[idx.length + t + 1] = idx[t + 2] + nv; oi[idx.length + t + 2] = idx[t + 1] + nv;
  }
  tmpG.dispose();
  return fromArrays(out, oi);
}

// ---------------- Export ----------------
export function writeSTL(geoms) {
  let nt = 0; for (const g of geoms) nt += g.index.count / 3;
  const buf = new ArrayBuffer(84 + nt * 50);
  const dv = new DataView(buf);
  const head = 'MeshTool STL export';
  for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, nt, true);
  let o = 84;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3(), Y = new THREE.Vector3();
  for (const g of geoms) {
    const pos = g.attributes.position.array, idx = g.index.array;
    for (let t = 0; t < idx.length; t += 3) {
      A.fromArray(pos, idx[t] * 3); B.fromArray(pos, idx[t + 1] * 3); C.fromArray(pos, idx[t + 2] * 3);
      N.subVectors(B, A); Y.subVectors(C, A); N.cross(Y).normalize();
      for (const v of [N, A, B, C]) { dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true); o += 12; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return buf;
}

export function writeOBJ(items) {
  const lines = ['# MeshTool OBJ export'];
  let base = 1;
  for (const { name, geometry: g } of items) {
    lines.push('o ' + name.replace(/\s+/g, '_'));
    const pos = g.attributes.position.array, idx = g.index.array;
    for (let i = 0; i < pos.length; i += 3) lines.push(`v ${+pos[i].toFixed(5)} ${+pos[i + 1].toFixed(5)} ${+pos[i + 2].toFixed(5)}`);
    for (let t = 0; t < idx.length; t += 3) lines.push(`f ${idx[t] + base} ${idx[t + 1] + base} ${idx[t + 2] + base}`);
    base += pos.length / 3;
  }
  return lines.join('\n');
}

// ---------------- Massief maken (Make Solid) ----------------
// Voxeliseert het model (binnen/buiten via straal-pariteit langs 3 assen met meerderheidsstem),
// berekent een afstandsveld rond het oppervlak en bouwt met 'surface nets' een nieuw, dicht oppervlak.
export function makeSolid(g0, { res = 160, offset = 0, smooth = 1, onProgress } = {}) {
  // eerst gaten dichten: anders kan binnen/buiten bij open scans niet bepaald worden
  const o1 = fixOrientation(g0).geometry;
  const fh = fillHoles(o1); o1.dispose();
  const g = fixOrientation(fh.geometry).geometry; fh.geometry.dispose();
  const pos = g.attributes.position.array, idx = g.index.array;
  const nt = idx.length / 3;
  g.computeBoundingBox();
  const bb = g.boundingBox, size = bb.getSize(new THREE.Vector3());
  const maxd = Math.max(size.x, size.y, size.z);
  if (!(maxd > 0)) throw new Error('Model is leeg');
  const h = maxd / res;
  const band = Math.max(1.5 * h, Math.abs(offset) + 1.5 * h);
  const pad = Math.ceil(band / h) + 2;
  const jit = h * 0.0123457;
  const o = [bb.min.x - pad * h + jit, bb.min.y - pad * h + jit * 0.71, bb.min.z - pad * h + jit * 0.37];
  const n = [Math.ceil(size.x / h) + 2 * pad + 1, Math.ceil(size.y / h) + 2 * pad + 1, Math.ceil(size.z / h) + 2 * pad + 1];
  const [NX, NY, NZ] = n;
  const total = NX * NY * NZ;
  if (total > 24e6) throw new Error('Detail te hoog voor dit model, kies een lagere waarde');
  const S = [1, NX, NX * NY];

  // 1. binnen/buiten
  const votes = new Uint8Array(total), valid = new Uint8Array(total);
  for (let ax = 0; ax < 3; ax++) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3;
    const NU = n[u], NV = n[v], NA = n[ax];
    const cols = new Array(NU * NV);
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const au = (pos[a + u] - o[u]) / h, av = (pos[a + v] - o[v]) / h, aw = (pos[a + ax] - o[ax]) / h;
      const bu = (pos[b + u] - o[u]) / h, bv = (pos[b + v] - o[v]) / h, bw = (pos[b + ax] - o[ax]) / h;
      const cu = (pos[c + u] - o[u]) / h, cv = (pos[c + v] - o[v]) / h, cw = (pos[c + ax] - o[ax]) / h;
      const d = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (Math.abs(d) < 1e-14) continue;
      const u0 = Math.max(0, Math.ceil(Math.min(au, bu, cu))), u1 = Math.min(NU - 1, Math.floor(Math.max(au, bu, cu)));
      const v0 = Math.max(0, Math.ceil(Math.min(av, bv, cv))), v1 = Math.min(NV - 1, Math.floor(Math.max(av, bv, cv)));
      for (let iv = v0; iv <= v1; iv++) for (let iu = u0; iu <= u1; iu++) {
        const l1 = ((iu - au) * (cv - av) - (cu - au) * (iv - av)) / d;
        const l2 = ((bu - au) * (iv - av) - (iu - au) * (bv - av)) / d;
        const l0 = 1 - l1 - l2;
        if (l0 < 0 || l1 < 0 || l2 < 0) continue;
        const ci = iu + NU * iv;
        (cols[ci] ||= []).push([l0 * aw + l1 * bw + l2 * cw, d > 0 ? -1 : 1]);
      }
    }
    for (let iv = 0; iv < NV; iv++) for (let iu = 0; iu < NU; iu++) {
      const list = cols[iu + NU * iv];
      const base = iu * S[u] + iv * S[v];
      if (!list) { for (let ia = 0; ia < NA; ia++) valid[base + ia * S[ax]]++; continue; }
      let sum = 0; for (const h2 of list) sum += h2[1];
      const useWinding = sum === 0;
      if (!useWinding && list.length % 2) continue; // onbetrouwbare kolom (gat in de mesh)
      for (let ia = 0; ia < NA; ia++) valid[base + ia * S[ax]]++;
      list.sort((x, y) => x[0] - y[0]);
      let w = 0;
      for (let p = 0; p < list.length; p++) {
        w = useWinding ? w + list[p][1] : 1 - w;
        if (w > 0 && p + 1 < list.length) {
          const z0 = Math.max(0, Math.ceil(list[p][0])), z1 = Math.min(NA - 1, Math.floor(list[p + 1][0]));
          for (let ia = z0; ia <= z1; ia++) votes[base + ia * S[ax]]++;
        }
      }
    }
    onProgress?.(0.1 + ax * 0.1);
  }

  // 2. afstandsveld in een band rond het oppervlak
  const F = new Float32Array(total).fill(band);
  const tri = new THREE.Triangle(), P = new THREE.Vector3(), Q = new THREE.Vector3();
  const r = Math.ceil(band / h);
  for (let t = 0; t < nt; t++) {
    tri.a.fromArray(pos, idx[t * 3] * 3); tri.b.fromArray(pos, idx[t * 3 + 1] * 3); tri.c.fromArray(pos, idx[t * 3 + 2] * 3);
    const lo = [0, 0, 0], hi = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const key = 'xyz'[k];
      const mn = Math.min(tri.a[key], tri.b[key], tri.c[key]), mx = Math.max(tri.a[key], tri.b[key], tri.c[key]);
      lo[k] = Math.max(0, Math.floor((mn - o[k]) / h) - r + 1);
      hi[k] = Math.min(n[k] - 1, Math.ceil((mx - o[k]) / h) + r - 1);
    }
    for (let k = lo[2]; k <= hi[2]; k++) for (let j = lo[1]; j <= hi[1]; j++) for (let i = lo[0]; i <= hi[0]; i++) {
      P.set(o[0] + i * h, o[1] + j * h, o[2] + k * h);
      tri.closestPointToPoint(P, Q);
      const dd = Q.distanceTo(P);
      const id = i + NX * (j + NY * k);
      if (dd < F[id]) F[id] = dd;
    }
  }
  for (let i = 0; i < total; i++) if (valid[i] && votes[i] * 2 > valid[i]) F[i] = -F[i];
  onProgress?.(0.7);

  // 3. surface nets
  const iso = offset;
  const cellV = new Int32Array(total).fill(-1);
  const verts = [];
  const cornerOff = [0, 1, S[1], 1 + S[1], S[2], 1 + S[2], S[1] + S[2], 1 + S[1] + S[2]];
  const edges = [];
  for (let b = 0; b < 8; b++) for (const bit of [1, 2, 4]) if (!(b & bit)) edges.push(b, b | bit);
  const val = new Float32Array(8);
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const id = i + NX * (j + NY * k);
    let mask = 0;
    for (let b = 0; b < 8; b++) { val[b] = F[id + cornerOff[b]]; if (val[b] < iso) mask |= 1 << b; }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (let e = 0; e < 24; e += 2) {
      const b0 = edges[e], b1 = edges[e + 1];
      const in0 = (mask >> b0) & 1, in1 = (mask >> b1) & 1;
      if (in0 === in1) continue;
      const tt = (iso - val[b0]) / (val[b1] - val[b0]);
      sx += (b0 & 1) + ((b1 & 1) - (b0 & 1)) * tt;
      sy += ((b0 >> 1) & 1) + (((b1 >> 1) & 1) - ((b0 >> 1) & 1)) * tt;
      sz += ((b0 >> 2) & 1) + (((b1 >> 2) & 1) - ((b0 >> 2) & 1)) * tt;
      cnt++;
    }
    cellV[id] = verts.length / 3;
    verts.push(o[0] + (i + sx / cnt) * h, o[1] + (j + sy / cnt) * h, o[2] + (k + sz / cnt) * h);
  }
  const out = [];
  for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const id = i + NX * (j + NY * k);
    const s0 = F[id] < iso;
    for (let ax = 0; ax < 3; ax++) {
      const s1 = F[id + S[ax]] < iso;
      if (s0 === s1) continue;
      const su = S[(ax + 1) % 3], sv = S[(ax + 2) % 3];
      const q0 = cellV[id - su - sv], q1 = cellV[id - sv], q2 = cellV[id], q3 = cellV[id - su];
      if (q0 < 0 || q1 < 0 || q2 < 0 || q3 < 0) continue;
      if (s0) out.push(q0, q1, q2, q0, q2, q3);
      else out.push(q0, q2, q1, q0, q3, q2);
    }
  }
  if (!out.length) throw new Error('Geen dicht volume gevonden. Probeer een hoger detail.');
  onProgress?.(0.9);
  let res2 = compact(new Float32Array(verts), new Uint32Array(out));
  if (smooth > 0) { const s2 = smoothAll(res2, smooth, 0.5); res2.dispose(); res2 = s2; }
  const fo = fixOrientation(res2); res2.dispose(); g.dispose();
  return fixNonManifold(fo.geometry);
}

// Niet-manifold randen oplossen: driehoeken rond die randen weghalen en het gat glad dichten
export function fixNonManifold(g, rounds = 4) {
  for (let r = 0; r < rounds; r++) {
    const a = analyze(g);
    if (!a.nonManifold) break;
    const bad = new Set(a.nmLines);
    // ook de directe buren meenemen voor een schoon gat
    const idx = g.index.array, ring = new Set(bad);
    for (let t = 0; t < idx.length; t += 3) if (bad.has(idx[t]) || bad.has(idx[t + 1]) || bad.has(idx[t + 2])) { ring.add(idx[t]); ring.add(idx[t + 1]); ring.add(idx[t + 2]); }
    const keep = [];
    for (let t = 0; t < idx.length; t += 3) if (!ring.has(idx[t]) && !ring.has(idx[t + 1]) && !ring.has(idx[t + 2])) keep.push(idx[t], idx[t + 1], idx[t + 2]);
    const c = compact(g.attributes.position.array, keep); g.dispose();
    const o = fixOrientation(c); c.dispose();
    const f = fillHoles(o.geometry); o.geometry.dispose();
    g = fixOrientation(f.geometry).geometry; f.geometry.dispose();
  }
  return g;
}

// Driehoeken verfijnen tot geen rand (gemeten in XY) langer is dan L; zonder T-verbindingen
export function refineXY(pos, idx, L, maxIter = 14) {
  pos = Array.from(pos); idx = Array.from(idx);
  const L2 = L * L;
  for (let it = 0; it < maxIter; it++) {
    const nv = pos.length / 3, map = new Map();
    const mid = (a, b) => {
      const dx = pos[a * 3] - pos[b * 3], dy = pos[a * 3 + 1] - pos[b * 3 + 1];
      if (dx * dx + dy * dy <= L2) return -1;
      const k = a < b ? a * nv + b : b * nv + a;
      let m = map.get(k);
      if (m === undefined) { m = pos.length / 3; pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2); map.set(k, m); }
      return m;
    };
    const out = [];
    let changed = false;
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t], idx[t + 1], idx[t + 2]];
      const m = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])];
      const cnt = (m[0] >= 0) + (m[1] >= 0) + (m[2] >= 0);
      if (!cnt) { out.push(...v); continue; }
      changed = true;
      if (cnt === 3) { out.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]); continue; }
      // draai zodat de gesplitste randen vooraan staan
      let k = 0;
      if (cnt === 1) k = m.findIndex((x) => x >= 0);
      else k = (m.findIndex((x) => x < 0) + 1) % 3; // onverdeelde rand wordt de derde
      const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
      const mab = m[k], mbc = m[(k + 1) % 3];
      if (cnt === 1) out.push(a, mab, c, mab, b, c);
      else out.push(a, mab, mbc, mab, b, mbc, a, mbc, c);
    }
    idx = out;
    if (!changed) break;
  }
  return { pos, idx };
}
