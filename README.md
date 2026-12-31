# TrainTanmay Music

Turns a song into guitar tab, piano sheet music or a drum chart, in your browser. Or start from a blank page and write your own. Free, no account, and the song never leaves your computer.

## Run it on your own computer
Any static web server works, for example `python -m http.server` in this folder, then open http://localhost:8000.

## How it is laid out
- `theme.css`: shared colours, fonts, keys (`.key`, `.key.primary`), `.frame`, `.sticker`, `.mono`. Use these on every screen
- `index.html`, `style.css`, `js/home.js`: the page, its layout, and the cassette deck
- `manifest.webmanifest`, `icons/`: the name and logo when someone installs the app; `tools/make_icons.cjs` draws every size. Nothing is kept for offline use, on purpose: old and new files must not mix
- `js/steps.js`: the 4-stage progress display; the worker moves it by sending `step: 1` to `4` with its progress messages
- `samples/`: an original riff made by `tools/make_sample.py`, and what the app heard in it
- `js/app.js`: file choosing, progress, showing the score, undo, playback
- `models/splitter-lean.onnx`, `models/beats-lean.onnx`: for phones, the same results in a quarter of the memory (`tools/lean_splitter.py`, `tools/lean_beats.py`). iPhones never use the graphics card, because Safari closes the page
- `js/models.js`: downloads and keeps the models. Never read them through a Blob: iPhones fail with "The I/O read operation failed"
- `js/worker.js`: runs the models in the background; `js/transcribe.js` is the pipeline (`separate`, `beats`, `pitch`, `piano`, `drums`, `chords`)
- `js/guitab.js`: a second listen to the guitar, with a model that knows only guitars
- `js/guitarnet.js`, `js/guitarweights.js`: a small network that weighs what both models heard, and tells real guitar notes from ringing strings and other instruments
- `tools/practice/`: writes songs with known answers, scores the detection on them and on real recordings, and trains the network
- Splitters. With a graphics card: Demucs (`js/separate.js`), then Mega 53 for guitar or BS-RoFormer for piano (both `js/guitarsplit.js`). Without one: SCNet (`js/bandsplit.js`) for drums, SCNet and BS-RoFormer for "Take your time", else Demucs, plus BS-RoFormer if the song is short. When one fails or takes too long the next one takes over (`js/worker.js`)
- `js/steady.js`: counts the whole song at one speed, because the beat model can change between double and half
- `js/rhythm.js`: finds the song's own rhythm in the drums and the band, and turns it into strumming patterns
- `js/keys.js`: moves what the piano and the band play onto guitar, for songs that are mostly piano
- `js/arrange.js`: writes a playable guitar part from the chords and the tune, for songs with little or no guitar, or when someone picks it
- `js/score.js`: `makeSheet()` turns detected notes into an editable sheet, `writeSheet()` turns a sheet into alphaTex for alphaTab
- `js/editor.js`, `editor.css`: changes to a sheet, what each key does, finding notes on the drawn score, and the editing panel
- `js/pads.js`: what people tap to write music: note lengths, the guitar neck, the piano keys and the drum pads
- `js/blank.js`: a sheet that starts empty, and changing its key, beats, tuning and capo later. A sheet without `sync` counts as written by hand (`handmade()` in `js/score.js`): it grows when someone writes past the end, and has no mixer
- `js/chords.js`: naming chords, and the guitar chord library (`chordShapes`). `detectChords()` combines the notes heard, the lowest note, the key, the chord network and the chords the song keeps coming back to
- `js/chordnet.js`: runs that network (`models/chords.onnx`, made by `tools/chord_net.py`). The BTC network was tried too, alone and together with this one: no better on 25 songs. Nor was using the bass track for the lowest note
- `js/chart.js`: reads chords someone pastes in (`readChart`) and finds where in the recording they go, in any key (`placeChart`). A sheet made that way has `pasted: true`
- `js/chordsheet.js`, `chords.css`: the chords-only page, with words when the sheet has them, on screen and on paper
- `js/chordpicker.js`: the window to pick a chord or make one; chords people save stay in `localStorage` under `my-chords`
- `js/strum.js`: suggests a strum from where the guitar plays and how loud the recording is, and plays it
- `js/simplify.js`: hides notes the detection was unsure about, only when the sheet is drawn or exported
- `js/mixer.js`, `mixer.css`: plays the recording and its separated stem in step with the score
- `js/lyrics-view.js`, `lyrics.css`: the lyrics strip; `js/lyrics.js`: the words on a sheet; `js/lyrics-worker.js`, `js/listen.js`, `js/whisper.js`: hearing them, only when asked
- `js/musicxml.js`, `js/export.js`: exports
- `js/songfile.js`, `songfile.css`: the song file, a sheet as Markdown text to copy or download, and to open again without detecting anything. A new field on the sheet has to be added to both `writeSong()` and `readSong()`; the tests fail until it is
- `test/`: run with `npm test`; checks that MusicXML, MIDI and Guitar Pro hold the same notes as the sheet
- `models/`: the detection models; `tools/export_models.py` rebuilds piano and drums
- `vendor/`: ONNX Runtime Web, alphaTab and fonts, unchanged

