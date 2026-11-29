import * as ort from "./ort.all.min.mjs"; // onnxruntime-web 1.23.2, vendored; it loads wasm/ort-wasm-simd-threaded.jsep.*

ort.env.wasm.wasmPaths = new URL("./wasm/", import.meta.url).href;

/* Models. Ultralytics YOLO11 and YOLO26 weights are AGPL-3.0; RF-DETR weights are Apache-2.0.
   Remote files are pinned to a Hugging Face commit so they cannot change without a code change. */
const YOLO26 = "https://huggingface.co/AXERA-TECH/yolo26-seg/resolve/a77ff1c933e84889e711d63982e8269dd685b30d/";
const RFDETR = "https://huggingface.co/PierreMarieCurie/rf-detr-onnx/resolve/94f91976449c187be38e649863e3dadecc312437/";
const AGPL = "AGPL-3.0 (Ultralytics)";
const MODELS = {
  yolo11n: { label: "YOLO11n", family: "yolo-seg", url: "./yolo11n-seg.onnx", size: "12 MB", where: "this site", licence: AGPL,
    text: "The default. It keeps up with playback on most laptops, and it is the most likely to miss small or partly hidden people." },
  yolo11s: { label: "YOLO11s", family: "yolo-seg", url: "./yolo11s-seg.onnx", size: "41 MB", where: "this site", licence: AGPL,
    text: "Misses fewer small and partly hidden people than YOLO11n, and shows fewer pictures per second." },
  yolo26n: { label: "YOLO26n", family: "yolo-seg", url: YOLO26 + "yolo26n-seg_640x640.onnx", size: "11 MB", where: "Hugging Face", licence: AGPL,
    text: "A newer model of the same size as YOLO11n, converted to ONNX by a third party (AXERA-TECH)." },
  yolo26s: { label: "YOLO26s", family: "yolo-seg", url: YOLO26 + "yolo26s-seg_640x640.onnx", size: "42 MB", where: "Hugging Face", licence: AGPL,
    text: "The larger YOLO26 model from the same third-party conversion, slower than YOLO26n." },
  rfdetrNano: { label: "RF-DETR Seg Nano", family: "rfdetr-seg", url: RFDETR + "rf-detr-seg-nano.onnx", size: "123 MB", where: "Hugging Face", licence: "Apache-2.0 (Roboflow)",
    text: "A different model family with a permissive licence. In a browser it can take seconds per picture, so playback becomes a slide show." },
  rfdetrSmall: { label: "RF-DETR Seg Small", family: "rfdetr-seg", url: RFDETR + "rf-detr-seg-small.onnx", size: "123 MB", where: "Hugging Face", licence: "Apache-2.0 (Roboflow)",
    text: "Slightly more accurate than Nano and just as slow in a browser." },
};

const $ = (s) => document.querySelector(s);
const video = $("#src");
const out = $("#out");
const outCtx = out.getContext("2d");
const veil = $("#veil");
// The one captured picture that is being masked. It is drawn to the screen only with its own mask.
const frame = document.createElement("canvas");
const frameCtx = frame.getContext("2d");
const maskOverlayCanvas = document.createElement("canvas");
const maskOverlayCtx = maskOverlayCanvas.getContext("2d");
let tinyMaskCanvas = null;
let tinyMaskCtx = null;
let tinyMaskImageData = null;

let confidenceThreshold = 0.35;
let maskThreshold = 0.4;
let iouThreshold = 0.45;

let modelKey = "yolo11n";
let session = null;
let modelState = "idle";
let modelErr = "";
let file = null;
let meta = null; // { w, h, dur } or { error }
let gen = 0; // bumped on every seek, new file and model change; results from an older generation are dropped
let busy = false;
let dirty = true;
let shownTime = -1;
let shown = false;
let people = 0;
let msPerPicture = 0;
let warm = 0;

const status = (msg) => { $("#status").textContent = msg; };
const fmtTime = (s) => {
  if (!Number.isFinite(s)) return "0:00";
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readDimensions(m) {
  if (!m) return null;
  return [m.dimensions, m.dims, m.shape].find(Array.isArray) || null;
}

function getInputSizeFromSession(s, fallbackSize) {
  const md = s.inputMetadata || {};
  const dims = readDimensions(md[s.inputNames[0]] || Object.values(md)[0]);
  if (Array.isArray(dims) && dims.length >= 4) {
    const h = Number(dims[2]), w = Number(dims[3]);
    if (Number.isFinite(h) && Number.isFinite(w) && h > 0 && w > 0) return { width: w, height: h };
  }
  return { width: fallbackSize, height: fallbackSize };
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function softmax(values) {
  let maxValue = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    if (values[i] > maxValue) maxValue = values[i];
  }
  let sum = 0;
  const exps = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const v = Math.exp(values[i] - maxValue);
    exps[i] = v;
    sum += v;
  }
  if (sum <= 0) return exps;
  for (let i = 0; i < exps.length; i += 1) {
    exps[i] /= sum;
  }
  return exps;
}

