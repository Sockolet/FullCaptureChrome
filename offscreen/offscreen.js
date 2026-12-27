import { SplitAwarePngWriter } from '../src/png-stream.js';
import { computeAxisSlice, resolveOutputScale } from '../src/geometry.js';

let session = null;
const activeBlobUrls = new Set();

async function decodeDataUrlToBitmap(dataUrl) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  return createImageBitmap(blob);
}

function createTileCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  return { canvas, ctx };
}

async function initSession(msg) {
  if (session) {
    await abortSession();
  }

  session = {
    sessionId: msg.sessionId,
    resolutionMode: msg.resolutionMode || '1x',
    outputMode: msg.outputMode || 'single',
    maxPartHeight: msg.outputMode === 'split' ? msg.maxPartHeight : null,
    viewportWidth: msg.viewportWidth,
    viewportHeight: msg.viewportHeight,
    windowWidth: msg.windowWidth || msg.viewportWidth,
    windowHeight: msg.windowHeight || msg.viewportHeight,
    totalCssWidth: msg.totalCssWidth,
    totalCssHeight: msg.totalCssHeight,
    cols: msg.cols,
    region: msg.region || null,
    regionStartX: msg.region ? msg.region.left : 0,
    regionStartY: msg.region ? msg.region.top : 0,
    containerRect: msg.containerRect || null,

    // Initialized lazily on first tile using exact empirical bitmap scale
    initialized: false,
    captureScaleX: 1,
    captureScaleY: 1,
    outScaleX: 1,
    outScaleY: 1,
    tileOutWidth: 0,
    tileOutHeight: 0,
    totalOutWidth: 0,
    totalOutHeight: 0,

    tileCanvas: null,
    tileCtx: null,
    writer: null,

    writtenOutY: 0,
    currentRowSlice: null,
    stripBuffer: null,
    writtenOutX: 0,

    parts: [],
    totalBytes: 0
  };

  return { ok: true };
}

function initializeFromFirstBitmap(s, bitmap) {
  const fullWinW = s.containerRect ? s.containerRect.windowWidth : s.windowWidth;
  const fullWinH = s.containerRect ? s.containerRect.windowHeight : s.windowHeight;

  s.captureScaleX = bitmap.width / fullWinW;
  s.captureScaleY = bitmap.height / fullWinH;

  s.outScaleX = resolveOutputScale(s.captureScaleX, s.resolutionMode);
  s.outScaleY = resolveOutputScale(s.captureScaleY, s.resolutionMode);

  const hasScrollbarTrim =
    !s.containerRect &&
    (s.viewportWidth < s.windowWidth || s.viewportHeight < s.windowHeight);

  if (s.resolutionMode === 'native' && !s.containerRect && !hasScrollbarTrim) {
    s.tileOutWidth = bitmap.width;
    s.tileOutHeight = bitmap.height;
  } else {
    s.tileOutWidth = Math.max(1, Math.round(s.viewportWidth * s.outScaleX));
    s.tileOutHeight = Math.max(1, Math.round(s.viewportHeight * s.outScaleY));
  }

  if (s.region) {
    const rawOutW = Math.max(1, Math.round(s.region.width * s.outScaleX));
    const rawOutH = Math.max(1, Math.round(s.region.height * s.outScaleY));
    s.totalOutWidth = s.cols.length <= 1 ? Math.min(rawOutW, s.tileOutWidth) : rawOutW;
    s.totalOutHeight = rawOutH;
  } else {
    if (s.cols.length <= 1) {
      s.totalOutWidth = s.tileOutWidth;
    } else {
      const maxScrollX = s.cols[s.cols.length - 1];
      s.totalOutWidth = Math.round(maxScrollX * s.outScaleX) + s.tileOutWidth;
    }
    s.totalOutHeight = Math.max(s.tileOutHeight, Math.round(s.totalCssHeight * s.outScaleY));
  }

  const { canvas, ctx } = createTileCanvas(s.tileOutWidth, s.tileOutHeight);
  s.tileCanvas = canvas;
  s.tileCtx = ctx;

  const isSplit = s.outputMode === 'split';
  s.writer = new SplitAwarePngWriter({
    width: s.totalOutWidth,
    maxPartHeight: isSplit ? s.maxPartHeight : null,
    onPartComplete: async ({ partIndex, blob, width, height, byteLength }) => {
      const blobUrl = URL.createObjectURL(blob);
      activeBlobUrls.add(blobUrl);

      const partInfo = { partIndex, width, height, byteLength, blobUrl };
      s.parts.push({ partIndex, width, height, byteLength });
      s.totalBytes += byteLength;

      // Hand blob URL to background service worker to trigger chrome.downloads.download
      const resp = await chrome.runtime.sendMessage({
        target: 'background',
        type: 'offscreen:partReady',
        sessionId: s.sessionId,
        partIndex,
        width,
        height,
        byteLength,
        blobUrl
      });
      if (!resp?.ok) {
        activeBlobUrls.delete(blobUrl);
        URL.revokeObjectURL(blobUrl);
        throw new Error(resp?.error || 'Failed to save PNG part');
      }
    }
  });

  s.initialized = true;
}

