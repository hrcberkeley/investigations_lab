// The parts of Videologue that need no page and no model, so tests/core.test.mjs can check them.

export const iou = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
};

// Keep the best of overlapping boxes that share a group, so one van is not also a car.
export function nms(dets, limit) {
  const kept = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score))
    if (!kept.some(k => k.group === d.group && iou(k.box, d.box) > limit)) kept.push(d);
  return kept;
}

// Follows boxes from one sampled frame to the next by overlap. A track that is not seen for
// `patience` seconds is closed. ponytail: greedy matching on overlap only, so fast movers break
// into several tracks and are rejoined by looks later; add motion prediction if that is too weak.
export class Tracker {
  constructor(patience, minIou = 0.25) { this.patience = patience; this.minIou = minIou; this.open = []; }
  // Returns { hits: [[track, det]], closed: [track] }.
  update(dets, t) {
    const closed = this.open.filter(k => t - k.t1 > this.patience);
    this.open = this.open.filter(k => t - k.t1 <= this.patience);
    const pairs = [];
    for (const d of dets) for (const k of this.open) if (k.group === d.group) { const s = iou(k.box, d.box); if (s >= this.minIou) pairs.push([s, k, d]); }
    pairs.sort((a, b) => b[0] - a[0]);
    const used = new Set(), hits = [];
    for (const [, k, d] of pairs) if (!used.has(k) && !used.has(d)) { used.add(k).add(d); hits.push([k, d]); }
    for (const d of dets) if (!used.has(d)) { const k = { group: d.group, t0: t, n: 0 }; this.open.push(k); hits.push([k, d]); }
    for (const [k, d] of hits) { k.box = d.box; k.t1 = t; k.n++; }
    return { hits, closed };
  }
  finish() { const c = this.open; this.open = []; return c; }
}

// Whether two small RGBA copies of successive pictures differ enough to be a cut. A wrong yes only
// splits a track, which can be joined again by looks; a wrong no would hide one thing behind another.
export function isCut(a, b, limit = 28) { let s = 0; for (let i = 0; i < a.length; i++) if (i % 4 < 3) s += Math.abs(a[i] - b[i]); return s / (a.length * .75) > limit; }

export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// YuNet's raw outputs to boxes, after OpenCV's face_detect.cpp. `x0`, `y0` and `scale` say which
// part of the frame the 640 px input showed.
export function decodeYunet(out, threshold, { x0 = 0, y0 = 0, scale = 1 } = {}) {
  const dets = [], clamp = (v) => Math.min(1, Math.max(0, v));
  for (const s of [8, 16, 32]) {
    const cols = 640 / s, cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, bb = out[`bbox_${s}`].data;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(clamp(cls[i]) * clamp(obj[i]));
      if (score < threshold) continue;
      const cx = (i % cols + bb[i * 4]) * s, cy = (Math.floor(i / cols) + bb[i * 4 + 1]) * s;
      const w = Math.exp(bb[i * 4 + 2]) * s, h = Math.exp(bb[i * 4 + 3]) * s;
      dets.push({ group: 'face', score, box: [x0 + (cx - w / 2) / scale, y0 + (cy - h / 2) / scale, x0 + (cx + w / 2) / scale, y0 + (cy + h / 2) / scale] });
    }
  }
  return dets;
}

// 83.4 -> "0:01:23.400". Whole milliseconds first, so 59.9996 becomes 0:01:00.000.
export function timecode(sec) {
  const ms = Math.max(0, Math.round(sec * 1000)), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${Math.floor(ms / 3600000)}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
}

export const safeName = (s, max = 60) => (String(s).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, max)) || 'untitled';

// Quotes every cell, and stops a spreadsheet from running a cell that starts like a formula.
export const csv = (rows) => '\uFEFF' + rows.map(r => r.map(c => {
  let s = String(c ?? ''); if (typeof c !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}).join(',')).join('\r\n') + '\r\n';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = (b) => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };

// A ZIP without compression: the pictures inside are JPEG and PNG and would not shrink.
// ponytail: plain ZIP, so 4 GB and 65,535 files at most; needs ZIP64 beyond that.
export function zip(files, date = new Date()) {
  const enc = new TextEncoder(), parts = [], dir = []; let at = 0;
  const dt = ((date.getFullYear() - 1980) << 25 | (date.getMonth() + 1) << 21 | date.getDate() << 16 | date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1) >>> 0;
  const rec = (sig, fields) => { const b = new DataView(new ArrayBuffer(4 + fields.reduce((a, [w]) => a + w, 0))); b.setUint32(0, sig, true); let o = 4; for (const [w, v] of fields) { w === 2 ? b.setUint16(o, v, true) : b.setUint32(o, v, true); o += w; } return new Uint8Array(b.buffer); };
  for (const [name, data] of files) {
    const n = enc.encode(name), d = typeof data === 'string' ? enc.encode(data) : data;
    const common = [[2, 20], [2, 0x800], [2, 0], [4, dt], [4, crc32(d)], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
    parts.push(rec(0x04034b50, common), n, d);
    dir.push(rec(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), n);
    at += 30 + n.length + d.length;
  }
  const size = dir.reduce((a, b) => a + b.length, 0);
  if (at + size > 0xFFFFFFFF || files.length > 65535) throw new Error('This collection is too large for one ZIP file. Split it into smaller collections.');
  return [...parts, ...dir, rec(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])];
}

// Which detector labels (Objects365 names) go in which group of things to look for.
export const GROUPS = {
  people: ['People', 'Person'],
  vehicles: ['Vehicles, boats and aircraft', 'Car|SUV|Van|Sports Car|Pickup Truck|Truck|Heavy Truck|Bus|Motorcycle|Bicycle|Scooter|Tricycle|Rickshaw|Fire Truck|Ambulance|Machinery Vehicle|Crane|Train|Carriage|Boat|Ship|Sailboat|Airplane|Helicopter|Hot-air balloon'],
  street: ['Flags, signs and street furniture', 'Flag|Traffic Sign|Stop Sign|Speed Limit Sign|Crosswalk Sign|Traffic Light|Traffic cone|Street Lights|Surveillance Camera|Tent|Awning|Barrel/bucket|Fire Hydrant'],
  carried: ['Things people carry or wear', 'Backpack|Handbag/Satchel|Luggage|Briefcase|Storage box|Helmet|Mask|Hat|Glasses|Boots|Gloves|Camera|Cell Phone|Tablet|Laptop|Megaphone|Microphone|Binoculars|Tripod|Knife|Hammer|Shovel|Baseball Bat|Chainsaw|Ladder|Fire Extinguisher|Wheelchair|Stroller|Umbrella|Medal|Lighter'],
  animals: ['Animals', 'Dog|Cat|Horse|Cow|Sheep|Donkey|Camel|Pig|Chicken|Goose|Duck|Pigeon|Wild Bird|Parrot|Elephant|Bear|Zebra|Giraffe|Lion|Monkey|Deer|Yak|Rabbit|Antelope'],
};
const LABEL_GROUP = new Map(Object.entries(GROUPS).flatMap(([g, [, l]]) => l.split('|').map(x => [x, g])));
// Guns are never an ordinary thing: they are reported only as leads, and only when asked for.
export const groupOf = (label) => label === 'Gun' ? 'gun' : LABEL_GROUP.get(label) || 'other';