function computeIoU(boxA, boxB) {
  const x1 = Math.max(boxA[0], boxB[0]);
  const y1 = Math.max(boxA[1], boxB[1]);
  const x2 = Math.min(boxA[0] + boxA[2], boxB[0] + boxB[2]);
  const y2 = Math.min(boxA[1] + boxA[3], boxB[1] + boxB[3]);

  if (x2 <= x1 || y2 <= y1) return 0;

  const intersection = (x2 - x1) * (y2 - y1);
  const areaA = boxA[2] * boxA[3];
  const areaB = boxB[2] * boxB[3];
  return intersection / (areaA + areaB - intersection);
}

function nms(boxes, scores) {
  const sorted = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
  const keep = [];

  while (sorted.length > 0) {
    const candidate = sorted.shift();
    keep.push(candidate);
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const overlap = computeIoU(boxes[candidate], boxes[sorted[i]]);
      if (overlap > iouThreshold) {
        sorted.splice(i, 1);
      }
    }
  }

  return keep;
}

function createInputTensor(source, width, height, family) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;

  const hw = width * height;
  const chw = new Float32Array(3 * hw);

  if (family === "rfdetr-seg") {
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < hw; i += 1) {
      const r = rgba[i * 4] / 255;
      const g = rgba[i * 4 + 1] / 255;
      const b = rgba[i * 4 + 2] / 255;
      chw[i] = (r - mean[0]) / std[0];
      chw[hw + i] = (g - mean[1]) / std[1];
      chw[2 * hw + i] = (b - mean[2]) / std[2];
    }
  } else {
    for (let i = 0; i < hw; i += 1) {
      chw[i] = rgba[i * 4] / 255;
      chw[hw + i] = rgba[i * 4 + 1] / 255;
      chw[2 * hw + i] = rgba[i * 4 + 2] / 255;
    }
  }

  return new ort.Tensor("float32", chw, [1, 3, height, width]);
}

