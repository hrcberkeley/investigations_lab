/* ========== PANORAMA STITCHING: WORKER ==========
   Runs off the main thread and is terminated after each job, because the OpenCV heap never
   shrinks. Input: { images: [{ name, w, h, data (RGBA) }] } in left-to-right order.
   Output: progress messages, then { type: 'done', image (ImageData), report } or
   { type: 'error', message }. */
/* global cv, StitchCore */
importScripts('../vendor/opencv/opencv.js', 'stitch-core.js');

const WORK_EDGE = 1600; // long edge used for finding points
const RATIO = 0.75; // nearest-neighbour ratio test
const RANSAC_PX = 3; // at work scale
const MIN_INLIERS = 12;

// opencv.js 4.10 hands back a thenable Module; onRuntimeInitialized set afterwards never fires.
// .then is removed so nothing awaits the Module again (it would resolve to itself forever).
const ready = new Promise((resolve) => self.cv.then((m) => { delete m.then; self.cv = m; resolve(); }));

const progress = (text) => postMessage({ type: 'progress', text });

function features(im) {
  const keep = [];
  const t = (x) => (keep.push(x), x);
  try {
    const scale = Math.min(1, WORK_EDGE / Math.max(im.w, im.h));
    const rgba = t(cv.matFromImageData(new ImageData(im.data, im.w, im.h)));
    const gray = t(new cv.Mat());
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    if (scale < 1) cv.resize(gray, gray, new cv.Size(Math.round(im.w * scale), Math.round(im.h * scale)), 0, 0, cv.INTER_AREA);
    const kp = t(new cv.KeyPointVector()), desc = new cv.Mat(), det = t(new cv.AKAZE()), none = t(new cv.Mat());
    det.detectAndCompute(gray, none, kp, desc);
    const pts = new Float64Array(kp.size() * 2);
    for (let i = 0; i < kp.size(); i++) { const p = kp.get(i).pt; pts[2 * i] = p.x / scale; pts[2 * i + 1] = p.y / scale; }
    return { pts, desc, scale };
  } finally { keep.forEach((m) => m.delete()); }
}

// Matches photo b against photo a; returns inlier point pairs in full-resolution pixels.
function match(fa, fb) {
  const keep = [];
  const t = (x) => (keep.push(x), x);
  try {
    if (fa.desc.rows < 2 || fb.desc.rows < 2) return { matches: 0, pa: [], pb: [] };
    const bf = t(new cv.BFMatcher(cv.NORM_HAMMING, false)), knn = t(new cv.DMatchVectorVector());
    bf.knnMatch(fb.desc, fa.desc, knn, 2);
    const pa = [], pb = [];
    for (let i = 0; i < knn.size(); i++) {
      const m = knn.get(i);
      if (m.size() === 2 && m.get(0).distance < RATIO * m.get(1).distance) {
        const q = m.get(0).queryIdx, r = m.get(0).trainIdx;
        pb.push(fb.pts[2 * q], fb.pts[2 * q + 1]); pa.push(fa.pts[2 * r], fa.pts[2 * r + 1]);
      }
      m.delete();
    }
    const n = pa.length / 2;
    if (n < 4) return { matches: n, pa: [], pb: [] };
    const mask = t(new cv.Mat());
    t(cv.findHomography(t(cv.matFromArray(n, 1, cv.CV_32FC2, pb)), t(cv.matFromArray(n, 1, cv.CV_32FC2, pa)), cv.RANSAC, RANSAC_PX / fa.scale, mask));
    const ia = [], ib = [];
    for (let i = 0; i < n; i++) if (mask.data[i]) { ia.push(pa[2 * i], pa[2 * i + 1]); ib.push(pb[2 * i], pb[2 * i + 1]); }
    return { matches: n, pa: ia, pb: ib };
  } finally { keep.forEach((m) => m.delete()); }
}

