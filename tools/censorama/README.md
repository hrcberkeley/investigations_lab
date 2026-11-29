# Censorama

Censorama plays a video with every person it detects covered by a solid shape, so investigators can follow what happens in distressing footage with less exposure to injuries and bodies. It runs entirely in the browser: the video is read on the device and never uploaded.

It is a viewing aid, not an anonymisation or redaction tool, and it cannot save a masked copy.

## Limits

The model misses people. It does worst with people lying on the ground, in unusual poses, partly hidden, very small in the frame, or in poor light, and it does not mask blood, injuries or remains on their own. Masking therefore lowers exposure but does not remove it. The "Blur the whole picture" option blurs every frame as well as masking people, for footage where a miss would be harmful.

## How the masking fails closed

The `<video>` element is hidden and is never painted to the screen. For each step the app copies the current video picture into an offscreen canvas once, runs the model on that copy, and only then draws that same copy with its own mask onto the visible canvas. When the model is slower than the video, fewer pictures are shown per second; the pictures in between are skipped rather than shown with an old mask. Until the first mask is ready, after every seek, after a model change and after any error, the visible canvas is painted black. Masks are grown by about 1% of the picture width to cover edges the coarse mask cuts off.

## Models

| Model | Where it comes from | Size | Licence |
|---|---|---|---|
| YOLO11n-seg (default) | `yolo11n-seg.onnx` in this folder | 12 MB | AGPL-3.0 (Ultralytics) |
| YOLO11s-seg | `yolo11s-seg.onnx` in this folder | 41 MB | AGPL-3.0 (Ultralytics) |
| YOLO26n-seg, YOLO26s-seg | Hugging Face `AXERA-TECH/yolo26-seg`, pinned to commit `a77ff1c` | 11 / 42 MB | AGPL-3.0 (Ultralytics) |
| RF-DETR Seg Nano, Small | Hugging Face `PierreMarieCurie/rf-detr-onnx`, pinned to commit `94f9197` | 123 MB each | Apache-2.0 (Roboflow) |

The YOLO weights are AGPL-3.0, so a site that serves them should publish its source under the AGPL. RF-DETR has a permissive licence but takes seconds per picture in a browser. `yolo11s-seg.onnx` is larger than the 25 MiB per-file limit of Cloudflare Pages, so it needs hosting elsewhere (for example a lab-owned Hugging Face repository pinned by commit) before deployment there. The YOLO26 and RF-DETR files sit in personal Hugging Face accounts; moving them to a lab-owned repository would remove that dependency.

## Files

- `index.html`, `styles.css`, `app.js`: the app, with the shared look from `../shared/toolkit.css`.
- `ort.all.min.mjs` and `wasm/ort-wasm-simd-threaded.jsep.{mjs,wasm}`: onnxruntime-web 1.23.2 (MIT), the only runtime files the app loads. It tries WebGPU, then WebGL, then WebAssembly.
- `yolo11n-seg.onnx`, `yolo11s-seg.onnx`: model weights.

## Running it

Serve the repository root with any static server, for example `python3 -m http.server 8000`, and open `/censorama/`. There is no build step.