function decodeYoloSegmentation(outputs, s) {
  const outputTensors = s.outputNames.map((name) => outputs[name]);
  const inputSize = s.inputSize;

  const protoCandidate = outputTensors.find(
    (t) =>
      t.dims.length === 4 &&
      t.dims[0] === 1 &&
      t.dims[1] > 8 &&
      t.dims[1] <= 128 &&
      t.dims[2] === t.dims[3] &&
      t.dims[2] >= 96,
  );

  const nhwcHeads = outputTensors.filter(
    (t) =>
      t.dims.length === 4 &&
      t.dims[0] === 1 &&
      t.dims[1] === t.dims[2] &&
      t.dims[1] >= 10 &&
      t.dims[1] <= 160 &&
      t.dims[3] > 1,
  );

  // YOLO26 exported heads: per-scale NHWC tensors for boxes/classes/mask coeffs, plus one proto tensor.
  if (protoCandidate && nhwcHeads.length >= 6) {
    const proto = protoCandidate.data;
    const protoChannels = protoCandidate.dims[1];
    const protoHeight = protoCandidate.dims[2];
    const protoWidth = protoCandidate.dims[3];

    const headsBySize = new Map();
    for (const tensor of nhwcHeads) {
      if (tensor === protoCandidate) continue;
      const size = tensor.dims[1];
      const list = headsBySize.get(size) || [];
      list.push(tensor);
      headsBySize.set(size, list);
    }

    const scales = [];
    for (const [size, tensors] of headsBySize.entries()) {
      const boxTensor = tensors.find((t) => t.dims[3] === 4);
      const maskTensor = tensors.find((t) => t.dims[3] === protoChannels);
      const classTensor = tensors.find((t) => t !== boxTensor && t !== maskTensor);
      if (boxTensor && maskTensor && classTensor) {
        scales.push({
          size,
          strideX: inputSize.width / size,
          strideY: inputSize.height / size,
          box: boxTensor,
          cls: classTensor,
          coeff: maskTensor,
          classCount: classTensor.dims[3],
        });
      }
    }

    if (scales.length > 0) {
      const boxes = [];
      const scores = [];
      const maskCoeffs = [];

      for (const scale of scales) {
        const { size, strideX, strideY, box, cls, coeff, classCount } = scale;
        const boxData = box.data;
        const clsData = cls.data;
        const coeffData = coeff.data;

        for (let y = 0; y < size; y += 1) {
          for (let x = 0; x < size; x += 1) {
            const base = (y * size + x) * 4;
            const l = boxData[base + 0];
            const t = boxData[base + 1];
            const r = boxData[base + 2];
            const b = boxData[base + 3];

            let bestClass = -1;
            let bestScore = -1;
            const clsBase = (y * size + x) * classCount;
            for (let c = 0; c < classCount; c += 1) {
              const raw = clsData[clsBase + c];
              const score = raw >= 0 && raw <= 1 ? raw : sigmoid(raw);
              if (score > bestScore) {
                bestScore = score;
                bestClass = c;
              }
            }

            if (bestClass !== 0 || bestScore < confidenceThreshold) continue;

            const cx = (x + 0.5) * strideX;
            const cy = (y + 0.5) * strideY;
            const x1 = Math.max(0, cx - l * strideX);
            const y1 = Math.max(0, cy - t * strideY);
            const x2 = Math.min(inputSize.width, cx + r * strideX);
            const y2 = Math.min(inputSize.height, cy + b * strideY);
            const w = x2 - x1;
            const h = y2 - y1;

            if (w <= 1 || h <= 1) continue;

            boxes.push([x1, y1, w, h]);
            scores.push(bestScore);

            const coeffBase = (y * size + x) * protoChannels;
            const coeffs = new Float32Array(protoChannels);
            for (let m = 0; m < protoChannels; m += 1) {
              coeffs[m] = coeffData[coeffBase + m];
            }
            maskCoeffs.push(coeffs);
          }
        }
      }

      return {
        boxes,
        scores,
        maskCoeffs,
        proto,
        protoChannels,
        protoHeight,
        protoWidth,
      };
    }
  }

  const rank3 = outputTensors.filter((t) => t.dims.length === 3);
  const rank4 = outputTensors.filter((t) => t.dims.length === 4);
  const rank2 = outputTensors.filter((t) => t.dims.length === 2);
  if (rank3.length === 0) {
    throw new Error("Unexpected YOLO segmentation output tensor structure (no rank-3 heads).");
  }

  const parseRank3 = (tensor) => {
    const d1 = tensor.dims[1];
    const d2 = tensor.dims[2];
    const channelAxis = d1 <= d2 ? 1 : 2;
    const channels = channelAxis === 1 ? d1 : d2;
    const proposals = channelAxis === 1 ? d2 : d1;
    return {
      tensor,
      channels,
      proposals,
      getValue: (channel, proposal) =>
        channelAxis === 1
          ? tensor.data[channel * proposals + proposal]
          : tensor.data[proposal * channels + channel],
    };
  };

  const parsed = rank3.map(parseRank3);
  let proposals = null;
  let getBox = null;
  let getClass = null;
  let getCoeff = null;
  let classCount = null;
  let maskDim = null;

  const combined = parsed.find((p) => p.channels > 40);
  if (combined) {
    proposals = combined.proposals;
    const inferredMaskDims = [32, 64];
    maskDim = inferredMaskDims.find((m) => combined.channels - 4 - m > 0) || 32;
    classCount = combined.channels - 4 - maskDim;
    if (classCount <= 0) {
      throw new Error("Invalid YOLO combined output dimensions.");
    }
    getBox = (proposal, idx) => combined.getValue(idx, proposal);
    getClass = (proposal, cls) => combined.getValue(4 + cls, proposal);
    getCoeff = (proposal, idx) => combined.getValue(4 + classCount + idx, proposal);
  } else {
    const boxHead = parsed.find((p) => p.channels === 4) || parsed.find((p) => p.channels <= 6);
    const coeffHead = parsed.find((p) => p.channels === 32 || p.channels === 64);
    const classHead = parsed.find((p) => p !== boxHead && p !== coeffHead);

    if (!boxHead || !coeffHead || !classHead) {
      throw new Error("Unsupported YOLO split-head output format.");
    }
    if (
      boxHead.proposals !== coeffHead.proposals ||
      boxHead.proposals !== classHead.proposals
    ) {
      throw new Error("YOLO split-head outputs have mismatched proposal counts.");
    }

    proposals = boxHead.proposals;
    maskDim = coeffHead.channels;
    classCount = classHead.channels;
    getBox = (proposal, idx) => boxHead.getValue(idx, proposal);
    getClass = (proposal, cls) => classHead.getValue(cls, proposal);
    getCoeff = (proposal, idx) => coeffHead.getValue(idx, proposal);
  }

  function buildProtoTensor(expectedMaskDim) {
    const proto4d = rank4.find((t) => t.dims[1] === expectedMaskDim);
    if (proto4d) {
      return {
        proto: proto4d.data,
        protoChannels: proto4d.dims[1],
        protoHeight: proto4d.dims[2],
        protoWidth: proto4d.dims[3],
      };
    }

    const flatCandidates = [...rank3, ...rank2];
    for (const tensor of flatCandidates) {
      const dims = tensor.dims;
      let channels = null;
      let hw = null;

      if (dims.length === 3) {
        if (dims[1] === expectedMaskDim) {
          channels = dims[1];
          hw = dims[2];
        } else if (dims[2] === expectedMaskDim) {
          channels = dims[2];
          hw = dims[1];
        }
      } else if (dims.length === 2) {
        if (dims[0] === expectedMaskDim) {
          channels = dims[0];
          hw = dims[1];
        } else if (dims[1] === expectedMaskDim) {
          channels = dims[1];
          hw = dims[0];
        }
      }

      if (!channels || !hw) continue;
      const side = Math.round(Math.sqrt(hw));
      if (side * side !== hw) continue;

      const arranged = new Float32Array(channels * hw);
      if (dims.length === 3 && dims[1] === channels) {
        arranged.set(tensor.data);
      } else if (dims.length === 3 && dims[2] === channels) {
        for (let i = 0; i < hw; i += 1) {
          for (let c = 0; c < channels; c += 1) {
            arranged[c * hw + i] = tensor.data[i * channels + c];
          }
        }
      } else if (dims.length === 2 && dims[0] === channels) {
        arranged.set(tensor.data);
      } else {
        for (let i = 0; i < hw; i += 1) {
          for (let c = 0; c < channels; c += 1) {
            arranged[c * hw + i] = tensor.data[i * channels + c];
          }
        }
      }

      return {
        proto: arranged,
        protoChannels: channels,
        protoHeight: side,
        protoWidth: side,
      };
    }

    const debugShapes = outputTensors.map((t) => `[${t.dims.join(",")}]`).join(" ");
    throw new Error(`Could not locate YOLO prototype tensor. Outputs: ${debugShapes}`);
  }

  const protoInfo = buildProtoTensor(maskDim);

  const boxes = [];
  const scores = [];
  const maskCoeffs = [];

  for (let i = 0; i < proposals; i += 1) {
    let bestClass = -1;
    let bestScore = -1;

    for (let c = 0; c < classCount; c += 1) {
      const raw = getClass(i, c);
      const score = raw >= 0 && raw <= 1 ? raw : sigmoid(raw);
      if (score > bestScore) {
        bestScore = score;
        bestClass = c;
      }
    }

    if (bestClass === 0 && bestScore >= confidenceThreshold) {
      const cx = getBox(i, 0);
      const cy = getBox(i, 1);
      const w = getBox(i, 2);
      const h = getBox(i, 3);

      boxes.push([cx - w / 2, cy - h / 2, w, h]);
      scores.push(bestScore);

      const coeffs = new Float32Array(maskDim);
      for (let m = 0; m < maskDim; m += 1) {
        coeffs[m] = getCoeff(i, m);
      }
      maskCoeffs.push(coeffs);
    }
  }

  return {
    boxes,
    scores,
    maskCoeffs,
    proto: protoInfo.proto,
    protoChannels: protoInfo.protoChannels,
    protoHeight: protoInfo.protoHeight,
    protoWidth: protoInfo.protoWidth,
  };
}

