/**
 * audio-extractor.js: turns a media file into 16 kHz mono windows for Whisper.
 *
 * Two paths, chosen by canStream():
 *   - MP4 family (mp4, m4a, mov) with WebCodecs: demux with mp4box.js, decode
 *     two minutes at a time, so decoded audio is never held in full. The
 *     encoded audio track is still read into memory (tens of MB per hour).
 *   - Everything else (WAV, MP3, OGG, FLAC, WebM, MKV): decodeAudioData on the
 *     whole file, which holds the file plus about 230 MB per hour of audio.
 *     wholeFileWindows() then hands it out in the same two-minute windows.
 * If streaming throws, the caller retries with the whole-file path.
 *
 * Known limitation: windows do not overlap, so a word that lands exactly on a
 * two-minute boundary can be split or dropped.
 *
 * gateSilence() is the hallucination guard: it removes long quiet stretches
 * before a window reaches Whisper, and returns a map to put timestamps back.
 */

const MP4BOX_URL = 'https://cdn.jsdelivr.net/npm/mp4box@0.5.2/+esm';
const TARGET_RATE = 16000;
export const WINDOW_SECONDS = 120;

const STREAMABLE = /\.(mp4|m4a|m4v|mov)$/i;
export const MEDIA_EXT = /\.(mp3|wav|m4a|m4v|aac|flac|ogg|oga|opus|webm|mp4|mov|mkv|wma|aiff?)$/i;

export function canStream(file) {
    if (typeof AudioDecoder === 'undefined') return false;
    const t = (file.type || '').toLowerCase();
    return t.includes('mp4') || t.includes('m4a') || t.includes('quicktime') || STREAMABLE.test(file.name || '');
}

/** Rough peak memory, in bytes, of the whole-file path for this file. */
export function wholeFileBytes(file, durationSec) {
    return file.size + (durationSec || 0) * TARGET_RATE * 4 * 2;   // file + stereo-at-16k decode
}

/** Decode the whole file, then yield it in the same shape as streamAudioWindows. */
export async function* wholeFileWindows(file, opts = {}) {
    const windowSeconds = opts.windowSeconds ?? WINDOW_SECONDS;
    opts.onStage?.('Decoding the whole file');
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: TARGET_RATE });
    let mono;
    try {
        const buf = await ctx.decodeAudioData(await file.arrayBuffer());
        mono = buf.getChannelData(0);
        if (buf.numberOfChannels > 1) {
            const R = buf.getChannelData(1), m = new Float32Array(mono.length);
            for (let i = 0; i < m.length; i++) m[i] = (mono[i] + R[i]) / 2;
            mono = m;
        }
    } catch (err) {
        throw new Error(`The browser could not decode this file (${err.message || err.name}).`);
    } finally {
        ctx.close();
    }
    const size = windowSeconds * TARGET_RATE;
    const totalWindows = Math.max(1, Math.ceil(mono.length / size));
    yield { meta: true, totalWindows, durationSec: mono.length / TARGET_RATE };
    for (let w = 0; w < totalWindows; w++) {
        // slice, not subarray: the window's buffer is transferred to the worker.
        yield { audio: mono.slice(w * size, (w + 1) * size), offsetSec: w * windowSeconds, windowIndex: w + 1, totalWindows };
    }
}

/**
 * Energy gate. Splits audio into 30 ms frames, keeps frames louder than a
 * threshold set from the clip's own noise floor, pads and merges them, and
 * drops the rest. Returns { audio, segs, keptSec, droppedSec }, where segs maps
 * gated time back to original time (see ungate).
 * ponytail: energy, not a trained VAD. Steady loud noise (music, generators,
 * crowds) passes through untouched. Swap in Silero VAD if that matters.
 */
