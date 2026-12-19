# Waveform Viewer

[![Build and Release](https://github.com/weiwangfds/my-app/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/my-app/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Offline oscilloscope waveform viewer built with [NSH](https://nsh.dev) (TSX + Rust). It reads multi-channel CSV captures, converts them to a disk-backed `.wfm` format with an M4 min/max pyramid, and provides a responsive native desktop UI on macOS, Windows and Linux.

## Features

- Upload CSV waveform captures asynchronously with per-file build progress, retry and failure recovery
- Native file picker or built-in file picker fallback
- Multi-channel stacked lanes or merged overlay, up to 7 channels with Tektronix-style color order (yellow, cyan, red, green, orange, blue, magenta), theme-aware contrast and crisp oscilloscope trace widths
- Drag channels to reorder, resize lanes, rename channels, hide or merge channels
- Wheel/pinch zoom, drag pan, box zoom, reset view and per-channel auto-range
- High-performance M4 pyramid rendering with cached tiles and adaptive preview rendering during zoom/pan
- Measurement cursor lines (X time / Y voltage) with Δt, ΔV and frequency readouts
- Automatic visible-range measurements: Vpp, Vmax, Vmin, Mean, RMS, Frequency and Duty
- Right-click sketch annotations: text, time range, rectangle, ellipse, arrow and freehand pen with live preview, colors, undo, editing, deletion and per-file persistence
- Library management: rename, delete, upload time, tags and remarks persisted locally
- Light/dark/system appearance and persistent channel/display settings

## Download

Get the latest packaged builds from [GitHub Releases](https://github.com/weiwangfds/my-app/releases):

- macOS: universal `.tar.gz` (Apple silicon + Intel)
- Windows: `.zip` (and `-setup.exe` installer when built with Inno Setup)
- Linux: `.tar.gz`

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
src/                            TSX modules
ext/waveform-viewer-native/     Rust native module (CSV ingestion, .wfm reader, pyramid queries)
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