function pickRfDetrOutputs(outputs, s) {
  const tensors = s.outputNames.map((name) => outputs[name]);

  let logitsTensor = null;
  let boxesTensor = null;
  let masksTensor = null;

  for (const tensor of tensors) {
    if (tensor.dims.length === 4) {
      masksTensor = tensor;
    } else if (tensor.dims.length === 3) {
      const last = tensor.dims[2];
      if (last === 4) {
        boxesTensor = tensor;
      } else {
        logitsTensor = tensor;
      }
    }
  }

  if (!logitsTensor || !boxesTensor || !masksTensor) {
    throw new Error("Unexpected RF-DETR output tensor structure.");
  }

  return { logitsTensor, boxesTensor, masksTensor };
}

function decodeRfDetrSegmentation(outputs, s) {
  const { logitsTensor, boxesTensor, masksTensor } = pickRfDetrOutputs(outputs, s);

  const logits = logitsTensor.data;
  const boxes = boxesTensor.data;

  const numQueries = logitsTensor.dims[1];
  const numClasses = logitsTensor.dims[2];
  const hasNoObjectClass = numClasses > 1;
  const personCandidates = [0, 1];

  const filteredBoxes = [];
  const filteredScores = [];
  const queryIndices = [];
  const effectiveThreshold = Math.min(confidenceThreshold, 0.25);

  for (let q = 0; q < numQueries; q += 1) {
    const classLogits = new Float32Array(numClasses);
    for (let c = 0; c < numClasses; c += 1) {
      classLogits[c] = logits[q * numClasses + c];
    }
    const probs = softmax(classLogits);

    const classUpperBound = hasNoObjectClass ? numClasses - 1 : numClasses;
    let personScore = -1;
    for (const idx of personCandidates) {
      if (idx >= 0 && idx < classUpperBound) {
        personScore = Math.max(personScore, probs[idx]);
      }
    }

    if (personScore >= effectiveThreshold) {
      const cx = boxes[q * 4 + 0];
      const cy = boxes[q * 4 + 1];
      const w = boxes[q * 4 + 2];
      const h = boxes[q * 4 + 3];
      filteredBoxes.push([cx - w / 2, cy - h / 2, w, h]);
      filteredScores.push(personScore);
      queryIndices.push(q);
    }
  }

  return {
    boxes: filteredBoxes,
    scores: filteredScores,
    queryIndices,
    masksTensor,
  };
}