export function gateSilence(audio, rate = TARGET_RATE) {
    const F = Math.round(rate * 0.03), n = Math.floor(audio.length / F);
    const total = audio.length / rate;
    if (n < 4) return { audio, segs: [{ at: 0, from: 0 }], keptSec: total, droppedSec: 0 };
    const db = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        let s = 0;
        for (let j = i * F, e = j + F; j < e; j++) s += audio[j] * audio[j];
        db[i] = 10 * Math.log10(s / F + 1e-12);
    }
    const sorted = Float32Array.from(db).sort(), q = (p) => sorted[Math.floor(p * (n - 1))];
    // Above -50 dBFS, 10 dB over the quiet floor, and no more than 20 dB under the loud parts.
    const thr = Math.max(-50, Math.min(q(0.1) + 10, q(0.9) - 20));
    const PAD = 10, GAP = 34, MIN = 3;   // frames: 0.3 s padding, merge gaps under 1 s, ignore clicks under 90 ms
    const runs = [];
    for (let i = 0; i < n; i++) {
        if (db[i] <= thr) continue;
        let j = i; while (j + 1 < n && db[j + 1] > thr) j++;
        if (j - i + 1 >= MIN) {
            const a = Math.max(0, i - PAD), b = Math.min(n, j + 1 + PAD), last = runs[runs.length - 1];
            if (last && a - last[1] < GAP) last[1] = b; else runs.push([a, b]);
        }
        i = j;
    }
    if (!runs.length) return { audio: new Float32Array(0), segs: [], keptSec: 0, droppedSec: total };
    if (runs.length === 1 && runs[0][0] === 0 && runs[0][1] === n) {
        return { audio, segs: [{ at: 0, from: 0 }], keptSec: total, droppedSec: 0 };
    }
    // Kept stretches are joined with 0.4 s of silence, so Whisper ends a phrase
    // in the gap and its timestamps map cleanly back (see ungate).
    const JOIN = Math.round(rate * 0.4);
    let len = JOIN * (runs.length - 1);
    for (const [a, b] of runs) len += (b - a) * F;
    const out = new Float32Array(len), segs = [];
    let o = 0, kept = 0;
    for (const [a, b] of runs) {
        segs.push({ at: o / rate, from: (a * F) / rate, len: ((b - a) * F) / rate });
        out.set(audio.subarray(a * F, b * F), o);
        o += (b - a) * F + JOIN; kept += (b - a) * F;
    }
    return { audio: out, segs, keptSec: kept / rate, droppedSec: total - kept / rate };
}

/**
 * Map a time in gated audio back to the original. A time inside a joining gap
 * snaps to the end of the stretch before it (isEnd) or the start of the next.
 */
export function ungate(t, segs, isEnd = false) {
    for (let i = 0; i < segs.length; i++) {
        const g = segs[i];
        if (g.len === undefined || t < g.at + g.len) return t < g.at ? (isEnd && i ? segs[i - 1].from + segs[i - 1].len : g.from) : g.from + (t - g.at);
        if (i + 1 < segs.length && t < segs[i + 1].at) return isEnd ? g.from + g.len : segs[i + 1].from;
    }
    const last = segs[segs.length - 1];
    return last.from + last.len;
}

/**
 * Async generator yielding decoded 16 kHz mono windows.
 *
 * First yield is metadata: { meta: true, totalWindows, durationSec }.
 * Subsequent yields are windows: { audio: Float32Array, offsetSec, windowIndex, totalWindows }.
 *
 * Backpressure is automatic: `for await` only pulls the next window after the
 * caller finishes awaiting the current one, so we decode just one batch ahead.
 */