function drawTileToCanvas(s, bitmap) {
  const ctx = s.tileCtx;
  ctx.imageSmoothingEnabled = s.resolutionMode === '1x';
  ctx.imageSmoothingQuality = 'high';

  if (s.containerRect) {
    const sx = Math.round(s.containerRect.left * s.captureScaleX);
    const sy = Math.round(s.containerRect.top * s.captureScaleY);
    const sw = Math.min(bitmap.width - sx, Math.round(s.containerRect.width * s.captureScaleX));
    const sh = Math.min(bitmap.height - sy, Math.round(s.containerRect.height * s.captureScaleY));
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, s.tileOutWidth, s.tileOutHeight);
  } else if (s.viewportWidth < s.windowWidth || s.viewportHeight < s.windowHeight) {
    const sw = Math.min(bitmap.width, Math.round(s.viewportWidth * s.captureScaleX));
    const sh = Math.min(bitmap.height, Math.round(s.viewportHeight * s.captureScaleY));
    ctx.drawImage(bitmap, 0, 0, sw, sh, 0, 0, s.tileOutWidth, s.tileOutHeight);
  } else {
    ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, 0, 0, s.tileOutWidth, s.tileOutHeight);
  }

  return ctx.getImageData(0, 0, s.tileOutWidth, s.tileOutHeight).data;
}