function drawYoloMasks(decoded, keepIndices) {
  if (!maskOverlayCtx) return;

  const { maskCoeffs, proto, protoChannels, protoHeight, protoWidth } = decoded;

  if (!tinyMaskCanvas || tinyMaskCanvas.width !== protoWidth || tinyMaskCanvas.height !== protoHeight) {
    tinyMaskCanvas = document.createElement("canvas");
    tinyMaskCanvas.width = protoWidth;
    tinyMaskCanvas.height = protoHeight;
    tinyMaskCtx = tinyMaskCanvas.getContext("2d");
    tinyMaskImageData = tinyMaskCtx.createImageData(protoWidth, protoHeight);
  }

  const pixels = tinyMaskImageData.data;
  const hw = protoWidth * protoHeight;

  maskOverlayCtx.clearRect(0, 0, maskOverlayCanvas.width, maskOverlayCanvas.height);
  maskOverlayCtx.fillStyle = "black";

  for (const idx of keepIndices) {
    const coeff = maskCoeffs[idx];

    for (let i = 0; i < hw; i += 1) {
      let sum = 0;
      for (let c = 0; c < protoChannels; c += 1) {
        sum += proto[c * hw + i] * coeff[c];
      }

      if (sigmoid(sum) > maskThreshold) {
        const p = i * 4;
        pixels[p] = 0;
        pixels[p + 1] = 0;
        pixels[p + 2] = 0;
        pixels[p + 3] = 255;
      } else {
        pixels[i * 4 + 3] = 0;
      }
    }

    tinyMaskCtx.putImageData(tinyMaskImageData, 0, 0);
    maskOverlayCtx.drawImage(
      tinyMaskCanvas,
      0,
      0,
      maskOverlayCanvas.width,
      maskOverlayCanvas.height,
    );
  }
}

function getMaskSlice(masksTensor, queryIndex) {
  const dims = masksTensor.dims;
  const data = masksTensor.data;

  if (dims.length !== 4) {
    throw new Error("RF-DETR masks tensor must be rank 4.");
  }

  if (dims[0] === 1) {
    const queries = dims[1];
    const h = dims[2];
    const w = dims[3];
    if (queryIndex >= queries) return null;

    const hw = h * w;
    const start = queryIndex * hw;
    return { data, start, h, w };
  }

  const queries = dims[0];
  const channels = dims[1];
  const h = dims[2];
  const w = dims[3];
  if (queryIndex >= queries || channels < 1) return null;

  const hw = h * w;
  const start = queryIndex * channels * hw;
  return { data, start, h, w };
}