export async function* streamAudioWindows(file, opts = {}) {
    const windowSeconds = opts.windowSeconds ?? WINDOW_SECONDS;
    const onStage = opts.onStage;

    onStage?.('Reading the container');
    const { samples, config, sourceRate, durationSec } = await demux(file);

    // Verify the browser can actually decode this codec before committing.
    const support = await AudioDecoder.isConfigSupported(config);
    if (!support.supported) {
        throw new Error('WebCodecs cannot decode this audio codec: ' + config.codec);
    }

    // Decoder output frames land here for the current batch, then get drained.
    let batchFrames = [];
    let decodeError = null;

    const decoder = new AudioDecoder({
        output: (audioData) => {
            try { batchFrames.push(toMonoFloat32(audioData)); }
            finally { audioData.close(); }   // release decoded frame immediately
        },
        error: (e) => { decodeError = e; },
    });
    decoder.configure(config);

    const totalWindows = Math.max(1, Math.ceil((durationSec || 0) / windowSeconds) || 1);
    yield { meta: true, totalWindows, durationSec };

    let emitted16k = 0;     // running count of emitted target-rate samples → time offset
    let batch = [];
    let batchDur = 0;
    let windowIndex = 0;

    const decodeBatch = async () => {
        batchFrames = [];
        for (const s of batch) {
            decoder.decode(new EncodedAudioChunk({
                type: 'key',  // audio frames are independently decodable
                timestamp: Math.round((s.cts / s.timescale) * 1e6),
                duration:  Math.round((s.duration / s.timescale) * 1e6),
                data: s.data,
            }));
        }
        await decoder.flush();
        if (decodeError) throw decodeError;

        const source = concatFloat32(batchFrames);
        batchFrames = [];                                  // free decoded PCM
        const audio = resampleTo16k(source, sourceRate);   // → 16 kHz mono

        const offsetSec = emitted16k / TARGET_RATE;
        emitted16k += audio.length;
        windowIndex += 1;
        batch = [];
        batchDur = 0;
        return { audio, offsetSec, windowIndex, totalWindows };
    };

    onStage?.('Decoding audio in two-minute pieces');
    for (const s of samples) {
        batch.push(s);
        batchDur += s.duration / s.timescale;
        if (batchDur >= windowSeconds) {
            yield await decodeBatch();
        }
    }
    if (batch.length) {
        yield await decodeBatch();
    }

    decoder.close();
}

// ── Demux ──────────────────────────────────────────────────────────────────
async function demux(file) {
    const mod = await import(/* @vite-ignore */ MP4BOX_URL);
    const MP4Box = mod.default ?? mod;
    if (!MP4Box || typeof MP4Box.createFile !== 'function') {
        throw new Error('mp4box.js failed to load');
    }
    const mp4box = MP4Box.createFile();

    return new Promise((resolve, reject) => {
        const samples = [];
        let config = null, sourceRate = 0, durationSec = 0, ready = false;

        mp4box.onError = (e) => reject(new Error('Demux error: ' + e));

        mp4box.onReady = (info) => {
            const track = info.audioTracks && info.audioTracks[0];
            if (!track) { reject(new Error('No audio track found in this file')); return; }

            sourceRate = track.audio.sample_rate;
            durationSec = (info.duration && info.timescale)
                ? info.duration / info.timescale
                : (track.movie_duration && track.movie_timescale)
                    ? track.movie_duration / track.movie_timescale
                    : 0;

            config = {
                codec: track.codec,
                sampleRate: track.audio.sample_rate,
                numberOfChannels: track.audio.channel_count,
            };
            const description = getDecoderDescription(mp4box, track);
            if (description) config.description = description;

            ready = true;
            mp4box.setExtractionOptions(track.id, null, { nbSamples: 1000 });
            mp4box.start();
        };

        mp4box.onSamples = (id, _user, list) => {
            for (const s of list) {
                samples.push({
                    data: s.data.slice(0),   // copy → detach from mp4box internal buffers
                    cts: s.cts,
                    duration: s.duration,
                    timescale: s.timescale,
                });
            }
            // Let mp4box free buffer ranges it no longer needs.
            mp4box.releaseUsedSamples(id, list[list.length - 1].number + 1);
        };

        readFileSlices(file, mp4box)
            .then(() => {
                mp4box.flush();
                if (!ready) reject(new Error('Could not parse container (missing moov)'));
                else resolve({ samples, config, sourceRate, durationSec });
            })
            .catch(reject);
    });
}

