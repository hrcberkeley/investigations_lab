// Web Worker for importing Zeeschuimer NDJSON/JSON exports.
//
// Reading, JSON parsing, normalization and the columnar index all run here, so a
// 50k-post file never blocks the page. Posts come back in batches (each one a
// small structured-clone hop on the main thread), then the index with its typed
// arrays transferred.
//
//   in:  { file }
//   out: { type: 'progress', percent, message }*
//        { type: 'posts', posts }*
//        { type: 'done', index, platformCounts, skipped }
//        { type: 'error', error }

import { ProgressiveFileLoader, buildColumnarIndex } from './performance-utils.js';
import { normalizeRawData } from './normalization.js';

const BATCH = 5000;
const progress = (percent, message) => self.postMessage({ type: 'progress', percent, message });

self.onmessage = async ({ data: { file } }) => {
  try {
    const loader = new ProgressiveFileLoader((pct) => { if (pct <= 50) progress(pct, `Reading the file: ${Math.round(pct * 2)}%`); }, null);
    let parsed = await loader.loadNDJSON(file);
    // A file that is one JSON array (not one post per line) parses as one item.
    if (parsed.length === 1 && Array.isArray(parsed[0])) parsed = parsed[0];

    const posts = new Array(parsed.length);
    const platformCounts = {};
    for (let i = 0; i < parsed.length; i += BATCH) {
      const batch = normalizeRawData(parsed.slice(i, i + BATCH));
      for (let j = 0; j < batch.length; j++) {
        posts[i + j] = batch[j];
        const p = batch[j].platform || 'unknown';
        platformCounts[p] = (platformCounts[p] || 0) + 1;
      }
      self.postMessage({ type: 'posts', posts: batch });
      progress(50 + 40 * Math.min(1, (i + BATCH) / parsed.length), `Reading posts: ${Math.min(i + BATCH, parsed.length).toLocaleString('en-US')} of ${parsed.length.toLocaleString('en-US')}`);
    }
    parsed = null;

    progress(92, 'Indexing authors, hashtags and links');
    const index = buildColumnarIndex(posts);
    const transfer = Object.values(index).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer);
    self.postMessage({ type: 'done', index, platformCounts }, transfer);
  } catch (error) {
    self.postMessage({ type: 'error', error: error.message });
  }
};
