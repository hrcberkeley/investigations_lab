// Grouping and map layout, kept off the main thread.
// In: { vecs: Float32Array (n*dim, unit length), n, dim, k }
// Out: { groups: Int32Array(n), xy: Float32Array(n*2) or null, sampled }
importScripts('vendor/umap-js-1.4.0.min.js');

// Seeded random so the same collection gives the same groups and map each time.
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Spherical k-means with k-means++ seeding. Vectors are unit length, so dot = cosine.
function kmeans(v, n, dim, k, rand) {
  k = Math.max(1, Math.min(k, n));
  const C = new Float32Array(k * dim);
  const best = new Float32Array(n).fill(-Infinity);
  const dot = (i, c) => { let s = 0; const a = i * dim, b = c * dim; for (let d = 0; d < dim; d++) s += v[a + d] * C[b + d]; return s; };
  let first = Math.floor(rand() * n);
  C.set(v.subarray(first * dim, first * dim + dim), 0);
  for (let c = 1; c < k; c++) {
    const w = new Float32Array(n); let tot = 0;
    for (let i = 0; i < n; i++) { best[i] = Math.max(best[i], dot(i, c - 1)); w[i] = Math.max(0, 1 - best[i]); tot += w[i]; }
    let r = rand() * tot, pick = n - 1;
    for (let i = 0; i < n; i++) { r -= w[i]; if (r <= 0) { pick = i; break; } }
    C.set(v.subarray(pick * dim, pick * dim + dim), c * dim);
  }
  const g = new Int32Array(n);
  for (let it = 0; it < 30; it++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let bc = 0, bs = -Infinity;
      for (let c = 0; c < k; c++) { const s = dot(i, c); if (s > bs) { bs = s; bc = c; } }
      if (g[i] !== bc || it === 0) { moved++; g[i] = bc; }
    }
    if (!moved && it) break;
    C.fill(0);
    for (let i = 0; i < n; i++) for (let d = 0; d < dim; d++) C[g[i] * dim + d] += v[i * dim + d];
    for (let c = 0; c < k; c++) { let s = 0; for (let d = 0; d < dim; d++) s += C[c * dim + d] ** 2; s = Math.sqrt(s) || 1; for (let d = 0; d < dim; d++) C[c * dim + d] /= s; }
  }
  return g;
}

self.onmessage = (e) => {
  const { vecs, n, dim, k } = e.data;
  try {
    const groups = kmeans(vecs, n, dim, k, rng(42));
    let xy = null;
    if (n >= 4) {
      // ponytail: UMAP is O(n log n) but slow in JS past a few thousand points; the map
      // lays out at most MAX evenly spaced items. Add umap.transform for the rest if needed.
      const MAX = 4000, step = n > MAX ? n / MAX : 1, idx = [];
      for (let i = 0; i < n; i += step) idx.push(Math.floor(i));
      const data = idx.map(i => Array.from(vecs.subarray(i * dim, i * dim + dim)));
      const umap = new UMAP.UMAP({ nComponents: 2, nNeighbors: Math.min(15, data.length - 1), minDist: 0.1, distanceFn: (a, b) => { let s = 0; for (let d = 0; d < a.length; d++) s += a[d] * b[d]; return 1 - s; }, random: rng(7) });
      const out = umap.fit(data);
      xy = new Float32Array(n * 2).fill(NaN);
      idx.forEach((i, j) => { xy[i * 2] = out[j][0]; xy[i * 2 + 1] = out[j][1]; });
    }
    self.postMessage({ groups, xy, sampled: n > 4000 });
  } catch (err) {
    self.postMessage({ error: String(err && err.message || err) });
  }
};