function drawRfDetrMasks(decoded, keepIndices) {
  if (!maskOverlayCtx) return;

  maskOverlayCtx.clearRect(0, 0, maskOverlayCanvas.width, maskOverlayCanvas.height);

  for (const keepIdx of keepIndices) {
    const queryIndex = decoded.queryIndices[keepIdx];
    const maskSlice = getMaskSlice(decoded.masksTensor, queryIndex);
    if (!maskSlice) continue;

    const { data, start, h, w } = maskSlice;

    if (!tinyMaskCanvas || tinyMaskCanvas.width !== w || tinyMaskCanvas.height !== h) {
      tinyMaskCanvas = document.createElement("canvas");
      tinyMaskCanvas.width = w;
      tinyMaskCanvas.height = h;
      tinyMaskCtx = tinyMaskCanvas.getContext("2d");
      tinyMaskImageData = tinyMaskCtx.createImageData(w, h);
    }

    const pixels = tinyMaskImageData.data;
    const hw = w * h;
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (let i = 0; i < hw; i += 1) {
      const v = data[start + i];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const alreadyProbabilities = minVal >= 0 && maxVal <= 1;

    for (let i = 0; i < hw; i += 1) {
      const raw = data[start + i];
      const score = alreadyProbabilities ? raw : sigmoid(raw);
      if (score > maskThreshold) {
        const p = i * 4;
        pixels[p] = 0;
        pixels[p + 1] = 0;
        pixels[p + 2] = 0;
        pixels[p + 3] = 255;
      } else {
        pixels[i * 4 + 3] = 0;
      }
    }

    tinyMaskCtx.putImageData(tinyMaskImageData, 0, 0);
    maskOverlayCtx.drawImage(tinyMaskCanvas, 0, 0, maskOverlayCanvas.width, maskOverlayCanvas.height);
  }
}

/* ─── Fail-closed rendering ───
   Invariant: the canvas only ever shows (a) black, or (b) the captured picture in `frame`
   composited with the mask computed from that same `frame`. The <video> element is never shown
   and never drawn to the screen directly. */

function blank() {
  outCtx.fillStyle = "#000";
  outCtx.fillRect(0, 0, out.width, out.height);
  veil.hidden = false;
  shown = false;
}

function invalidate() {
  gen += 1;
  shownTime = -1;
  dirty = true;
  blank();
  renderHeadline();
}

function paint() {
  const filters = [];
  if ($("#gray").checked) filters.push("grayscale(1)");
  if ($("#blurAll").checked) filters.push(`blur(${Math.max(8, Math.round(out.width / 40))}px)`);
  outCtx.fillStyle = "#000";
  outCtx.fillRect(0, 0, out.width, out.height);
  outCtx.filter = filters.join(" ") || "none";
  outCtx.drawImage(frame, 0, 0);
  outCtx.filter = "none";
  // Grow each shape by about 1% of the width so edges and limbs that the coarse mask cuts off stay covered.
  const d = Math.max(2, Math.round(out.width / 120));
  for (const [dx, dy] of [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d], [d, d], [-d, -d], [d, -d], [-d, d]]) {
    outCtx.drawImage(maskOverlayCanvas, dx, dy);
  }
}

async function maskPicture(s) {
  const { width, height } = s.inputSize;
  const input = createInputTensor(frame, width, height, s.family);
  let outputs;
  try {
    outputs = await s.run({ [s.inputNames[0]]: input });
  } finally {
    input.dispose();
  }
  try {
    maskOverlayCtx.clearRect(0, 0, maskOverlayCanvas.width, maskOverlayCanvas.height);
    let keep = [];
    if (s.family === "yolo-seg") {
      const decoded = decodeYoloSegmentation(outputs, s);
      if (decoded.boxes.length) { keep = nms(decoded.boxes, decoded.scores); drawYoloMasks(decoded, keep); }
    } else {
      const decoded = decodeRfDetrSegmentation(outputs, s);
      if (decoded.boxes.length) { keep = nms(decoded.boxes, decoded.scores); drawRfDetrMasks(decoded, keep); }
    }
    return keep.length;
  } finally {
    for (const t of Object.values(outputs)) t.dispose?.();
  }
}

async function step() {
  busy = true;
  dirty = false;
  const g = gen, s = session, t = video.currentTime, t0 = performance.now();
  try {
    frameCtx.drawImage(video, 0, 0, frame.width, frame.height); // capture this picture once
    const n = await maskPicture(s); // mask computed from the captured picture, not the live video
    if (g === gen && s === session && !video.seeking) {
      paint();
      const ms = performance.now() - t0;
      warm += 1;
      if (warm === 1) dirty = true; // the first run includes GPU warm-up, so run the same picture again to measure
      else msPerPicture = msPerPicture ? msPerPicture * 0.8 + ms * 0.2 : ms;
      shownTime = t;
      shown = true;
      people = n;
      veil.hidden = true;
      renderHeadline();
      if (warm === 2 && !$("#scr-check").hidden) renderCheck();
    }
  } catch (err) {
    console.error(err);
    video.pause();
    invalidate();
    status(`Masking failed, so the picture is hidden: ${err.message}`);
  }
  busy = false;
}

