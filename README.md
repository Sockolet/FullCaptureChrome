# FullCapture — Large Page Screenshot Extension

A Manifest V3 Chrome / Chromium extension for capturing full-page lossless PNG screenshots of **very large static websites** that require scrolling, without hitting Chromium's `<canvas>` size limits (~32,767 px / ~268M px).

## Features

- **Interactive Article / Region Selector**: Click **Select Article / Region** to pick just the meaningful content (such as a newspaper article without sidebars, comments, or related links):
  - Hover and click any element (`<article>`, `<main>`, story container, etc.), then use **↑ Parent** / **↓ Child** (`↑` / `↓` keys) to expand or narrow the selection.
  - Scroll freely down long articles and click **Set Top** / **Set Bottom** to snap the top or bottom crop edge in a single click (ideal for cutting right above a comments section).
  - Drag any of the 8 edge/corner handles, or switch to **Draw Box** to drag a custom rectangle from scratch.
  - Captures only the tiles intersecting your selection (much faster on giant pages) and automatically hides fixed navbars/cookie banners overlapping the selected area.
- **No canvas size ceiling**: Streams viewport tiles directly through an in-extension PNG encoder (`src/png-stream.js`) backed by Chrome's native `CompressionStream('deflate')`, so pages well beyond 32,767 px tall export as a single valid PNG with low peak memory.
- **Optional split mode**: Toggle **Split parts** in the popup to automatically slice ultra-tall pages into numbered PNG files (`-part01.png`, `-part02.png`, …) at 8,000 / 16,000 / 24,000 / 32,000 px per part for image viewers that struggle with giant single images.
- **Resolution toggle**: Choose **1x (CSS pixels)** for compact, fast captures or **Native HiDPI** for full device pixel density, with live estimated output dimensions before capturing.
- **No browser debugger banner**: Uses `chrome.tabs.captureVisibleTab` (scroll-and-stitch) with automatic pacing for Chrome's capture quota, keeping the browser UI clean.
- **Clean stitching on real sites**:
  - Disables `scroll-behavior: smooth` and `scroll-snap-type` during capture, and hides scrollbars so they don't appear in tiles.
  - Keeps `position: sticky` elements in natural flow (no repeated headers) and hides `position: fixed` top/bottom bars on intermediate tiles, restoring all original styles and scroll position afterwards.
  - Supports both vertical and horizontal scrolling, as well as fallback detection for full-viewport inner scroll containers.
  - Continues running in the background with live toolbar badge `%` progress even if you close the popup.

## Install (Load Unpacked)

1. Open `chrome://extensions` in Chrome or Chromium.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this repository folder (`FullCaptureChrome`).
4. Pin **FullCapture** to your toolbar for quick access.

## Usage

1. Navigate to the website you want to capture.
2. Click the **FullCapture** toolbar icon.
3. Choose **Single PNG** or **Split parts**, and **1x (CSS px)** or **Native HiDPI**.
4. Choose a capture mode:
   - **Select Article / Region**: Closes the popup and opens the on-page selector. Click the article/section, optionally step **↑ Parent / ↓ Child**, scroll to the end of the article and click **Set Bottom** (or drag any edge handle), then click **Capture** (or press `Enter`).
   - **Capture Full Page**: Captures the entire scrollable document from top to bottom.
   - Keep the captured tab active until completion (closing the popup is fine).
   - Finished PNG file(s) are saved automatically to your browser's Downloads folder.

## Architecture

- [`manifest.json`](manifest.json) — Manifest V3 configuration (`activeTab`, `scripting`, `offscreen`, `downloads`, `storage`).
- [`src/png-stream.js`](src/png-stream.js) — Streaming 8-bit RGB PNG encoder (Sub filter + `CompressionStream('deflate')`) and `SplitAwarePngWriter`.
- [`src/geometry.js`](src/geometry.js) — Zero-drift full-page & region scroll planning, tile slicing across arbitrary DPR/zoom levels, and filename generation.
- [`src/selector.js`](src/selector.js) — Shadow DOM on-page interactive element picker, draggable crop handles, Draw Box mode, and one-click Set Top / Set Bottom trimming.
- [`src/content.js`](src/content.js) — On-demand page script handling scroll target detection, fixed/sticky element management, lazy image settling, and clean teardown.
- [`offscreen/offscreen.js`](offscreen/offscreen.js) — Offscreen document decoding tiles one viewport at a time, streaming rows into PNG chunks, and creating downloadable Blob URLs.
- [`src/background.js`](src/background.js) — Service worker orchestrating paced capture, pipelined encoding, badge progress, cancellation, and download cleanup.
- [`popup/`](popup/) — Extension popup UI with live size estimation, mode/resolution toggles, and progress controls.

## Testing

Run the automated test suite with Node.js (v20+, zero dependencies):

```bash
npm test
```
