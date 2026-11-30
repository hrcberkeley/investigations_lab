/* ========== PANORAMA STITCHING: GEOMETRY ==========
   Pure maths, no DOM and no OpenCV: loaded by stitch-worker.js and by scripts/test-stitch.js.
   Model: every photo was taken from the same spot by turning the camera, with one shared
   field of view. A photo i has a rotation R_i (reference camera -> camera i) and focal length
   f_i = s * width_i, principal point at the centre, y pointing down. Two photos then relate by
   x_a ~ K_a R_a R_b^T K_b^-1 x_b, which has 4 unknowns per pair instead of a homography's 8;
   the spike in Nov 2026 showed this halves the error at the far edge of each photo. */
var StitchCore = (() => {
  const mul = (A, B) => {
    const C = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
    return C;
  };
  const tr = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
  const apply = (H, x, y) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; };
  const K = (f, w, h) => [f, 0, w / 2, 0, f, h / 2, 0, 0, 1];
  const Kinv = (f, w, h) => [1 / f, 0, -w / (2 * f), 0, 1 / f, -h / (2 * f), 0, 0, 1];

  // yaw about y, pitch about x, roll about z (radians)
  function rot(yaw, pitch, roll) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    return mul([cr, -sr, 0, sr, cr, 0, 0, 0, 1], mul([1, 0, 0, 0, cp, -sp, 0, sp, cp], [cy, 0, sy, 0, 1, 0, -sy, 0, cy]));
  }

  // Homography taking pixels of photo b to photo a, given R = R_a R_b^T and shared s.
  function pairH(R, s, a, b) { return mul(mul(K(s * a.w, a.w, a.h), R), Kinv(s * b.w, b.w, b.h)); }

  // Levenberg-Marquardt with a numeric Jacobian; small enough to read, fast enough for a few
  // thousand points and 3-4 parameters.
  function lm(residuals, p, steps) {
    let r = residuals(p), cost = r.reduce((s, v) => s + v * v, 0), lam = 1e-3;
    const n = p.length;
    for (let it = 0; it < 100; it++) {
      const J = p.map((v, k) => { const q = p.slice(); q[k] += steps[k]; return residuals(q).map((x, i) => (x - r[i]) / steps[k]); });
      const A = [], g = [];
      for (let i = 0; i < n; i++) {
        A.push([]);
        for (let j = 0; j < n; j++) { let s = 0; for (let m = 0; m < r.length; m++) s += J[i][m] * J[j][m]; A[i].push(i === j ? s * (1 + lam) : s); }
        let s = 0; for (let m = 0; m < r.length; m++) s -= J[i][m] * r[m]; g.push(s);
      }
      for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) { const c = A[k][i] / A[i][i]; for (let j = i; j < n; j++) A[k][j] -= c * A[i][j]; g[k] -= c * g[i]; }
      const d = new Array(n).fill(0);
      for (let i = n - 1; i >= 0; i--) { let s = g[i]; for (let j = i + 1; j < n; j++) s -= A[i][j] * d[j]; d[i] = s / A[i][i]; }
      const q = p.map((v, i) => v + d[i]);
      if (!q.every(Number.isFinite)) break;
      const r2 = residuals(q), c2 = r2.reduce((s, v) => s + v * v, 0);
      if (c2 < cost) { const done = cost - c2 < 1e-10 * cost; p = q; r = r2; cost = c2; lam /= 3; if (done) break; } else { lam *= 4; if (lam > 1e8) break; }
    }
    return { p, cost };
  }

  // pts: {pa:[x,y,...], pb:[x,y,...]} in full-resolution pixels of photos a and b.
  // With s given, only the rotation is fitted.
  function fitPair(pts, a, b, s) {
    const n = pts.pa.length / 2;
    let dx = 0; for (let i = 0; i < n; i++) dx += (pts.pa[2 * i] - a.w / 2) - (pts.pb[2 * i] - b.w / 2);
    const s0 = s || 0.85, yaw0 = Math.atan(dx / n / (s0 * a.w));
    const unpack = (p) => s ? { s, R: rot(p[0], p[1], p[2]) } : { s: p[0], R: rot(p[1], p[2], p[3]) };
    const residuals = (p) => {
      const m = unpack(p), H = pairH(m.R, m.s, a, b), out = new Array(2 * n);
      for (let i = 0; i < n; i++) { const [u, v] = apply(H, pts.pb[2 * i], pts.pb[2 * i + 1]); out[2 * i] = u - pts.pa[2 * i]; out[2 * i + 1] = v - pts.pa[2 * i + 1]; }
      return out;
    };
    const fit = lm(residuals, s ? [yaw0, 0, 0] : [s0, yaw0, 0, 0], s ? [1e-6, 1e-6, 1e-6] : [1e-5, 1e-6, 1e-6, 1e-6]);
    const m = unpack(fit.p), rmse = Math.sqrt(fit.cost / n);
    return { s: m.s, R: m.R, rmse, rmseDeg: Math.atan(rmse / (m.s * a.w)) * 180 / Math.PI };
  }

  const hfovDeg = (s) => 2 * Math.atan(1 / (2 * s)) * 180 / Math.PI;

  // rel[i] = R_i R_{i+1}^T for neighbouring photos; returns R_i with R_ref = identity.
  function chain(rel, ref) {
    const R = new Array(rel.length + 1);
    R[ref] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let i = ref; i < rel.length; i++) R[i + 1] = mul(tr(rel[i]), R[i]);
    for (let i = ref - 1; i >= 0; i--) R[i] = mul(rel[i], R[i + 1]);
    return R;
  }

  // Cylinder around the reference camera: column = bearing (theta), row = height on a unit
  // cylinder. Bounds come from rays along each photo's border.
  function layout(images, s, ref, maxPixels) {
    let tMin = Infinity, tMax = -Infinity, hMin = Infinity, hMax = -Infinity;
    for (const im of images) {
      const Ki = Kinv(s * im.w, im.w, im.h), Rt = tr(im.R);
      for (let k = 0; k <= 64; k++) {
        const t = k / 64;
        for (const [x, y] of [[t * im.w, 0], [t * im.w, im.h], [0, t * im.h], [im.w, t * im.h]]) {
          const c = [Ki[0] * x + Ki[2], Ki[4] * y + Ki[5], 1];
          const d = [Rt[0] * c[0] + Rt[1] * c[1] + Rt[2], Rt[3] * c[0] + Rt[4] * c[1] + Rt[5], Rt[6] * c[0] + Rt[7] * c[1] + Rt[8]];
          const r = Math.hypot(d[0], d[2]), th = Math.atan2(d[0], d[2]), h = d[1] / r;
          tMin = Math.min(tMin, th); tMax = Math.max(tMax, th); hMin = Math.min(hMin, h); hMax = Math.max(hMax, h);
        }
      }
    }
    let f = s * images[ref].w;
    const area = (tMax - tMin) * (hMax - hMin) * f * f;
    if (area > maxPixels) f *= Math.sqrt(maxPixels / area);
    return { f, tMin, tMax, hMin, hMax, W: Math.max(1, Math.round((tMax - tMin) * f)), H: Math.max(1, Math.round((hMax - hMin) * f)), degPerPx: 180 / Math.PI / f };
  }

  // Every output pixel takes its colour from the photo whose centre is closest in angle (hard
  // seams, no blending), sampled bilinearly. images[i].data is RGBA of size w*h.
  // Pixels no photo covers stay transparent.
  function render(images, s, L, out) {
    const cams = images.map((im) => ({ im, f: s * im.w, cx: im.w / 2, cy: im.h / 2, R: im.R }));
    for (let Y = 0; Y < L.H; Y++) {
      const h = L.hMin + (Y + 0.5) / L.f;
      for (let X = 0; X < L.W; X++) {
        const th = L.tMin + (X + 0.5) / L.f, dx = Math.sin(th), dz = Math.cos(th);
        let best = null, bestZ = 0, bu = 0, bv = 0;
        for (const c of cams) {
          const R = c.R, z = R[6] * dx + R[7] * h + R[8] * dz;
          if (z <= bestZ) continue;
          const u = c.f * (R[0] * dx + R[1] * h + R[2] * dz) / z + c.cx - 0.5, v = c.f * (R[3] * dx + R[4] * h + R[5] * dz) / z + c.cy - 0.5;
          if (u < 0 || v < 0 || u > c.im.w - 1 || v > c.im.h - 1) continue;
          best = c; bestZ = z; bu = u; bv = v;
        }
        if (!best) continue;
        const { w, data } = best.im, x0 = Math.min(bu | 0, w - 2), y0 = Math.min(bv | 0, best.im.h - 2), fx = bu - x0, fy = bv - y0;
        const i00 = 4 * (y0 * w + x0), i10 = i00 + 4, i01 = i00 + 4 * w, i11 = i01 + 4, o = 4 * (Y * L.W + X);
        for (let ch = 0; ch < 3; ch++) {
          out[o + ch] = (data[i00 + ch] * (1 - fx) + data[i10 + ch] * fx) * (1 - fy) + (data[i01 + ch] * (1 - fx) + data[i11 + ch] * fx) * fy;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }

  // Distance in pixels (in photo a) between each point and where the fit puts its partner.
  function pointErrors(fit, s, pts, a, b) {
    const H = pairH(fit.R, s, a, b), out = [];
    for (let i = 0; i < pts.pa.length / 2; i++) { const [u, v] = apply(H, pts.pb[2 * i], pts.pb[2 * i + 1]); out.push(Math.hypot(u - pts.pa[2 * i], v - pts.pa[2 * i + 1])); }
    return out;
  }

  // sizes: [{w,h}] per photo; pairs: [{pa,pb}] per neighbouring pair, each with at least 4 points.
  // The shared field of view comes from the pairs with plenty of points when there are any
  // (a few hand-placed points pin the turn well but the focal length poorly).
  const MANY = 12;
  function solve(sizes, pairs) {
    const free = pairs.map((p, i) => fitPair(p, sizes[i], sizes[i + 1]));
    const strong = free.filter((f, i) => pairs[i].pa.length / 2 >= MANY);
    const src = (strong.length ? strong : free).map((f) => f.s).sort((x, y) => x - y);
    const s = src[Math.floor(src.length / 2)];
    const fits = pairs.map((p, i) => fitPair(p, sizes[i], sizes[i + 1], s));
    const ref = Math.floor((sizes.length - 1) / 2);
    return { s, fovFromFewPoints: !strong.length, free, fits, ref, R: chain(fits.map((f) => f.R), ref) };
  }

  return { mul, tr, apply, rot, pairH, fitPair, hfovDeg, chain, layout, render, pointErrors, solve, MANY };
})();