function loop() {
  requestAnimationFrame(loop);
  if (busy || !session || !meta?.w || video.seeking || video.readyState < 2) return;
  if (video.currentTime === shownTime && !dirty) return;
  step();
}
requestAnimationFrame(loop);

/* ─── Model ─── */
async function loadModel(key) {
  const m = MODELS[key];
  modelKey = key;
  const old = session;
  session = null;
  modelState = "loading";
  modelErr = "";
  msPerPicture = 0;
  warm = 0;
  invalidate();
  renderCheck();
  status(`Loading ${m.label} (${m.size}) from ${m.where}.`);
  while (busy) await sleep(20);
  old?.release?.().catch(() => {});
  try {
    const s = await ort.InferenceSession.create(m.url, { executionProviders: ["webgpu", "webgl", "wasm"] });
    if (modelKey !== key) { s.release?.(); return; }
    s.inputSize = getInputSizeFromSession(s, 640);
    s.family = m.family;
    session = s;
    modelState = "ready";
    status(`${m.label} is ready.`);
  } catch (err) {
    if (modelKey !== key) return;
    console.error(err);
    modelState = "error";
    modelErr = err.message || String(err);
    status(`${m.label} could not be loaded.`);
  }
  invalidate();
  renderCheck();
  renderWork();
}

/* ─── Screens ─── */
function show(name) {
  for (const s of ["in", "check", "work"]) $(`#scr-${s}`).hidden = s !== name;
  $("#nav").hidden = !file;
  for (const b of $("#nav").querySelectorAll("button")) {
    b.classList.toggle("on", b.dataset.go === name);
    if (b.dataset.go === "work") b.disabled = !canWatch();
  }
  if (name === "check") renderCheck();
  if (name === "work") renderWork();
  if (name !== "work") video.pause();
}
$("#nav").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && !b.disabled) show(b.dataset.go); });
$("#brand").addEventListener("click", () => show("in"));

const canWatch = () => modelState === "ready" && meta?.w > 0;

/* ─── 1. Bring in ─── */
function impError(msg) { const el = $("#impMsg"); el.textContent = msg; el.hidden = !msg; }

function openFile(f) {
  if (!f.type.startsWith("video/") && !/\.(mp4|m4v|mov|webm|mkv|ogv|avi)$/i.test(f.name)) {
    impError(`${f.name} does not look like a video. Choose an MP4, MOV or WebM file.`);
    return;
  }
  impError("");
  file = f;
  meta = null;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(f);
  $("#dsName").textContent = f.name;
  invalidate();
  show("check");
}

$("#pick").addEventListener("click", () => $("#file").click());
$("#file").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openFile(f); });
addEventListener("dragover", (e) => { e.preventDefault(); $("#drop").classList.add("over"); });
addEventListener("dragleave", () => $("#drop").classList.remove("over"));
addEventListener("drop", (e) => {
  e.preventDefault();
  $("#drop").classList.remove("over");
  const f = e.dataTransfer?.files[0];
  if (f) openFile(f);
});

video.addEventListener("loadedmetadata", () => {
  const w = video.videoWidth, h = video.videoHeight;
  meta = { w, h, dur: video.duration };
  for (const c of [out, frame, maskOverlayCanvas]) { c.width = w; c.height = h; }
  $("#seek").max = Number.isFinite(video.duration) ? video.duration : 0;
  invalidate();
  renderCheck();
});
video.addEventListener("error", () => { if (file) { meta = { error: true }; renderCheck(); } });
video.addEventListener("seeking", invalidate);
video.addEventListener("emptied", invalidate);

/* ─── 2. Check ─── */
function renderModels() {
  $("#models").innerHTML = Object.entries(MODELS).map(([k, m]) => `
    <label class="mode${k === modelKey ? " on" : ""}">
      <input type="radio" name="model" value="${k}"${k === modelKey ? " checked" : ""}>
      <strong>${m.label}${k === "yolo11n" ? " (default)" : ""}</strong>
      <span>${m.text}</span>
      <span>${m.size}, downloaded from ${m.where}. Licence: ${m.licence}.</span>
    </label>`).join("");
}
$("#models").addEventListener("change", (e) => { if (e.target.name === "model") { loadModel(e.target.value); renderModels(); } });

