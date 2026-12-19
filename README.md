# Waveform Viewer

[English](README.md) | [简体中文](README.zh-CN.md)

[![Build and Release](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An offline oscilloscope waveform viewer built with [NSH](https://nsh.dev) (TSX + Rust) for macOS, Windows and Linux. It ingests multi-channel CSV captures, converts them into a disk-backed `.wfm` file with an M4 min/max pyramid, and renders large waveforms smoothly in a native desktop UI.

<p align="center">
  <img src="docs/screenshots/waveform-zoom-pan.gif" alt="Waveform Viewer zoom and pan demo" width="100%" />
</p>
<p align="center"><sub>Wheel zoom into nanosecond detail, drag panning and smooth zoom-out on a 7-channel capture.</sub></p>

## Screenshots

<img src="docs/screenshots/waveform.png" alt="Waveform Viewer showing seven channels" width="100%" />

## Highlights

- **Large captures stay responsive**: CSVs are parsed and converted off the UI thread; the viewer queries only the visible time window instead of loading the whole capture.
- **Smooth zoom and pan**: M4 min/max pyramid tiles, cached column queries and adaptive preview rendering keep interaction fluid even on captures with 136M+ samples.
- **Scope-style visuals**: up to 7 channels with a Tektronix-inspired trace palette, theme-aware contrast, crisp trace widths and draggable stacked lanes.
- **Complete analysis workflow**: library management, cursor measurements, automatic measurements, and right-click sketch annotations persisted per waveform file.
- **English by default, bilingual UI**: switch between English and Simplified Chinese at any time; the last selected language is remembered across launches.

## Features

- Upload CSV captures asynchronously with per-file build progress, retry and failure recovery
- Native file picker with built-in file picker fallback
- Multi-channel stacked lanes or merged overlay, up to 7 channels with Tektronix-style color order (yellow, cyan, red, green, orange, blue, magenta), theme-aware contrast and oscilloscope-style trace widths
- Drag channels to reorder, resize lane heights, rename channels, hide or merge channels
- Wheel zoom, drag pan, box zoom, reset view and per-channel auto-range
- Disk-backed `.wfm` format with an M4 min/max pyramid and visible-window queries for large captures
- Measurement cursor lines (X time / Y voltage) with Δt, ΔV and frequency readouts
- Automatic visible-range measurements: Vpp, Vmax, Vmin, Mean, RMS, AC RMS, Frequency, Duty, Period, Rise/Fall time, Pulse widths, Top/Base/Vamp, Overshoot/Preshoot and edge counts
- Offline FFT spectrum per visible channel: Rectangular, Hann, Hamming, Blackman-Harris and Flat-top windows, dBV plot, peak frequency/amplitude and THD
- Virtual math channel M with A+B, A−B, A×B, A÷B, −A, |A| and A² operations; math values work with waveform lanes, cursors, auto measurements, FFT, trigger search and histograms
- Offline oscilloscope-style trigger search over the full capture: per-channel level (> < =) or transition (from X to Y) conditions, multi-channel AND/OR combinations, click-to-jump with a dashed trigger marker, plus per-channel amplitude histograms (visible or full capture)
- Eye diagram and jitter analysis: auto-detects active CH0 frequencies while ignoring idle gaps (showing one eye per detected frequency), supports global/visible range and manual UI time with ns/µs/ms units, and reports RMS/peak-to-peak jitter, eye height and eye width
- Auto measurement, FFT spectrum, trigger search, histogram, eye diagram and math panels can be dragged, resized, and popped out into separate native windows
- Right-click sketch annotations: text, time range, rectangle, ellipse, arrow and freehand pen with live preview, color palette, undo, editing, deletion and per-file persistence
- Library management: rename, delete, upload time, tags and remarks persisted locally
- English and Simplified Chinese UI via NSH's official `nsh/i18n` and `locales/`; English is the default and the last language choice is persisted
- Light/dark/system appearance with persistent channel and display settings

## How it works

- **Native ingestion & storage** (`ext/waveform-viewer-native`): Rust streams the CSV into a `.wfm` intermediate file with a header, bounded chunk storage and per-channel M4 min/max pyramid levels.
- **Visible-window queries**: the TSX viewer asks Rust for aggregated min/max columns for the current time range and lane width, keeping memory bounded even for multi-gigabyte captures.
- **Canvas renderer** (`src/ScopeChart.tsx`, `src/scope/`): cached tiles, adaptive preview during gestures, channel lanes/axes and annotation overlays are drawn on Canvas for smooth zooming and panning.
- **Persistence**: channel names, layout settings, annotations, library metadata and language preference are stored locally.

## Download

Get the latest packaged builds from [GitHub Releases](https://github.com/weiwangfds/waveform-viewer/releases):

- **macOS**: universal `.tar.gz` (Apple silicon + Intel)
- **Windows**: `.zip` (plus a `-setup.exe` installer when built with Inno Setup)
- **Linux**: `.tar.gz`

## Development

Requirements: [NSH](https://nsh.dev/docs/installation) and the Rust toolchain (the app includes a Rust crate in `ext/waveform-viewer-native`). Platform packaging also needs the host tools documented by NSH.

```sh
nsh run          # run on this desktop with hot reload
nsh check        # type check TSX and Rust crates
nsh test         # app tests and Rust tests
nsh package --target macos    # or linux / windows
```

See the [NSH installation and packaging docs](https://nsh.dev/docs/installation) for the Linux GTK/WebKit development packages and Windows build tools.

### Project layout

```text
App.tsx                         app entry
src/                            TSX modules (viewer, library, rendering, annotations)
locales/                        English and Simplified Chinese translations (rust-i18n format)
ext/waveform-viewer-native/     Rust native module (CSV ingestion, .wfm reader, pyramid queries)
docs/screenshots/               README screenshots and zoom/pan demo GIF
nsh.json                        app metadata and dependencies
.github/workflows/release.yml   cross-platform build and GitHub Release workflow
```

## Releases

Pushing a tag like `v1.0.0` (or running the **Build and Release** workflow manually) builds packaging artifacts on macOS, Linux and Windows and publishes them to a GitHub Release.

```sh
git tag v1.0.0
git push origin v1.0.0
```

## License

[MIT](LICENSE)