onmessage = async ({ data }) => {
  const feats = [];
  try {
    progress('Loading the image library…');
    await ready;
    const ims = data.images;
    for (let i = 0; i < ims.length; i++) { progress(`Finding detail in photo ${i + 1} of ${ims.length}…`); feats.push(features(ims[i])); }

    const pairs = [];
    for (let i = 0; i + 1 < ims.length; i++) {
      progress(`Matching photos ${i + 1} and ${i + 2}…`);
      const m = match(feats[i], feats[i + 1]);
      const inliers = m.pa.length / 2;
      if (inliers < MIN_INLIERS) {
        throw new Error(`Photos ${i + 1} and ${i + 2} ("${ims[i].name}" and "${ims[i + 1].name}") share too little matching detail to line up (${inliers} consistent points; at least ${MIN_INLIERS} are needed). Check that they overlap by about a third and are in left-to-right order.`);
      }
      pairs.push({ matches: m.matches, inliers, pts: m });
    }

    progress('Fitting the camera turn between photos…');
    const free = pairs.map((p, i) => StitchCore.fitPair(p.pts, ims[i], ims[i + 1]));
    const sList = free.map((f) => f.s).sort((x, y) => x - y);
    const s = sList[Math.floor(sList.length / 2)];
    const fits = pairs.map((p, i) => StitchCore.fitPair(p.pts, ims[i], ims[i + 1], s));
    const ref = Math.floor((ims.length - 1) / 2);
    const R = StitchCore.chain(fits.map((f) => f.R), ref);

    const warnings = [];
    const fov = StitchCore.hfovDeg(s);
    if (fov < 15 || fov > 120) warnings.push(`The estimated field of view (${fov.toFixed(1)}°) is unusual, so the photos may not be from the same spot or may be cropped differently.`);
    const fovs = free.map((f) => StitchCore.hfovDeg(f.s));
    if (Math.max(...fovs) - Math.min(...fovs) > 5) warnings.push('The photos disagree about the field of view, which usually means a zoom change or cropping between them. Expect misalignment at the seams.');
    fits.forEach((f, i) => { if (f.rmse > 3) warnings.push(`Photos ${i + 1} and ${i + 2} line up only to ${f.rmse.toFixed(1)} px. The camera probably moved between them (parallax) or something in the overlap moved.`); });

    progress('Projecting onto the panorama…');
    const L = StitchCore.layout(ims.map((im, i) => ({ ...im, R: R[i] })), s, ref, data.maxPixels);
    const out = StitchCore.render(ims.map((im, i) => ({ ...im, R: R[i] })), s, L, new Uint8ClampedArray(L.W * L.H * 4));
    const image = new ImageData(out, L.W, L.H);

    const round = (a, d = 1) => Array.from(a, (v) => Math.round(v * 10 ** d) / 10 ** d);
    const report = {
      reference: ref,
      fieldOfViewDeg: fov,
      spanDeg: (L.tMax - L.tMin) * 180 / Math.PI,
      degreesPerPixel: L.degPerPx,
      size: { width: L.W, height: L.H },
      // Bearing of the left edge relative to the reference photo's centre, positive to the right.
      leftEdgeDeg: L.tMin * 180 / Math.PI,
      rotations: R.map((r) => round(r, 6)),
      pairs: pairs.map((p, i) => ({
        photos: [i + 1, i + 2], matches: p.matches, inliers: p.inliers,
        rmsePx: fits[i].rmse, rmseDeg: fits[i].rmseDeg, fieldOfViewDeg: fovs[i],
        points: { left: round(p.pts.pa), right: round(p.pts.pb) }
      })),
      warnings
    };
    postMessage({ type: 'done', image, report }, [image.data.buffer]);
  } catch (error) {
    postMessage({ type: 'error', message: typeof error === 'number' ? `The image library failed (code ${error}).` : String(error && error.message || error) });
  } finally {
    feats.forEach((f) => f.desc.delete());
  }
};