function renderCheck() {
  if (!file) return;
  const m = MODELS[modelKey];
  $("#ckTitle").textContent = file.name;
  const items = [];
  const ck = (cls, text) => items.push(`<li class="ck ${cls}"><span class="ic" aria-hidden="true">${cls === "ok" ? "✓" : cls === "warn" ? "!" : "×"}</span><span>${text}</span></li>`);
  if (meta?.error || meta?.w === 0) {
    ck("bad", "This browser cannot play the file, or it has no picture. Convert it to MP4 (H.264) and open it again.");
  } else if (!meta) {
    ck("warn", "Reading the video.");
  } else {
    const big = meta.w * meta.h > 1920 * 1080, small = meta.h < 300;
    ck(big || small ? "warn" : "ok", `The picture is ${meta.w} × ${meta.h} pixels.` +
      (big ? " Pictures this large take longer to copy, so fewer masked pictures are shown each second." : "") +
      (small ? " At this resolution people look small, and small people are the ones the model misses most." : ""));
    ck("ok", Number.isFinite(meta.dur) ? `The video is ${fmtTime(meta.dur)} long.` : "The video has no fixed length, so the position bar will not work.");
  }
  if (modelState === "ready") ck("ok", `${m.label} is loaded. Its licence is ${m.licence}.`);
  else if (modelState === "error") ck("bad", `${m.label} could not be loaded (${modelErr}). Choose another model under "More options", or reload the page.`);
  else ck("warn", `Loading ${m.label} (${m.size}) from ${m.where}.`);
  if (canWatch()) {
    if (msPerPicture) {
      const fps = 1000 / msPerPicture;
      ck(fps >= 5 ? "ok" : "warn", `Each picture takes about ${Math.round(msPerPicture)} ms to mask, so about ${fps >= 2 ? Math.round(fps) : fps.toFixed(1)} masked pictures can be shown each second.` +
        (fps < 5 ? " Movement will look jerky; the pictures in between are skipped, not shown unmasked." : ""));
    } else {
      ck("warn", "Masking the first picture to measure the speed.");
    }
  }
  $("#checks").innerHTML = items.join("");
  $("#watchBtn").disabled = !canWatch();
  $("#watchHint").textContent = canWatch() ? "Playback starts paused on the first masked picture." : modelState === "loading" ? "The model is loading." : "Fix the problems on the left first.";
  for (const b of $("#nav").querySelectorAll("button")) if (b.dataset.go === "work") b.disabled = !canWatch();
}
$("#watchBtn").addEventListener("click", () => show("work"));

/* ─── 3. Watch ─── */
function renderWork() {
  const m = MODELS[modelKey];
  $("#modelText").textContent = `${m.label}, loaded from ${m.where}. Licence: ${m.licence}.`;
  renderHeadline();
}

function renderHeadline() {
  const el = $("#headline");
  if (!shown) {
    el.textContent = session ? "Masking the picture; the screen stays dark until the mask is ready." : "The screen stays dark until a model is loaded.";
    return;
  }
  const rate = msPerPicture ? Math.max(1, Math.round(1000 / msPerPicture)) : 0;
  el.innerHTML = `<b>${people}</b> ${people === 1 ? "person" : "people"} covered in this picture. ` +
    (rate ? `Masked pictures are shown about ${rate} times a second.` : "");
}

$("#play").addEventListener("click", () => { if (video.paused || video.ended) video.play(); else video.pause(); });
video.addEventListener("play", () => { $("#play").textContent = "Pause"; });
video.addEventListener("pause", () => { $("#play").textContent = "Play"; });
const showTime = () => {
  $("#seek").value = video.currentTime;
  $("#time").textContent = `${fmtTime(video.currentTime)} / ${fmtTime(meta?.dur)}`;
};
video.addEventListener("timeupdate", showTime);
video.addEventListener("loadedmetadata", showTime);
$("#seek").addEventListener("input", (e) => { invalidate(); video.currentTime = Number(e.target.value); });
$("#changeModel").addEventListener("click", () => { show("check"); $("#moreOpts").open = true; });

for (const id of ["blurAll", "gray"]) $(`#${id}`).addEventListener("change", () => { dirty = true; });
$("#mute").addEventListener("change", (e) => { video.muted = e.target.checked; });
for (const [id, set] of [
  ["conf", (v) => { confidenceThreshold = v; }],
  ["maskT", (v) => { maskThreshold = v; }],
  ["iou", (v) => { iouThreshold = v; }],
]) {
  $(`#${id}`).addEventListener("input", (e) => {
    const v = Number(e.target.value);
    set(v);
    $(`#${id === "maskT" ? "mask" : id}V`).textContent = v.toFixed(2);
    dirty = true;
  });
}

renderModels();
loadModel(modelKey);
