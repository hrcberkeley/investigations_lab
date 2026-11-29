# Transcriber

Transcribes interviews, hearings and video evidence with OpenAI's Whisper, running in the browser. The recording is read on the device and never uploaded. The page contacts two servers: cdn.jsdelivr.net for the transcription library (transformers.js 4.3.2) and the MP4 reader (mp4box 0.5.2), and huggingface.co for the model weights. Both are cached by the browser after the first run, so later runs work offline.

This replaces the earlier `transcriber/` (Whisper tiny/base/small on the main thread) and `HRC transcribe v2/`. The model selector from the old tool lives under More options on the Check screen.

## Use

Serve the repository root over HTTP and open `/transcriber/`. A `file://` page cannot start the module worker.

```
python3 -m http.server 8803 --bind 127.0.0.1
```

The flow has three screens. On **File** you drop a recording or open the sample. **Check** shows the length, how the file will be read, whether a GPU is used and whether the model still needs downloading, and lets you set the language and timestamps. **Transcript** shows the text as it arrives, with clickable timestamps that play the recording from that point, and exports TXT, SRT and VTT.

## Models

| Model | Download with WebGPU (fp16, q4f16 for turbo) | Download on CPU (q8) | Use |
|---|---|---|---|
| `onnx-community/whisper-large-v3-turbo_timestamped` (default) | 564 MB | 1,085 MB | Most accurate across 99 languages; use for testimony |
| `onnx-community/whisper-small_timestamped` | 486 MB | 249 MB | Faster, weaker outside major languages |
| `onnx-community/whisper-base_timestamped` | 146 MB | 77 MB | Low-memory machines |
| `onnx-community/whisper-tiny_timestamped` | 77 MB | 41 MB | Rough English drafts only |

WebGPU is used only when the adapter supports `shader-f16`, because the fp16 and q4f16 weights need it. Otherwise everything runs on the CPU through WebAssembly. Quantised weights (q4f16, q8) cost some accuracy, and the loss is likely larger on low-resource languages.

## How it avoids invented text

Whisper writes fluent sentences over silence. Before each two-minute window goes to the model, `gateSilence()` in `audio-extractor.js` measures energy in 30 ms frames, sets a threshold from that window's own noise floor (at least -50 dBFS, 10 dB over the quietest tenth, and no more than 20 dB below the loudest tenth), and keeps only the louder stretches, padded by 0.3 s and merged across gaps shorter than 1 s. Timestamps are mapped back to the original recording. You can turn this off under More options.

It is an energy gate, not a trained voice detector, so steady music, generators or crowd noise pass through and can still produce invented text. Every export starts with "Machine transcript: check quotes against the audio."

## Memory and long files

- MP4, M4A and MOV files are demuxed with mp4box.js and decoded with WebCodecs two minutes at a time, so decoded audio is never held in full. The encoded audio track is still read into memory, which is tens of MB per hour.
- Everything else, and MP4 in browsers without WebCodecs, is decoded whole with `decodeAudioData`. That holds the file plus about 230 MB per hour of audio. The Check screen estimates the memory needed and warns above an hour or 1.5 GB. To transcribe a long WAV or MP3, convert it first, for example `ffmpeg -i in.wav -c:a aac -b:a 64k out.m4a`.
- If streaming fails, the tool falls back to whole-file decoding and says so in the result.

## Limits

- Two-minute windows do not overlap, so a word that lands exactly on a boundary can be split or dropped.
- transformers.js does not detect the spoken language, so it must be chosen. It defaults to English, and other speech left on English comes out garbled or roughly translated.
- Speakers are not identified.
- Speed varies a lot. With a fast GPU the default model runs faster than real time; on the CPU it can take several times the recording's length.

## Files

- `index.html`: the page. It uses `../shared/toolkit.css` for the look.
- `transcriber-worker.js`: loads transformers.js and runs Whisper in a module worker.
- `audio-extractor.js`: streaming and whole-file decoding, plus the silence gate.
- `audio-extractor.test.mjs`: a check of the silence gate. Run it with `node audio-extractor.test.mjs`.
- `sample.m4a`: an 18-second clip made with macOS `say`, with a six-second pause.
