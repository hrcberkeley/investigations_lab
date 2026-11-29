// Embeds texts with multilingual E5 small. Runs as a module worker so the page stays responsive.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

const MODEL = 'Xenova/multilingual-e5-small';
const REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78'; // pinned commit on Hugging Face
env.allowLocalModels = false;

let extractor = null;
const seen = {};
function load() {
  extractor ??= pipeline('feature-extraction', MODEL, {
    revision: REVISION, dtype: 'q8', device: 'wasm',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return;
      seen[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(seen).reduce((a, v) => [a[0] + v[0], a[1] + v[1]], [0, 0]);
      self.postMessage({ type: 'download', loaded: l, total: t });
    },
  });
  return extractor;
}

// E5 expects a prefix; "query: " is the recommended one for clustering and similarity.
const embed = async (texts) => (await (await load())(texts.map((t) => 'query: ' + t), { pooling: 'mean', normalize: true })).tolist();

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'embed') {
      const { texts, batch } = data;
      await load();
      for (let i = 0; i < texts.length; i += batch) {
        const vecs = await embed(texts.slice(i, i + batch));
        self.postMessage({ type: 'batch', vecs, done: Math.min(i + batch, texts.length) });
      }
      self.postMessage({ type: 'done' });
    } else if (data.type === 'query') {
      self.postMessage({ type: 'qvec', vec: (await embed([data.text]))[0] });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
};