async function processTile(msg) {
  if (!session || session.sessionId !== msg.sessionId) {
    return { ok: false, error: 'Offscreen session mismatch or not initialized.' };
  }
  const s = session;

  const bitmap = await decodeDataUrlToBitmap(msg.dataUrl);
  let rgba;
  try {
    if (!s.initialized) {
      initializeFromFirstBitmap(s, bitmap);
    }
    rgba = drawTileToCanvas(s, bitmap);
  } finally {
    bitmap.close();
  }

  // For full-page mode only, grow target height if lazy images expanded page height.
  if (!s.region && msg.totalCssHeight && msg.totalCssHeight > s.totalCssHeight) {
    s.totalCssHeight = msg.totalCssHeight;
    s.totalOutHeight = Math.max(s.totalOutHeight, Math.round(s.totalCssHeight * s.outScaleY));
  }

  const numCols = s.cols.length;
  const targetOutH = s.region
    ? s.totalOutHeight
    : Math.max(s.totalOutHeight, Math.round(msg.actualScrollY * s.outScaleY) + s.tileOutHeight);

  // Fast path: single column (vertical scroll only) — stream directly with optional horizontal crop.
  if (numCols <= 1) {
    const vSlice = computeAxisSlice({
      actualScrollCss: msg.actualScrollY,
      tileOutSize: s.tileOutHeight,
      outScale: s.outScaleY,
      writtenOut: s.writtenOutY,
      totalOutSize: targetOutH,
      regionStartCss: s.regionStartY
    });

    if (vSlice.copySize > 0) {
      const hSlice = computeAxisSlice({
        actualScrollCss: msg.actualScrollX,
        tileOutSize: s.tileOutWidth,
        outScale: s.outScaleX,
        writtenOut: 0,
        totalOutSize: s.totalOutWidth,
        regionStartCss: s.regionStartX
      });
      const maxStartCol = Math.max(0, s.tileOutWidth - s.totalOutWidth);
      const startCol = Math.min(hSlice.srcOffset, maxStartCol);

      await s.writer.appendRgbaRows(
        rgba,
        vSlice.copySize,
        s.tileOutWidth,
        vSlice.srcOffset,
        startCol
      );
      s.writtenOutY = vSlice.nextWrittenOut;
    }

    return {
      ok: true,
      writtenOutY: s.writtenOutY,
      totalOutWidth: s.totalOutWidth,
      totalOutHeight: s.totalOutHeight
    };
  }

  // Multi-column path: assemble one horizontal band in RGBA memory, then stream to PNG.
  if (msg.colIndex === 0) {
    const vSlice = computeAxisSlice({
      actualScrollCss: msg.actualScrollY,
      tileOutSize: s.tileOutHeight,
      outScale: s.outScaleY,
      writtenOut: s.writtenOutY,
      totalOutSize: targetOutH,
      regionStartCss: s.regionStartY
    });
    s.currentRowSlice = vSlice;
    s.writtenOutX = 0;
    if (vSlice.copySize > 0) {
      const needed = s.totalOutWidth * vSlice.copySize * 4;
      if (!s.stripBuffer || s.stripBuffer.byteLength < needed) {
        s.stripBuffer = new Uint8Array(needed);
      }
    }
  }

  const vSlice = s.currentRowSlice;
  if (vSlice && vSlice.copySize > 0) {
    const hSlice = computeAxisSlice({
      actualScrollCss: msg.actualScrollX,
      tileOutSize: s.tileOutWidth,
      outScale: s.outScaleX,
      writtenOut: s.writtenOutX,
      totalOutSize: s.totalOutWidth,
      regionStartCss: s.regionStartX
    });

    if (hSlice.copySize > 0) {
      const srcRowStride = s.tileOutWidth * 4;
      const dstRowStride = s.totalOutWidth * 4;
      const copyBytes = hSlice.copySize * 4;
      const dstColByteOffset = s.writtenOutX * 4;
      const srcColByteOffset = hSlice.srcOffset * 4;

      for (let r = 0; r < vSlice.copySize; r++) {
        const srcStart = (vSlice.srcOffset + r) * srcRowStride + srcColByteOffset;
        const dstStart = r * dstRowStride + dstColByteOffset;
        s.stripBuffer.set(rgba.subarray(srcStart, srcStart + copyBytes), dstStart);
      }
      s.writtenOutX = hSlice.nextWrittenOut;
    }
  }

  if (msg.isLastColInRow && vSlice && vSlice.copySize > 0) {
    await s.writer.appendRgbaRows(s.stripBuffer, vSlice.copySize, s.totalOutWidth, 0);
    s.writtenOutY = vSlice.nextWrittenOut;
    s.currentRowSlice = null;
  }

  return {
    ok: true,
    writtenOutY: s.writtenOutY,
    totalOutWidth: s.totalOutWidth,
    totalOutHeight: s.totalOutHeight
  };
}

async function finishSession(msg) {
  if (!session || session.sessionId !== msg.sessionId) {
    return { ok: false, error: 'No active offscreen session to finish.' };
  }
  const s = session;
  session = null;

  try {
    const summary = await s.writer.finish();
    s.stripBuffer = null;
    if (s.tileCanvas) {
      s.tileCanvas.width = 1;
      s.tileCanvas.height = 1;
    }
    return {
      ok: true,
      partsCount: summary.partsCount,
      width: summary.width,
      height: summary.totalHeight,
      totalBytes: s.totalBytes,
      parts: s.parts
    };
  } catch (err) {
    await s.writer?.abort();
    return { ok: false, error: err?.message || String(err) };
  }
}

async function abortSession() {
  if (!session) return { ok: true };
  const s = session;
  session = null;
  try {
    await s.writer?.abort();
  } catch {
    // ignore
  }
  s.stripBuffer = null;
  if (s.tileCanvas) {
    s.tileCanvas.width = 1;
    s.tileCanvas.height = 1;
  }
  return { ok: true };
}

function revokeBlobUrl(url) {
  if (url && activeBlobUrls.has(url)) {
    activeBlobUrls.delete(url);
    URL.revokeObjectURL(url);
  }
  return { ok: true, remainingUrls: activeBlobUrls.size };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return false;

  if (message.type === 'offscreen:init') {
    initSession(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'offscreen:tile') {
    processTile(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'offscreen:finish') {
    finishSession(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'offscreen:abort') {
    abortSession()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'offscreen:revokeUrl') {
    sendResponse(revokeBlobUrl(message.blobUrl));
    return false;
  }

  return false;
});
