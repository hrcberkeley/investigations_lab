# Videologue

A browser tool for investigators who need to know what appears in a set of videos. It goes through each video picture by picture, finds people, faces, vehicles, flags and other things, and makes a catalogue in which every entry shows the thing, the file it came from and the moment it appears. You can then:

- **Check what was found.** Filter by video or kind, open an entry to see the whole frame and the video around it, mark a label as right or wrong, or give it your own label.
- **Find look-alikes.** Pick one entry and order the whole catalogue, across all videos, by how much it looks like it.
- **Build collections.** Gather entries from any video, put them in order, and write notes on each one.
- **Make contact sheets.** Export a collection as A4 pages (PNG, 300 dots per inch) or as a web page to print or save as PDF. Every picture carries its source file, its time and whether a person has checked it.
- **Take the material with you.** Download a ZIP with the pictures, the full frames and a table (`items.csv`), or a `.videologue` file that opens in this tool on another computer.

Videos are read in the browser and never uploaded. The catalogue is saved in the browser's own storage (IndexedDB) until you delete it. The videos themselves are not saved.

## What the results mean, and what they do not

- **Labels are suggestions.** The models give things the wrong name and miss things, above all when they are small, blurred, partly hidden or in the dark.
- **Nothing found does not mean nothing there.** The tool looks at one picture every half second unless you change that, so anything briefer can be missed.
- **Scores are not probabilities.** They only rank guesses from the same model.
- **One entry is not always one thing.** The tool follows a thing by its place in the picture and can switch from one person to another when they cross. It also groups later appearances that look alike. The opposite happens more often: one person listed several times. The grouping is set to prefer that mistake, because a duplicate is visible and a hidden second person is not.
- **Faces are found, not recognised.** Nothing here identifies anyone.
- **Times count from the start of the file.** They say nothing about when the events took place.

## Weapons and victims: unvalidated leads

These detectors have not been validated on footage from investigations. They are off by default, their results carry an "Unvalidated lead" mark in the catalogue, the table and the contact sheets, and the mark stays until a person has checked the entry.

We ran one rough check in December 2026 on 749 photographs from the Open Images V7 validation set: 249 labelled as showing a firearm or other weapon, 250 showing people without one, and 250 showing neither. It asks only whether the detector reported something anywhere in the picture, not whether the box was in the right place. Some pictures without a label may still show a weapon.

| Detector, at the score used | Weapon pictures noticed | False alarms, people | False alarms, no people |
|---|---|---|---|
| Possible firearms: D-FINE M, class "Gun", 0.20 | 67% | 4.8% | 0.4% |
| Earlier Lab model (`war-c2yrn_detector.tflite`), any weapon label, 0.50 | 31% | 3.2% | 5.6% |
| The same model, label "victim", 0.50 | not measured | 5.2% | 1.6% |
| Not used any more: `weapon_detector.tflite`, 0.50 | 63% | 20.0% | 24.8% |

Expect worse on real footage. These are clear photographs, and published tests show weapon detectors losing much of their accuracy on footage they were not trained on: in the [CCTV-Gun benchmark](https://arxiv.org/html/2303.10703v3), models that reached 43 to 57 average precision on one CCTV set fell to between 4 and 12 when trained on other sets. How often the "victim" label misses real victims is unknown. The training data of the Lab's model is not documented here; its label list mixes several naming schemes ("Pistol" and "pistol", "Long guns" and "long gun"), which suggests merged data sets.

The YOLO26 and RF-DETR options of the earlier version are gone because their labels were wrong. The files were general COCO models, but the page renamed their first classes to weapon names, so an ordinary person would have been reported as a "pistol" or "handgun" and most other things as a "victim". **Any result made with those two options should be thrown away.**

## Models and servers contacted

| What | Model | Licence | Download | When |
|---|---|---|---|---|
| Things | [D-FINE](https://github.com/Peterande/D-FINE) M, Objects365 (`onnx-community/dfine_m_obj365-ONNX` at `f78e6984`) with WebGPU, or S in 8-bit (`dfine_s_obj365-ONNX` at `a61e4cdf`) without | Apache-2.0 code; see below | 79 or 11 MB | first video |
| Look-alikes | [DINOv2 small with registers](https://huggingface.co/facebook/dinov2-with-registers-small) (`onnx-community/dinov2-with-registers-small` at `ec7abea1`) | Apache-2.0 | 44 or 24 MB | first video |
| Faces | [YuNet](https://huggingface.co/opencv/face_detection_yunet) 2023mar, in `models/yunet/` | MIT | 0.2 MB, from this site | if chosen |
| Things you describe | [Grounding DINO tiny](https://huggingface.co/IDEA-Research/grounding-dino-tiny) (`onnx-community/grounding-dino-tiny-ONNX` at `ff690b0a`) | Apache-2.0 | 360 or 204 MB | if chosen |
| Earlier weapon and victim model | `exported_model 2/war-c2yrn_detector.tflite`, run with MediaPipe Tasks Vision 1.5.0 | The Lab's own; MediaPipe is Apache-2.0 | 11 MB from this site, 14 MB from jsDelivr | if chosen |

Models come from Hugging Face, and transformers.js 4.3.2 and its runtime (about 27 MB) from jsDelivr. The browser caches them. No other server is contacted.

The D-FINE weights were trained on [Objects365](https://www.objects365.org/download.html), whose terms allow academic use only, and the authors of D-FINE warn that these weights should not be assumed to be cleared for commercial use.

Two things to know before changing a model:

- **Do not use the fp16 files of D-FINE with WebGPU.** They run without an error and find nothing. The fp32 files work.
- **SigLIP 2, which the image and video search tool uses, cannot tell people apart here.** On our test clip, crops of different people scored 0.92 to 0.98 and crops of the same person 0.96 to 0.98. DINOv2 gave 0.32 to 0.78 and 0.48 to 0.82, which leaves room for a threshold.

## How it works

- `index.html` holds the markup and layout; colours, type and components come from `../shared/toolkit.css`.
- `app.js` reads the videos, runs the models, stores the catalogue and draws the views and exports.
- `core.js` holds the parts that need no page: following boxes, noticing cuts, reading YuNet's output, times, the table and the ZIP file.
- `tests/core.test.mjs` checks `core.js`: `node --test videologue/tests/core.test.mjs`.

## Running it

Serve the repository root with any static server and open `/videologue/`:

```
python3 -m http.server 8000
```

It needs a recent Chrome, Edge, Firefox or Safari and has been tested in Chromium only. With WebGPU, a 12-second clip took about 6 seconds with the default choices on the development Mac. Without it, expect a few seconds for every picture, and about 12 seconds more for each thing you describe.

## Known limits

- The browser must be able to play the video. Convert other formats to MP4 (H.264) first.
- The SHA-256 of a video is recorded only for files up to 512 MB, because the browser has to hold the whole file to compute it.
- Reading runs on the page's main thread, so the page can feel slow while it works, especially without WebGPU.
- A ZIP holds at most 4 GB.
- `*.onnx` and `*.tflite` are in the repository's `.gitignore`. `models/yunet/onnx/model.onnx` and `exported_model 2/war-c2yrn_detector.tflite` are needed, so add them with `git add -f`.
- These older files are kept but not used: `weapon_detector.tflite`, `exported_model copy/`, `models/yolo26/`, `models/rf-detr-seg/`, and the `float_ckpt` and `metadata.json` files in `exported_model 2/`.