/** Feed the file to mp4box in slices so we never hold a second full copy. */
async function readFileSlices(file, mp4box, chunkSize = 4 * 1024 * 1024) {
    let offset = 0;
    while (offset < file.size) {
        const buf = await file.slice(offset, offset + chunkSize).arrayBuffer();
        buf.fileStart = offset;
        mp4box.appendBuffer(buf);
        offset += buf.byteLength;
    }
}

/**
 * Pull the codec-specific decoder config out of the sample description box.
 * AAC needs its AudioSpecificConfig (from esds); FLAC needs dfLa; MP3 needs
 * nothing. Anything we can't extract, we return null and let the decoder try
 * bare — and if that fails, isConfigSupported / flush throws → fallback.
 */
function getDecoderDescription(mp4box, track) {
    const trak = mp4box.getTrackById(track.id);
    const entries = trak?.mdia?.minf?.stbl?.stsd?.entries || [];
    for (const entry of entries) {
        if (entry.esds) {   // AAC
            try {
                const dsi = entry.esds.esd.descs[0].descs[0];
                if (dsi?.data) return new Uint8Array(dsi.data);
            } catch (_) { /* keep looking */ }
        }
        if (entry.dfLa?.data) {   // FLAC
            return new Uint8Array(entry.dfLa.data);
        }
    }
    return null;
}

// ── PCM helpers ──────────────────────────────────────────────────────────────
/** Convert one decoded AudioData frame to mono Float32 at its source rate. */
function toMonoFloat32(audioData) {
    const ch = audioData.numberOfChannels;
    const frames = audioData.numberOfFrames;

    if (ch === 1) {
        const out = new Float32Array(frames);
        audioData.copyTo(out, { planeIndex: 0, format: 'f32-planar' });
        return out;
    }

    // Mix down the first two channels (sufficient for speech).
    const a = new Float32Array(frames);
    const b = new Float32Array(frames);
    audioData.copyTo(a, { planeIndex: 0, format: 'f32-planar' });
    audioData.copyTo(b, { planeIndex: 1, format: 'f32-planar' });
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) out[i] = (a[i] + b[i]) * 0.5;
    return out;
}

function concatFloat32(arrays) {
    let len = 0;
    for (const a of arrays) len += a.length;
    const out = new Float32Array(len);
    let o = 0;
    for (const a of arrays) { out.set(a, o); o += a.length; }
    return out;
}

/**
 * Resample to 16 kHz mono.
 *   • Downsample: average the input samples falling in each output window
 *     (a cheap box filter that gives basic anti-aliasing — plenty for speech).
 *   • Upsample: linear interpolation.
 */
function resampleTo16k(input, inputRate) {
    if (!input.length) return input;
    if (inputRate === TARGET_RATE) return input;

    const ratio = inputRate / TARGET_RATE;
    const outLen = Math.max(1, Math.floor(input.length / ratio));
    const out = new Float32Array(outLen);

    if (ratio > 1) {
        for (let i = 0; i < outLen; i++) {
            const start = Math.floor(i * ratio);
            const end = Math.min(input.length, Math.floor((i + 1) * ratio));
            let sum = 0, n = 0;
            for (let j = start; j < end; j++) { sum += input[j]; n++; }
            out[i] = n ? sum / n : input[start] || 0;
        }
    } else {
        for (let i = 0; i < outLen; i++) {
            const pos = i * ratio;
            const i0 = Math.floor(pos);
            const frac = pos - i0;
            const s0 = input[i0] ?? 0;
            const s1 = input[i0 + 1] ?? s0;
            out[i] = s0 + (s1 - s0) * frac;
        }
    }
    return out;
}