## The sheet format
`{ instrument, title, tempo, perBar, bars, key, capo, tuning, triplets, chords: [{t, name}], shapes: {name: frets}, strum, loud, groove, voices: [[{t, d, n}]] }`

Also: `sync` ([start, end] in seconds of the recording for each beat, or null), `heard` (the recording's tempo), `simplify` (slider position), `recording` ({name, seconds} of the audio it came from), and `c` on detected notes (how sure, 0 to 1; a note without it was entered by a person and is never hidden).

`part` (guitar) is `recorded` (what the guitar plays), `tune` (an arrangement: tune over the chords), `strum` (chords to sing over) or `piano` (what the piano and the band play, moved onto guitar). `groove` (arrangements only) is how often the song's own rhythm lands on each half beat of a bar. In an arrangement `c` is how much a note matters, so the Simplifier leaves the tune and the bass for last.

`lyrics` is `[{ words: [{ t, d, text }] }]`, one entry per sung line. Its ticks are not snapped to the grid and can be negative. It is missing until someone looks for lyrics, and `[]` when nothing was sung.

`t` and `d` are start and length in ticks, 12 to a beat, with `t = 0` at the first bar line. A note is `{s, f}` (string, 0 is the lowest, and fret counted from the capo) for guitar, or `{p}` (MIDI pitch) for piano and drums. A guitar note can have `x`: `h` leads into the next note on its string with a hammer-on or pull-off, `s` with a slide (`leadsTo()` says whether that note is there), and `b1` to `b3` bend it up that many semitones, with an `r` when it comes back down. Piano has two voices, right hand then left.

## Licences
This app must stay free of charge: the drum model, the guitar splitter and the guitar tab model are non-commercial.

| Part | Licence |
| --- | --- |
| [Basic Pitch](https://github.com/spotify/basic-pitch) (`models/pitch.onnx`) | Apache 2.0 |
| [Guitab](https://huggingface.co/danmor/guitab) by Daniele Morotti (`models/guitar-tabs.onnx`, the unchanged `guitab_e25.onnx`) | CC BY-NC-SA 4.0 |
| [Transkun](https://github.com/yujia-yan/transkun) (`models/piano*`), converted to ONNX | MIT |
| [Beat This!](https://github.com/CPJKU/beat_this) (`models/beats.onnx`, from [beat_this_cpp](https://github.com/mosynthkey/beat_this_cpp)) | MIT |
| [ChordMini](https://github.com/ptnghia-j/ChordMini) (`models/chords.onnx`, from the [ONNX version](https://huggingface.co/musetric/chordmini-onnx), stored in 16 bits) | MIT |
| [ADTOF](https://github.com/MZehren/ADTOF) (`models/drums.onnx`, converted from [ADTOF-pytorch](https://github.com/xavriley/ADTOF-pytorch)) | CC BY-NC-SA 4.0 |
| [Demucs](https://github.com/adefossez/demucs) htdemucs_6s, downloaded from [Hugging Face](https://huggingface.co/StemSplitio/htdemucs-6s-onnx) when needed | code MIT, weights probably non-commercial |
| [BS-RoFormer piano and guitar](https://huggingface.co/becruily/bs-roformer-piano-guitar) by becruily (`models/guitar-splitter.onnx`, converted and stored in 8 bits by `tools/guitar_splitter.py`) | CC BY-NC 4.0 |
| MVSep Mega 53 by ZFTurbo and others ([its guitar part](https://huggingface.co/lumabeat/mvsep-mega53-guitar), from [Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training); `models/guitar-mega.onnx`, converted by `tools/mega_splitter.py`) | MIT |
| [SCNet](https://github.com/starrytong/SCNet) (`models/band-splitter.onnx`, converted by `tools/scnet_splitter.py`) | MIT |
| [Whisper](https://github.com/openai/whisper) base or small, downloaded from [Hugging Face](https://huggingface.co/onnx-community/whisper-base_timestamped) when lyrics are asked for (`models/whisper-words.json` is its word list) | MIT |
| [alphaTab](https://alphatab.net) | MPL 2.0 |
| [ONNX Runtime](https://onnxruntime.ai) | MIT |
